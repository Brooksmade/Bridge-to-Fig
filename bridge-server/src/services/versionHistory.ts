// Version history and version-to-version diffs via the Figma REST API.
//
// The plugin API can save a version (saveVersion) but cannot read history, so this runs on the
// server with a personal access token: FIGMA_API_TOKEN (or FIGMA_ACCESS_TOKEN) from the
// environment, falling back to ~/.claude/.env, which is where the README tells users to put it.
//
// Scope note: REST file data covers nodes, components, component sets and styles. Variables are
// only exposed over REST on Enterprise plans, so variable changes are not part of the diff.

import fs from 'fs';
import os from 'os';
import path from 'path';

const API = 'https://api.figma.com/v1';

export function getFigmaToken(): string | null {
  const fromEnv = process.env.FIGMA_API_TOKEN || process.env.FIGMA_ACCESS_TOKEN;
  if (fromEnv) return fromEnv.trim();
  try {
    const file = path.join(os.homedir(), '.claude', '.env');
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?(FIGMA_API_TOKEN|FIGMA_ACCESS_TOKEN)\s*=\s*["']?([^"'\s#]+)/);
      if (m) return m[2];
    }
  } catch {
    // no file
  }
  return null;
}

// Figma answers a bad token with 401 on some endpoints and 403 "Invalid token" on others (file
// content), so the message decides between "replace the token" and "check its scopes".
export function figmaErrorHint(status: number, detail: string): string {
  if (status === 401 || (status === 403 && /token/i.test(detail) && /invalid|expired/i.test(detail))) {
    return ' (the token is invalid, expired or revoked: create a new one in Figma under Settings > Security and replace FIGMA_API_TOKEN in the environment or ~/.claude/.env)';
  }
  if (status === 403) return ' (check the token has the file_content:read and file_versions:read scopes and access to this file)';
  if (status === 404) return ' (file key or version ID not found)';
  return '';
}

async function figmaGet(pathAndQuery: string, token: string): Promise<any> {
  const res = await fetch(API + pathAndQuery, { headers: { 'X-Figma-Token': token } });
  const body = await res.text();
  if (!res.ok) {
    let detail = body.slice(0, 300);
    try {
      const parsed = JSON.parse(body);
      detail = parsed.err || parsed.message || detail;
    } catch {
      // keep text
    }
    throw new Error(`Figma API ${res.status}: ${detail}${figmaErrorHint(res.status, detail)}`);
  }
  return JSON.parse(body);
}

export interface VersionEntry {
  id: string;
  createdAt: string;
  label: string | null;
  description: string | null;
  user: string | null;
}

export async function getVersionHistory(fileKey: string, token: string, limit = 30): Promise<VersionEntry[]> {
  const out: VersionEntry[] = [];
  let next: string | null = `/files/${encodeURIComponent(fileKey)}/versions?page_size=${Math.min(limit, 50)}`;
  while (next && out.length < limit) {
    const data: any = await figmaGet(next, token);
    for (const v of data.versions || []) {
      out.push({
        id: String(v.id),
        createdAt: v.created_at,
        label: v.label || null,
        description: v.description || null,
        user: v.user ? v.user.handle || v.user.id || null : null,
      });
      if (out.length >= limit) break;
    }
    const nextUrl: string | undefined = data.pagination && data.pagination.next_page;
    next = nextUrl ? nextUrl.replace(/^https:\/\/api\.figma\.com\/v1/, '') : null;
  }
  return out;
}

// ---------------------------------------------------------------- snapshot + diff

export interface NodeSnapshot {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  path: string;
  props: Record<string, string>;
}

export interface FileSnapshot {
  version: string;
  name: string;
  lastModified?: string;
  nodes: Map<string, NodeSnapshot>;
  components: Record<string, { name: string; key?: string }>;
  componentSets: Record<string, { name: string; key?: string }>;
  styles: Record<string, { name: string; styleType?: string }>;
}

