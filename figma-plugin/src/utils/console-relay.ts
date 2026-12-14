/**
 * Console relay — forwards console.log/info/warn/error/debug from a Figma plugin sandbox to the
 * Bridge to Fig server (POST /console), where agents read them with `getConsoleLogs` /
 * `watchConsole` or GET /console.
 *
 * Bridge to Fig installs this on itself. To debug a plugin YOU are developing, copy this file into
 * that plugin (it has no imports), call installConsoleRelay('my-plugin') at the top of code.ts,
 * and add the bridge to the plugin's manifest for dev builds only:
 *
 *   "networkAccess": { "allowedDomains": ["none"], "devAllowedDomains": ["http://localhost:4001"] }
 *
 * A plugin sandbox cannot see another plugin's console, so the relay has to run inside the plugin
 * being debugged. Entries are batched (every 500ms) and capped so a chatty loop cannot flood the
 * sandbox or the server. Original console behaviour is preserved.
 */

type RelayLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

interface RelayEntry {
  level: RelayLevel;
  message: string;
  timestamp: number;
  stack?: string;
}

const DEFAULT_URL = 'http://localhost:4001/console';
const FLUSH_MS = 500;
const MAX_PENDING = 1000;
const MAX_PER_FLUSH = 200;
const MAX_MESSAGE_CHARS = 4000;

let installed = false;

function stringifyArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.name + ': ' + arg.message;
  if (arg === undefined) return 'undefined';
  try {
    const seen: unknown[] = [];
    return JSON.stringify(arg, function (_key, value) {
      if (typeof value === 'object' && value !== null) {
        if (seen.indexOf(value) !== -1) return '[Circular]';
        seen.push(value);
      }
      if (typeof value === 'function') return '[Function]';
      if (typeof value === 'bigint') return value.toString();
      return value;
    });
  } catch (_e) {
    return String(arg);
  }
}

export function installConsoleRelay(source: string, url: string = DEFAULT_URL): void {
  if (installed) return;
  installed = true;

  const pending: RelayEntry[] = [];
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function flush(): void {
    timer = null;
    if (pending.length === 0 && dropped === 0) return;
    const entries = pending.splice(0, MAX_PER_FLUSH);
    const droppedNow = dropped;
    dropped = 0;
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: source, entries: entries, dropped: droppedNow }),
    }).catch(function () {
      // Server not running: drop silently, the plugin must keep working without the bridge.
    });
    if (pending.length > 0) schedule();
  }

  function schedule(): void {
    if (timer === null) timer = setTimeout(flush, FLUSH_MS);
  }

  const levels: RelayLevel[] = ['log', 'info', 'warn', 'error', 'debug'];
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    const original = (console as any)[level];
    if (typeof original !== 'function') continue;
    (console as any)[level] = function () {
      const args = Array.prototype.slice.call(arguments);
      try {
        original.apply(console, args);
      } catch (_e) {
        // ignore
      }
      let message = args.map(stringifyArg).join(' ');
      if (message.length > MAX_MESSAGE_CHARS) {
        message = message.slice(0, MAX_MESSAGE_CHARS) + '… [truncated ' + (message.length - MAX_MESSAGE_CHARS) + ' chars]';
      }
      const entry: RelayEntry = { level: level, message: message, timestamp: Date.now() };
      for (let a = 0; a < args.length; a++) {
        if (args[a] instanceof Error && (args[a] as Error).stack) {
          entry.stack = (args[a] as Error).stack;
          break;
        }
      }
      if (pending.length >= MAX_PENDING) {
        pending.shift();
        dropped++;
      }
      pending.push(entry);
      schedule();
    };
  }
}
