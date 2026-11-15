import type { ComponentProps } from 'react';
import type Ionicons from '@expo/vector-icons/Ionicons';

export type IconName = ComponentProps<typeof Ionicons>['name'];

type KindDef = {
  label: string;
  plural: string;
  icon: IconName;
  /** null = use the theme's textMuted (days). */
  light: string | null;
  dark: string | null;
};

/** Object kinds from DESIGN.md 3. Colour is never the only signal: icon and label go with it. */
export const KINDS: Record<string, KindDef> = {
  person: { label: 'Person', plural: 'People', icon: 'person', light: '#1D4ED8', dark: '#7AA7F7' },
  company: { label: 'Company', plural: 'Companies', icon: 'business', light: '#6D28D9', dark: '#B49CF8' },
  idea: { label: 'Idea', plural: 'Ideas', icon: 'bulb', light: '#A16207', dark: '#F3C74B' },
  event: { label: 'Event', plural: 'Events', icon: 'calendar', light: '#0F766E', dark: '#4FD1C0' },
  talk: { label: 'Talk', plural: 'Talks', icon: 'chatbubbles', light: '#BE123C', dark: '#FB7C93' },
  photo: { label: 'Photo', plural: 'Photos', icon: 'image', light: '#0E7490', dark: '#4CC9E3' },
  pdf: { label: 'PDF', plural: 'PDFs', icon: 'document-text', light: '#C2410C', dark: '#FB9A5E' },
  place: { label: 'Place', plural: 'Places', icon: 'location', light: '#4D7C0F', dark: '#A8D95A' },
  opinion: { label: 'Opinion', plural: 'Opinions', icon: 'scale', light: '#A21CAF', dark: '#E58AF2' },
  day: { label: 'Day', plural: 'Days', icon: 'today', light: null, dark: null },
  // The assistant's own page (type "agent", exactly one): always called "Assistant" (rule 28).
  agent: { label: 'Assistant', plural: 'Assistant', icon: 'hardware-chip', light: '#475569', dark: '#94A3B8' },
};

export const OTHER_KIND = { icon: 'ellipse' as IconName, light: '#52525B', dark: '#A1A1AA' };

/** "board-game" -> "Board game". */
export function typeWord(type: string): string {
  const words = (type || 'other').replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type KindInfo = {
  type: string;
  label: string;
  plural: string;
  icon: IconName;
  /** Text and icon colour. */
  color: string;
  /** Badge background: colour at 12% (light) or 20% (dark). */
  tint: string;
  known: boolean;
};

function alpha(hex: string, a: number): string {
  const n = Math.round(a * 255)
    .toString(16)
    .padStart(2, '0');
  return hex.length === 7 ? hex + n : hex;
}

export function kindInfo(type: string, scheme: 'light' | 'dark', muted: string): KindInfo {
  const def = KINDS[type];
  const tintAlpha = scheme === 'dark' ? 0.2 : 0.12;
  if (def) {
    const color = (scheme === 'dark' ? def.dark : def.light) ?? muted;
    return { type, label: def.label, plural: def.plural, icon: def.icon, color, tint: alpha(color, tintAlpha), known: true };
  }
  const label = typeWord(type);
  const color = scheme === 'dark' ? OTHER_KIND.dark : OTHER_KIND.light;
  return { type, label, plural: label + 's', icon: OTHER_KIND.icon, color, tint: alpha(color, tintAlpha), known: false };
}
