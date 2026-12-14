import type { FigmaCommand, CommandResult } from './types';
import { successResult, errorResult } from './types';

// Figma Slides deck management. createSlide / createSlideRow / getSlideGrid live in
// media-operations.ts; these cover the rest of a deck workflow: read the deck in presentation
// order, reorder, duplicate, skip, transitions, and navigation.
//
// Slide content (text, shapes, images, auto layout) uses the normal create/modify commands with
// the slide's ID as parent: a SlideNode is a frame.

type Grid = SceneNode[][];

function requireSlides(command: FigmaCommand): CommandResult | null {
  if (figma.editorType !== 'slides') {
    return errorResult(
      command.id,
      'Slides commands need a Figma Slides file open (current editor: ' + figma.editorType + ')'
    );
  }
  return null;
}

// getCanvasGrid replaced getSlideGrid; support both so older Figma builds keep working.
function readGrid(): Grid {
  var api = figma as any;
  if (typeof api.getCanvasGrid === 'function') return api.getCanvasGrid();
  return api.getSlideGrid();
}

function writeGrid(grid: Grid): void {
  var api = figma as any;
  if (typeof api.setCanvasGrid === 'function') api.setCanvasGrid(grid);
  else api.setSlideGrid(grid);
}

function flatten(grid: Grid): SceneNode[] {
  var out: SceneNode[] = [];
  for (var r = 0; r < grid.length; r++) for (var c = 0; c < grid[r].length; c++) out.push(grid[r][c]);
  return out;
}

function textPreview(node: SceneNode, limit: number): string {
  var parts: string[] = [];
  var finder = (node as any).findAll;
  if (typeof finder !== 'function') return '';
  var texts = (node as any).findAll(function (n: SceneNode) {
    return n.type === 'TEXT';
  }) as TextNode[];
  for (var i = 0; i < texts.length && parts.join(' ').length < limit; i++) {
    var chars = texts[i].characters;
    if (chars) parts.push(chars.replace(/\s+/g, ' ').trim());
  }
  var joined = parts.join(' | ');
  return joined.length > limit ? joined.slice(0, limit) + '…' : joined;
}

function describeSlide(slide: SceneNode, row: number, col: number, index: number, withText: boolean): object {
  var s = slide as any;
  var transition: unknown = undefined;
  try {
    if (typeof s.getSlideTransition === 'function') transition = s.getSlideTransition();
  } catch (_e) {
    transition = undefined;
  }
  var page = figma.currentPage as any;
  var out: any = {
    index: index,
    row: row,
    col: col,
    id: slide.id,
    name: slide.name,
    width: s.width,
    height: s.height,
    skipped: s.isSkippedSlide === true,
    focused: !!(page.focusedSlide && page.focusedSlide.id === slide.id),
    childCount: s.children ? s.children.length : 0,
  };
  if (transition) out.transition = transition;
  if (withText) out.text = textPreview(slide, 280);
  return out;
}

// getSlides: the deck in presentation order (row by row, left to right)
export async function handleGetSlides(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { includeText?: boolean };
  try {
    var grid = readGrid();
    var slides: object[] = [];
    var index = 0;
    for (var r = 0; r < grid.length; r++) {
      for (var c = 0; c < grid[r].length; c++) {
        slides.push(describeSlide(grid[r][c], r, c, index++, payload.includeText !== false));
      }
    }
    return successResult(command.id, {
      data: {
        count: slides.length,
        rows: grid.length,
        view: (figma.viewport as any).slidesView,
        slides: slides,
      },
    });
  } catch (err) {
    return errorResult(command.id, 'Failed to read slides: ' + (err instanceof Error ? err.message : String(err)));
  }
}

