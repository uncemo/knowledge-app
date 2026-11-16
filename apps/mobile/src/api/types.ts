/**
 * Every shape the server sends, copied from apps/api/app/schemas.py (see docs/app/API.md).
 * `date` fields are "YYYY-MM-DD" strings (parse with src/lib/dates), datetimes are ISO strings.
 */

export type EntryKind = 'text' | 'link' | 'photo' | 'pdf' | 'voice';
export type EntryStatus = 'pending' | 'processing' | 'done' | 'failed';
export type SuggestionKind = 'idea' | 'link' | 'duplicate' | 'delete';
export type SuggestionStatus = 'pending' | 'accepted' | 'dismissed' | 'saved';

export type ThingRef = {
  id: string;
  name: string;
  type: string;
  /** True when this entry made the page. */
  created: boolean;
  /** The owner's / the assistant's page. */
  is_self?: boolean;
  is_agent?: boolean;
};

/** Whose an opinion is: the owner's or the assistant's. Null for anything that is not an opinion. */
export type OpinionHolder = 'self' | 'agent';

export type LinkOut = {
  id: string;
  source: ThingRef;
  relation: string;
  target: ThingRef;
  note: string | null;
  started_at: string | null;
  /** Non-null = this line is history. */
  ended_at: string | null;
  /** The line's previous wording, e.g. "dating". */
  was: string | null;
  tags: string[];
};

export type FactOut = {
  id: string;
  thing: ThingRef;
  text: string;
  started_at: string | null;
  ended_at: string | null;
  /** "user" or "web" (from a saved link, not the owner's words). */
  origin: string;
  source_url: string | null;
  entry_id: string | null;
};

export type SuggestionOut = {
  id: string;
  kind: SuggestionKind;
  title: string;
  body: string | null;
  status: SuggestionStatus;
  /** link: [source, target]; duplicate: [goes, stays]; delete: [the page]; idea: what it draws on. */
  things: ThingRef[];
  source_entry_ids: string[];
  created_at: string | null;
};

export type EntryOut = {
  id: string;
  kind: EntryKind;
  raw_text: string | null;
  source_url: string | null;
  has_file: boolean;
  status: EntryStatus;
  /** "ExceptionName: message"; show it through cleanError(). */
  error: string | null;
  attempts: number;
  created_at: string;
};

export type EntryDetail = EntryOut & {
  things: ThingRef[];
  links: LinkOut[];
  facts: FactOut[];
  ended_links: LinkOut[];
  ended_facts: FactOut[];
  tags: string[];
  /** Thing NAME -> tags. */
  thing_tags: Record<string, string[]>;
  /** Here things=[] and created_at=null always. */
  suggestions: SuggestionOut[];
};

export type ThingSummary = {
  id: string;
  name: string;
  type: string;
  main: boolean;
  summary: string | null;
  aliases: string[];
  is_self: boolean;
  is_agent: boolean;
  holder?: OpinionHolder | null;
  tags: string[];
  file_entry_id: string | null;
};

export type AttachedOut = {
  id: string;
  name: string;
  type: string;
  summary: string | null;
  relation: string;
  /** Events and talks only. */
  day: string | null;
  file_entry_id: string | null;
  holder?: OpinionHolder | null;
  tags: string[];
};

export type ThingProfile = ThingSummary & {
  created_at: string;
  facts: FactOut[];
  past_facts: FactOut[];
  events: AttachedOut[];
  talks: AttachedOut[];
  photos: AttachedOut[];
  pdfs: AttachedOut[];
  opinions: AttachedOut[];
  /** Includes the lines behind events/talks/photos/pdfs/opinions and days. */
  lines: LinkOut[];
  past_lines: LinkOut[];
  entries: EntryOut[];
};

export type AskSource = {
  /** "E3": the marker used as [E3] in the text. */
  ref: string;
  entry: EntryOut;
};

export type TagCount = { name: string; things: number; lines: number; entries: number };

export type TagPage = {
  name: string;
  things: ThingSummary[];
  lines: LinkOut[];
  entries: EntryOut[];
  related: TagCount[];
};

export type GraphNode = {
  id: string;
  name: string;
  type: string;
  main: boolean;
  is_self: boolean;
  is_agent?: boolean;
  holder?: OpinionHolder | null;
  tags: string[];
  lines: number;
  /** Steps from the centre, in a map around one page. */
  depth?: number | null;
  /** Small things joined to it (talks, photos...) left out of this view. */
  hidden?: number;
  /** Which overview group it belongs to. */
  group?: string | null;
};

export type GraphEdge = { id: string; source: string; target: string; relation: string; tags: string[] };

export type GraphOut = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Set for a map around one page. */
  center?: string | null;
  /** How many there were before the view was cut down. */
  total?: number | null;
};

/** A cluster of closely connected pages, for the zoomed-out overview. */
export type GraphGroup = {
  id: string;
  label: string;
  /** Every page in it, small ones included. */
  size: number;
  /** People, companies and ideas in it. */
  main: number;
  kinds: Record<string, number>;
  tags: string[];
  /** Its best connected pages. */
  top: ThingRef[];
};

export type GroupEdge = { source: string; target: string; weight: number };

export type GroupsOut = { groups: GraphGroup[]; edges: GroupEdge[]; self_id?: string | null };

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type CaptureIn = { text: string } | { url: string };

export type AgentIn = { message: string; history: ChatTurn[]; web: boolean };

export type AgentOut = {
  reply: string;
  did: string[];
  /** duplicate / delete requests waiting for a yes. */
  pending: SuggestionOut[];
  sources: AskSource[];
  saved_entry_ids: string[];
};

export type AskIn = { question: string; web: boolean; history: ChatTurn[] };

export type WebSource = { url: string; title: string };

export type AskOut = {
  answer: string;
  sources: AskSource[];
  things: ThingRef[];
  web_sources: WebSource[];
  used_web: boolean;
};

export type AgentLogOut = { text: string; created_at: string };

export type SuggestMode = 'ideas' | 'people';

export type ThingsParams = {
  type?: string;
  main?: boolean;
  tag?: string;
  q?: string;
  limit?: number;
  offset?: number;
};

export type GraphParams = { tags?: string[]; types?: string[]; limit?: number };

/** A file to send with POST /capture/file. On web pass `file` (a Blob/File) when you have it. */
export type UploadFile = { uri: string; name: string; type: string; file?: Blob };