// Fields compared per node. Values are serialised to stable strings so any change is caught
// without diffing deep structures field by field.
const COMPARED_FIELDS = [
  'visible', 'locked', 'opacity', 'blendMode', 'rotation', 'cornerRadius', 'rectangleCornerRadii',
  'fills', 'strokes', 'strokeWeight', 'strokeAlign', 'effects', 'characters', 'style',
  'layoutMode', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'primaryAxisAlignItems',
  'counterAxisAlignItems', 'itemSpacing', 'paddingLeft', 'paddingRight', 'paddingTop',
  'paddingBottom', 'layoutAlign', 'layoutGrow', 'layoutSizingHorizontal', 'layoutSizingVertical',
  'constraints', 'clipsContent', 'componentId', 'componentProperties', 'componentPropertyDefinitions',
  'boundVariables', 'styles', 'isMask',
];

function stable(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const keys = Object.keys(value as object).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stable((value as any)[k])).join(',') + '}';
}

function roundBox(box: any): string {
  if (!box) return '';
  const r = (n: number) => Math.round(n * 100) / 100;
  return `${r(box.x)},${r(box.y)},${r(box.width)},${r(box.height)}`;
}

export function snapshotFromFileJson(json: any, version: string): FileSnapshot {
  const nodes = new Map<string, NodeSnapshot>();
  const walk = (node: any, parentId: string | null, parentPath: string) => {
    const pathStr = parentPath ? `${parentPath} / ${node.name}` : node.name;
    const props: Record<string, string> = {};
    for (const f of COMPARED_FIELDS) {
      if (node[f] !== undefined) props[f] = stable(node[f]);
    }
    if (node.absoluteBoundingBox) props.bounds = roundBox(node.absoluteBoundingBox);
    nodes.set(node.id, { id: node.id, name: node.name, type: node.type, parentId, path: pathStr, props });
    for (const child of node.children || []) walk(child, node.id, node.type === 'DOCUMENT' ? '' : pathStr);
  };

  // /files/:key returns { document }, /files/:key/nodes returns { nodes: { id: { document } } }
  if (json.document) {
    walk(json.document, null, '');
  } else if (json.nodes) {
    for (const entry of Object.values<any>(json.nodes)) {
      if (entry && entry.document) walk(entry.document, null, '');
    }
  }

  const mapNames = (src: any, extra: (v: any) => object) => {
    const out: Record<string, any> = {};
    for (const [id, v] of Object.entries<any>(src || {})) out[id] = { name: v.name, ...extra(v) };
    return out;
  };
  // /nodes nests these per entry; /files has them at the top level.
  const collect = (key: string) => {
    if (json[key]) return json[key];
    const merged: Record<string, any> = {};
    for (const entry of Object.values<any>(json.nodes || {})) Object.assign(merged, (entry && entry[key]) || {});
    return merged;
  };

  return {
    version,
    name: json.name || '',
    lastModified: json.lastModified,
    nodes,
    components: mapNames(collect('components'), v => ({ key: v.key })),
    componentSets: mapNames(collect('componentSets'), v => ({ key: v.key })),
    styles: mapNames(collect('styles'), v => ({ styleType: v.styleType })),
  };
}

export interface NodeChange {
  id: string;
  name: string;
  type: string;
  path: string;
  changes: Array<{ field: string; before?: string; after?: string }>;
}

export interface DiffResult {
  from: string;
  to: string;
  summary: {
    nodesBefore: number;
    nodesAfter: number;
    added: number;
    removed: number;
    modified: number;
    renamed: number;
    moved: number;
    byField: Record<string, number>;
    components: { added: number; removed: number; renamed: number };
    componentSets: { added: number; removed: number; renamed: number };
    styles: { added: number; removed: number; renamed: number };
  };
  added: Array<{ id: string; name: string; type: string; path: string }>;
  removed: Array<{ id: string; name: string; type: string; path: string }>;
  modified: NodeChange[];
  components: CatalogDiff;
  componentSets: CatalogDiff;
  styles: CatalogDiff;
}

interface CatalogDiff {
  added: Array<{ id: string; name: string }>;
  removed: Array<{ id: string; name: string }>;
  renamed: Array<{ id: string; before: string; after: string }>;
}

