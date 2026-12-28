/**
 * Typed client for the Rebox read API (CONTRACTS §6) and admin API (§7), written by hand from the
 * contract. Same-origin by default: the API serves this app.
 */

export type Kind = 'person' | 'company' | 'launch' | 'event' | 'place' | (string & {});

export interface EntityRef {
  id: string;
  kind: Kind;
  name: string | null;
  /** S10, optional: folded avatar URL. */
  avatar?: string;
  /** S10, optional: the name is only an HN / X handle. */
  handle?: 'hn' | 'x';
}

export interface Fact {
  predicate: string;
  value: unknown;
  object: EntityRef | null;
  subject: EntityRef;
  valid_from: string | null;
  valid_to: string | null;
  layer: string;
  source: string;
  source_ref: string;
  recorded_at?: string;
  observed_at?: string | null;
  updated_at: string;
  /** CONTRACTS §12: who wrote the winning claim (null for claims from before workers existed). */
  worker?: string | null;
  evidence?: Evidence[] | null;
  /** The person who wrote it, when one did. */
  by?: { id: string; name: string | null } | null;
  /** Distinct sources for this key. Some can disagree on the details. */
  support?: number;
  source_count?: number;
}

export interface Evidence {
  url: string;
  author?: string;
  quote?: string;
  observed_at?: string;
}

export type WorkerKind = 'connector' | 'spider' | 'parser' | 'enricher' | 'external';

export interface Run {
  id: number;
  worker: string;
  source: string;
  kind: string;
  status: 'running' | 'ok' | 'failed';
  started_at: string;
  finished_at: string | null;
  duration_s: number | null;
  stats: Record<string, number | string | boolean | null>;
  error: string | null;
}

/** GET /v0/workers row (CONTRACTS §14). */
export interface WorkerSummary {
  id: string;
  kind: WorkerKind | (string & {});
  source: string;
  owner: string;
  trust: number;
  status: 'active' | 'paused' | 'revoked';
  description: string | null;
  last_seen_at: string | null;
  claims_total: number;
  claims_24h: number;
  runs_ok: number;
  runs_failed: number;
  last_run: Run | null;
}

/** GET /v0/workers/:id */
export interface WorkerDetail extends Omit<WorkerSummary, 'last_run'> {
  layers: string[];
  config: Record<string, unknown>;
  created_at: string;
  runs: Run[];
  throughput: { t: string; n: number }[];
  predicates: { predicate: string; n: number }[];
  recent_facts: Fact[];
}

export interface TimeseriesBucket {
  t: string;
  key: string;
  n: number;
}

export type TimelineKind =
  | 'founded'
  | 'joined'
  | 'left'
  | 'started'
  | 'ended'
  | 'launched'
  | 'posted'
  | 'attended'
  | 'acquired'
  | 'invested'
  | 'milestone'
  | 'first_seen'
  | (string & {});

/** GET /v0/entities/:id/timeline (§14). Fields beyond the contract are optional. */
export interface TimelineEvent {
  at: string;
  kind: TimelineKind;
  title: string;
  predicate: string | null;
  other: EntityRef | null;
  fact: Fact | null;
  key?: string;
  dir?: 'out' | 'in' | null;
  precision?: 'year' | 'day' | 'time';
  headline?: boolean;
  others?: EntityRef[];
  layer?: string;
}

export interface Timeline {
  id?: string;
  events: TimelineEvent[];
  next?: string | null;
}

/** GET/POST /v0/entities/:id/wiki (§14). */
export interface Wiki {
  content_md: string;
  model: string;
  generated_at: string;
  input_seq: number;
  stale: boolean;
  sources?: { n: number; url: string; label: string }[];
  can_generate?: boolean;
  public?: boolean;
}

/** What GET answers for an entry without an article. */
export interface NoWiki {
  content_md: null;
  can_generate: boolean;
  public: boolean;
}

export interface EntityView {
  id: string;
  kind: Kind;
  name: string | null;
  merged_from: string[];
  /** Attributes, plus the first edges of each outgoing edge predicate (S13). */
  facts: Fact[];
  /** The first edges of each incoming predicate (S13). */
  incoming: Fact[];
  /** S13: total outgoing edges per predicate; the edges endpoint pages through the rest. */
  facts_counts?: Record<string, number>;
  /** S13: total incoming edges per predicate. */
  incoming_counts?: Record<string, number>;
  /** Predicates whose count stopped at its limit: show it as "10,000+". */
  counts_capped?: string[];
}

/** GET /v0/entities/:id — either the view, or a redirect plus the target's view. */
export type EntityResponse = EntityView | { redirect: string; entity: EntityView };

export interface Stats {
  entities: Record<string, number>;
  claims: number;
  layers: { id: string; claims: number }[];
  last_seq: number;
}

export interface Predicate {
  id: string;
  subject_kinds: string[];
  object_kind: string | null;
  cardinality: 'one' | 'many';
  meta: {
    label?: string;
    /** A link's label on the entry it points at: "Cited by". */
    inverse?: string;
    value_type?: 'text' | 'url' | 'date' | 'int' | 'number' | 'bool';
    identity?: boolean;
    normalize?: string;
    filterable?: boolean;
    private?: boolean;
    props?: Record<string, string>;
    /** How a value reads, beyond its type; `currency` is the one every amount is in. */
    format?: Format;
    currency?: string;
    /** The values it can have, when it is one of a list. */
    options?: string[];
    /** Kept, and no longer shown or offered. */
    hidden?: boolean;
  };
}

export type Format = 'percent' | 'rating' | 'currency' | 'email' | 'phone';

export interface KindName {
  one: string;
  many: string;
  hidden?: boolean;
}

export interface SearchHit extends EntityRef {
  score: number;
}

export interface Change {
  seq: number;
  op: 'insert' | 'update' | 'delete' | 'merge' | 'split';
  layer_id: string | null;
  subject: string | null;
  predicate: string | null;
  object_id: string | null;
  at: string;
}

/** What a space of the CRM knows about an entry (CONTRACTS §21). */
export type CrmFilter = { space: 'team' | 'me' } & (
  | { tracked: boolean }
  | { pipeline: string; stages?: string[]; not?: boolean }
  | { owner: string | null }
  | { touched_since: string; not?: boolean }
  | { field: string; in?: string[]; gte?: string | number; lte?: string | number; contains?: string; empty?: boolean }
);

