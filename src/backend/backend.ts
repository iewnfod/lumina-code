import type {
    AgentInfo,
    AgentSession,
    BackendInfo,
    CommandInfo,
    FormAnswer,
    FormRequest,
    MessagesPage,
    ModelInfo,
    PermissionDecision,
    PermissionRequest,
    ProjectInfo,
    PromptFile,
    ProviderInfo,
    SavedPermission,
    SessionCreateBody,
    SessionInboxItem,
    SessionList,
    SessionModelRef,
    SessionStatsInfo,
    ShellInfo,
    ShellOutput,
    WorkspaceDiffEntry,
} from "./types.ts";

/**
 * THE BACKEND CONTRACT — what Lumina Code's frontend needs from an agent
 * runtime, in the frontend's own vocabulary (docs/BACKEND_CONTRACT.md is the
 * prose twin of this file: per-method consumers, the rules a backend must
 * honor, and the register of what is still OpenCode-shaped).
 *
 * Everything above the adapter depends on `Backend` and on nothing else: the
 * stores, hooks and components never see a wire type, an endpoint path or a
 * server quirk. `src/backend/opencode/` holds the first implementation; a
 * second backend implements the same interface.
 *
 * SHAPE: one interface per domain, composed into ONE FLAT `Backend` — a call
 * site reads `api.sendPrompt(…)`, never `api.sessions.sendPrompt(…)`. There
 * is deliberately no capability flag and no backend registry: exactly one
 * backend is connected at a time and the composition root (App.tsx) picks it.
 * `VcsBackend` is the one domain a backend may lack; its two methods are
 * allowed to reject, and the dev-mode branch picker is the only consumer.
 */

/** Liveness and identity of the connected backend. */
export interface InfoBackend {
    /** Liveness probe: resolves when the backend answers, rejects otherwise.
     *  The reply's body is irrelevant — keep the request as small as the
     *  backend allows (the mobile route runs it every 30s). */
    ping(): Promise<void>;
    /** The backend's own version report. */
    info(): Promise<BackendInfo>;
    /** The backend process's working directory — where directory browsing
     *  starts. */
    getLocation(): Promise<{directory?: string}>;
}

/** Sessions, prompts, the pending-input inbox and edit-last-message. */
export interface SessionBackend {
    /** Every session the backend lists, newest-updated first (subagent
     *  children included — callers filter on `parentID`). */
    listSessions(): Promise<SessionList>;
    /** Sessions with an execution in flight — `{sessionId: {type}}`, empty
     *  when idle. Seeds busy state that predates the event stream. */
    listActiveSessions(): Promise<Record<string, {type: string}>>;
    createSession(body?: SessionCreateBody): Promise<AgentSession>;
    deleteSession(sessionId: string): Promise<void>;
    /** Broadcast as `session.renamed`. */
    renameSession(sessionId: string, title: string): Promise<void>;
    /** One page of the transcript, newest first; `cursor` walks toward
     *  older pages (the paging rule: docs/BACKEND_CONTRACT.md §5.2). */
    listMessagesPage(sessionId: string, cursor?: string): Promise<MessagesPage>;
    /** Send a prompt; the reply streams over the event bus. `delivery`:
     *  `"steer"` joins a running turn at its next step boundary (the
     *  default), `"queue"` parks the prompt as a fresh turn behind the
     *  running one. */
    sendPrompt(
        sessionId: string,
        text: string,
        files?: PromptFile[],
        delivery?: "steer" | "queue",
    ): Promise<unknown>;
    /** Stop the running execution. Resolves true when one was interrupted.
     *  Pending inbox rows are NOT touched (§5.8). */
    interruptSession(sessionId: string): Promise<boolean>;
    /** The session's PENDING input rows (queued + steered), in send order. */
    listSessionInbox(sessionId: string): Promise<SessionInboxItem[]>;
    /** Cancel one pending input row; a no-op on an already-delivered row. */
    cancelSessionInbox(sessionId: string, inboxID: string): Promise<void>;
    /** Edit-last-message, step 1: stage a boundary at a user message. The
     *  file changes of the turns AFTER the boundary are undone immediately;
     *  an executing session refuses (409). */
    stageSessionRevert(sessionId: string, messageID: string): Promise<unknown>;
    /** Step 2a: abandon the staged revert and re-apply the undone files. */
    clearSessionRevert(sessionId: string): Promise<void>;
    /** Step 2b: commit — deletes the boundary message and everything after
     *  it (announced as `session.revert.committed`). */
    commitSessionRevert(sessionId: string): Promise<void>;
}

/** Aggregated usage. */
export interface UsageBackend {
    /** Tokens, cost and activity over a time window, grouped per model. */
    sessionStats(opts?: {from?: number; to?: number; tools?: "none" | "summary" | "detail"}): Promise<SessionStatsInfo>;
}

/** Models, agents, providers, projects, slash commands and the per-session
 *  model/agent switches. */
