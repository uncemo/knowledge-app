/**
 * The map canvas, native entry (MAP.md 5). The drawing lives in ./gl (three.js through expo-gl);
 * on web, MapCanvas.web.tsx loads the same component lazily, only in the browser.
 */
export { default as MapCanvas } from './gl/GLMap';
