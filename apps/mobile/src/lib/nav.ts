import { Platform } from 'react-native';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { isDay } from './kinds';

/**
 * The only way screens navigate between pages (DESIGN.md 2, "Linking rules").
 * Never build paths by hand in a screen.
 */

/** An object's page. A day is never a link: does nothing for `day`. */
export function openThing(ref: { id: string; type?: string | null }): void {
  if (isDay(ref.type)) return;
  router.push({ pathname: '/thing/[id]', params: { id: ref.id } });
}

export function openTag(name: string): void {
  router.push({ pathname: '/tag/[name]', params: { name: name.replace(/^#/, '') } });
}

/** A note (entry) and what was filed from it. */
export function openEntry(id: string): void {
  router.push({ pathname: '/entry/[id]', params: { id } });
}

/** The original photo or PDF of an entry. */
export function openFile(entryId: string): void {
  router.push({ pathname: '/file/[entryId]', params: { entryId } });
}

export function openTags(): void {
  router.push('/tags');
}

export function openSettings(): void {
  router.push('/settings');
}

/**
 * Go back to a tab. From a page on the root stack, return to the existing tabs (dismissTo)
 * instead of pushing a second copy of the whole tab bar on top of the page.
 */
function toTab(href: { pathname: '/' | '/suggestions'; params?: Record<string, string> }): void {
  if (router.canDismiss()) router.dismissTo(href);
  else router.navigate(href);
}

/** The Suggestions tab, on New (default) or Saved. */
export function openSuggestions(opts: { tab?: 'pending' | 'saved' } = {}): void {
  toTab({ pathname: '/suggestions', params: opts.tab ? { tab: opts.tab } : undefined });
}

/** A web link: the system browser (a new tab on web). */
export async function openUrl(url: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  try {
    await WebBrowser.openBrowserAsync(url);
  } catch {
    // Nothing useful to tell the owner; the browser could not open.
  }
}

/** "Tell the agent about this": Home with the box prefilled "About {name}: ". */
export function tellAgent(name: string): void {
  toTab({ pathname: '/', params: { prefill: `About ${name}: ` } });
}
