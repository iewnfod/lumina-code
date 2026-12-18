/**
 * Backend domain types — the frontend's OWN vocabulary for what an agent
 * runtime produces (docs/BACKEND_CONTRACT.md §3). The `Backend` interface
 * (backend.ts) is typed against these and an adapter is responsible for
 * producing them, so a server's wire drift is absorbed in the adapter and
 * never reaches the domain layer.
 *
 * The shapes were first observed on OpenCode v2.0.x and its adapter still
 * passes them through unchanged. Per-type comments citing an endpoint or a
 * server version record where a shape CAME FROM — not what consumers may
 * assume. Field names are deliberately not renamed: they are just names, and
 * a second backend can adopt them as they are.
 */
import type {ChatMessage} from "./chatMessages.ts";

/** Message page size — a contract PAGING rule (docs/BACKEND_CONTRACT.md
 *  §5.2), so it lives with the contract types: pages are newest-first with
 *  this many rows, and messageStore's pagination-exhaustion rule reads it
 *  (a page shorter than this has reached the session's beginning — the
 *  cursor alone never says "no more"). OpenCode's endpoint caps `limit` at
 *  200, which is where the number comes from. */
export const MESSAGES_PAGE_SIZE = 200;

export interface SessionTime {
    created: number;
    updated: number;
}

/** GET /api/info response (live-verified v2.0.11): the server's own
 *  identity report — the About pane's version source. The endpoint also
 *  carries pid/urls/paths; only the version is consumed. */
export interface BackendInfo {
    version: string;
}

export interface SessionModelRef {
    id: string;
    providerID: string;
    variant?: string;
}

/** One thinking-depth variant of a model ("none" | "low" | "high" | "max" | …). */
export interface ModelVariant {
    id: string;
}

/** `GET /api/agent` entry — the selectable "modes" (build/plan/…). */
export interface AgentInfo {
    id: string;
    name?: string;
    description?: string;
    /** "primary" modes are user-selectable; "subagent" ones are internal. */
    mode: "primary" | "subagent" | string;
    hidden?: boolean;
}

/** `GET /api/provider` entry — an active model provider. */
export interface ProviderInfo {
    id: string;
    name?: string;
    /** "auto" (activated by credentials) | "enabled" (always on). */
    activation?: string;
    settings?: {apiKey?: string; [key: string]: unknown};
}

/** `GET /api/model` entry. */
export interface ModelInfo {
    id: string;
    modelID: string;
    providerID: string;
    name?: string;
    family?: string;
    variants?: ModelVariant[];
    capabilities?: {
        tools?: boolean;
        input?: string[];
        output?: string[];
    };
    status?: string;
    enabled?: boolean;
    limit?: {context?: number; output?: number};
    released?: number;
}

/** `GET /api/project` entry — a known working directory. */
export interface ProjectInfo {
    id: string;
    canonical: string;
    vcs?: string;
    time?: {created?: number; updated?: number};
}

/** An attachment staged in the composer (data-URI form). */
export interface ComposerAttachment {
    id: string;
    name: string;
    mime: string;
    size: number;
    /** data:… URI — posted as the prompt's `files[].uri`. */
    uri: string;
}

/** A workspace file referenced via `@` in the composer — posted as a
 *  `file://` URI on the prompt's `files[]`, so the model reads the real
 *  file instead of inlined content. */
export interface ComposerFileRef {
    /** Absolute path (as `/api/find/file` returns it). */
    path: string;
}

/** A file riding a prompt. A `file://` URI points the backend at the real
 *  file on disk; a data URI carries the bytes inline. A type ALIAS on
 *  purpose, not an interface: only a literal type carries the implicit index
 *  signature that lets a prompt file land in a `UserMessageFile[]` (the
 *  optimistic bubble's files). */
export type PromptFile = {
    uri: string;
    name: string;
};

/** A composer file reference as it rides a prompt's `files[]` — a `file://`
 *  URI points the backend at the real file on disk. */
export function fileRefToPromptFile(ref: ComposerFileRef): PromptFile {
    const base = ref.path.split("/").pop() ?? ref.path;
    return {uri: `file://${ref.path}`, name: base};
}

