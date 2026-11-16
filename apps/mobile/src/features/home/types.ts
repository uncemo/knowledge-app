/** Something waiting in the box to be sent with POST /capture/file. */
export type Attachment = {
  id: string;
  kind: 'photo' | 'pdf' | 'voice';
  /** file:// on iOS (a copy the app owns), blob: or data: on web. */
  uri: string;
  name: string;
  /** Content type sent to the server ("image/jpeg", "application/pdf", "audio/m4a"). */
  type: string;
  /** Web only: the picked file itself. Never stored. */
  file?: Blob;
  /** Voice notes: length, for the chip. */
  durationMs?: number;
  /** Why the last try did not go through (plain words). Cleared on the next try. */
  error?: string | null;
};
