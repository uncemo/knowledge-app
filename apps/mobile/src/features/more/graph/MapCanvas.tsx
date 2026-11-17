/**
 * The map canvas, native entry (MAP.md 5). The drawing lives in ./canvas/SkiaMap; on web,
 * MapCanvas.web.tsx loads CanvasKit first and then the same component.
 */
export { default as MapCanvas } from './canvas/SkiaMap';
