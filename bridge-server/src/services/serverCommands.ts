// Server-side commands added alongside extractWebsiteCSS & co: they run in the bridge server, not
// the plugin. Unlike the older server-side commands, these honour ?wait=true so `scripts/fig`
// returns the data in one call.

import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { queue } from './queue.js';
import { tempDir } from './tempDir.js';
import { consoleBuffer, filterFromInput } from './consoleBuffer.js';
import { diffSnapshots, fetchSnapshot, getFigmaToken, getVersionHistory, type DiffResult } from './versionHistory.js';

export const NEW_SERVER_SIDE_COMMANDS = ['getConsoleLogs', 'watchConsole', 'clearConsole', 'getVersionHistory', 'diffVersions'] as const;
export type NewServerSideCommand = (typeof NEW_SERVER_SIDE_COMMANDS)[number];

export function isNewServerSideCommand(type: string): type is NewServerSideCommand {
  return (NEW_SERVER_SIDE_COMMANDS as readonly string[]).includes(type);
}

const DIFF_DIR = tempDir('diffs');

// figma.com/design/<key>/..., /file/<key>/..., /board/<key>, /slides/<key>, /proto/<key>
export function fileKeyFromUrl(url: string): string | null {
  const m = String(url).match(/figma\.com\/(?:design|file|board|slides|proto|deck)\/([A-Za-z0-9]+)/);
  return m ? m[1] : null;
}

async function askPlugin<T>(type: string, payload: object, timeoutMs = 15000): Promise<T> {
  const id = uuidv4();
  queue.addCommand({ id, type: type as any, payload: payload as any, timestamp: Date.now(), expiresAt: Date.now() + timeoutMs + 5000 } as any);
  const result = await queue.waitForResult(id, timeoutMs);
  if (!result) throw new Error(`Plugin did not answer ${type} within ${timeoutMs / 1000}s (is Bridge to Fig open in Figma?)`);
  if (!result.success) throw new Error(`${type} failed: ${result.error}`);
  return result.data as T;
}

async function resolveFileKey(payload: Record<string, any>): Promise<string> {
  if (payload.fileKey) return String(payload.fileKey);
  if (payload.fileUrl) {
    const key = fileKeyFromUrl(payload.fileUrl);
    if (key) return key;
    throw new Error('Could not read a file key from fileUrl');
  }
  const info = await askPlugin<{ fileKey: string | null }>('getFileInfo', {});
  if (!info.fileKey) {
    throw new Error(
      'The plugin cannot see this file\'s key (Figma only exposes it to plugins published privately in an organization). Pass fileUrl (in Figma: Share > Copy link) or fileKey.'
    );
  }
  return info.fileKey;
}

function requireToken(): string {
  const token = getFigmaToken();
  if (!token) {
    throw new Error(
      'No Figma token. Set FIGMA_API_TOKEN in the environment or in ~/.claude/.env (personal access token with file_versions:read and file_content:read).'
    );
  }
  return token;
}

function trimDiff(diff: DiffResult, limit: number) {
  const cut = <T>(list: T[]) => (list.length > limit ? list.slice(0, limit) : list);
  return {
    ...diff,
    added: cut(diff.added),
    removed: cut(diff.removed),
    modified: cut(diff.modified),
    truncated:
      diff.added.length > limit || diff.removed.length > limit || diff.modified.length > limit
        ? { limit, note: 'Lists were cut to `limit`. The full diff is at fullDiffFile.' }
        : undefined,
  };
}

export async function runServerSideCommand(type: NewServerSideCommand, payload: Record<string, any>, commandId: string): Promise<unknown> {
  switch (type) {
    case 'getConsoleLogs': {
      const logs = consoleBuffer.query(filterFromInput(payload));
      return { count: logs.length, ...consoleBuffer.stats(), sources: consoleBuffer.sources(), logs };
    }

    case 'watchConsole': {
      const duration = Number(payload.duration) || 10_000;
      const filter = filterFromInput(payload);
      const logs = payload.untilFirst
        ? await consoleBuffer.waitForNext(duration, filter)
        : await consoleBuffer.watch(duration, filter);
      return { count: logs.length, durationMs: duration, logs };
    }

    case 'clearConsole':
      return { removed: consoleBuffer.clear(payload.source ? String(payload.source) : undefined) };

    case 'getVersionHistory': {
      const token = requireToken();
      const fileKey = await resolveFileKey(payload);
      const versions = await getVersionHistory(fileKey, token, Math.min(Number(payload.limit) || 30, 200));
      return { fileKey, count: versions.length, versions };
    }

    case 'diffVersions': {
      const token = requireToken();
      const fileKey = await resolveFileKey(payload);
      const to: string = payload.to ? String(payload.to) : 'current';
      let from: string | undefined = payload.from ? String(payload.from) : undefined;
      let fromNote: string | undefined;
      if (!from) {
        // Default: compare the newest named version (or newest autosave) against the live file.
        const versions = await getVersionHistory(fileKey, token, 50);
        const named = versions.find(v => v.label);
        const pick = named || versions[0];
        if (!pick) throw new Error('This file has no version history yet. Save one with saveVersion first.');
        from = pick.id;
        fromNote = named ? `Latest named version "${named.label}" (${named.createdAt})` : `Latest autosave (${pick.createdAt})`;
      }
      const nodeIds: string[] | undefined = Array.isArray(payload.nodeIds) && payload.nodeIds.length > 0 ? payload.nodeIds : undefined;
      const [a, b] = await Promise.all([
        fetchSnapshot(fileKey, token, from, nodeIds),
        fetchSnapshot(fileKey, token, to, nodeIds),
      ]);
      const diff = diffSnapshots(a, b, { ignoreBounds: payload.ignoreBounds === true });

      let fullDiffFile: string | undefined;
      try {
        fs.mkdirSync(DIFF_DIR, { recursive: true });
        fullDiffFile = path.join(DIFF_DIR, `${fileKey}-${from}-${to}-${commandId.slice(0, 8)}.json`);
        fs.writeFileSync(fullDiffFile, JSON.stringify(diff, null, 2));
      } catch (err) {
        console.error('[diffVersions] Could not write full diff:', err);
      }

      return {
        fileKey,
        fileName: b.name,
        scope: nodeIds ? { nodeIds } : 'file',
        ...(fromNote ? { fromNote } : {}),
        note: 'Variables are not included: Figma only exposes them over REST on Enterprise plans.',
        fullDiffFile,
        ...trimDiff(diff, Math.max(1, Number(payload.limit) || 100)),
      };
    }
  }
}
