import type { FactOut, ThingProfile, ThingRef } from '@/src/api/types';
import { formatDate } from '@/src/lib/dates';
import { isDay, kindOf } from '@/src/lib/kinds';
import { holderLabel, otherEnd, sentenceCase } from '@/src/features/browse/logic';

/** One thing joined to the tapped bubble, with a short word on how. */
export type FacetItem = { ref: ThingRef; detail: string };

/** One block of the quick-look card. Which blocks a bubble gets depends on what it is. */
export type Facet =
  | { kind: 'text'; key: string; title: string; text: string }
  | { kind: 'things'; key: string; title: string; items: FacetItem[] }
  | { kind: 'notes'; key: string; title: string; facts: FactOut[] }
  | { kind: 'photo'; key: string; entryId: string }
  | { kind: 'file'; key: string; entryId: string };

type Rule =
  | { use: 'summary'; title: string }
  | { use: 'notes'; title: string }
  | { use: 'when' }
  | { use: 'whose' }
  | { use: 'photo' }
  | { use: 'file' }
  | { use: 'things'; title: string; types: string[]; relation?: string };

const PEOPLE = ['person'];
const ORGS = ['company'];
const WHO = ['person', 'company'];

/** What each kind of bubble shows, in order. Anything joined that no rule picks up goes last. */
const LAYOUTS: Record<string, Rule[]> = {
  person: [
    { use: 'summary', title: 'Who they are' },
    { use: 'notes', title: 'What you know' },
    { use: 'things', title: 'Work and companies', types: ORGS },
    { use: 'things', title: 'People', types: PEOPLE },
    { use: 'things', title: 'Ideas', types: ['idea'] },
    { use: 'things', title: 'Talks', types: ['talk'] },
    { use: 'things', title: 'Events', types: ['event'] },
    { use: 'things', title: 'Places', types: ['place'] },
    { use: 'things', title: 'Opinions', types: ['opinion'] },
    { use: 'things', title: 'Photos and files', types: ['photo', 'pdf'] },
  ],
  company: [
    { use: 'summary', title: 'What it is' },
    { use: 'notes', title: 'What you know' },
    { use: 'things', title: 'People', types: PEOPLE },
    { use: 'things', title: 'Ideas', types: ['idea'] },
    { use: 'things', title: 'Other companies', types: ORGS },
    { use: 'things', title: 'Talks', types: ['talk'] },
    { use: 'things', title: 'Events', types: ['event'] },
    { use: 'things', title: 'Places', types: ['place'] },
    { use: 'things', title: 'Opinions', types: ['opinion'] },
    { use: 'things', title: 'Photos and files', types: ['photo', 'pdf'] },
  ],
  idea: [
    { use: 'summary', title: 'The idea' },
    { use: 'notes', title: 'Notes' },
    { use: 'things', title: "Who's involved", types: WHO },
    { use: 'things', title: 'Opinions on it', types: ['opinion'] },
    { use: 'things', title: 'Related ideas', types: ['idea'] },
    { use: 'things', title: 'Talks about it', types: ['talk'] },
    { use: 'things', title: 'Photos and files', types: ['photo', 'pdf'] },
  ],
  event: [
    { use: 'when' },
    { use: 'summary', title: 'What happened' },
    { use: 'things', title: 'Where', types: ['place'] },
    { use: 'things', title: 'Who was there', types: WHO },
    { use: 'notes', title: 'Notes' },
    { use: 'things', title: 'Talks', types: ['talk'] },
    { use: 'things', title: 'Photos', types: ['photo'] },
  ],
  talk: [
    { use: 'when' },
    { use: 'things', title: 'Who took part', types: WHO, relation: 'took part in' },
    { use: 'things', title: 'What it was about', types: [], relation: 'about' },
    { use: 'summary', title: 'Gist' },
    { use: 'notes', title: 'What was said' },
  ],
  opinion: [
    { use: 'whose' },
    { use: 'summary', title: 'In short' },
    { use: 'things', title: 'About', types: [], relation: 'about' },
    { use: 'notes', title: 'Notes' },
  ],
  photo: [
    { use: 'photo' },
    { use: 'summary', title: 'What it shows' },
    { use: 'things', title: 'Who and what is in it', types: [] },
  ],
  pdf: [
    { use: 'file' },
    { use: 'summary', title: "What it's about" },
    { use: 'things', title: 'What it mentions', types: [] },
  ],
  place: [
    { use: 'summary', title: 'About this place' },
    { use: 'things', title: 'What happened here', types: ['event', 'talk'] },
    { use: 'things', title: 'People', types: PEOPLE },
    { use: 'things', title: 'Companies', types: ORGS },
    { use: 'notes', title: 'Notes' },
  ],
  day: [
    { use: 'things', title: 'Talks that day', types: ['talk'] },
    { use: 'things', title: 'Events that day', types: ['event'] },
  ],
};

