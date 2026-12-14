import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { consoleBuffer, filterFromInput } from '../services/consoleBuffer.js';
import { saveScreenshotImages } from '../routes/results.js';

describe('consoleBuffer', () => {
  beforeEach(() => {
    consoleBuffer.clear();
  });

  it('stores entries and filters by source, level and text', () => {
    consoleBuffer.add('my-plugin', [
      { level: 'log', message: 'starting', timestamp: 1 },
      { level: 'error', message: 'Cannot read properties of undefined', timestamp: 2, stack: 'at main' },
    ]);
    consoleBuffer.add('bridge-to-fig', [{ level: 'warn', message: 'slow command', timestamp: 3 }]);

    expect(consoleBuffer.query({ source: 'my-plugin' })).toHaveLength(2);
    const errors = consoleBuffer.query(filterFromInput({ levels: 'warn,error' }));
    expect(errors.map(e => e.message)).toEqual(['Cannot read properties of undefined', 'slow command']);
    expect(consoleBuffer.query({ contains: 'SLOW' })).toHaveLength(1);
    expect(errors[0].stack).toBe('at main');
  });

  it('normalises unknown levels and skips malformed entries', () => {
    const added = consoleBuffer.add('p', [{ level: 'trace' as any, message: 'x' }, { level: 'log' } as any]);
    expect(added).toBe(1);
    expect(consoleBuffer.query()[0].level).toBe('log');
  });

  it('supports incremental reads with sinceSeq', () => {
    consoleBuffer.add('p', [{ level: 'log', message: 'a' }]);
    const last = consoleBuffer.stats().lastSeq;
    consoleBuffer.add('p', [{ level: 'log', message: 'b' }]);
    expect(consoleBuffer.query({ sinceSeq: last }).map(e => e.message)).toEqual(['b']);
  });

  it('waitForNext resolves when a matching entry arrives', async () => {
    const pending = consoleBuffer.waitForNext(2000, { levels: ['error'] });
    consoleBuffer.add('p', [{ level: 'log', message: 'ignored' }]);
    setTimeout(() => consoleBuffer.add('p', [{ level: 'error', message: 'boom' }]), 20);
    const got = await pending;
    expect(got.map(e => e.message)).toEqual(['boom']);
  });

  it('watch returns only entries that arrive during the window', async () => {
    consoleBuffer.add('p', [{ level: 'log', message: 'before' }]);
    const pending = consoleBuffer.watch(60);
    setTimeout(() => consoleBuffer.add('p', [{ level: 'log', message: 'during' }]), 10);
    expect((await pending).map(e => e.message)).toEqual(['during']);
  });

  it('caps the buffer', () => {
    const many = Array.from({ length: 2100 }, (_, i) => ({ level: 'log' as const, message: String(i) }));
    consoleBuffer.add('p', many);
    expect(consoleBuffer.stats().buffered).toBe(2000);
    expect(consoleBuffer.query({ limit: 1 })[0].message).toBe('2099');
  });
});

describe('saveScreenshotImages', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b2f-shots-'));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

  it('writes images to disk and strips base64', () => {
    const out = saveScreenshotImages(
      {
        commandId: 'abcdef1234567890',
        success: true,
        timestamp: 1,
        data: { screenshot: true, inline: false, images: [{ nodeId: '1:2', nodeName: 'Hero / Card', format: 'PNG', imageBase64: png }] },
      },
      dir
    );
    const img = (out.data as any).images[0];
    expect(img.imageBase64).toBeUndefined();
    expect(img.file).toBe(path.join(dir, 'Hero-Card-abcdef12-0.png'));
    expect(fs.readFileSync(img.file).toString('base64')).toBe(png);
  });

  it('leaves inline screenshots and other results alone', () => {
    const inline = { commandId: 'x', success: true, timestamp: 1, data: { screenshot: true, inline: true, images: [{ imageBase64: png }] } };
    expect(saveScreenshotImages(inline, dir)).toBe(inline);
    const other = { commandId: 'y', success: true, timestamp: 1, data: { base64: png } };
    expect(saveScreenshotImages(other, dir)).toBe(other);
  });
});
