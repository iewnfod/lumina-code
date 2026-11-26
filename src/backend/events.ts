import type {ChatAssistantMessage} from "./chatMessages.ts";
import type {
    FormAnswer,
    FormRequest,
    PermissionDecision,
    PermissionRequest,
    SessionModelRef,
    ShellInfo,
    ToolContentPiece,
    UserMessageFile,
} from "./types.ts";

/**
 * THE EVENT VOCABULARY — every bus event the frontend consumes and its
 * payload (docs/BACKEND_CONTRACT.md §4). `EventMap` is the table;
 * `BackendEvent` (bottom of this file) is the discriminated union handlers
 * receive, so an `event.type` comparison narrows `event.data` for free.
 *
 * An adapter converts its wire frames into `BackendEvent`s and DROPS every
 * frame whose type is not in `EVENT_TYPES`: adding a consumed event means
 * adding it here first (the compile-time check below keeps the table and the
 * runtime list in lockstep).
 */

/** Payload shapes of the bus frames the frontend consumes (payload under
 * `data`). Only the fields the UI reads are declared.
 */
export interface EventMap {
    "session.created": {sessionID: string};
    "session.updated": {sessionID: string};
    /** The session's agent ("mode") was switched — from the composer, or
     *  by the model itself through the plan_mode tool (no marker message
     *  is persisted for agent switches, unlike model switches; consumers
     *  patch the session's agent field). `previous` is absent on the
     *  first selection. */
    "session.agent.selected": {sessionID: string; agent: string; previous?: string};
    /** The session's model was switched. The switch's commit also persists
     *  a `model-switched` marker message, but the event carries no message
     *  frame — consumers re-pull the newest page to pick it up (see
     *  useSessionMessages). `previous` is absent on the first selection. */
    "session.model.selected": {sessionID: string; model: SessionModelRef; previous?: SessionModelRef};
    "session.deleted": {sessionID: string};
    "session.renamed": {sessionID: string; title: string};
    /** A prompt was admitted to the session's PERSISTED inbox (fires at POST
     *  time — parking, not delivery). `item.delivery` (curl-verified on the
     *  wire; absent only on servers older than the field) splits the UI:
     *  `"queue"` rows are the QUEUED prompts — they render above the
     *  composer (promptQueue.ts) and are EXCLUDED from the transcript;
     *  `"steer"` rows (the server's default for a delivery-less POST, i.e.
     *  this client's normal sends while idle, or another client steering)
     *  render as the transcript's ghost bubble under the inboxID. */
    "session.inbox.enqueued": {
        sessionID: string;
        inboxID: string;
        item: {type: string; delivery?: string; payload?: {text?: string; files?: UserMessageFile[]}};
    };
    /** A pending inbox row was DELIVERED — promoted into the transcript as
     * a real message (server v2.0.11; curl-verified wire shape). For queue
     * rows this is the moment the parked prompt starts executing: the run
     * that consumed it opens its first step right after. The persisted
     * message keeps the row's id (the inboxID), so a client that rendered
     * the row (queue list or ghost bubble) can adopt it in place. No
     * content rides the event — readers take the text/files from the row
     * they already hold (the queued-prompt store) or re-pull the newest
     * message page. A delivered row never fires `session.inbox.cancelled`
     * (delivery consumes the row inside an uninterruptible transaction). */
    "session.inbox.delivered": {sessionID: string; inboxID: string};
    /** A pending inbox row was cancelled (server v2.0.11: the interrupt
     * sweep's DELETE, or another client's cancel). The row's ghost bubble
     * — rendered at enqueued time under the inboxID — must leave the
     * transcript (messageStore drops it by id). A PROMOTED (delivered)
     * message never fires this: delivery consumes the row inside an
     * uninterruptible transaction, so cancellation and delivery are
     * mutually exclusive server-side. */
    "session.inbox.cancelled": {sessionID: string; inboxID: string};
    "session.execution.started": {sessionID: string};
    "session.execution.succeeded": {sessionID: string};
    "session.execution.failed": {sessionID: string};
    "session.step.started": {
        sessionID: string;
        assistantMessageID: string;
        agent: string;
        model: SessionModelRef;
        started?: number;
    };
    "session.step.ended": {
        sessionID: string;
        assistantMessageID: string;
        finish?: string;
        /** The step's own usage — patch onto the message (the official
         *  client does the same; this is what its context meter reads). */
        cost?: number;
        tokens?: ChatAssistantMessage["tokens"];
    };
    "session.text.started": {sessionID: string; assistantMessageID: string; ordinal: number};
    "session.text.delta": {sessionID: string; assistantMessageID: string; ordinal: number; delta: string};
    "session.text.ended": {sessionID: string; assistantMessageID: string; ordinal: number; text: string};
    "session.reasoning.started": {sessionID: string; assistantMessageID: string; ordinal: number};
    "session.reasoning.delta": {sessionID: string; assistantMessageID: string; ordinal: number; delta: string};
    "session.reasoning.ended": {sessionID: string; assistantMessageID: string; ordinal: number; text: string};
    "session.tool.input.started": {sessionID: string; assistantMessageID: string; id: string; name: string};
    "session.tool.input.ended": {sessionID: string; assistantMessageID: string; id: string; text: string};
    "session.tool.called": {sessionID: string; assistantMessageID: string; id: string; input?: unknown};
    /** Mid-run metadata nudge — verified live on v2.0.11: the ONLY bus
     *  signal carrying a subagent's child `metadata.sessionID` while the
     *  parent's tool part is still running (fires at spawn; foreground
     *  and background). A foreground shell's progress also carries
     *  `metadata.shellID` its settled state will NOT keep (only
     *  background shells do) — see messageStore's scoped merge. */
    "session.tool.progress": {sessionID: string; assistantMessageID: string; id: string; metadata?: Record<string, unknown>};
    "session.tool.success": {
        sessionID: string;
        assistantMessageID: string;
        id: string;
        content?: ToolContentPiece[];
        metadata?: Record<string, unknown>;
    };
    "session.tool.error": {
        sessionID: string;
        assistantMessageID: string;
        id: string;
        error?: unknown;
    };
    /** v2.0.11 wire name for tool failure — the SDK/app previously
     *  listened for "session.tool.error", which this server never emits.
     *  Both are handled; payload shape is identical. */
    "session.tool.failed": {
        sessionID: string;
        assistantMessageID: string;
        id: string;
        error?: unknown;
        executed?: boolean;
    };
    /** v2.0.11 wire name for a failed step (e.g. the run was interrupted
     *  by dismissing a question) — no `session.step.ended` follows. */
    "session.step.failed": {
        sessionID: string;
        assistantMessageID: string;
        error?: {type?: string; message?: string};
        rawFinish?: string;
        cost?: number;
        tokens?: ChatAssistantMessage["tokens"];
    };
    /** The run stopped without succeeding/failing (dismissed question,
     *  stop button, shutdown). Clears the busy indicator. */
    "session.execution.interrupted": {sessionID: string; reason?: string};
    /** A staged revert was committed (server v2.0.11): `to` is the
     *  boundary message id — it AND everything after it are gone from
     *  the session. The server emits no per-message removal events;
     *  consumers drop the range locally (messageStore.dropFromBoundary,
     *  the same rule the official TUI applies). */
    "session.revert.committed": {sessionID: string; to: string};
    "session.usage.updated": {
        sessionID: string;
        cost?: number;
        tokens?: ChatAssistantMessage["tokens"];
    };
    /** Server v2.0.11 asks for approval over the permission system (the
     *  SDK's "permission.v2.asked" name is not what's on the wire). */
    "permission.asked": PermissionRequest;
    "permission.replied": {
        sessionID: string;
        requestID: string;
        reply: PermissionDecision;
    };
    /** The question tool surfaces as a form (there is no /api/question on
     *  this server generation — questions ride the form system, see the
     *  OpenCode adapter's requests domain). */
    "form.created": {form: FormRequest};
    "form.replied": {id: string; sessionID: string; answer?: FormAnswer};
    "form.cancelled": {id: string; sessionID: string};
    /** Credential store changed (key connected, credential removed or
     *  activated). Payload is EMPTY on this server generation — consumers
     *  must re-fetch /api/integration + the model catalog. */
    "credential.updated": Record<string, never>;
    /** A config document changed and was hot-reloaded (providers, models,
     *  agents…). Payload is EMPTY — re-fetch whatever reads config. */
    "config.updated": Record<string, never>;
    /** The plugin registry changed (server v2.0.11; fires after a config
     *  write reloads plugins). Payload is EMPTY — re-fetch /api/plugin. */
    "plugin.updated": Record<string, never>;
    /** One MCP server's status flipped (connected/pending/disabled/
     *  failed/needs_auth — including via a config write's hot reload).
     * `server` is the config name; re-fetch or patch /api/mcp. */
    "mcp.status.changed": {server: string};
    /** A shell command spawned (GLOBAL event — no sessionID envelope;
     * `info.metadata.sessionID` ties it to its session). */
    "shell.created": {info: ShellInfo};
    /** A shell command reached a terminal status (GLOBAL; carries the id
     * only — consumers match it against the shells they know). */
    "shell.exited": {id: string; exit?: number; status: string};
}

