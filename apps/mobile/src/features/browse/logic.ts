import type { FactOut, LinkOut, OpinionHolder, ThingProfile, ThingRef, ThingSummary } from '@/src/api/types';
import { ATTACHED_SECTION_TYPES, CORE_ATTACHED_TYPES, isDay, kindOf, withoutDays } from '@/src/lib/kinds';

/** The other end of a line, seen from the page `id`. */
export function otherEnd(line: LinkOut, id: string): ThingRef {
  return line.source.id === id ? line.target : line.source;
}

/** Lines that live in their own section (Talks, Events, ...) or are a day: left out of "Lines" (rule 15). */
function inOwnSection(type: string): boolean {
  return isDay(type) || (ATTACHED_SECTION_TYPES as readonly string[]).includes(type);
}

export type LineGroup = {
  key: string;
  /** Half a sentence: "Mehmet works at" / "dating Mehmet". */
  heading: string;
  outgoing: boolean;
  lines: LinkOut[];
};

/**
 * The Lines section: current lines minus those to event/talk/photo/pdf/opinion/day, grouped by
 * direction + relation, in the order the server sent them (newest first).
 */
export function groupLines(lines: LinkOut[], id: string, pageName: string): LineGroup[] {
  const groups = new Map<string, LineGroup>();
  for (const line of lines) {
    const other = otherEnd(line, id);
    if (inOwnSection(other.type)) continue;
    const outgoing = line.source.id === id;
    const key = `${outgoing ? 'out' : 'in'}:${line.relation}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        outgoing,
        heading: outgoing ? `${pageName} ${line.relation}` : `${line.relation} ${pageName}`,
        lines: [],
      };
      groups.set(key, g);
    }
    g.lines.push(line);
  }
  return [...groups.values()];
}

/** The day an attached object is on (its line "on" a day), or null. */
export function dayOf(profile: Pick<ThingProfile, 'id' | 'lines'>): string | null {
  for (const line of profile.lines) {
    const other = otherEnd(line, profile.id);
    if (isDay(other.type)) return other.name;
  }
  return null;
}

/** Whose opinion: only the owner's or the assistant's (rule 11). null = not known yet. */
export type Holder = 'Yours' | "Assistant's";

/** The label for the server's `holder` field. */
export function holderLabel(holder: OpinionHolder | null | undefined): Holder | null {
  return holder === 'self' ? 'Yours' : holder === 'agent' ? "Assistant's" : null;
}

/** The holder of an opinion from its own lines: the "thinks" line pointing at it. */
export function holderFromLines(opinionId: string, lines: LinkOut[]): Holder | null {
  const thinks = lines.find((l) => l.relation === 'thinks' && l.target.id === opinionId);
  if (!thinks) return null;
  return thinks.source.type === 'agent' ? "Assistant's" : 'Yours';
}

/** History, newest end first: past notes and past lines together. */
export type HistoryItem = { kind: 'fact'; fact: FactOut; at: string } | { kind: 'line'; line: LinkOut; at: string };

export function historyOf(profile: Pick<ThingProfile, 'past_facts' | 'past_lines'>): HistoryItem[] {
  const items: HistoryItem[] = [
    ...profile.past_facts.map((fact) => ({ kind: 'fact' as const, fact, at: fact.ended_at ?? '' })),
    ...profile.past_lines.map((line) => ({ kind: 'line' as const, line, at: line.ended_at ?? '' })),
  ];
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** "took part in" -> "Took part in". */
export function sentenceCase(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** A line's own tags, minus the one that only repeats its relation ("took-part-in"). */
export function lineTags(line: LinkOut): string[] {
  const slug = line.relation.trim().toLowerCase().replace(/\s+/g, '-');
  return line.tags.filter((t) => t !== slug);
}

// ---------------------------------------------------------------- Browse filters

export type BrowseFilter =
  | 'main'
  | 'person'
  | 'company'
  | 'idea'
  | 'event'
  | 'talk'
  | 'photo'
  | 'pdf'
  | 'place'
  | 'opinion'
  | 'other';

export const BROWSE_FILTERS: { value: BrowseFilter; label: string }[] = [
  { value: 'main', label: 'All main' },
  { value: 'person', label: 'People' },
  { value: 'company', label: 'Companies' },
  { value: 'idea', label: 'Ideas' },
  { value: 'event', label: 'Events' },
  { value: 'talk', label: 'Talks' },
  { value: 'photo', label: 'Photos' },
  { value: 'pdf', label: 'PDFs' },
  { value: 'place', label: 'Places' },
  { value: 'opinion', label: 'Opinions' },
  { value: 'other', label: 'Other' },
];

/** GET /things params for a filter (DESIGN.md 4.4 mapping). */
export function filterParams(filter: BrowseFilter, q: string): { type?: string; main?: boolean; q?: string } {
  const query = q.trim() ? q.trim() : undefined;
  if (filter === 'main') return { main: true, q: query };
  if (filter === 'other') return { main: false, q: query };
  return { type: filter, q: query };
}

/** Days are never listed; "Other" also drops the core attached types (client filter). */
export function filterClient(filter: BrowseFilter, list: ThingSummary[]): ThingSummary[] {
  const noDays = withoutDays(list);
  if (filter !== 'other') return noDays;
  return noDays.filter((t) => !(CORE_ATTACHED_TYPES as readonly string[]).includes(t.type));
}

/** "No people yet." / "No PDFs yet." / "No other pages yet." */
export function emptyFilterText(filter: BrowseFilter): string {
  if (filter === 'other') return 'No other pages yet.';
  if (filter === 'main') return 'Nothing here yet';
  const plural = kindOf(filter).plural;
  return `No ${filter === 'pdf' ? plural : plural.toLowerCase()} yet.`;
}