const DEFAULT_LAYOUT: Rule[] = [
  { use: 'summary', title: 'About' },
  { use: 'notes', title: 'Notes' },
];

const DATED = ['event', 'talk'];

/** The blocks of the quick-look card for one page. Empty blocks are left out. */
export function facetsFor(p: ThingProfile): Facet[] {
  // Every current line, seen from this page. Days are shown as "When", not as a list item.
  const extra = new Map<string, string>();
  for (const a of [...p.events, ...p.talks]) if (a.day) extra.set(a.id, formatDate(a.day));
  for (const a of p.opinions) {
    const h = holderLabel(a.holder);
    if (h) extra.set(a.id, h);
  }
  const joined = p.lines
    .map((line) => ({ line, ref: otherEnd(line, p.id) }))
    .filter(({ ref }) => !isDay(ref.type) || p.type === 'day');
  const seen = new Set<string>();
  const used = new Set<string>();
  const out: Facet[] = [];

  const detailOf = (ref: ThingRef, relation: string) =>
    (DATED.includes(ref.type) || ref.type === 'opinion') && extra.get(ref.id) ? extra.get(ref.id)! : sentenceCase(relation);

  for (const rule of LAYOUTS[p.type] ?? DEFAULT_LAYOUT) {
    switch (rule.use) {
      case 'summary':
        if (p.summary && !used.has('summary')) {
          used.add('summary');
          out.push({ kind: 'text', key: 'summary', title: rule.title, text: p.summary });
        }
        break;
      case 'notes':
        if (p.facts.length && !used.has('notes')) {
          used.add('notes');
          out.push({ kind: 'notes', key: 'notes', title: rule.title, facts: p.facts });
        }
        break;
      case 'when': {
        const day = p.lines.map((l) => otherEnd(l, p.id)).find((r) => isDay(r.type));
        if (day) out.push({ kind: 'text', key: 'when', title: 'When', text: formatDate(day.name) });
        break;
      }
      case 'whose': {
        const h = holderLabel(p.holder);
        if (h) out.push({ kind: 'text', key: 'whose', title: 'Whose', text: h === 'Yours' ? 'Your opinion' : "The assistant's opinion" });
        break;
      }
      case 'photo':
        if (p.file_entry_id) out.push({ kind: 'photo', key: 'photo', entryId: p.file_entry_id });
        break;
      case 'file':
        if (p.file_entry_id) out.push({ kind: 'file', key: 'file', entryId: p.file_entry_id });
        break;
      case 'things': {
        const items: FacetItem[] = [];
        for (const { line, ref } of joined) {
          if (seen.has(line.id)) continue;
          if (rule.types.length && !rule.types.includes(ref.type)) continue;
          if (rule.relation && line.relation !== rule.relation) continue;
          if (!rule.types.length && !rule.relation && isDay(ref.type)) continue;
          if (ref.type === 'agent' || ref.is_agent || ref.is_self) {
            // "Me thinks ..." / "Assistant thinks ..." is said by "Whose", not listed.
            if (line.relation === 'thinks') continue;
          }
          seen.add(line.id);
          // Under "Who took part" or "About", repeating the relation says nothing new.
          const detail = detailOf(ref, line.relation);
          items.push({ ref, detail: rule.relation && detail === sentenceCase(rule.relation) ? '' : detail });
        }
        if (items.length) out.push({ kind: 'things', key: rule.title, title: rule.title, items });
        break;
      }
    }
  }

  // Anything joined that no block above picked up, grouped by kind so nothing is hidden.
  const rest = new Map<string, FacetItem[]>();
  for (const { line, ref } of joined) {
    if (seen.has(line.id) || isDay(ref.type)) continue;
    if (line.relation === 'thinks' && (ref.is_self || ref.is_agent || ref.type === 'agent')) continue;
    const group = kindOf(ref.type).plural;
    rest.set(group, [...(rest.get(group) ?? []), { ref, detail: detailOf(ref, line.relation) }]);
  }
  for (const [group, items] of rest) out.push({ kind: 'things', key: `rest:${group}`, title: group, items });
  if (!used.has('notes') && p.facts.length) out.push({ kind: 'notes', key: 'notes', title: 'Notes', facts: p.facts });
  return out;
}

/** A one-line count under the name: "4 people · 2 ideas · 3 talks". */
export function countLine(p: ThingProfile): string {
  const counts = new Map<string, number>();
  for (const line of p.lines) {
    const ref = otherEnd(line, p.id);
    if (isDay(ref.type) || line.relation === 'thinks') continue;
    counts.set(ref.type, (counts.get(ref.type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([type, n]) => `${n} ${n === 1 ? kindOf(type).label.toLowerCase() : kindOf(type).plural.toLowerCase()}`)
    .join(' · ');
}