// Build a new grid from either `order` (flat list -> one row, or rowSize to wrap) or `rows`
// (explicit 2D list). Every slide in the deck must appear exactly once; setCanvasGrid requires it.
export function buildGrid(
  current: Grid,
  payload: { order?: string[]; rows?: string[][]; rowSize?: number }
): Grid | string {
  var all = flatten(current);
  var byId: { [id: string]: SceneNode } = {};
  for (var i = 0; i < all.length; i++) byId[all[i].id] = all[i];

  var rowsOfIds: string[][];
  if (payload.rows && payload.rows.length > 0) {
    rowsOfIds = payload.rows;
  } else if (payload.order && payload.order.length > 0) {
    var size = payload.rowSize && payload.rowSize > 0 ? payload.rowSize : payload.order.length;
    rowsOfIds = [];
    for (var k = 0; k < payload.order.length; k += size) rowsOfIds.push(payload.order.slice(k, k + size));
  } else {
    return 'Provide order (array of slide IDs) or rows (array of arrays of slide IDs)';
  }

  var seen: { [id: string]: boolean } = {};
  var grid: Grid = [];
  for (var r = 0; r < rowsOfIds.length; r++) {
    var row: SceneNode[] = [];
    for (var c = 0; c < rowsOfIds[r].length; c++) {
      var id = rowsOfIds[r][c];
      if (!byId[id]) return 'Unknown slide ID: ' + id;
      if (seen[id]) return 'Slide listed twice: ' + id;
      seen[id] = true;
      row.push(byId[id]);
    }
    if (row.length > 0) grid.push(row);
  }
  var missing = all.filter(function (n) {
    return !seen[n.id];
  });
  if (missing.length > 0) {
    return 'Every slide must be included. Missing: ' + missing.map(function (n) {
      return n.id;
    }).join(', ');
  }
  return grid;
}

// reorderSlides: { order: [ids] , rowSize? } or { rows: [[ids],[ids]] }
export async function handleReorderSlides(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { order?: string[]; rows?: string[][]; rowSize?: number };
  try {
    var grid = buildGrid(readGrid(), payload);
    if (typeof grid === 'string') return errorResult(command.id, grid);
    writeGrid(grid);
    return successResult(command.id, {
      data: {
        rows: grid.length,
        order: flatten(grid).map(function (n) {
          return n.id;
        }),
      },
    });
  } catch (err) {
    return errorResult(command.id, 'Failed to reorder slides: ' + (err instanceof Error ? err.message : String(err)));
  }
}

// moveSlide: target = slide ID, payload { toIndex } (position in presentation order, 0-based).
// Keeps the row structure: the slide lands at that flat position and rows keep their lengths
// except the ones it leaves and enters.
export async function handleMoveSlide(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { toIndex?: number };
  if (!command.target) return errorResult(command.id, 'target (slide ID) is required');
  if (payload.toIndex === undefined || payload.toIndex < 0) return errorResult(command.id, 'toIndex (0-based) is required');
  try {
    var grid = readGrid();
    var pos = locate(grid, command.target);
    if (!pos) return errorResult(command.id, 'Slide not found in deck: ' + command.target);
    var slide = grid[pos.row].splice(pos.col, 1)[0];
    var cleaned = grid.filter(function (row) {
      return row.length > 0;
    });
    insertAtFlatIndex(cleaned, slide, payload.toIndex);
    writeGrid(cleaned);
    return successResult(command.id, { data: { id: slide.id, index: indexOf(cleaned, slide.id) } });
  } catch (err) {
    return errorResult(command.id, 'Failed to move slide: ' + (err instanceof Error ? err.message : String(err)));
  }
}

function locate(grid: Grid, id: string): { row: number; col: number } | null {
  for (var r = 0; r < grid.length; r++) for (var c = 0; c < grid[r].length; c++) if (grid[r][c].id === id) return { row: r, col: c };
  return null;
}

function indexOf(grid: Grid, id: string): number {
  var flat = flatten(grid);
  for (var i = 0; i < flat.length; i++) if (flat[i].id === id) return i;
  return -1;
}