const VALUE_PREVIEW = 160;
function preview(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  return v.length > VALUE_PREVIEW ? v.slice(0, VALUE_PREVIEW) + '…' : v;
}

function diffCatalog(a: Record<string, { name: string }>, b: Record<string, { name: string }>): CatalogDiff {
  const out: CatalogDiff = { added: [], removed: [], renamed: [] };
  for (const [id, v] of Object.entries(b)) {
    if (!a[id]) out.added.push({ id, name: v.name });
    else if (a[id].name !== v.name) out.renamed.push({ id, before: a[id].name, after: v.name });
  }
  for (const [id, v] of Object.entries(a)) if (!b[id]) out.removed.push({ id, name: v.name });
  return out;
}

export function diffSnapshots(a: FileSnapshot, b: FileSnapshot, opts: { ignoreBounds?: boolean } = {}): DiffResult {
  const added: DiffResult['added'] = [];
  const removed: DiffResult['removed'] = [];
  const modified: NodeChange[] = [];
  const byField: Record<string, number> = {};
  let renamed = 0;
  let moved = 0;

  for (const [id, after] of b.nodes) {
    const before = a.nodes.get(id);
    if (!before) {
      // Only report the root of an added subtree, not every descendant.
      if (!after.parentId || a.nodes.has(after.parentId)) {
        added.push({ id, name: after.name, type: after.type, path: after.path });
      }
      continue;
    }
    const changes: NodeChange['changes'] = [];
    if (before.name !== after.name) {
      changes.push({ field: 'name', before: before.name, after: after.name });
      renamed++;
    }
    if (before.parentId !== after.parentId) {
      changes.push({ field: 'parent', before: before.parentId ?? '', after: after.parentId ?? '' });
      moved++;
    }
    if (before.type !== after.type) changes.push({ field: 'type', before: before.type, after: after.type });
    const fields = new Set([...Object.keys(before.props), ...Object.keys(after.props)]);
    for (const f of fields) {
      if (opts.ignoreBounds && f === 'bounds') continue;
      if (before.props[f] !== after.props[f]) {
        changes.push({ field: f, before: preview(before.props[f]), after: preview(after.props[f]) });
      }
    }
    if (changes.length > 0) {
      for (const c of changes) byField[c.field] = (byField[c.field] || 0) + 1;
      modified.push({ id, name: after.name, type: after.type, path: after.path, changes });
    }
  }
  for (const [id, before] of a.nodes) {
    if (!b.nodes.has(id) && (!before.parentId || b.nodes.has(before.parentId))) {
      removed.push({ id, name: before.name, type: before.type, path: before.path });
    }
  }

  const components = diffCatalog(a.components, b.components);
  const componentSets = diffCatalog(a.componentSets, b.componentSets);
  const styles = diffCatalog(a.styles, b.styles);
  const count = (d: CatalogDiff) => ({ added: d.added.length, removed: d.removed.length, renamed: d.renamed.length });

  return {
    from: a.version,
    to: b.version,
    summary: {
      nodesBefore: a.nodes.size,
      nodesAfter: b.nodes.size,
      added: added.length,
      removed: removed.length,
      modified: modified.length,
      renamed,
      moved,
      byField,
      components: count(components),
      componentSets: count(componentSets),
      styles: count(styles),
    },
    added,
    removed,
    modified,
    components,
    componentSets,
    styles,
  };
}

export async function fetchSnapshot(
  fileKey: string,
  token: string,
  version: string | 'current',
  nodeIds?: string[]
): Promise<FileSnapshot> {
  const v = version && version !== 'current' ? `version=${encodeURIComponent(version)}` : '';
  let url: string;
  if (nodeIds && nodeIds.length > 0) {
    url = `/files/${encodeURIComponent(fileKey)}/nodes?ids=${nodeIds.map(encodeURIComponent).join(',')}${v ? '&' + v : ''}`;
  } else {
    url = `/files/${encodeURIComponent(fileKey)}${v ? '?' + v : ''}`;
  }
  const json = await figmaGet(url, token);
  return snapshotFromFileJson(json, version || 'current');
}
