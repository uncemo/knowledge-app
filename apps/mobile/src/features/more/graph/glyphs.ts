/**
 * Small kind glyphs drawn inside map bubbles, as SVG path data on a 24 x 24 grid centred on 12,12.
 * They follow the app's Ionicons (person, business, bulb...) closely enough to read as the same
 * kinds, but are plain paths so hundreds of them can be baked into ONE memoised <Path>.
 *
 * Grammar is kept tiny on purpose: absolute M L H V C A Z only, so `placeGlyph` can move and scale
 * them with a string pass instead of an SVG transform per bubble. Fill with the even-odd rule:
 * inner sub-paths are holes.
 */

const circle = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}Z`;
const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}H${x + w}V${y + h}H${x}Z`;

const GLYPHS: Record<string, string> = {
  person: `${circle(12, 7.6, 4.1)}M4.6 20.6C4.6 16.3 7.9 13.4 12 13.4C16.1 13.4 19.4 16.3 19.4 20.6Z`,
  company: [
    'M4.8 20.6V5C4.8 4.2 5.4 3.6 6.2 3.6H13.6C14.4 3.6 15 4.2 15 5V8.8H17.8C18.6 8.8 19.2 9.4 19.2 10.2V20.6Z',
    rect(7.2, 6.2, 2.2, 2.2),
    rect(10.4, 6.2, 2.2, 2.2),
    rect(7.2, 10.4, 2.2, 2.2),
    rect(10.4, 10.4, 2.2, 2.2),
    rect(7.2, 14.6, 2.2, 2.2),
    rect(10.4, 14.6, 2.2, 2.2),
    rect(15.9, 11.6, 1.8, 1.8),
    rect(15.9, 15.2, 1.8, 1.8),
  ].join(''),
  idea: [
    'M12 2.6C8.3 2.6 5.4 5.4 5.4 8.9C5.4 11.2 6.6 13 8.4 14.2V16.2H15.6V14.2C17.4 13 18.6 11.2 18.6 8.9C18.6 5.4 15.7 2.6 12 2.6Z',
    rect(8.6, 17.4, 6.8, 1.7),
    rect(9.8, 19.8, 4.4, 1.6),
  ].join(''),
  event: [
    'M3.8 7C3.8 6.1 4.5 5.2 5.4 5.2H18.6C19.5 5.2 20.2 6.1 20.2 7V19.4C20.2 20.3 19.5 21 18.6 21H5.4C4.5 21 3.8 20.3 3.8 19.4Z',
    rect(5.8, 9.6, 12.4, 9.4),
    rect(7.4, 2.6, 2.2, 2.6),
    rect(14.4, 2.6, 2.2, 2.6),
    rect(7.8, 11.6, 3.4, 3.4),
  ].join(''),
  talk: [
    'M3.6 5.4C3.6 4.4 4.4 3.6 5.4 3.6H18.6C19.6 3.6 20.4 4.4 20.4 5.4V15.2C20.4 16.2 19.6 17 18.6 17H10.4L6.2 20.6V17H5.4C4.4 17 3.6 16.2 3.6 15.2Z',
    circle(8.2, 10.3, 1.35),
    circle(12, 10.3, 1.35),
    circle(15.8, 10.3, 1.35),
  ].join(''),
  photo: [
    'M3.2 6.2C3.2 5.2 4 4.4 5 4.4H19C20 4.4 20.8 5.2 20.8 6.2V17.8C20.8 18.8 20 19.6 19 19.6H5C4 19.6 3.2 18.8 3.2 17.8Z',
    'M5.6 17.4L9.9 11.6L13 15.2L15.1 13.1L18.4 17.4Z',
    circle(15.6, 8.6, 1.7),
  ].join(''),
  pdf: [
    'M6.6 2.4H14.2L19.2 7.4V20C19.2 20.9 18.5 21.6 17.6 21.6H6.6C5.7 21.6 5 20.9 5 20V4C5 3.1 5.7 2.4 6.6 2.4Z',
    'M13.6 3.6V8H18Z',
    rect(7.8, 11, 8.4, 1.6),
    rect(7.8, 14.4, 8.4, 1.6),
    rect(7.8, 17.8, 5.2, 1.6),
  ].join(''),
  place: [
    'M12 2.2C8 2.2 4.9 5.3 4.9 9.2C4.9 14.2 12 21.8 12 21.8C12 21.8 19.1 14.2 19.1 9.2C19.1 5.3 16 2.2 12 2.2Z',
    circle(12, 9.2, 2.7),
  ].join(''),
  opinion: [
    rect(11.1, 3, 1.8, 3),
    rect(4.4, 6, 15.2, 1.8),
    rect(11.1, 7.8, 1.8, 11),
    rect(7.6, 18.8, 8.8, 2.2),
    'M3 12.6H9.4A3.2 3.2 0 0 1 3 12.6Z',
    'M14.6 12.6H21A3.2 3.2 0 0 1 14.6 12.6Z',
    'M5.6 7.8H6.8L9.4 12.6H8.2L6.2 8.9L4.2 12.6H3Z',
    'M17.2 7.8H18.4L21 12.6H19.8L17.8 8.9L15.8 12.6H14.6Z',
  ].join(''),
  agent: [
    'M6.4 5.2H17.6C18.3 5.2 18.8 5.7 18.8 6.4V17.6C18.8 18.3 18.3 18.8 17.6 18.8H6.4C5.7 18.8 5.2 18.3 5.2 17.6V6.4C5.2 5.7 5.7 5.2 6.4 5.2Z',
    rect(9, 9, 6, 6),
    rect(8.4, 2.4, 1.6, 2.8),
    rect(14, 2.4, 1.6, 2.8),
    rect(8.4, 18.8, 1.6, 2.8),
    rect(14, 18.8, 1.6, 2.8),
    rect(2.4, 8.4, 2.8, 1.6),
    rect(2.4, 14, 2.8, 1.6),
    rect(18.8, 8.4, 2.8, 1.6),
    rect(18.8, 14, 2.8, 1.6),
  ].join(''),
  other: circle(12, 12, 4.4),
};

