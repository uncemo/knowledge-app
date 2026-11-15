import type { AskSource } from '@/src/api/types';
import { formatDate, rewriteDatesIn } from './dates';

/**
 * How a name is shown everywhere (DESIGN.md rule 31): a day's name is its formatted date;
 * ISO dates inside names (talks) are rewritten; "(2)" suffixes stay.
 */
export function displayName(thing: { name: string; type?: string | null }): string {
  if (thing.type === 'day') return formatDate(thing.name);
  return rewriteDatesIn(thing.name);
}

/** "ModelError: Images of type image/heic cannot be read" -> "Images of type image/heic cannot be read". */
export function cleanError(error: string | null | undefined): string {
  if (!error) return '';
  const i = error.indexOf(': ');
  let text = (i >= 0 ? error.slice(i + 2) : error).trim();
  if (text.length > 200) text = text.slice(0, 199).trimEnd() + '…';
  return text;
}

const ONLY_URL = /^https?:\/\/\S+$/i;

/** A message that is only a link goes to POST /capture {url} (DESIGN.md rule 20). */
export function isOnlyUrl(text: string): boolean {
  return ONLY_URL.test(text.trim());
}

/** "https://www.nytimes.com/2026/..." -> "nytimes.com". */
export function hostOf(url: string | null | undefined): string {
  if (!url) return '';
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(url.trim());
  const host = m ? m[1] : url;
  return host.replace(/^www\./i, '').toLowerCase();
}

export function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** "Tag with /" -> parent and leaf: "ideas/start-up" -> { parent: "ideas/", leaf: "start-up" }. */
export function splitTag(name: string): { parent: string; leaf: string } {
  const i = name.lastIndexOf('/');
  return i < 0 ? { parent: '', leaf: name } : { parent: name.slice(0, i + 1), leaf: name.slice(i + 1) };
}

/** 2143 -> "2,143". */
export function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "1 note" / "3 notes". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

// ---------------------------------------------------------------- citations

export type CitedSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cite'; number: number; entryId: string };

export type Citations = {
  /** The main text with markers resolved. */
  main: CitedSegment[];
  /** The "From the web:" block (without that heading), or null. */
  web: CitedSegment[] | null;
  /** Sources in display order, numbered 1, 2, ... by first appearance (uncited ones last). */
  numbered: { number: number; ref: string; entryId: string }[];
};

const MARKER = /\s?\[([A-Z]{1,3}\d+)\]/g;
const WEB_HEADING = /(^|\n)\s*From the web:\s*/;

/**
 * Turns an answer with [E3] markers into segments: [E..] markers that match a source become
 * numbered citations (1, 2, ... in order of first appearance); every other bracket handle
 * ([O2], [A1], unknown refs) is removed. The paragraph that starts "From the web:" and
 * everything after it is split off.
 */
export function parseCitations(text: string, sources: AskSource[]): Citations {
  const byRef = new Map(sources.map((s) => [s.ref, s.entry.id]));
  const order = new Map<string, number>();
  const numberOf = (ref: string) => {
    if (!order.has(ref)) order.set(ref, order.size + 1);
    return order.get(ref)!;
  };

  const split = WEB_HEADING.exec(text);
  const mainText = split ? text.slice(0, split.index) : text;
  const webText = split ? text.slice(split.index + split[0].length) : null;

  const toSegments = (part: string): CitedSegment[] => {
    const out: CitedSegment[] = [];
    let last = 0;
    for (const m of part.matchAll(MARKER)) {
      const before = part.slice(last, m.index);
      if (before) out.push({ kind: 'text', text: before });
      const entryId = byRef.get(m[1]);
      if (entryId && m[1].startsWith('E')) {
        out.push({ kind: 'cite', number: numberOf(m[1]), entryId });
      }
      last = (m.index ?? 0) + m[0].length;
    }
    const rest = part.slice(last);
    if (rest) out.push({ kind: 'text', text: rest });
    return out;
  };

  const main = toSegments(mainText.trimEnd());
  const web = webText !== null ? toSegments(webText.trim()) : null;
  for (const s of sources) numberOf(s.ref);
  const numbered = [...order.entries()]
    .filter(([ref]) => byRef.has(ref))
    .map(([ref, number]) => ({ number, ref, entryId: byRef.get(ref)! }))
    .sort((a, b) => a.number - b.number);
  return { main, web, numbered };
}