/** `GET /api/command` entry — a user-defined slash command. */
export interface CommandInfo {
    name: string;
    description?: string;
    agent?: string;
    template: string;
}

/** A slash-command submission in flight: the compact `/name args` form
 *  the composer parsed. The server stores (and enqueues) the EXPANDED
 *  template, so the compact form rides alongside via the pending-command
 *  registry (opencode/pendingCommands.ts) and is stamped onto the user
 *  message for display. */
export interface PendingCommand {
    name: string;
    arguments: string;
}

/** A pending permission request (`permission.asked` payload shape —
 *  verified against server v2.0.11: the event carries the v1 NAME with
 *  the v2 `action`/`resources` payload; the SDK's `permission.v2.asked`
 *  + `patterns` shapes never appear on the wire). */
export interface PermissionRequest {
    id: string; // "per_…"
    sessionID: string;
    /** What it wants to do: "external_directory" | "bash" | "edit" | … */
    action: string;
    /** What it wants to act on: paths, commands, URLs… */
    resources: string[];
    metadata?: Record<string, unknown>;
    /** Set when a tool call triggered the request. */
    source?: {type: "tool"; messageID: string; id: string};
}

/** One permission rule from an opencode.json `permissions` array — the
 * server evaluates every tool call against the ordered merged ruleset
 * (last match wins; no match → ask, though the built-in base policy
 * starts with `* / * → allow`). */
export interface PermissionRule {
    action: string;
    resource: string;
    effect: "allow" | "deny" | "ask";
}

/** The user's answer to a permission request. */
export type PermissionDecision = "once" | "always" | "reject";

/** A durable project-scoped allow rule the user created by answering a
 * permission request with "always" (`GET /api/permission/saved`, verified
 * against server v2.0.11). The server derives `resource` from the request's
 * proposed patterns: shell asks save a command prefix (`cat *`), external
 * directory asks save the canonical boundary (`/home/…/ref/*`). These rules
 * cover a configured `ask` but NEVER a configured `deny`, and survive
 * restarts — the only way to revoke one is `DELETE /api/permission/saved/{id}`
 * (this server generation has no PATCH). */
export interface SavedPermission {
    id: string; // "psv_…"
    /** Which project the rule belongs to (matches `ProjectInfo.id`). */
    projectID: string;
    action: string;
    resource: string;
    time: {created: number; updated: number};
}

/** One selectable choice of a form field. */
export interface FormFieldOption {
    value: string;
    label: string;
    description?: string;
}

/** One field of a form the server asks the user to fill. Union of the
 *  field kinds the real server's Form schema defines; the question tool
 *  only emits `string` (with options) and `multiselect` today — both
 *  with `custom: true` ("or type your own answer"). */
export type FormField = {
    key: string;
    title?: string;
    description?: string;
    required?: boolean;
    /** Visibility condition against another field's current value. */
    when?: {key: string; op: "eq" | "neq"; value: string | number | boolean}[];
} & (
    | {type: "string"; options?: FormFieldOption[]; placeholder?: string; default?: string; custom?: boolean}
    | {type: "multiselect"; options: FormFieldOption[]; custom?: boolean; default?: string[]}
    | {type: "boolean"; default?: boolean}
    | {type: "number" | "integer"; default?: number; minimum?: number; maximum?: number}
    | {type: "external"; url: string}
);

/** A pending form (`form.created` payload's `form` field). The question
 *  tool's forms carry `metadata.kind === "question"`. */
export interface FormRequest {
    id: string; // "frm_…"
    sessionID: string;
    title: string;
    metadata?: Record<string, unknown>;
    fields: FormField[];
}

/** A form answer: one value per field key. */
export type FormAnswer = Record<string, string | number | boolean | string[]>;

/** A file attachment as it rides on a user message (server-normalized). */
export interface UserMessageFile {
    name?: string;
    mime?: string;
    /** Bare base64 (no data: prefix) when the server inlined the content. */
    data?: string;
    [key: string]: unknown;
}

