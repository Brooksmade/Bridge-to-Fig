// In-memory ring buffer of console output relayed from Figma plugin sandboxes
// (see figma-plugin/src/utils/console-relay.ts). Separate from /logs, which holds the bridge's own
// command log lines and drives running-command tracking.

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

export interface ConsoleEntry {
  seq: number;
  source: string;
  level: ConsoleLevel;
  message: string;
  timestamp: number;
  stack?: string;
}

export interface ConsoleFilter {
  source?: string;
  levels?: ConsoleLevel[];
  sinceSeq?: number;
  sinceTimestamp?: number;
  contains?: string;
  limit?: number;
}

const MAX_ENTRIES = 2000;
const VALID_LEVELS: ConsoleLevel[] = ['log', 'info', 'warn', 'error', 'debug'];

const entries: ConsoleEntry[] = [];
const waiters = new Set<() => void>();
let nextSeq = 1;
let droppedTotal = 0;

export function parseLevels(raw: unknown): ConsoleLevel[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const levels = list.map(l => String(l).trim().toLowerCase()).filter((l): l is ConsoleLevel =>
    (VALID_LEVELS as string[]).includes(l)
  );
  return levels.length > 0 ? levels : undefined;
}

export const consoleBuffer = {
  add(source: string, incoming: Array<Partial<ConsoleEntry>>, dropped = 0): number {
    droppedTotal += dropped;
    let added = 0;
    for (const raw of incoming) {
      if (!raw || typeof raw.message !== 'string') continue;
      const level = (VALID_LEVELS as string[]).includes(raw.level as string) ? (raw.level as ConsoleLevel) : 'log';
      entries.push({
        seq: nextSeq++,
        source: source || 'unknown',
        level,
        message: raw.message,
        timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now(),
        ...(raw.stack ? { stack: String(raw.stack) } : {}),
      });
      added++;
    }
    if (entries.length > MAX_ENTRIES) {
      droppedTotal += entries.length - MAX_ENTRIES;
      entries.splice(0, entries.length - MAX_ENTRIES);
    }
    if (added > 0) {
      for (const wake of waiters) wake();
    }
    return added;
  },

  query(filter: ConsoleFilter = {}): ConsoleEntry[] {
    const needle = filter.contains ? filter.contains.toLowerCase() : undefined;
    let out = entries.filter(e =>
      (!filter.source || e.source === filter.source) &&
      (!filter.levels || filter.levels.includes(e.level)) &&
      (filter.sinceSeq === undefined || e.seq > filter.sinceSeq) &&
      (filter.sinceTimestamp === undefined || e.timestamp >= filter.sinceTimestamp) &&
      (!needle || e.message.toLowerCase().includes(needle))
    );
    if (filter.limit && filter.limit > 0 && out.length > filter.limit) {
      out = out.slice(-filter.limit);
    }
    return out;
  },

  // Collect entries that arrive during the next `durationMs` (capped at 5 minutes).
  async watch(durationMs: number, filter: ConsoleFilter = {}): Promise<ConsoleEntry[]> {
    const startSeq = nextSeq - 1;
    const duration = Math.max(0, Math.min(durationMs, 300_000));
    await new Promise<void>(resolve => setTimeout(resolve, duration));
    return this.query({ ...filter, sinceSeq: startSeq });
  },

  // Resolve as soon as a matching entry arrives, or after timeoutMs.
  async waitForNext(timeoutMs: number, filter: ConsoleFilter = {}): Promise<ConsoleEntry[]> {
    const startSeq = nextSeq - 1;
    const timeout = Math.max(0, Math.min(timeoutMs, 300_000));
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout>;
      const check = () => {
        const found = this.query({ ...filter, sinceSeq: startSeq });
        if (found.length > 0) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        }
      };
      timer = setTimeout(() => {
        waiters.delete(check);
        resolve([]);
      }, timeout);
      waiters.add(check);
    });
  },

  sources(): Array<{ source: string; count: number; lastTimestamp: number }> {
    const map = new Map<string, { count: number; lastTimestamp: number }>();
    for (const e of entries) {
      const s = map.get(e.source) || { count: 0, lastTimestamp: 0 };
      s.count++;
      s.lastTimestamp = Math.max(s.lastTimestamp, e.timestamp);
      map.set(e.source, s);
    }
    return [...map.entries()].map(([source, s]) => ({ source, ...s }));
  },

  stats() {
    return { buffered: entries.length, capacity: MAX_ENTRIES, droppedTotal, lastSeq: nextSeq - 1 };
  },

  clear(source?: string): number {
    if (!source) {
      const n = entries.length;
      entries.length = 0;
      return n;
    }
    let removed = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].source === source) {
        entries.splice(i, 1);
        removed++;
      }
    }
    return removed;
  },
};

export function filterFromInput(input: Record<string, unknown>): ConsoleFilter {
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
  return {
    source: input.source ? String(input.source) : undefined,
    levels: parseLevels(input.levels ?? input.level),
    sinceSeq: num(input.sinceSeq),
    sinceTimestamp: num(input.sinceTimestamp),
    contains: input.contains ? String(input.contains) : undefined,
    limit: num(input.limit) ?? 200,
  };
}
