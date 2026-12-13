import type { FigmaCommand, CommandResult } from './types';
import { successResult, errorResult } from './types';

// screenshot: render nodes to PNG/JPG so an agent can look at what it built.
//
// Differs from exportNode in three ways that matter for agents:
//   1. Defaults to something sensible with no target: the selection, else the focused slide
//      (Slides), else every top-level node visible in the viewport.
//   2. Caps the longest side (maxDimension, default 1600px) so a 10,000px page doesn't come back
//      as a 40MB base64 blob.
//   3. The bridge server writes the image to .tmp/screenshots/ and returns a file path instead of
//      base64 (pass inline:true to keep base64 in the result).

interface ScreenshotPayload {
  nodeIds?: string[];
  format?: 'PNG' | 'JPG';
  scale?: number;
  maxDimension?: number;
  inline?: boolean;
  maxNodes?: number;
}

var DEFAULT_MAX_DIMENSION = 1600;
var DEFAULT_MAX_NODES = 10;

function isExportable(node: BaseNode | null): node is SceneNode {
  return !!node && node.type !== 'DOCUMENT' && node.type !== 'PAGE' && 'exportAsync' in node;
}

function intersects(a: Rect, b: { x: number; y: number; width: number; height: number }): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

async function resolveTargets(command: FigmaCommand, payload: ScreenshotPayload): Promise<{ nodes: SceneNode[]; source: string } | string> {
  var ids: string[] = [];
  if (command.target) ids.push(command.target);
  if (payload.nodeIds) ids = ids.concat(payload.nodeIds);

  if (ids.length > 0) {
    var nodes: SceneNode[] = [];
    for (var i = 0; i < ids.length; i++) {
      var node = await figma.getNodeByIdAsync(ids[i]);
      if (!node) return 'Node not found: ' + ids[i];
      if (!isExportable(node)) return 'Node ' + ids[i] + ' (' + node.type + ') cannot be rendered';
      nodes.push(node);
    }
    return { nodes: nodes, source: 'target' };
  }

  var selection = figma.currentPage.selection || [];
  if (selection.length > 0) {
    return { nodes: selection.filter(isExportable), source: 'selection' };
  }

  var page = figma.currentPage as PageNode & { focusedSlide?: SceneNode | null };
  if (figma.editorType === 'slides' && page.focusedSlide) {
    return { nodes: [page.focusedSlide], source: 'focusedSlide' };
  }

  var bounds = figma.viewport && figma.viewport.bounds;
  if (bounds) {
    var visible = (figma.currentPage.children || []).filter(function (child: SceneNode) {
      var box = (child as any).absoluteBoundingBox;
      return isExportable(child) && child.visible !== false && box && intersects(bounds, box);
    });
    if (visible.length > 0) return { nodes: visible, source: 'viewport' };
  }

  return 'Nothing to screenshot: pass a target or nodeIds, select something, or scroll a frame into view';
}

function nodeSize(node: SceneNode): { width: number; height: number } {
  var box = (node as any).absoluteRenderBounds || (node as any).absoluteBoundingBox;
  if (box && box.width && box.height) return { width: box.width, height: box.height };
  return { width: (node as any).width || 1, height: (node as any).height || 1 };
}

export function computeScale(width: number, height: number, requested: number, maxDimension: number): number {
  var longest = Math.max(width, height, 1);
  var capped = maxDimension > 0 ? maxDimension / longest : requested;
  var scale = Math.min(requested, capped);
  // Figma rejects scale 0; keep at least something visible for huge nodes.
  return Math.max(Math.round(scale * 1000) / 1000, 0.01);
}

export async function handleScreenshot(command: FigmaCommand): Promise<CommandResult> {
  var payload = (command.payload || {}) as ScreenshotPayload;
  var format = payload.format === 'JPG' ? 'JPG' : 'PNG';
  var requestedScale = payload.scale && payload.scale > 0 ? payload.scale : 1;
  var maxDimension = payload.maxDimension !== undefined ? payload.maxDimension : DEFAULT_MAX_DIMENSION;
  var maxNodes = payload.maxNodes && payload.maxNodes > 0 ? payload.maxNodes : DEFAULT_MAX_NODES;

  var resolved = await resolveTargets(command, payload);
  if (typeof resolved === 'string') return errorResult(command.id, resolved);
  if (resolved.nodes.length === 0) return errorResult(command.id, 'No renderable nodes in ' + resolved.source);

  var nodes = resolved.nodes.slice(0, maxNodes);
  var images: object[] = [];
  var errors: object[] = [];

  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i];
    var size = nodeSize(node);
    var scale = computeScale(size.width, size.height, requestedScale, maxDimension);
    try {
      var bytes = await node.exportAsync({
        format: format,
        constraint: { type: 'SCALE', value: scale },
      } as ExportSettingsImage);
      images.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        format: format,
        scale: scale,
        width: Math.round(size.width * scale),
        height: Math.round(size.height * scale),
        bytes: bytes.length,
        imageBase64: figma.base64Encode(bytes),
      });
    } catch (err) {
      errors.push({ nodeId: node.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (images.length === 0) {
    return errorResult(command.id, 'Screenshot failed: ' + JSON.stringify(errors));
  }

  return successResult(command.id, {
    data: {
      screenshot: true,
      // Read by the bridge server: false means write images to disk and strip the base64.
      inline: payload.inline === true,
      source: resolved.source,
      editorType: figma.editorType,
      count: images.length,
      skipped: resolved.nodes.length - nodes.length,
      images: images,
      errors: errors.length > 0 ? errors : undefined,
    },
  });
}
