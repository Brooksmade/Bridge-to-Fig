import { describe, it, expect, vi } from 'vitest';
import { handleScreenshot, computeScale } from '../screenshot';
import { makeCommand, expectSuccess, expectError } from './helpers';
import { createMockNode, registerNode } from './figma-mock';

function exportable(opts: any) {
  const node = createMockNode(opts);
  node.absoluteBoundingBox = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 100, height: opts.height ?? 100 };
  node.exportAsync = vi.fn(async () => new Uint8Array([1, 2, 3, 4]));
  return node;
}

function setupFigma(extra: any = {}) {
  const f = (globalThis as any).figma;
  f.base64Encode = vi.fn(() => 'AQIDBA==');
  f.editorType = extra.editorType ?? 'figma';
  f.currentPage.selection = extra.selection ?? [];
  f.currentPage.children = extra.children ?? [];
  f.viewport = { bounds: extra.bounds ?? { x: 0, y: 0, width: 1000, height: 800 } };
  if (extra.focusedSlide) f.currentPage.focusedSlide = extra.focusedSlide;
  return f;
}

describe('computeScale', () => {
  it('keeps the requested scale when under the cap', () => {
    expect(computeScale(400, 300, 2, 1600)).toBe(2);
  });
  it('shrinks large nodes so the longest side fits maxDimension', () => {
    expect(computeScale(8000, 2000, 1, 1600)).toBe(0.2);
  });
  it('uses the requested scale when maxDimension is 0', () => {
    expect(computeScale(8000, 2000, 1, 0)).toBe(1);
  });
});

describe('handleScreenshot', () => {
  it('renders the target and returns image data flagged for the server', async () => {
    setupFigma();
    const frame = exportable({ id: 'f1', name: 'Card', width: 3200, height: 1600 });
    registerNode(frame);
    const result = await handleScreenshot(makeCommand('screenshot', {}, 'f1'));
    expectSuccess(result);
    const data = result.data as any;
    expect(data.screenshot).toBe(true);
    expect(data.inline).toBe(false);
    expect(data.source).toBe('target');
    expect(data.images[0].scale).toBe(0.5);
    expect(data.images[0].width).toBe(1600);
    expect(data.images[0].imageBase64).toBe('AQIDBA==');
    expect(frame.exportAsync).toHaveBeenCalledWith({ format: 'PNG', constraint: { type: 'SCALE', value: 0.5 } });
  });

  it('falls back to the selection', async () => {
    const a = exportable({ id: 'a' });
    const b = exportable({ id: 'b' });
    setupFigma({ selection: [a, b] });
    const result = await handleScreenshot(makeCommand('screenshot', { inline: true }));
    expectSuccess(result);
    const data = result.data as any;
    expect(data.source).toBe('selection');
    expect(data.count).toBe(2);
    expect(data.inline).toBe(true);
  });

  it('uses the focused slide in Slides', async () => {
    const slide = exportable({ id: 's1', type: 'SLIDE', width: 1920, height: 1080 });
    setupFigma({ editorType: 'slides', focusedSlide: slide });
    const result = await handleScreenshot(makeCommand('screenshot'));
    expectSuccess(result);
    expect((result.data as any).source).toBe('focusedSlide');
  });

  it('falls back to top-level nodes inside the viewport', async () => {
    const inView = exportable({ id: 'in', x: 10, y: 10 });
    const outOfView = exportable({ id: 'out', x: 5000, y: 5000 });
    setupFigma({ children: [inView, outOfView] });
    const result = await handleScreenshot(makeCommand('screenshot'));
    expectSuccess(result);
    const data = result.data as any;
    expect(data.source).toBe('viewport');
    expect(data.images.map((i: any) => i.nodeId)).toEqual(['in']);
  });

  it('errors when there is nothing to render', async () => {
    setupFigma();
    const result = await handleScreenshot(makeCommand('screenshot'));
    expectError(result, 'Nothing to screenshot');
  });

  it('errors on a missing node', async () => {
    setupFigma();
    const result = await handleScreenshot(makeCommand('screenshot', {}, 'nope'));
    expectError(result, 'Node not found');
  });
});