export type Filter =
  | { name: string }
  | {
      edge: {
        predicate: string;
        dir?: 'out' | 'in';
        to?: string | null;
        during?: { from?: string | null; to?: string | null } | null;
        past?: boolean;
        property?: { name: string; contains: string };
        started?: GraphDates;
        ended?: GraphDates;
        start_year?: { from?: number; to?: number; fallback?: string };
      };
    }
  | { attr: { predicate: string; eq?: string | number | boolean; gte?: string | number; lte?: string | number; contains?: string } }
  | { crm: CrmFilter };

export interface Query {
  explain?: boolean;
  find: Kind;
  where: Filter[];
  limit?: number;
  cursor?: string | null;
  /** Values to return with each row, in `cells`. */
  columns?: ColumnRef[];
  sort?: ColumnRef & { order?: 'asc' | 'desc' };
  /** Also return how many match, up to 10,000. */
  count?: true;
}

/** A field of the kind, or with `dir: 'in'` the links that point at it. */
export interface PredicateColumn {
  predicate: string;
  dir?: 'out' | 'in';
}
/** What a space of the CRM keeps: one of its own columns, or a custom field's id. */
export interface CrmColumn {
  crm: 'owner' | 'last_touch' | 'pipelines' | (string & {});
  space: 'team' | 'me';
}
export type ColumnRef = PredicateColumn | CrmColumn;

export interface CellItem {
  value?: unknown;
  entity?: EntityRef;
  from?: string;
  to?: string;
  source: string;
  /** The private layer it is in; absent for what is shared. */
  layer?: string;
}

/** `n` is present when there are more items than the cell carries. */
export interface Cell {
  items: CellItem[];
  n?: number;
}

export interface QueryRow extends EntityRef {
  facts?: Fact[];
  reasons: string[];
  /** Keyed by predicate, or `in:<predicate>`. */
  cells?: Record<string, Cell>;
}

export interface QueryResult {
  results: QueryRow[];
  next: string | null;
  count?: number;
}

export interface GraphDates { from?: string; to?: string }
export interface Walk {
  from: string;
  predicates?: string[];
  dir?: 'in' | 'out' | 'both';
}
export interface GraphStep { dir: 'in' | 'out'; predicates: string[] }
export type GraphQuestion =
  | ({ op: 'shared'; to: string; kinds?: string[]; limit?: number } & Walk)
  | ({ op: 'path'; to: string; depth?: number } & Walk)
  | ({ op: 'similar'; kinds?: string[]; limit?: number } & Walk)
  | { op: 'overlap'; from?: string; via?: string; predicate: string; during?: GraphDates; limit?: number }
  | { op: 'discover'; from: string | Pick<Query, 'find' | 'where'>; paths: GraphStep[][]; include?: GraphStep[]; kinds?: string[]; limit?: number }
  | ({ op: 'discover'; include?: GraphStep[] } & Pick<Query, 'find' | 'where' | 'cursor' | 'limit'>)
  | { op: 'monitor'; network: { list: string } | { ids: string[] } | (Walk & { depth?: number }); predicate: string;
      event: 'started' | 'ended' | 'updated'; since?: string; during?: GraphDates; limit?: number };
/** What the server can watch while no browser is open (CONTRACTS §29). */
export interface FollowQuestion {
  op: 'monitor';
  network: { list: string };
  predicate: string;
  event: 'started' | 'ended';
  during: { from?: string; to?: string };
}
export interface Monitor {
  id: string;
  question: FollowQuestion;
  list: EntityRef | null;
  state: 'active' | 'paused';
  answer: 'waiting' | 'complete' | 'partial' | 'failed' | 'unavailable';
  created_at: string;
  checked_at: string | null;
  /** Null when it cannot be told. */
  unread: number | null;
}
export interface MonitorEvent {
  id: string;
  event_at: string;
  noticed_at: string;
  read: boolean;
  entity: EntityRef;
  facts: Fact[];
}
export interface MonitorEvents {
  monitor: Monitor;
  events: MonitorEvent[];
  next: string | null;
}
export interface GraphMatch {
  entity: EntityRef;
  related?: EntityRef;
  facts: Fact[];
  context?: Fact[];
  score?: number;
  shared?: number;
  overlap?: { from: string; to: string };
  event_at?: string;
  noticed_at?: string;
  reasons?: string[];
}
export interface GraphAnswer {
  op: GraphQuestion['op'];
  as_of: string;
  results: GraphMatch[];
  truncated: boolean;
  next?: string | null;
  unknown_dates?: number;
}

/** A group of a query's answer: a value, an entry, or a period and the day it starts. */
export interface Group {
  value?: unknown;
  entity?: EntityRef;
  from?: string;
  n: number;
}
export type Period = 'day' | 'week' | 'month' | 'year';
type Rows = Pick<Query, 'find' | 'where'>;
type AsRows = Rows & Pick<Query, 'columns' | 'sort' | 'limit'>;
/** One question on a page, and how to show its answer (CONTRACTS §27). Dates in it may be words such as `today-7d`. */
export type PageBlock = { title?: string; note?: string; width?: 'full' | 'half' } & (
  | { show: 'text'; text: string }
  | { show: 'number'; query: Rows }
  | { show: 'table'; query: AsRows }
  | { show: 'board'; query: AsRows; group: PredicateColumn }
  | { show: 'timeline'; query: Rows & Pick<Query, 'columns' | 'limit'>; date: string }
  | { show: 'chart'; query: Rows & Pick<Query, 'limit'>; group: PredicateColumn & { by?: Period } }
  | { show: 'graph'; query: Rows & Pick<Query, 'limit'>; links: GraphStep[] }
  | { show: 'connections'; question: GraphQuestion }
);
/** A saved view made of blocks. */
export interface PageView {
  id: string;
  space: 'me' | 'team';
  name: string;
  description?: string;
  updated_at: string;
  changed_by: { id: string; name: string | null } | null;
  /** The assistant that made the last change for them. */
  via: string | null;
  blocks: PageBlock[];
  can_undo: boolean;
}
export type PageBody = Pick<PageView, 'name' | 'description' | 'blocks'>;
/** What a block found; which parts are there depends on what it shows. */
export type BlockAnswer = Partial<QueryResult> & { as_of: string; groups?: Group[]; group_count?: number; ungrouped?: number };

// ── Questions people fill in (docs/TEMPLATES.md) ──

