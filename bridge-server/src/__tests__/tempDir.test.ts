import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveTempRoot } from '../services/tempDir.js';

describe('resolveTempRoot', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'b2f-root-'));
  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), '');
  fs.mkdirSync(path.join(root, 'bridge-server', 'src'), { recursive: true });

  it('uses the workspace root .tmp when started from bridge-server/ (pnpm dev)', () => {
    expect(resolveTempRoot(path.join(root, 'bridge-server'))).toBe(path.join(root, '.tmp'));
    expect(resolveTempRoot(path.join(root, 'bridge-server', 'src'))).toBe(path.join(root, '.tmp'));
    expect(resolveTempRoot(root)).toBe(path.join(root, '.tmp'));
  });

  it('falls back to the OS temp folder outside the workspace (desktop app)', () => {
    expect(resolveTempRoot(path.parse(root).root)).toBe(path.join(os.tmpdir(), 'bridge-to-fig'));
  });
});