export interface CatalogBackend {
    listModels(): Promise<ModelInfo[]>;
    getDefaultModel(): Promise<ModelInfo | null>;
    listAgents(): Promise<AgentInfo[]>;
    listProviders(): Promise<ProviderInfo[]>;
    listProjects(): Promise<ProjectInfo[]>;
    /** Slash commands visible in a directory (omit it for the backend's
     *  own working directory). */
    listCommands(directory?: string | null): Promise<CommandInfo[]>;
    /** Run a slash command inside a session like a prompt. */
    runSessionCommand(sessionId: string, command: string, args: string): Promise<unknown>;
    /** Fuzzy file search under a directory (VCS-ignored files excluded);
     *  `relative` is against that directory. */
    findFiles(query: string, directory?: string | null): Promise<{absolute: string; relative: string}[]>;
    /** Point a session at another model (variant = thinking depth). */
    switchModel(sessionId: string, model: SessionModelRef): Promise<void>;
    /** Point a session at another agent; broadcast as
     *  `session.agent.selected`. */
    switchAgent(sessionId: string, agent: string): Promise<void>;
}

/** The server→user blocking channels. A pending ask parks its session's
 *  execution until answered. */
export interface AttentionBackend {
    /** Pending permission asks across ALL sessions. */
    listPermissionRequests(): Promise<PermissionRequest[]>;
    replyPermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void>;
    /** Pending forms (the question tool's channel) across ALL sessions. */
    listForms(): Promise<FormRequest[]>;
    replyForm(sessionId: string, formId: string, answer: FormAnswer): Promise<void>;
    /** Dismiss a form — the waiting tool sees "cancelled". */
    cancelForm(sessionId: string, formId: string): Promise<void>;
    /** Durable "always allow" grants (every project when `projectID` is
     *  omitted; callers filter on the entry's own `projectID`). */
    listSavedPermissions(projectID?: string): Promise<SavedPermission[]>;
    removeSavedPermission(id: string): Promise<void>;
}

/** File access on the backend host. Reads are confined to a directory,
 *  writes take absolute paths and create parent directories. */
export interface FsBackend {
    /** `null` when the file does not exist. Every other failure THROWS —
     *  never treat a failed read as absent (§5.7). */
    readTextFile(directory: string, name: string): Promise<string | null>;
    readFileBlob(directory: string, name: string): Promise<Blob | null>;
    writeTextFile(absolutePath: string, content: string): Promise<void>;
    writeBinaryFile(absolutePath: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
}

/** Command execution. `spawnShell` runs ONE command string through the
 *  user's LOGIN SHELL — compose dialect-neutral commands (§5.6). */
export interface ShellBackend {
    /** RUNNING shells only (exited ones drop off the list); pass a session's
     *  directory to see the shells spawned under it. */
    listShells(directory?: string | null): Promise<ShellInfo[]>;
    getShell(shellId: string, directory?: string | null): Promise<ShellInfo>;
    removeShell(shellId: string, directory?: string | null): Promise<void>;
    /** One page of a shell's combined output; page with the returned
     *  cursor, which equals `size` once caught up. */
    shellOutput(
        shellId: string,
        opts?: {cursor?: number; limit?: number; directory?: string | null},
    ): Promise<ShellOutput>;
    spawnShell(command: string, cwd: string): Promise<ShellInfo>;
    /** Poll a spawned shell until it exits (60s cap). The exit code comes
     *  from the shell record, never from echoing `$?`. */
    awaitShell(shellId: string): Promise<{exit: number; output: string}>;
}

/** The shell-execution slice of the contract: what the pure git and
 *  workspace helpers need (gitRepo, worktreeSync, appMode) and what their
 *  node-test fakes provide. A parameter typed this way accepts a full
 *  `Backend`. */
export type ShellRunner = Pick<ShellBackend, "spawnShell" | "awaitShell">;

/** File diffs. */
export interface DiffBackend {
    /** A directory's working copy against HEAD, untracked files included.
     *  A directory without version control rejects — callers read that as
     *  "no changes". */
    workspaceDiff(
        directory: string | null,
        opts?: {context?: number},
    ): Promise<WorkspaceDiffEntry[]>;
    /** The files ONE turn changed, from the first user message of the turn.
     *  Snapshot-based: includes subagent and shell edits. A backend without
     *  snapshots rejects — callers show no summary. */
    turnDiff(
        sessionId: string,
        from: string,
        opts?: {context?: number},
    ): Promise<WorkspaceDiffEntry[]>;
}

/** Branch-bound sessions. The one domain a backend may lack. */
export interface VcsBackend {
    /** RAW branch entries of a directory — local branches, bare remote names
     *  and remote refs interleaved; callers shape them. */
    listBranches(directory: string | null): Promise<string[]>;
    /** Create a linked worktree for a project, detached at `branch`'s tip. */
    createWorktree(input: {
        projectID: string;
        branch?: string;
        name?: string;
    }): Promise<{directory: string}>;
}

export interface Backend extends
    InfoBackend,
    SessionBackend,
    UsageBackend,
    CatalogBackend,
    AttentionBackend,
    FsBackend,
    ShellBackend,
    DiffBackend,
    VcsBackend {}

/** Why a REMOTE connection failed — the welcome screen maps these to i18n
 *  keys so the status line is actionable in the user's language instead of
 *  the raw transport message. */
export type ConnectionErrorReason = "no-desktop" | "desktop-offline";

/** The backend connection's lifecycle, as the connection hook reports it. */
export type BackendStatus =
    | {state: "connecting"}
    | {state: "connected"; baseUrl: string; version: string | null}
    | {state: "error"; message: string; reason?: ConnectionErrorReason};
