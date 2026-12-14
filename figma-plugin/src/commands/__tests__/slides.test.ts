import { describe, it, expect, vi } from 'vitest';
import {
  handleGetSlides,
  handleReorderSlides,
  handleMoveSlide,
  handleDuplicateSlide,
  handleSetSlideSkipped,
  handleSetSlideTransition,
  handleFocusSlide,
  handleSetSlidesView,
  buildGrid,
} from '../slides';
import { makeCommand, expectSuccess, expectError } from './helpers';
import { createMockNode, registerNode } from './figma-mock';

function slide(id: string, text = '') {
  const node = createMockNode({ id, name: id, type: 'SLIDE', width: 1920, height: 1080 });
  node.children = [];
  node.isSkippedSlide = false;
  let transition: any = { style: 'NONE', duration: 0, curve: 'EASE_OUT', timing: { type: 'ON_CLICK' } };
  node.getSlideTransition = vi.fn(() => transition);
  node.setSlideTransition = vi.fn((t: any) => {
    transition = t;
  });
  node.findAll = vi.fn(() => (text ? [{ type: 'TEXT', characters: text }] : []));
  node.clone = vi.fn(() => {
    const copy = slide(id + '-copy');
    registerNode(copy);
    grid[grid.length - 1].push(copy); // Figma appends clones; handler must reposition
    return copy;
  });
  registerNode(node);
  return node;
}

let grid: any[][];

function setupDeck() {
  const f = (globalThis as any).figma;
  f.editorType = 'slides';
  f.viewport = { slidesView: 'grid' };
  const s1 = slide('s1', 'Title slide');
  const s2 = slide('s2');
  const s3 = slide('s3');
  const s4 = slide('s4');
  grid = [[s1, s2], [s3, s4]];
  f.getCanvasGrid = vi.fn(() => grid.map(r => r.slice()));
  f.setCanvasGrid = vi.fn((g: any[][]) => {
    grid = g.map(r => r.slice());
  });
  return { f, s1, s2, s3, s4 };
}

const ids = () => grid.map(r => r.map((n: any) => n.id));

describe('slides editor guard', () => {
  it('rejects slides commands outside Figma Slides', async () => {
    (globalThis as any).figma.editorType = 'figma';
    expectError(await handleGetSlides(makeCommand('getSlides')), 'Figma Slides');
  });
});

describe('handleGetSlides', () => {
  it('lists the deck in presentation order with text and transitions', async () => {
    const { f, s2 } = setupDeck();
    f.currentPage.focusedSlide = s2;
    const result = await handleGetSlides(makeCommand('getSlides'));
    expectSuccess(result);
    const data = result.data as any;
    expect(data.count).toBe(4);
    expect(data.slides.map((s: any) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
    expect(data.slides[0].text).toBe('Title slide');
    expect(data.slides[1].focused).toBe(true);
    expect(data.slides[2]).toMatchObject({ index: 2, row: 1, col: 0 });
    expect(data.slides[0].transition.style).toBe('NONE');
  });
});

describe('buildGrid / reorderSlides', () => {
  it('rejects a reorder that drops a slide', () => {
    setupDeck();
    expect(buildGrid(grid, { order: ['s1', 's2', 's3'] })).toContain('Missing: s4');
  });

  it('rejects duplicates and unknown ids', () => {
    setupDeck();
    expect(buildGrid(grid, { order: ['s1', 's1', 's3', 's4'] })).toContain('twice');
    expect(buildGrid(grid, { order: ['s1', 's2', 's3', 'x'] })).toContain('Unknown');
  });

  it('wraps a flat order into rows of rowSize', async () => {
    setupDeck();
    const result = await handleReorderSlides(makeCommand('reorderSlides', { order: ['s4', 's3', 's2', 's1'], rowSize: 3 }));
    expectSuccess(result);
    expect(ids()).toEqual([['s4', 's3', 's2'], ['s1']]);
  });

  it('accepts explicit rows', async () => {
    setupDeck();
    await handleReorderSlides(makeCommand('reorderSlides', { rows: [['s2'], ['s1', 's3', 's4']] }));
    expect(ids()).toEqual([['s2'], ['s1', 's3', 's4']]);
  });
});

describe('handleMoveSlide', () => {
  it('moves a slide to a flat index and drops emptied rows', async () => {
    setupDeck();
    const result = await handleMoveSlide(makeCommand('moveSlide', { toIndex: 0 }, 's4'));
    expectSuccess(result);
    expect(ids()).toEqual([['s4', 's1', 's2'], ['s3']]);
    expect((result.data as any).index).toBe(0);
  });

  it('requires toIndex', async () => {
    setupDeck();
    expectError(await handleMoveSlide(makeCommand('moveSlide', {}, 's1')), 'toIndex');
  });
});

describe('handleDuplicateSlide', () => {
  it('places the copy right after the original', async () => {
    setupDeck();
    const result = await handleDuplicateSlide(makeCommand('duplicateSlide', { name: 'Variant' }, 's1'));
    expectSuccess(result);
    expect(ids()).toEqual([['s1', 's1-copy', 's2'], ['s3', 's4']]);
    expect((result.data as any).copies[0]).toMatchObject({ name: 'Variant', index: 1 });
  });

  it('rejects non-slide targets', async () => {
    setupDeck();
    registerNode(createMockNode({ id: 'r1', type: 'RECTANGLE' }));
    expectError(await handleDuplicateSlide(makeCommand('duplicateSlide', {}, 'r1')), 'not a slide');
  });
});

describe('skip, transition, focus, view', () => {
  it('skips several slides', async () => {
    const { s2, s3 } = setupDeck();
    const result = await handleSetSlideSkipped(makeCommand('setSlideSkipped', { skipped: true, slideIds: ['s2', 's3'] }));
    expectSuccess(result);
    expect(s2.isSkippedSlide).toBe(true);
    expect(s3.isSkippedSlide).toBe(true);
  });

  it('applies a transition to every slide with all:true', async () => {
    const { s1, s4 } = setupDeck();
    const result = await handleSetSlideTransition(makeCommand('setSlideTransition', { all: true, style: 'SMART_ANIMATE', duration: 0.5 }));
    expectSuccess(result);
    expect((result.data as any).count).toBe(4);
    expect(s1.setSlideTransition).toHaveBeenCalled();
    expect(s4.getSlideTransition().style).toBe('SMART_ANIMATE');
  });

  it('validates transition style', async () => {
    setupDeck();
    expectError(await handleSetSlideTransition(makeCommand('setSlideTransition', { style: 'SPIN' }, 's1')), 'Unknown transition style');
  });

  it('focuses a slide in single-slide view', async () => {
    const { f, s3 } = setupDeck();
    const result = await handleFocusSlide(makeCommand('focusSlide', {}, 's3'));
    expectSuccess(result);
    expect(f.currentPage.focusedSlide).toBe(s3);
    expect(f.viewport.slidesView).toBe('single-slide');
  });

  it('switches the slides view', async () => {
    const { f } = setupDeck();
    expectSuccess(await handleSetSlidesView(makeCommand('setSlidesView', { view: 'single-slide' })));
    expect(f.viewport.slidesView).toBe('single-slide');
    expectError(await handleSetSlidesView(makeCommand('setSlidesView', { view: 'list' })), 'grid');
  });
});
