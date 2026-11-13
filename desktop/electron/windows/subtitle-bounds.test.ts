import { describe, expect, it } from 'vitest';
import { fitSubtitleBounds } from './subtitle-bounds.js';
const area = { x: 0, y: 0, width: 1280, height: 800 };
describe('subtitle content fitting', () => {
  it('fits two short bilingual tracks at normal and large font heights', () => {
    const initial = { x: 200, y: 540, width: 840, height: 200 };
    const normal = fitSubtitleBounds(initial, area, 320);
    expect(normal.height).toBe(320);
    expect(normal.y + normal.height).toBe(740);
    const large = fitSubtitleBounds(normal, area, 480);
    expect(large.height).toBe(480);
    expect(large.y + large.height).toBe(740);
    expect(large.x).toBe(initial.x); expect(large.width).toBe(initial.width);
  });
  it('preserves a dragged position when growth fits in the work area', () => {
    expect(fitSubtitleBounds({ x: 41, y: 55, width: 620, height: 200 }, area, 380)).toEqual({ x: 41, y: 55, width: 620, height: 380 });
  });
  it('caps very long text and stays inside a display with a nonzero origin', () => {
    const secondary = { x: 1280, y: -100, width: 1440, height: 900 };
    const result = fitSubtitleBounds({ x: 1400, y: 650, width: 840, height: 200 }, secondary, 20000);
    expect(result.height).toBe(630); expect(result.y).toBeGreaterThanOrEqual(-84);
    expect(result.y + result.height).toBeLessThanOrEqual(784);
    expect(result.x).toBe(1400);
  });
});