export function insertAtFlatIndex(grid: Grid, node: SceneNode, index: number): void {
  if (grid.length === 0) {
    grid.push([node]);
    return;
  }
  var remaining = index;
  for (var r = 0; r < grid.length; r++) {
    if (remaining <= grid[r].length) {
      grid[r].splice(remaining, 0, node);
      return;
    }
    remaining -= grid[r].length;
  }
  grid[grid.length - 1].push(node);
}

// duplicateSlide: target = slide ID, payload { count?, name? }. Copies land right after the original.
export async function handleDuplicateSlide(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { count?: number; name?: string };
  if (!command.target) return errorResult(command.id, 'target (slide ID) is required');
  var count = payload.count && payload.count > 0 ? Math.min(payload.count, 50) : 1;
  try {
    var node = await figma.getNodeByIdAsync(command.target);
    if (!node || node.type !== 'SLIDE') return errorResult(command.id, 'Target is not a slide: ' + command.target);
    var original = node as SlideNode;
    var copies: SlideNode[] = [];
    for (var i = 0; i < count; i++) {
      var copy = original.clone();
      if (payload.name) copy.name = count > 1 ? payload.name + ' ' + (i + 1) : payload.name;
      copies.push(copy);
    }
    // clone() parents under the page; rebuild the grid so each copy sits after the original.
    var grid = readGrid();
    var copyIds: { [id: string]: boolean } = {};
    for (var c = 0; c < copies.length; c++) copyIds[copies[c].id] = true;
    var base = grid
      .map(function (row) {
        return row.filter(function (n) {
          return !copyIds[n.id];
        });
      })
      .filter(function (row) {
        return row.length > 0;
      });
    var at = indexOf(base, original.id);
    for (var j = 0; j < copies.length; j++) insertAtFlatIndex(base, copies[j], at + 1 + j);
    writeGrid(base);
    return successResult(command.id, {
      nodeIds: copies.map(function (s) {
        return s.id;
      }),
      data: {
        originalId: original.id,
        copies: copies.map(function (s) {
          return { id: s.id, name: s.name, index: indexOf(base, s.id) };
        }),
      },
    });
  } catch (err) {
    return errorResult(command.id, 'Failed to duplicate slide: ' + (err instanceof Error ? err.message : String(err)));
  }
}

async function getSlides(command: FigmaCommand, ids?: string[]): Promise<SlideNode[] | string> {
  var list: string[] = [];
  if (command.target) list.push(command.target);
  if (ids) list = list.concat(ids);
  if (list.length === 0) return 'target or slideIds is required';
  var out: SlideNode[] = [];
  for (var i = 0; i < list.length; i++) {
    var node = await figma.getNodeByIdAsync(list[i]);
    if (!node || node.type !== 'SLIDE') return 'Not a slide: ' + list[i];
    out.push(node as SlideNode);
  }
  return out;
}

// setSlideSkipped: target or slideIds, payload { skipped: boolean }
export async function handleSetSlideSkipped(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { skipped?: boolean; slideIds?: string[] };
  if (typeof payload.skipped !== 'boolean') return errorResult(command.id, 'skipped (boolean) is required');
  var slides = await getSlides(command, payload.slideIds);
  if (typeof slides === 'string') return errorResult(command.id, slides);
  for (var i = 0; i < slides.length; i++) slides[i].isSkippedSlide = payload.skipped;
  return successResult(command.id, {
    data: {
      skipped: payload.skipped,
      ids: slides.map(function (s) {
        return s.id;
      }),
    },
  });
}