/** Raw shape of `GET /api/session/{id}/message` — NOT envelope-unwrapped
 *  (the `data` here is the payload itself; unwrapping would lose `cursor`).
 *  The server nulls (not omits) spent cursor fields on the wire. */
export interface MessagesPage {
    data?: ChatMessage[];
    cursor?: {previous?: string | null; next?: string | null};
}

/** One PENDING row of `GET /api/session/{id}/inbox` (server v2.0.11): a
 *  prompt parked as `steer` or `queue` that no step boundary has promoted
 *  into the live turn yet. `type` is "user" | "synthetic" | "compaction" |
 *  "move"; `delivery` is "steer" | "queue". Rows are PERSISTED (the
 *  `session_pending` sqlite table, ordered by `enqueued_seq` — the wire
 *  list arrives in send order), which is what makes the queue visible to
 *  every client of the server (desktop windows + the mobile app): the
 *  queued-prompt store is a mirror of these rows, see promptQueue.ts.
 *  `payload` (user rows: text + files) was curl-verified live — the POST
 *  response carries the SAME row shape (including `id` + `delivery`), so
 *  the optimistic queue row can adopt the server id straight from it. */
export interface SessionInboxItem {
    id: string;
    sessionID?: string;
    type: string;
    delivery: string;
    time?: {created?: number};
    payload?: {text?: string; files?: UserMessageFile[]};
}

// --- Workspace activity (stats card) — verified against server v2.0.11 ---
//
// The stats card's Changes section is WORKSPACE truth, not session truth:
// `GET /api/session/{id}/diff` compares the snapshot trees recorded around
// a session's model steps — the whole worktree over a TIME WINDOW — so
// edits made by any other session in the same project leak in (two
// sessions share one physical worktree and one snapshot repository).
// Instead the card reads `GET /api/vcs/diff?mode=working` (HEAD vs the
// working copy, untracked files included as "added"), location-scoped by
// the directory. Same FileDiff.Info shape as the session endpoint.

/** `GET /api/vcs/diff` entry — one changed file (server `FileDiff.Info`).
 *  Also the shape of `GET /api/session/{id}/diff` (per-turn snapshot diff,
 *  see the `turnDiff` contract method). */
export interface WorkspaceDiffEntry {
    file: string;
    /** Unified-diff patch text (hunk context = the server's default). */
    patch: string;
    additions: number;
    deletions: number;
    status: "added" | "deleted" | "modified" | string;
}

/** `GET /api/shell` entry — one shell command. The list endpoint returns
 * RUNNING shells only (exited ones stay readable via get/output until the
 * server evicts them); `metadata.sessionID` ties a shell to the session
 * whose tool spawned it. Shells are location-scoped — pass the session's
 * directory as `location[directory]` when it differs from the server cwd. */
export interface ShellInfo {
    id: string; // "sh_…"
    status: "running" | "exited" | "timeout" | "killed" | string;
    command: string;
    cwd: string;
    shell: string;
    /** File capturing the combined stdout+stderr. */
    file: string;
    pid?: number;
    exit?: number;
    metadata?: Record<string, unknown>;
    time?: {started?: number; completed?: number};
}

/** `GET /api/shell/{id}/output` — one page of the file-backed output;
 * `cursor` walks forward and equals `size` once caught up. */
export interface ShellOutput {
    output: string;
    cursor: number;
    size: number;
    truncated: boolean;
}

export interface AgentSession {
    id: string;
    /** Auto-generated until the server retitles (session.renamed). */
    title?: string;
    projectID: string;
    /** Set on subagent-spawned child sessions; roots (user-initiated) have none. */
    parentID?: string;
    /** Free-form markers. Lumina Code's tools plugin stamps
     * `{source: "lumina-tools", tool: …}` on its transient helper
     * sessions (the vision delegation) — the sidebar filters them out
     * and useSessions deletes them once idle (the plugin API on v2.0.11
     * has no session delete). */
    metadata?: Record<string, unknown>;
    directory?: string;
    location?: {directory?: string; workspace?: string};
    agent?: string;
    model?: SessionModelRef;
    time?: SessionTime;
    cost?: number;
    tokens?: {
        input: number;
        output: number;
        reasoning: number;
        cache: {read: number; write: number};
    };
}