export interface Issue { path: string; message: string }
export type QuestionInput = { id: string; label: string; help?: string } & (
  | { type: 'entry'; kinds: string[] }
  | { type: 'choice'; options: { value: string; label?: string }[]; default?: string }
  | { type: 'text'; default?: string }
  | { type: 'year'; min?: number; max?: number; default?: number }
);
export interface QuestionTemplate {
  id: string;
  name: string;
  description?: string;
  questions: {
    id: string;
    /** Changes when what the question asks changes. */
    revision: string;
    title: string;
    note?: string;
    /** A body of POST /v0/graph with places left open. Only the server fills them in. */
    question: Record<string, unknown>;
    inputs: QuestionInput[];
    /** Also asked on the page of each entry that fits this input. */
    profile?: { input: string; title?: string };
    /** Why it cannot be asked of this graph any more. */
    issues?: Issue[];
  }[];
}
/** What a sentence was read as (docs/TEMPLATES.md, "In ordinary words"). Nothing has been asked of the graph yet. */
export type QuestionDraft = { template?: string; question?: string; revision?: string; values?: Record<string, string | number>; assumptions?: string[] } & (
  | { state: 'proposed'; request: GraphQuestion }
  | { state: 'clarify'; message: string; needs: { input: string; message: string; options?: { id: string; kind: string; name: string | null }[] }[]; try: string[] }
  | { state: 'unsupported'; reason: string; message: string; try: string[] }
);
/** What adding a template file would do. */
export interface TemplatePreview {
  id: string;
  name: string;
  state: 'new' | 'changed' | 'installed';
  was?: { name: string; description?: string };
  kinds: { adds: { id: string; one: string; many: string }[]; has: string[] };
  /** Without an `object_kind` it is a field, else a link. */
  fields: { adds: { id: string; label: string; subject_kinds: string[]; object_kind: string | null }[]; widens: { id: string; kinds: string[] }[]; has: string[] };
  /** `pages`: the kinds whose pages show it. */
  questions: { id: string; title: string; state: 'new' | 'changed' | 'same'; pages: string[] }[];
  removes: { id: string; title: string }[];
  /** Says which graph this preview was made of. */
  basis: string;
}

export interface SourceRecord {
  fact: Fact;
  verdict: 'selected' | 'supports' | 'differs' | 'withdrawn';
  trust: number;
  /** For `differs`: parts where both accounts say something else, and parts only one of them states. */
  difference?: { conflicts: string[]; gaps: string[] } | null;
  checked_at?: string | null;
  superseded?: boolean;
  refresh?: SourceRefresh | null;
}
/** Whether a source is read again, and how the last attempt went. */
export interface SourceRefresh {
  state: 'scheduled' | 'due' | 'off' | 'none' | 'unknown';
  due_at: string | null;
  next_run_at: string | null;
  failed_at: string | null;
  failure: 'missing' | 'limited' | 'unavailable' | null;
}
export interface SharedList {
  title: string;
  shared_at: string | null;
  entries: EntityRef[];
}
export interface ListPreview extends SharedList {
  access: 'public' | 'private';
  token: string | null;
  revision: string;
  changed: boolean;
  omitted: number;
}

export interface ReviewItem {
  id: number;
  kind: string;
  entity_ids: string[];
  reason: string;
  evidence: unknown;
  status: 'open' | 'merged' | 'dismissed';
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
  candidates: EntityRef[];
  /** People from a source's records who wait for this. Older servers do not send it. */
  held?: HeldPerson[];
}

export interface HeldPerson {
  id: number;
  source: string;
  record: string;
  kind: string;
  name: string | null;
  keys: { predicate: string; value: string }[];
  status: 'open' | 'adding' | 'failed' | 'applied' | 'superseded';
  entity: string | null;
  decided_by: string | null;
  note: string | null;
  created_at: string;
}

export interface ErrorBody {
  error: string;
  message?: string;
  can_generate?: boolean;
  public?: boolean;
  retry_after?: number;
  details?: { index: number; message: string }[];
  /** Of a question or a template file: each thing wrong, by its place. */
  issues?: Issue[];
  /** `stale_preview`: what adding the file would do now. */
  preview?: TemplatePreview;
  /** `stale` (§21): the cards as they are now. */
  cards?: unknown[];
  /** `exists` (§19): what is already on the graph, by the key it had in the request. */
  entities?: Record<string, EntityRef>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody | null,
  ) {
    super(
      body?.details?.map((d) => d.message).join('; ') ?? body?.message ?? body?.error ?? `request failed (${status})`,
    );
  }
}

/** Whatever answers at /v0/server without a name, kinds and `you` is not a Rebox server. */
function asCard(body: unknown): ServerCard {
  const card = body as Partial<ServerCard> | null;
  if (typeof card?.name !== 'string' || !Array.isArray(card.kinds) || typeof card.you?.role !== 'string') throw new Error('That address did not answer like a Rebox graph.');
  return card as ServerCard;
}

export interface ClientOptions {
  base?: string;
  fetch?: typeof fetch;
  /** Sent as the Bearer token on every call that does not bring its own. */
  token?: string;
  /** Asks for what these people see instead of what the token's owner does (CONTRACTS §15). */
  see?: 'team' | 'everyone';
}

/** GET /v0/server (CONTRACTS §15). */
export interface ServerCard {
  rebox: string;
  /** The server's permanent id and public key; absent on a server from before identities. */
  id?: string;
  key?: string;
  name: string;
  description: string | null;
  access: 'public' | 'private';
  /** Set by a server at an address it has left: the address it lives at now. */
  moved_to?: string;
  kinds: string[];
  /** What `meta.format` can be; absent on a server that has none. */
  field_formats?: Format[];
  /** What a kind is called where that is not its id. */
  kind_names?: Record<string, KindName>;
  /** §17 and §18; absent on a server from before roles. */
  licence?: string | null;
  contact?: string | null;
  writes?: 'open' | 'reviewed' | 'closed';
  joining?: 'invited' | 'anyone';
  sign_in?: { id: string; name: string }[];
  /** The graph has no owner yet. */
  setup?: true;
  /** The graph has no kinds yet: its owner picks a template (§50). */
  needs_template?: true;
  you: {
    role: 'anonymous' | 'ingest' | 'admin' | 'worker' | 'user';
    can_read: boolean;
    id?: string;
    name?: string | null;
    avatar?: string | null;
    graph_role?: GraphRole;
    /** Things that wait for a steward. */
    waiting?: number;
    layers?: string[];
    local_ids?: string;
    /** The same for ids this person mints in the Team space. */
    team_ids?: string;
    /** The private spaces this person may add facts and entries to; absent on a server from before that. */
    spaces?: ('team' | 'me')[];
    /** Answered as the rest of the team is: what only this person can see is left out. */
    seeing?: 'team';
    /** What this caller may do; absent on a server from before roles. */
    can?: { suggest?: boolean; publish?: boolean; review?: boolean; vocabulary?: boolean; manage?: boolean; team?: boolean; remove?: boolean };
  };
}

