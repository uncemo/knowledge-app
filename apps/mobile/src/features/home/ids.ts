let counter = 0;

/** A short id that is unique on this device, for attachments in the box. */
export function newId(prefix = 'a'): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter}`;
}