/** Every event type in {@link EventMap} — the runtime twin of the table's
 *  keys; what an adapter checks a wire frame's type against. */
export const EVENT_TYPES = [
    "session.created",
    "session.updated",
    "session.agent.selected",
    "session.model.selected",
    "session.deleted",
    "session.renamed",
    "session.inbox.enqueued",
    "session.inbox.delivered",
    "session.inbox.cancelled",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.step.started",
    "session.step.ended",
    "session.text.started",
    "session.text.delta",
    "session.text.ended",
    "session.reasoning.started",
    "session.reasoning.delta",
    "session.reasoning.ended",
    "session.tool.input.started",
    "session.tool.input.ended",
    "session.tool.called",
    "session.tool.progress",
    "session.tool.success",
    "session.tool.error",
    "session.tool.failed",
    "session.step.failed",
    "session.execution.interrupted",
    "session.revert.committed",
    "session.usage.updated",
    "permission.asked",
    "permission.replied",
    "form.created",
    "form.replied",
    "form.cancelled",
    "credential.updated",
    "config.updated",
    "plugin.updated",
    "mcp.status.changed",
    "shell.created",
    "shell.exited",
] as const;

/** Compile-time proof that {@link EVENT_TYPES} and {@link EventMap} name the
 *  SAME events — a type on one side without the other fails the build. */
export type EventTypesMatchEventMap =
    [Exclude<keyof EventMap, typeof EVENT_TYPES[number]>, Exclude<typeof EVENT_TYPES[number], keyof EventMap>] extends [never, never]
        ? true
        : never;

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(EVENT_TYPES);

/** Whether `type` names an event the frontend consumes. */
export function isEventType(type: string): type is keyof EventMap {
    return EVENT_TYPE_SET.has(type);
}

/** One bus frame as handlers receive it: `type` discriminates which payload
 *  `data` carries. */
export type BackendEvent = {
    [K in keyof EventMap]: {type: K; data: EventMap[K]};
}[keyof EventMap];

export type BackendEventHandler = (event: BackendEvent) => void;