export type GraphRole = 'member' | 'editor' | 'steward' | 'owner';

/** A sign-in that worked. */
export interface SignedIn {
  id: string;
  name: string | null;
  token: string;
}

/** What a link to /join offers (§18). */
export interface InviteOffer {
  role: GraphRole;
  invited_by: string | null;
  for_email: boolean;
  account: { id: string; name: string | null } | null;
  expires_at: string;
}

export interface Account {
  id: string;
  name: string | null;
  avatar: string | null;
  role: GraphRole;
  status: 'active' | 'revoked';
  created_at: string;
  last_seen_at: string | null;
  sign_ins: { provider: string; email: string | null }[];
  /** How many browsers are signed in. */
  sessions: number;
  /** Has an API token, which lasts until somebody ends it. */
  has_token?: boolean;
  token_used_at?: string | null;
  /** The names of the assistants that see more than everyone does. */
  assistants?: string[];
}

/** How much an assistant sees: what everyone sees, the Team space as well, or all that its account sees. */
export type Reach = 'everyone' | 'team' | 'me';

/** An assistant connected over MCP. */
export interface Assistant {
  id: string;
  name: string;
  sees: Reach;
  /** May add notes, make and change views in the private spaces it sees, and suggest changes to its person. */
  writes: boolean;
  /** The site of one that signed in, `localhost` for one on a computer; null for one that was given a key. */
  from?: string | null;
  created_at: string;
  last_used_at: string | null;
}

/** What a person decides about an assistant. */
export type AssistantChoice = Pick<Assistant, 'name' | 'sees' | 'writes'>;

/** A program that keeps this graph up to date for a person (docs/PROTOCOL.md). */
export interface AppKey {
  id: string;
  name: string;
  /** Where it keeps what it writes; null for one that only reads. */
  source: string | null;
  /** May write for the team, and not only for its person. */
  team: boolean;
  /** What it sees: its own writing and what everyone sees, the Team space as well, or all that its account sees. */
  reads: 'own' | 'team' | 'me';
  /** What it may do to the public graph. An older server does not say, and then it is nothing. */
  edits?: 'none' | 'suggest' | 'publish';
  created_at: string;
  last_used_at: string | null;
}

/** What a person decides about an app. */
export type AppChoice = Pick<AppKey, 'name' | 'team' | 'reads'> & { source: string };

/** A public graph this one keeps a live copy of (CONTRACTS §28). */
export interface Upstream {
  id: string;
  name: string;
  address: string;
  layer: string;
  state: 'copying' | 'live' | 'stuck' | 'ending';
  copied: number;
  heard_at: string | null;
  /** For the team: whether facts can be sent back, and what they are there. */
  sends?: 'suggest' | 'publish' | null;
  /** For an owner. */
  error?: string | null;
  skipped?: { id: string; why: string }[];
  key?: { name: string | null; can: 'suggest' | 'publish'; error: string | null } | null;
}

export interface SentFact {
  /** `remove` says that a fact there is wrong. */
  op: 'set' | 'remove';
  predicate: string;
  value: unknown;
  object: EntityRef | null;
  valid_from: string | null;
  valid_to: string | null;
}

/** A fact that could be sent to a public graph. */
export interface Offer extends SentFact {
  key: string;
  /** Where it is kept here; null for a removal. */
  layer: string | null;
  /** What the public graph says instead. */
  now: Pick<SentFact, 'value' | 'valid_from' | 'valid_to'> | null;
  why: 'no_field' | 'no_object' | null;
  waiting: boolean;
}

export interface Offers {
  entity: EntityRef;
  /** The entry's page there; null when it would be new. */
  page: string | null;
  why: 'no_kind' | null;
  as: 'suggest' | 'publish' | null;
  offers: Offer[];
}

export interface SentFacts {
  id: number;
  entity: EntityRef;
  facts: SentFact[];
  note: string | null;
  source: string | null;
  status: 'sending' | 'waiting' | 'published' | 'accepted' | 'declined' | 'withdrawn' | 'lost';
  reason: string | null;
  page: string | null;
  by: { id: string; name: string | null; avatar: string | null };
  at: string;
}

/** A program that asks to be connected. */
export interface AssistantRequest {
  /** The site that vouches for it; `name` is only what it calls itself. */
  from: string;
  name: string;
  /** It runs on this computer, where any program can say that it is this one. */
  local: boolean;
  /** Where to go when the answer is no. */
  decline: string;
}

export interface Me extends Account {
  /** Each time someone else could get in: their sign-in link was used, or they made a token. Newest first. */
  entries: { by: { id: string; name: string | null }; how: 'link' | 'token'; at: string }[];
}

/** Who sees that a meeting took place: only its owner, the team, or the team with its title. */
export type Share = 'me' | 'when' | 'title';

/** Something a person connected from outside (CONTRACTS §24). */
export interface Connection {
  id: string;
  type: 'calendar';
  name: string;
  share: Share;
  synced_at: string | null;
  error: string | null;
  /** How many past ones it knows. */
  meetings: number;
}

/** Someone from the meetings who is not in the space it shares with. */
export interface Met {
  email: string;
  name: string | null;
  entity: EntityRef | null;
  times: number;
  last_at: string;
}

export interface GraphSettings {
  name: string;
  description: string | null;
  licence: string | null;
  contact: string | null;
  access: 'public' | 'private';
  access_locked: boolean;
  writes: 'open' | 'reviewed' | 'closed';
  joining: 'invited' | 'anyone';
  join_domains: { domain: string; role: 'member' | 'editor' }[];
}

/** What one claim says, or said. */
export interface FactState {
  value: unknown;
  valid_from: string | null;
  valid_to: string | null;
  retract?: boolean;
  evidence?: { url: string }[] | null;
}