/** The glyph for a node: the assistant's page always shows the chip, whatever its type says. */
export function glyphFor(type: string, isAgent: boolean): string {
  if (isAgent) return GLYPHS.agent;
  return GLYPHS[type] ?? GLYPHS.other;
}

const TOKEN = /[MLHVCAZ]|-?\d*\.?\d+(?:e-?\d+)?/gi;

/**
 * Move a glyph so its centre (12,12) lands on cx,cy, scaled so the 24-unit grid spans `size`.
 * Only absolute commands are supported (see the file comment).
 */
export function placeGlyph(glyph: string, cx: number, cy: number, size: number): string {
  const s = size / 24;
  const X = (v: number) => (cx + (v - 12) * s).toFixed(2);
  const Y = (v: number) => (cy + (v - 12) * s).toFixed(2);
  const tokens = glyph.match(TOKEN) ?? [];
  let out = '';
  let cmd = '';
  let i = 0;
  while (i < tokens.length) {
    const tk = tokens[i];
    if (/[A-Za-z]/.test(tk)) {
      cmd = tk.toUpperCase();
      out += cmd;
      i++;
      if (cmd === 'Z') continue;
    }
    const n = (k: number) => Number(tokens[i + k]);
    switch (cmd) {
      case 'M':
      case 'L':
        out += `${X(n(0))} ${Y(n(1))} `;
        i += 2;
        break;
      case 'H':
        out += `${X(n(0))} `;
        i += 1;
        break;
      case 'V':
        out += `${Y(n(0))} `;
        i += 1;
        break;
      case 'C':
        out += `${X(n(0))} ${Y(n(1))} ${X(n(2))} ${Y(n(3))} ${X(n(4))} ${Y(n(5))} `;
        i += 6;
        break;
      case 'A':
        out += `${(n(0) * s).toFixed(2)} ${(n(1) * s).toFixed(2)} ${n(2)} ${n(3)} ${n(4)} ${X(n(5))} ${Y(n(6))} `;
        i += 7;
        break;
      default:
        // Unknown or stray token: skip it rather than draw garbage.
        i++;
    }
  }
  return out;
}

/** A full circle as path data (one sub-path), for batching many dots into one <Path>. */
export function circlePath(cx: number, cy: number, r: number): string {
  return `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(2 * r).toFixed(2)} 0a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(-2 * r).toFixed(2)} 0Z`;
}