/** A session list as {@code Backend.listSessions} returns it. */
export interface SessionList {
    sessions: AgentSession[];
    /** False when the list MAY be cut off (a bounded storage read). No
     *  client may reconcile destructively against an incomplete list —
     *  docs/BACKEND_CONTRACT.md §5.3. */
    complete: boolean;
}

/** The body of a session creation ({@code Backend.createSession}). */
export interface SessionCreateBody {
    title?: string;
    /** The session's working directory. */
    directory?: string;
    /** Free-form markers, stamped at creation. Create-only on OpenCode
     *  (docs/BACKEND_CONTRACT.md §8, quirk 7). */
    metadata?: Record<string, unknown>;
    /** Pin the session to an agent. The definition must already exist on the
     *  backend — an unknown id is not validated at creation. */
    agent?: string;
    /** Pin the session's model. */
    model?: {providerID: string; modelID: string};
}

/** Usage snapshot for one session — seeded from `GET /api/session`
 *  (`AgentSession.tokens`/`cost`) and live-patched by the
 *  `session.usage.updated` event, which carries the same cumulative
 *  totals (verified against server v2.0.11: it reads the session's
 *  stored aggregates and publishes them whole). */
export interface SessionUsage {
    tokens?: AgentSession["tokens"];
    cost?: number;
}

// --- Session stats (`GET /api/experimental/session/stats`, v2.0.11) ---

/** Token totals of one stats bucket (same shape as
 *  `AgentSession.tokens`). */
export interface StatTokens {
    input: number;
    output: number;
    reasoning: number;
    cache: {read: number; write: number};
}

/** One model's share of a stats window — an entry of
 *  `SessionStatsInfo.models`. */
export interface ModelUsageStat {
    model: SessionModelRef;
    steps: number;
    tokens: StatTokens;
    cost: number;
}

/** The stats endpoint's payload (curl-verified against server v2.0.11):
 *  aggregate local session activity + usage for a `from`/`to` window,
 *  grouped per model in `models[]` (the pie/line charts' source — see
 *  settings/usageOverview.ts). `activity[]` carries whole-range steps
 *  per DAY with NO model split, so a per-model time series is assembled
 *  client-side from day-window queries. Experimental route — re-verify
 *  the shape on server bumps. */
export interface SessionStatsInfo {
    range: {from: number; to: number};
    sessions: number;
    subagents: number;
    prompts: number;
    steps: number;
    tokens: StatTokens;
    cost: number;
    tools: {
        mode: "none" | "summary" | "detail";
        totals?: {calls: number; succeeded: number; failed: number; unfinished: number};
    };
    activeDays: number;
    streak: number;
    activity: {date: string; steps: number}[];
    models: ModelUsageStat[];
}

/** One piece of a tool result. Text is the common case
 *  (`content: [{type:"text", text}]`); a tool may also attach a file
 *  (`{type:"file", uri, mime, name?}` — the server's Tool.FileContent
 *  shape, e.g. web_screenshot's picture as a data URI). A file piece has
 *  no `text`, which is why every reader filters on `type` first. */
export interface ToolContentPiece {
    type: string;
    text: string;
    /** A file piece: a data URI (the bytes inline) or a reference. */
    uri?: string;
    mime?: string;
    name?: string;
}

export interface ToolState {
    status: "pending" | "running" | "completed" | "error";
    input?: unknown;
    content?: ToolContentPiece[];
    /** Tool-result metadata: background shells carry `shellID`, subagents
     *  `sessionID`, and a completed patch-family call `files` — the
     *  server's per-file unified diffs (real line numbers, add/delete
     *  status); see toolDiff.ts's toolPatchFiles. */
    metadata?: Record<string, unknown>;
    error?: unknown;
}

/**
 * The transcript's message view model (ChatMessage family, part types,
 * type guards) lives in chatMessages.ts — split out because it carries
 * LOCAL-ONLY optimistic-UI fields; re-exported here so consumers import the
 * whole family from either file (§3.2 single source).
 */
export * from "./chatMessages.ts";