type Target = { id: string } | { new: string };
export interface EditBody {
  new?: Record<string, { kind: string }>;
  changes: { op: 'set' | 'remove'; subject: Target; predicate: string; value?: unknown; object?: Target; valid_from?: string | null; valid_to?: string | null }[];
  note?: string;
  source?: string;
  /** Adds something new although something with its name was taken down. */
  taken_down?: boolean;
}

export interface Suggestion {
  id: number;
  created_at: string;
  author: { id: string; name: string | null };
  /** The assistant that worked it out for them. */
  via?: string | null;
  note: string | null;
  source: string | null;
  status: 'open' | 'accepted' | 'declined' | 'withdrawn';
  decided_by: { id: string; name: string | null } | null;
  decided_at: string | null;
  reason: string | null;
  changes: {
    op: 'set' | 'remove';
    subject: EntityRef | NewRef;
    predicate: string;
    value: unknown;
    object: EntityRef | NewRef | null;
    valid_from: string | null;
    valid_to: string | null;
    current: FactState | null;
  }[];
}
/** Changes an assistant proposes to the signed-in person, who alone sees them and decides (§30). */
export interface Proposal {
  id: number;
  created_at: string;
  /** What the assistant is called. */
  via: string;
  /** Who would see the facts. */
  who: 'everyone' | 'team' | 'me';
  status: 'open' | 'decided' | 'withdrawn';
  note: string | null;
  source: string | null;
  /** `needs`: the changes that have to be approved with it, because they add what it is about. */
  changes: (Suggestion['changes'][number] & { status: 'open' | 'approved' | 'declined'; needs: number[] })[];
  /** By the key of a new thing: entries that have its name already. */
  same_name: Record<string, EntityRef[]>;
}
/** Something a suggestion would add. */
export interface NewRef {
  new: string;
  kind: string;
  name: string | null;
}

type Person = { id: string; name: string | null };
export interface EditEvent {
  type: 'edit';
  id: string;
  at: string;
  by: Person;
  approved_by: Person | null;
  /** The assistant that proposed it to them. */
  via?: string | null;
  layer: string;
  note: string | null;
  undoes: string | null;
  undone: boolean;
  /** The first 50; `total` counts them all. An older server sends no total, and all of them. */
  changes: { subject: EntityRef; predicate: string; object: EntityRef | null; before: FactState | null; after: FactState | null }[];
  total?: number;
}
export interface MergeEvent {
  type: 'merge' | 'split';
  at: string;
  by: Person;
  from: EntityRef;
  into: EntityRef;
  /** Split again since. */
  undone: boolean;
}

export type HistoryEvent =
  | EditEvent
  | MergeEvent
  | { type: 'bot'; at: string; worker: string; source: string; layer: string; facts: number };

export interface Removal {
  id: number;
  entity: EntityRef;
  status: 'open' | 'done' | 'dismissed' | 'lifted' | 'held';
  requested_by: Person | null;
  requested_at: string;
  reason: string | null;
  decided_by: Person | null;
  decided_at: string | null;
  found_by?: { worker: string; url: string | null };
}

export interface Invite {
  id: string;
  role: GraphRole;
  email: string | null;
  uses_left: number;
  used: number;
  expires_at: string;
}

/** One claim in a POST /v0/me/claims body (§16). */
/** One line of the security log (§53). */
export interface SecurityEvent {
  id: number;
  at: string;
  action: string;
  /** Null: someone who was not signed in. */
  actor: { id: string; name: string | null } | null;
  target: { id: string; name: string | null } | null;
  address: string | null;
  detail: Record<string, unknown>;
}

