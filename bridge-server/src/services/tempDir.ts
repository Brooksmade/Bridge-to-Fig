// Where the server writes files for agents to open: screenshots, version diffs, spilled results.
//
// `pnpm dev` runs the server with bridge-server/ as its working directory, so a plain
// `.tmp` would land in bridge-server/.tmp, away from the repo-root .tmp/ that the docs describe and
// the cleanup hook empties. Walk up to the workspace root instead. The installed desktop app has no
// workspace (and may start in `/`, which is not writable), so it uses the OS temp folder.

import fs from 'fs';
import os from 'os';
import path from 'path';

export function resolveTempRoot(startDir: string = process.cwd()): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) && fs.existsSync(path.join(dir, 'bridge-server'))) {
      return path.join(dir, '.tmp');
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.join(os.tmpdir(), 'bridge-to-fig');
    dir = parent;
  }
}

const TEMP_ROOT = resolveTempRoot();

export function tempDir(name: string): string {
  return path.join(TEMP_ROOT, name);
}