var TRANSITION_STYLES = [
  'NONE', 'DISSOLVE', 'SLIDE_FROM_LEFT', 'SLIDE_FROM_RIGHT', 'SLIDE_FROM_BOTTOM', 'SLIDE_FROM_TOP',
  'PUSH_FROM_LEFT', 'PUSH_FROM_RIGHT', 'PUSH_FROM_BOTTOM', 'PUSH_FROM_TOP', 'MOVE_FROM_LEFT',
  'MOVE_FROM_RIGHT', 'MOVE_FROM_TOP', 'MOVE_FROM_BOTTOM', 'SLIDE_OUT_TO_LEFT', 'SLIDE_OUT_TO_RIGHT',
  'SLIDE_OUT_TO_TOP', 'SLIDE_OUT_TO_BOTTOM', 'MOVE_OUT_TO_LEFT', 'MOVE_OUT_TO_RIGHT',
  'MOVE_OUT_TO_TOP', 'MOVE_OUT_TO_BOTTOM', 'SMART_ANIMATE',
];
var TRANSITION_CURVES = ['EASE_IN', 'EASE_OUT', 'EASE_IN_AND_OUT', 'LINEAR', 'GENTLE', 'QUICK', 'BOUNCY', 'SLOW'];

// setSlideTransition: target or slideIds (or all:true), payload { style, duration?, curve?, timing? }
// timing: { type: 'ON_CLICK' } or { type: 'AFTER_DELAY', delay: seconds }
export async function handleSetSlideTransition(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as {
    style?: string;
    duration?: number;
    curve?: string;
    timing?: { type: 'ON_CLICK' | 'AFTER_DELAY'; delay?: number };
    slideIds?: string[];
    all?: boolean;
  };
  var style = payload.style || 'DISSOLVE';
  var curve = payload.curve || 'EASE_OUT';
  if (TRANSITION_STYLES.indexOf(style) === -1) {
    return errorResult(command.id, 'Unknown transition style "' + style + '". Valid: ' + TRANSITION_STYLES.join(', '));
  }
  if (TRANSITION_CURVES.indexOf(curve) === -1) {
    return errorResult(command.id, 'Unknown curve "' + curve + '". Valid: ' + TRANSITION_CURVES.join(', '));
  }
  var slides: SlideNode[] | string;
  if (payload.all) {
    slides = flatten(readGrid()).filter(function (n) {
      return n.type === 'SLIDE';
    }) as SlideNode[];
  } else {
    slides = await getSlides(command, payload.slideIds);
  }
  if (typeof slides === 'string') return errorResult(command.id, slides);

  var transition = {
    style: style,
    duration: payload.duration !== undefined ? payload.duration : 0.3,
    curve: curve,
    timing: payload.timing || { type: 'ON_CLICK' },
  } as SlideTransition;
  try {
    for (var i = 0; i < slides.length; i++) slides[i].setSlideTransition(transition);
  } catch (err) {
    return errorResult(command.id, 'Failed to set transition: ' + (err instanceof Error ? err.message : String(err)));
  }
  return successResult(command.id, { data: { transition: transition, count: slides.length } });
}

// focusSlide: target = slide ID. Shows it in single-slide view unless view:'grid' is passed.
export async function handleFocusSlide(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { view?: 'grid' | 'single-slide' };
  if (!command.target) return errorResult(command.id, 'target (slide ID) is required');
  var node = await figma.getNodeByIdAsync(command.target);
  if (!node || node.type !== 'SLIDE') return errorResult(command.id, 'Target is not a slide: ' + command.target);
  try {
    (figma.currentPage as any).focusedSlide = node;
    (figma.viewport as any).slidesView = payload.view || 'single-slide';
    return successResult(command.id, { data: { focused: node.id, view: (figma.viewport as any).slidesView } });
  } catch (err) {
    return errorResult(command.id, 'Failed to focus slide: ' + (err instanceof Error ? err.message : String(err)));
  }
}

// setSlidesView: payload { view: 'grid' | 'single-slide' }
export async function handleSetSlidesView(command: FigmaCommand): Promise<CommandResult> {
  var guard = requireSlides(command);
  if (guard) return guard;
  var payload = (command.payload || {}) as { view?: string };
  if (payload.view !== 'grid' && payload.view !== 'single-slide') {
    return errorResult(command.id, 'view must be "grid" or "single-slide"');
  }
  (figma.viewport as any).slidesView = payload.view;
  return successResult(command.id, { data: { view: payload.view } });
}