export interface MyClaim {
  subject: { id: string } | { mint: { id: string; kind: string } };
  predicate: string;
  value?: unknown;
  object?: { id: string };
  source_ref: string;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const enc = encodeURIComponent;

export function qs(params: Record<string, string | number | null | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** What a new graph can start as (§50); `sample` counts its sample entries. */
export interface Template {
  id: string;
  name: string;
  description: string;
  kinds: string[];
  access: 'public' | 'private';
  writes: 'open' | 'reviewed' | 'closed';
  sample: number;
}

export function createClient(opts: ClientOptions = {}) {
  const base = (opts.base ?? '').replace(/\/$/, '');
  const f = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function send(method: Method, path: string, init: { body?: unknown; token?: string; signal?: AbortSignal }, accept: string): Promise<Response> {
    const headers: Record<string, string> = { accept };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const token = init.token || opts.token;
    if (token) headers.authorization = `Bearer ${token}`;
    if (token && opts.see) headers['x-rebox-see'] = opts.see;
    return f(`${base}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  }

  async function call<T>(method: Method, path: string, init: { body?: unknown; token?: string; signal?: AbortSignal } = {}): Promise<T> {
    const res = await send(method, path, init, 'application/json');
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) throw new ApiError(res.status, json as ErrorBody | null);
    return json as T;
  }

  type Sig = { signal?: AbortSignal };

  return {
    base,
    /** Any JSON endpoint, for the parts of the app that bring their own types (src/crm/client.ts). */
    request: call,
    /** The body as it is, for saving to a file. */
    async download(path: string): Promise<Blob> {
      const res = await send('GET', path, {}, '*/*');
      if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null)) as ErrorBody | null);
      return res.blob();
    },
    server: (o: Sig = {}) => call<ServerCard>('GET', '/v0/server', o).then(asCard),
    health: (o: Sig = {}) => call<{ ok: boolean; db: boolean }>('GET', '/health', o),
    stats: (o: Sig = {}) => call<Stats>('GET', '/v0/stats', o),
    predicates: (o: Sig = {}) => call<Predicate[]>('GET', '/v0/predicates', o),
    search: (q: string, p: { kind?: string; limit?: number } & Sig = {}) =>
      call<SearchHit[]>('GET', `/v0/search${qs({ q, kind: p.kind, limit: p.limit })}`, p),
    entity: (id: string, o: Sig = {}) => call<EntityResponse>('GET', `/v0/entities/${enc(id)}`, o),
    entities: (ids: string[], o: Sig = {}) =>
      ids.length ? call<EntityRef[]>('GET', `/v0/entities${qs({ ids: ids.join(',') })}`, o) : Promise.resolve([]),
    edges: (id: string, p: { predicate?: string; dir?: 'out' | 'in'; limit?: number; cursor?: string | null } & Sig = {}) =>
      call<{ edges: Fact[]; next: string | null }>(
        'GET',
        `/v0/entities/${enc(id)}/edges${qs({ predicate: p.predicate, dir: p.dir, limit: p.limit, cursor: p.cursor })}`,
        p,
      ),
    timeline: (id: string, p: { limit?: number; cursor?: string | null } & Sig = {}) =>
      call<Timeline>('GET', `/v0/entities/${enc(id)}/timeline${qs({ limit: p.limit, cursor: p.cursor })}`, p),
    wiki: (id: string, o: Sig = {}) => call<Wiki | NoWiki>('GET', `/v0/entities/${enc(id)}/wiki?missing=null`, o),
    generateWiki: (id: string, p: { force?: boolean } = {}) =>
      call<Wiki>('POST', `/v0/entities/${enc(id)}/wiki${qs({ force: p.force ? 'true' : undefined })}`, { body: {} }),
    graph: (q: GraphQuestion, o: Sig = {}) => call<GraphAnswer>('POST', '/v0/graph', { body: q, ...o }),
    evidence: (fact: Fact, offset = 0, o: Sig = {}) =>
      call<{ sources: SourceRecord[]; next: number | null }>('POST', '/v0/evidence', {
        body: { subject: fact.subject.id, predicate: fact.predicate, object: fact.object?.id, value: fact.value, offset }, ...o,
      }),
    resolve: (q: { kind: string; name?: string; keys?: Record<string, string> }, o: Sig = {}) =>
      call<{ status: 'matched' | 'review' | 'unmatched'; id: string | null; candidates: { entity: EntityRef; matched: string[]; conflicts: string[] }[]; ignored: string[] }>('POST', '/v0/resolve', { body: q, ...o }),
    listPreview: (list: string, o: Sig = {}) => call<ListPreview>('POST', '/v0/me/list-share', { body: { list, action: 'preview' }, ...o }),
    shareList: (list: string, revision: string) => call<SharedList & { token: string }>('POST', '/v0/me/list-share', { body: { list, revision, action: 'share' } }),
    revokeList: (list: string) => call<{ revoked: true }>('POST', '/v0/me/list-share', { body: { list, action: 'revoke' } }),
    sharedList: (token: string, o: Sig = {}) => call<SharedList>('POST', '/v0/shared-list', { body: { token }, ...o }),
    query: (q: Query, o: Sig = {}) => call<QueryResult>('POST', '/v0/query', { body: q, ...o }),
    changes: (p: { after?: number; limit?: number } & Sig = {}) =>
      call<{ changes: Change[]; next: number }>('GET', `/v0/changes${qs({ after: p.after, limit: p.limit })}`, p),
    /** The stream of changes after a cursor, or from now on (lib/live.ts reads it). */
    async live(after: string | null, o: Sig = {}): Promise<Response> {
      const res = await send('GET', `/v0/live${qs({ after: after ?? undefined })}`, o, 'text/event-stream');
      if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null)) as ErrorBody | null);
      return res;
    },
    workers: (o: Sig = {}) => call<WorkerSummary[]>('GET', '/v0/workers', o),
    worker: (id: string, o: Sig = {}) => call<WorkerDetail>('GET', `/v0/workers/${enc(id)}`, o),
    /** The token comes back this once. */
    createWorker: (body: { name: string; source: string; layers: string[]; owner: string; description?: string }) =>
      call<{ id: string; token: string }>('POST', '/v0/admin/workers', { body }),
    changeWorker: (id: string, body: { status?: WorkerSummary['status'] }) => call<unknown>('PATCH', `/v0/admin/workers/${enc(id)}`, { body }),
    newWorkerToken: (id: string) => call<{ token: string }>('POST', `/v0/admin/workers/${enc(id)}/token`, { body: {} }),
    timeseries: (
      p: { metric: 'entities' | 'claims'; by: 'kind' | 'worker' | 'layer'; bucket?: 'hour' | 'day'; since?: string } & Sig,
    ) =>
      call<{ buckets: TimeseriesBucket[] }>(
        'GET',
        `/v0/stats/timeseries${qs({ metric: p.metric, by: p.by, bucket: p.bucket, since: p.since })}`,
        p,
      ),

    // ── Views made of blocks (§27) ──
    page: (id: string, o: Sig = {}) => call<PageView>('GET', `/v0/views/${enc(id)}`, o),
    makePage: (space: PageView['space'], body: PageBody) => call<PageView>('POST', '/v0/views', { body: { space, ...body } }),
    savePage: (id: string, body: PageBody) => call<PageView>('PUT', `/v0/views/${enc(id)}`, { body }),
    undoPage: (id: string) => call<PageView>('POST', `/v0/views/${enc(id)}/undo`, { body: {} }),
    deletePage: (id: string) => call<{ deleted: string }>('DELETE', `/v0/views/${enc(id)}`),
    runBlock: (body: { block: PageBlock; tz?: string; cursor?: string }, o: Sig = {}) => call<BlockAnswer | (GraphAnswer & { next?: null })>('POST', '/v0/views/run', { body, ...o }),

    // ── What the server watches for you (§29) ──
    monitors: (o: Sig = {}) => call<{ monitors: Monitor[] }>('GET', '/v0/me/monitors', o),
    startMonitor: (question: FollowQuestion) => call<Monitor>('POST', '/v0/me/monitors', { body: { question } }),
    pauseMonitor: (id: string, paused: boolean) => call<Monitor>('PATCH', `/v0/me/monitors/${enc(id)}`, { body: { paused } }),
    stopMonitor: (id: string) => call<{ deleted: number }>('DELETE', `/v0/me/monitors/${enc(id)}`),
    monitorEvents: (id: string, p: { unread?: boolean; limit?: number; cursor?: string } & Sig = {}) =>
      call<MonitorEvents>('GET', `/v0/me/monitors/${enc(id)}/events${qs({ unread: p.unread ? 'true' : undefined, limit: p.limit, cursor: p.cursor })}`, p),
    markEvents: (id: string, events: string[], read: boolean) => call<Monitor>('POST', `/v0/me/monitors/${enc(id)}/read`, { body: { events, read } }),

    // ── Questions people fill in (docs/TEMPLATES.md) ──
    questions: (o: Sig = {}) => call<{ templates: QuestionTemplate[] }>('GET', '/v0/questions', o),
    fillQuestion: (body: { template: string; question: string; revision: string; values: Record<string, string | number> }, o: Sig = {}) =>
      call<{ request: GraphQuestion; block: PageBlock }>('POST', '/v0/questions/fill', { body, ...o }),
    draftQuestion: (text: string, o: Sig = {}) => call<QuestionDraft>('POST', '/v0/questions/draft', { body: { text }, ...o }),
    questionTemplate: (id: string) => call<Record<string, unknown>>('GET', `/v0/question-templates/${enc(id)}`),
    previewQuestions: (template: unknown) => call<TemplatePreview>('POST', '/v0/admin/question-templates/preview', { body: { template } }),
    installQuestions: (template: unknown, basis: string) => call<{ state: TemplatePreview['state'] }>('POST', '/v0/admin/question-templates', { body: { template, basis } }),

    // ── Your own layers (§16) ──
    writeMine: (layer: string, claims: MyClaim[]) => call<{ written: number; minted: number }>('POST', '/v0/me/claims', { body: { layer, claims } }),
    forgetMine: (layer: string, claims: { subject: string; predicate?: string; object?: string; source_ref?: string }[]) =>
      call<{ deleted: number; entities: number }>('POST', '/v0/me/forget', { body: { layer, claims } }),

    // ── Signing in and accounts (§16 to §18) ──
    startSignIn: (body: { provider: string; return_to: string; challenge: string; invite?: string; connect?: boolean }) =>
      call<{ url: string }>('POST', '/v0/auth/start', { body }),
    finishSignIn: (body: { code: string; verifier: string }) => call<SignedIn | { connected: string }>('POST', '/v0/auth/token', { body }),
    invite: (code: string, o: Sig = {}) => call<InviteOffer>('POST', '/v0/auth/invite', { body: { code }, ...o }),
    join: (body: { code: string; name?: string }) => call<SignedIn>('POST', '/v0/auth/join', { body }),
    setup: (body: { token: string; name: string }) => call<SignedIn>('POST', '/v0/setup', { body }),
    signOut: () => call<{ ok: true }>('POST', '/v0/auth/sign-out'),
    signOutOthers: () => call<{ ok: true; token?: string }>('POST', '/v0/auth/sign-out?others=true'),
    ownSignInLink: () => call<{ link: string; expires_at: string }>('POST', '/v0/me/sign-in-link', { body: {} }),
    me: (o: Sig = {}) => call<Me>('GET', '/v0/me', o),
    renameMe: (name: string) => call<Me>('PATCH', '/v0/me', { body: { name } }),
    assistants: (o: Sig = {}) => call<Assistant[]>('GET', '/v0/me/assistants', o),
    connectAssistant: (body: AssistantChoice) => call<Assistant & { key: string }>('POST', '/v0/me/assistants', { body }),
    /** `request` is what the program put in the address of /connect. */
    assistantRequest: (request: Record<string, string>, o: Sig = {}) => call<AssistantRequest>('POST', '/v0/assistant-requests', { body: { request }, ...o }),
    approveAssistant: (request: Record<string, string>, choice: AssistantChoice) => call<{ go: string }>('POST', '/v0/assistant-requests/approve', { body: { request, choice } }),
    endAssistant: (id: string) => call<{ id: string }>('DELETE', `/v0/me/assistants/${enc(id)}`),
    apps: (o: Sig = {}) => call<AppKey[]>('GET', '/v0/me/apps', o),
    connectApp: (body: AppChoice | { name: string; edits: 'suggest' | 'publish' }) => call<AppKey & { key: string }>('POST', '/v0/me/apps', { body }),
    endApp: (id: string) => call<{ id: string }>('DELETE', `/v0/me/apps/${enc(id)}`),
    upstreams: (o: Sig = {}) => call<{ upstreams: Upstream[] }>('GET', '/v0/upstreams', o),
    follow: (address: string) => call<Upstream>('POST', '/v0/upstreams', { body: { address } }),
    unfollow: (id: string) => call<{ id: string }>('DELETE', `/v0/upstreams/${enc(id)}`),
    setUpstreamKey: (id: string, key: string | null) => call<Upstream>('PUT', `/v0/upstreams/${enc(id)}/key`, { body: { key } }),
    offers: (id: string, entity: string, o: Sig = {}) => call<Offers>('GET', `/v0/upstreams/${enc(id)}/offers?entity=${enc(entity)}`, o),
    send: (id: string, body: { entity: string; keys: string[]; as: 'suggest' | 'publish'; note: string | null; source: string | null }) => call<SentFacts>('POST', `/v0/upstreams/${enc(id)}/send`, { body }),
    sentTo: (id: string, q: { entity?: string }, o: Sig = {}) => call<{ sent: SentFacts[]; next: number | null }>('GET', `/v0/upstreams/${enc(id)}/sent${q.entity ? `?entity=${enc(q.entity)}` : ''}`, o),
    withdrawSent: (id: string, sent: number) => call<SentFacts>('POST', `/v0/upstreams/${enc(id)}/sent/${sent}/withdraw`, { body: {} }),
    connections: (o: Sig = {}) => call<{ connections: Connection[] }>('GET', '/v0/connections', o),
    connect: (link: string, share: Share) => call<Connection>('POST', '/v0/connections', { body: { type: 'calendar', link, share } }),
    shareConnection: (id: string, share: Share) => call<Connection>('PATCH', `/v0/connections/${id}`, { body: { share } }),
    syncConnection: (id: string) => call<Connection>('POST', `/v0/connections/${id}/sync`, { body: {} }),
    disconnect: (id: string) => call<unknown>('DELETE', `/v0/connections/${id}`),
    met: (id: string, o: Sig = {}) => call<{ people: Met[] }>('GET', `/v0/connections/${id}/people`, o),
    addMet: (id: string, emails: string[]) => call<{ added: number }>('POST', `/v0/connections/${id}/people`, { body: { emails } }),
    settings: (o: Sig = {}) => call<GraphSettings>('GET', '/v0/settings', o),
    saveSettings: (body: Partial<Omit<GraphSettings, 'access_locked'>>) => call<GraphSettings>('PATCH', '/v0/settings', { body }),
    savePredicates: (predicates: Predicate[]) => call<unknown>('POST', '/v0/admin/predicates', { body: { predicates } }),
    saveKind: (kind: KindName & { id: string }) => call<unknown>('POST', '/v0/admin/kinds', { body: kind }),
    accounts: (o: Sig = {}) => call<Account[]>('GET', '/v0/admin/users', o),
    changeAccount: (id: string, body: { role?: GraphRole; status?: Account['status'] }) =>
      call<Omit<Account, 'sign_ins'>>('PATCH', `/v0/admin/users/${enc(id)}`, { body }),
    endToken: (id: string) => call<{ id: string; has_token: false }>('DELETE', `/v0/admin/users/${enc(id)}/token`),
    signInLink: (id: string) => call<{ link: string; expires_at: string }>('POST', `/v0/admin/users/${enc(id)}/sign-in-link`, { body: {} }),
    securityLog: (p: { action?: string; before?: number | null } & Sig = {}) =>
      call<{ events: SecurityEvent[]; next: number | null }>('GET', `/v0/admin/log${qs({ action: p.action, before: p.before })}`, p),
    invites: (o: Sig = {}) => call<Invite[]>('GET', '/v0/admin/invites', o),
    createInvite: (body: { role: GraphRole; email?: string; uses?: number }) => call<Invite & { link: string }>('POST', '/v0/admin/invites', { body }),
    cancelInvite: (id: string) => call<{ ok: true }>('POST', `/v0/admin/invites/${enc(id)}/cancel`, { body: {} }),

    // ── Changing the public graph (§19, §20) ──
    /** Changes the public graph, or what a private space says (CONTRACTS §19, §21). */
    edit: (body: EditBody, space?: 'team' | 'me') =>
      call<{ published: true; entities: Record<string, string>; action: string | null } | { published: false; suggestion: Suggestion }>('POST', space ? `/v0/crm/${space}/edits` : '/v0/edits', { body }),
    /** Whether entries of another graph are here already, as far as everyone or a private space can see. */
    match: (entries: { kind: string; name: string | null; keys: Record<string, string[]> }[], space?: 'team' | 'me') =>
      call<{ entries: { same: EntityRef | null; named: EntityRef[]; review?: true }[] }>('POST', space ? `/v0/crm/${space}/match` : '/v0/match', { body: { entries } }),
    /** Takes entries out of a private space, and deletes the ones only it knew. */
    removeFrom: (space: 'team' | 'me', ids: string[]) => call<{ deleted: number }>('POST', `/v0/crm/${space}/entries/remove`, { body: { ids } }),
    undo: (action: string) => call<{ action: string; kept?: number }>('POST', `/v0/edits/${enc(action)}/undo`, { body: {} }),
    history: (id: string, p: { before?: string | null } & Sig = {}) =>
      call<{ events: HistoryEvent[]; next: string | null }>('GET', `/v0/entities/${enc(id)}/history${qs({ before: p.before })}`, p),
    reportDuplicate: (id: string, of: string, note?: string) =>
      call<{ review_id: number }>('POST', `/v0/entities/${enc(id)}/duplicate`, { body: { of, ...(note ? { note } : {}) } }),
    suggestions: (p: { status?: Suggestion['status']; before?: string | null } & Sig = {}) =>
      call<{ suggestions: Suggestion[]; next: string | null }>('GET', `/v0/suggestions${qs({ status: p.status, before: p.before })}`, p),
    accept: (id: number) => call<Suggestion & { action: string | null }>('POST', `/v0/suggestions/${id}/accept`, { body: {} }),
    decline: (id: number, reason?: string) => call<Suggestion>('POST', `/v0/suggestions/${id}/decline`, { body: reason ? { reason } : {} }),
    proposals: (o: Sig = {}) => call<{ proposals: Proposal[]; next: string | null }>('GET', '/v0/me/proposals?limit=100', o),
    approveProposal: (id: number, body: { changes: number[]; taken_down?: true }) =>
      call<{ proposal: Proposal; published: boolean; action?: string | null }>('POST', `/v0/me/proposals/${id}/approve`, { body }),
    declineProposal: (id: number, changes: number[]) => call<Proposal>('POST', `/v0/me/proposals/${id}/decline`, { body: { changes } }),
    withdraw: (id: number) => call<Suggestion>('POST', `/v0/suggestions/${id}/withdraw`, { body: {} }),
    askRemoval: (id: string, reason: string) => call<{ id: number }>('POST', `/v0/entities/${enc(id)}/removal-request`, { body: { reason } }),
    removals: (p: { status?: Removal['status'] } & Sig = {}) => call<Removal[]>('GET', `/v0/removals${qs({ status: p.status })}`, p),
    dismissRemoval: (id: number) => call<{ ok: true }>('POST', `/v0/removals/${id}/dismiss`, { body: {} }),
    takeDown: (id: string, reason: string) => call<{ removal_id: number; claims: number }>('POST', `/v0/entities/${enc(id)}/remove`, { body: { reason } }),
    keepOut: (id: number) => call<{ ok: true }>('POST', `/v0/removals/${id}/keep-out`, { body: {} }),
    liftRemoval: (id: number) => call<{ ok: true }>('POST', `/v0/removals/${id}/lift`, { body: {} }),

    templates: (o: Sig = {}) => call<Template[]>('GET', '/v0/templates', o),
    applyTemplate: (body: { id: string; sample: boolean }) => call<{ sample_facts: number }>('POST', '/v0/admin/template', { body }),
    removeSample: () => call<{ removed: number; kept: number }>('DELETE', '/v0/admin/sample'),

    // ── Admin (§7) ──
    review: (status: ReviewItem['status'] = 'open', o: Sig = {}) =>
      call<ReviewItem[]>('GET', `/v0/review${qs({ status })}`, o),
    merge: (body: { from: string; into: string; review_id?: number | null }) =>
      call<{ merged: { from: string; into: string }; review_id: number | null; seq: number }>('POST', '/v0/admin/merge', { body }),
    split: (id: string) =>
      call<{ split: { id: string; from: string }; seq: number }>('POST', '/v0/admin/split', { body: { id } }),
    dismiss: (reviewId: number) =>
      call<ReviewItem>('POST', `/v0/admin/review/${enc(String(reviewId))}/dismiss`, { body: {} }),
    /** Who a held person is: one of the candidates, or null for somebody new. */
    settleHeld: (heldId: number, entity: string | null) =>
      call<HeldPerson>('POST', `/v0/admin/held/${enc(String(heldId))}`, { body: { entity } }),
  };
}

export type Client = ReturnType<typeof createClient>;

export const isRedirect = (r: EntityResponse): r is { redirect: string; entity: EntityView } => 'redirect' in r;

export const api: Client = createClient();
