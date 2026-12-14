import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('installConsoleRelay', () => {
  const original = { log: console.log, error: console.error };
  let posts: any[];

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    posts = [];
    console.log = () => {};
    console.error = () => {};
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      posts.push(JSON.parse(init.body));
      return {};
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    console.log = original.log;
    console.error = original.error;
  });

  it('keeps the level, so errors can be filtered from plain logs', async () => {
    const { installConsoleRelay } = await import('./console-relay');
    installConsoleRelay('test-plugin');
    console.log('[Bridge to Fig] Executing: ping');
    console.error('[Bridge to Fig] Error: Unknown command type: nope');
    vi.advanceTimersByTime(500);

    expect(posts).toHaveLength(1);
    expect(posts[0].source).toBe('test-plugin');
    expect(posts[0].entries.map((e: any) => [e.level, e.message])).toEqual([
      ['log', '[Bridge to Fig] Executing: ping'],
      ['error', '[Bridge to Fig] Error: Unknown command type: nope'],
    ]);
  });
});
