import { Router, type Request, type Response, type Router as RouterType } from 'express';
import { consoleBuffer, filterFromInput } from '../services/consoleBuffer.js';

const router: RouterType = Router();

// POST /console - Relay console entries (called by console-relay inside a plugin sandbox)
// Body: { source: string, entries: [{level, message, timestamp, stack?}], dropped?: number }
router.post('/', (req: Request, res: Response) => {
  const { source, entries, dropped } = req.body as {
    source?: string;
    entries?: unknown[];
    dropped?: number;
  };
  if (!Array.isArray(entries)) {
    res.status(400).json({ error: 'Missing required field: entries (array)' });
    return;
  }
  const added = consoleBuffer.add(source || 'unknown', entries as any[], Number(dropped) || 0);
  res.json({ success: true, added });
});

// GET /console - Read buffered console output
// Query: source, levels=warn,error, sinceSeq, sinceTimestamp, contains, limit (default 200)
router.get('/', (req: Request, res: Response) => {
  const filter = filterFromInput(req.query as Record<string, unknown>);
  const logs = consoleBuffer.query(filter);
  res.json({ count: logs.length, ...consoleBuffer.stats(), logs });
});

// GET /console/watch?duration=10000 - Collect output arriving during the window.
// With untilFirst=true, return as soon as the first matching entry arrives.
router.get('/watch', async (req: Request, res: Response) => {
  const q = req.query as Record<string, unknown>;
  const filter = filterFromInput(q);
  const duration = Number(q.duration) || 10_000;
  const logs = q.untilFirst === 'true'
    ? await consoleBuffer.waitForNext(duration, filter)
    : await consoleBuffer.watch(duration, filter);
  res.json({ count: logs.length, durationMs: duration, logs });
});

// GET /console/sources - Which plugins have relayed output
router.get('/sources', (_req: Request, res: Response) => {
  res.json({ sources: consoleBuffer.sources(), ...consoleBuffer.stats() });
});

// DELETE /console?source=x - Clear all (or one source's) entries
router.delete('/', (req: Request, res: Response) => {
  const removed = consoleBuffer.clear(req.query.source ? String(req.query.source) : undefined);
  res.json({ success: true, removed });
});

export default router;
