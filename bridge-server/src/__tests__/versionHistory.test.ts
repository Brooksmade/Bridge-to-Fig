import { describe, it, expect, vi, afterEach } from 'vitest';
import { snapshotFromFileJson, diffSnapshots, fetchSnapshot, getVersionHistory } from '../services/versionHistory.js';
import { fileKeyFromUrl } from '../services/serverCommands.js';

function file(children: any[], extra: any = {}) {
  return {
    name: 'Test file',
    document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page 1', type: 'CANVAS', children }] },
    components: {},
    componentSets: {},
    styles: {},
    ...extra,
  };
}

const card = (over: any = {}) => ({
  id: '1:1',
  name: 'Card',
  type: 'FRAME',
  fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
  absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 200 },
  children: [{ id: '1:2', name: 'Title', type: 'TEXT', characters: 'Hello' }],
  ...over,
});

describe('diffSnapshots', () => {
  it('reports no changes for identical files', () => {
    const a = snapshotFromFileJson(file([card()]), 'v1');
    const b = snapshotFromFileJson(file([card()]), 'current');
    const d = diffSnapshots(a, b);
    expect(d.summary).toMatchObject({ added: 0, removed: 0, modified: 0 });
  });

  it('catches text, fill, rename and geometry changes', () => {
    const a = snapshotFromFileJson(file([card()]), 'v1');
    const b = snapshotFromFileJson(
      file([
        card({
          name: 'Product Card',
          fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
          absoluteBoundingBox: { x: 0, y: 0, width: 360, height: 200 },
          children: [{ id: '1:2', name: 'Title', type: 'TEXT', characters: 'Hello world' }],
        }),
      ]),
      'current'
    );
    const d = diffSnapshots(a, b);
    expect(d.summary.modified).toBe(2);
    expect(d.summary.renamed).toBe(1);
    const cardChange = d.modified.find(m => m.id === '1:1')!;
    expect(cardChange.changes.map(c => c.field).sort()).toEqual(['bounds', 'fills', 'name']);
    const text = d.modified.find(m => m.id === '1:2')!;
    expect(text.changes[0]).toMatchObject({ field: 'characters', before: '"Hello"', after: '"Hello world"' });
    expect(text.path).toBe('Page 1 / Product Card / Title');
  });

  it('ignores geometry when asked', () => {
    const a = snapshotFromFileJson(file([card()]), 'v1');
    const b = snapshotFromFileJson(file([card({ absoluteBoundingBox: { x: 50, y: 0, width: 320, height: 200 } })]), 'current');
    expect(diffSnapshots(a, b, { ignoreBounds: true }).summary.modified).toBe(0);
  });

  it('reports only the root of added and removed subtrees', () => {
    const a = snapshotFromFileJson(file([card()]), 'v1');
    const b = snapshotFromFileJson(
      file([{ id: '2:1', name: 'Hero', type: 'FRAME', children: [{ id: '2:2', name: 'Heading', type: 'TEXT', characters: 'Hi' }] }]),
      'current'
    );
    const d = diffSnapshots(a, b);
    expect(d.added.map(n => n.id)).toEqual(['2:1']);
    expect(d.removed.map(n => n.id)).toEqual(['1:1']);
  });

  it('detects moves between parents', () => {
    const a = snapshotFromFileJson(file([card(), { id: '3:1', name: 'Group', type: 'FRAME', children: [] }]), 'v1');
    const b = snapshotFromFileJson(
      file([
        card({ children: [] }),
        { id: '3:1', name: 'Group', type: 'FRAME', children: [{ id: '1:2', name: 'Title', type: 'TEXT', characters: 'Hello' }] },
      ]),
      'current'
    );
    const d = diffSnapshots(a, b);
    expect(d.summary.moved).toBe(1);
    expect(d.modified.find(m => m.id === '1:2')!.changes[0]).toMatchObject({ field: 'parent', before: '1:1', after: '3:1' });
  });

  it('diffs components and styles', () => {
    const a = snapshotFromFileJson(
      file([], { components: { 'c:1': { name: 'Button', key: 'k1' }, 'c:2': { name: 'Old' } }, styles: { 's:1': { name: 'Brand/Primary' } } }),
      'v1'
    );
    const b = snapshotFromFileJson(
      file([], { components: { 'c:1': { name: 'Button/Primary', key: 'k1' }, 'c:3': { name: 'New' } }, styles: {} }),
      'current'
    );
    const d = diffSnapshots(a, b);
    expect(d.components.renamed).toEqual([{ id: 'c:1', before: 'Button', after: 'Button/Primary' }]);
    expect(d.components.added).toEqual([{ id: 'c:3', name: 'New' }]);
    expect(d.components.removed).toEqual([{ id: 'c:2', name: 'Old' }]);
    expect(d.summary.styles.removed).toBe(1);
  });

  it('reads the /files/:key/nodes response shape', () => {
    const json = { name: 'F', nodes: { '1:1': { document: card(), components: { 'c:9': { name: 'Icon' } } } } };
    const snap = snapshotFromFileJson(json, 'v1');
    expect(snap.nodes.size).toBe(2);
    expect(snap.components['c:9'].name).toBe('Icon');
  });
});

describe('Figma API errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const respond = (status: number, err: string) =>
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status, err }), { status }));

  it('says to replace the token on 401 (versions endpoint)', async () => {
    respond(401, 'Invalid token');
    await expect(getVersionHistory('abc', 'figd_bad')).rejects.toThrow(/Figma API 401: Invalid token .*replace FIGMA_API_TOKEN/);
  });

  it('says to replace the token on 403 "Invalid token" (file endpoint)', async () => {
    respond(403, 'Invalid token');
    await expect(fetchSnapshot('abc', 'figd_bad', 'current')).rejects.toThrow(/Figma API 403: Invalid token .*replace FIGMA_API_TOKEN/);
  });

  it('points at scopes on any other 403', async () => {
    respond(403, 'Invalid scope(s): file_comments:read. This endpoint requires the file_versions:read scope');
    await expect(getVersionHistory('abc', 'figd_ok')).rejects.toThrow(/check the token has the file_content:read and file_versions:read scopes/);
  });

  it('explains a 404', async () => {
    respond(404, 'Not found');
    await expect(fetchSnapshot('abc', 'figd_ok', '1')).rejects.toThrow(/file key or version ID not found/);
  });
});

describe('fileKeyFromUrl', () => {
  it('handles design, file, board and slides URLs', () => {
    expect(fileKeyFromUrl('https://www.figma.com/design/AbC123/My-File?node-id=1-2')).toBe('AbC123');
    expect(fileKeyFromUrl('https://www.figma.com/file/XYZ9/Old')).toBe('XYZ9');
    expect(fileKeyFromUrl('https://www.figma.com/board/B0ard/Jam')).toBe('B0ard');
    expect(fileKeyFromUrl('https://www.figma.com/slides/Sl1des/Deck')).toBe('Sl1des');
    expect(fileKeyFromUrl('https://example.com')).toBeNull();
  });
});
