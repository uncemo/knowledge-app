import { KINDS, typeWord, type IconName } from '@/src/theme/kinds';

export const MAIN_TYPES = ['person', 'company', 'idea'] as const;

/** Types that have their own section on a page (and so are left out of "Lines"). */
export const ATTACHED_SECTION_TYPES = ['event', 'talk', 'photo', 'pdf', 'opinion'] as const;

/** The core attached types; "Other" in Browse is everything else. */
export const CORE_ATTACHED_TYPES = ['event', 'talk', 'photo', 'pdf', 'place', 'opinion', 'day'] as const;

export function isMain(type: string): boolean {
  return (MAIN_TYPES as readonly string[]).includes(type);
}

export function isDay(type: string | undefined | null): boolean {
  return type === 'day';
}

/** Days are never pages (DESIGN.md rule 10): drop them from any list. */
export function withoutDays<T extends { type: string }>(list: readonly T[] | null | undefined): T[] {
  return (list ?? []).filter((t) => !isDay(t.type));
}

/** Label, plural and icon for an object type (colours come from useTheme().kind). */
export function kindOf(type: string): { label: string; plural: string; icon: IconName; known: boolean } {
  const def = KINDS[type];
  if (def) return { label: def.label, plural: def.plural, icon: def.icon, known: true };
  const label = typeWord(type);
  return { label, plural: `${label}s`, icon: 'ellipse', known: false };
}

/** Entry kinds (how a note came in). */
export const ENTRY_KINDS: Record<string, { label: string; icon: IconName; empty: string }> = {
  text: { label: 'Note', icon: 'create-outline', empty: 'Note' },
  link: { label: 'Link', icon: 'link-outline', empty: 'Link' },
  photo: { label: 'Photo', icon: 'image-outline', empty: 'Photo' },
  pdf: { label: 'PDF', icon: 'document-text-outline', empty: 'PDF' },
  voice: { label: 'Voice note', icon: 'mic-outline', empty: 'Voice note' },
};

export function entryKindOf(kind: string) {
  return ENTRY_KINDS[kind] ?? ENTRY_KINDS.text;
}

/** Suggestion kinds (DESIGN.md 4.10). */
export const SUGGESTION_KINDS: Record<string, { label: string; icon: IconName }> = {
  idea: { label: 'Idea', icon: 'bulb-outline' },
  link: { label: 'Connection', icon: 'git-branch-outline' },
  duplicate: { label: 'Possible duplicate', icon: 'copy-outline' },
  delete: { label: 'Delete request', icon: 'trash-outline' },
};

export function suggestionKindOf(kind: string) {
  return SUGGESTION_KINDS[kind] ?? { label: 'Suggestion', icon: 'sparkles-outline' as IconName };
}

/** Entry status words (DESIGN.md rule 16). */
export const STATUS_LABELS = {
  pending: 'Waiting',
  processing: 'Filing',
  done: 'Filed',
  failed: "Couldn't file",
} as const;
