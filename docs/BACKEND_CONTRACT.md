# Backend Contract

> Status: milestone 1 (the seam) has landed. This document describes the
> contract as implemented and registers everything that is still
> OpenCode-shaped on purpose — the allowlist in §10 is the exact, guarded
> list of it.

Lumina Code's frontend talks to exactly one agent runtime today: the bundled
[OpenCode](https://opencode.ai) server. That is an implementation choice, not
an architecture. This document is the inventory of **what the frontend needs
from a runtime** and the rules that keep that need independent of OpenCode.

The goal is incremental replacement, not a rewrite: the frontend depends on a
contract it owns, OpenCode is the first backend satisfying it, and a
self-hosted backend can be built against the same contract one capability at a
time.

## 1. Principles

1. **The frontend owns the contract.** `src/backend/` names what the app
   needs — sessions, prompts, events, files, shells, diffs, attention requests
   — in the app's vocabulary. It never names an OpenCode endpoint.
2. **Only the adapter knows the wire.** `src/backend/opencode/` is the one
   directory that sees OpenCode's paths, envelopes and quirks. Nothing outside
   it imports the transport (`api/*`, `eventStream.ts`, `wire.ts`).
3. **Host-specific needs are explicit.** Code that genuinely depends on an
   OpenCode-only mechanism narrows the handle with `asOpenCode()` and is listed
   in the boundary test's allowlist (§10). The allowlist's length is the
   remaining coupling, and it only ever shrinks.
4. **Quirks are absorbed in the adapter.** The ones still leaking are
   registered (§8) with the milestone that absorbs them.
5. **Server-side extensions are out of scope.** `src/plugins/` (lumina-tools,
   office-tools) runs INSIDE the OpenCode process. It is not part of the
   frontend contract; §7 lists what it provides so a self-hosted backend knows
   what it must supply instead.

## 2. Layout

```
src/backend/
├── types.ts                # domain types (sessions, models, permissions…)
├── chatMessages.ts         # the transcript view model (+ its local-only fields)
├── events.ts               # EventMap + EVENT_TYPES + the BackendEvent union
├── backend.ts              # the domain interfaces and `Backend`
├── connectionContext.tsx   # ConnectionProvider / useConnection
├── boundary.test.ts        # the boundary guard (§10)
└── opencode/               # THE OpenCode adapter
    ├── index.ts            # OpenCodeBackend (implements Backend) + asOpenCode()
    ├── events.ts           # wire frame → BackendEvent
    ├── wire.ts             # wire-only types (config entries, plugin info)
    ├── useOpenCode.ts      # the connection lifecycle hook
    ├── eventStream.ts      # SSE over fetch
    └── api/                # the REST client, split by endpoint domain
```

The rest of `src/opencode/` is the app's DOMAIN layer (stores, hooks, pure
logic). Despite the directory name it is backend-agnostic after milestone 1 and
imports only `src/backend/`.

## 3. The `Backend` interface

`Backend` is flat and composed from one interface per domain, so a call site
reads `api.sendPrompt(…)` exactly as before:

```ts
interface Backend extends
    InfoBackend, SessionBackend, UsageBackend, CatalogBackend,
    AttentionBackend, FsBackend, ShellBackend, DiffBackend, VcsBackend {}
```

There is deliberately no capability flag and no backend registry: exactly one
backend is connected at a time, chosen at the composition root (`App.tsx`).
`VcsBackend` is the one domain a backend may not have — a backend without
version control rejects its two methods, and the dev-mode branch picker is the
only consumer that cares.

Every method below lists its non-test consumers (paths relative to `src/`).

**Slices.** A pure helper that needs only a few methods takes a
`Pick<Backend, …>` of exactly those, so its node tests hand it a fake the
compiler checks against the real contract — no cast (`gitRepo`,
`worktreeSync`, `appMode`, `turnEdits`, `defaultWorkspace`,
`projectPermissions`; the shell pair is the shared `ShellRunner` alias in
`backend.ts`). A full `Backend` satisfies every slice.

### 3.1 Info — `InfoBackend`

| Method | Consumers | Notes |
|---|---|---|
| `ping(): Promise<void>` | the connection hook | Liveness probe. Body ignored; any failure rejects. Replaces the old `listSessions(1)` probes. |
| `info(): Promise<BackendInfo>` | the connection hook | The backend's own version report (About pane). |
| `getLocation(): Promise<{directory?: string}>` | `opencode/appMode.ts`, `opencode/defaultWorkspace.ts`, `components/composer/DirectoryPicker.tsx` | The backend process's working directory — where browsing starts. |

### 3.2 Sessions — `SessionBackend`

| Method | Consumers | Notes |
|---|---|---|
| `listSessions(): Promise<SessionList>` | `components/composer/DirectoryPicker.tsx`, `opencode/sessionMessageStore.ts`, `opencode/useSessions.ts` | `SessionList = {sessions, complete}`. `complete: false` means the list MAY be cut off: clients must not run destructive reconciliation against it (§5). |
| `listActiveSessions(): Promise<Record<string, {type: string}>>` | `opencode/useSessions.ts` | Sessions with an execution in flight — seeds busy state predating the event stream. |
| `createSession(body): Promise<AgentSession>` | `hooks/usePermissionJudge.ts`, `opencode/useSessions.ts` | `body`: `title`, `directory`, `metadata`, `agent`, `model`. |
| `deleteSession(id): Promise<void>` | `hooks/usePermissionJudge.ts`, `opencode/useSessions.ts` | |
| `renameSession(id, title): Promise<void>` | `opencode/useSessions.ts` | Broadcast as `session.renamed`. |
| `listMessagesPage(id, cursor?): Promise<MessagesPage>` | `opencode/sessionMessageStore.ts`, `hooks/usePermissionJudge.ts` | Newest first; see the paging rule in §5. |
| `sendPrompt(id, text, files?, delivery?): Promise<unknown>` | `components/chat/useGateCards.ts`, `opencode/sessionQueueActions.ts`, `hooks/usePermissionJudge.ts`, `opencode/useSessionFlow.ts`, `opencode/useSessionMessages.ts` | `delivery` is `"steer"` (default) or `"queue"`. The reply streams over the event bus. |
| `interruptSession(id): Promise<boolean>` | `opencode/sessionRunFence.ts`, `hooks/usePermissionJudge.ts` | True when an execution was interrupted. Does NOT purge pending input (§8, quirk 5). |
| `listSessionInbox(id): Promise<SessionInboxItem[]>` | `opencode/promptQueue.ts`, `opencode/sessionRunFence.ts` | The session's PENDING input rows (queued + steered). |
| `cancelSessionInbox(id, inboxID): Promise<void>` | `opencode/sessionQueueActions.ts`, `opencode/sessionRunFence.ts` | No-op on already-delivered rows. |
| `stageSessionRevert(id, messageID)` / `clearSessionRevert(id)` / `commitSessionRevert(id)` | `opencode/useSessionMessages.ts` | Edit-last-message primitive: stage undoes the file changes of the turns after the boundary NOW, clear re-applies them, commit deletes the boundary message and everything after it. Idle sessions only. |

### 3.3 Usage — `UsageBackend`

| Method | Consumers | Notes |
|---|---|---|
| `sessionStats(opts?): Promise<SessionStatsInfo>` | `components/settings/UsageSettings.tsx` | Aggregated tokens/cost/activity for a time window, grouped per model. |

### 3.4 Catalog — `CatalogBackend`

| Method | Consumers | Notes |
|---|---|---|
| `listModels(): Promise<ModelInfo[]>` | `components/settings/modelSettingsChrome.tsx`, `opencode/useModelCatalog.ts` | Includes thinking-depth variants and capabilities. |
| `getDefaultModel(): Promise<ModelInfo \| null>` | `opencode/useModelCatalog.ts` | |
| `listAgents(): Promise<AgentInfo[]>` | `opencode/useModelCatalog.ts` | Primary (selectable) and subagent modes. |
| `listProviders(): Promise<ProviderInfo[]>` | `opencode/useModelCatalog.ts` | Active model providers. |
| `listProjects(): Promise<ProjectInfo[]>` | `components/composer/DirectoryPicker.tsx`, `hooks/usePermissionsPanel.ts`, `opencode/useSessionFlow.ts` | Directories the backend knows. |
| `listCommands(directory?): Promise<CommandInfo[]>` | `components/composer/ChatInput.tsx` | Slash commands, scoped to a directory. |
| `runSessionCommand(id, command, args): Promise<unknown>` | `opencode/useSessionFlow.ts`, `opencode/useSessionMessages.ts` | Runs a command inside a session like a prompt. |
| `findFiles(query, directory?): Promise<{absolute, relative}[]>` | `components/composer/ComposerCore.tsx` | Server-side fuzzy file finder (respects `.gitignore`). |
| `switchModel(id, model: SessionModelRef): Promise<void>` | `opencode/useSessionFlow.ts` | |
| `switchAgent(id, agent: string): Promise<void>` | `components/chat/useGateCards.ts`, `opencode/useSessionFlow.ts` | Broadcast as `session.agent.selected`. |

### 3.5 Attention — `AttentionBackend`

Blocking server→user channels: a pending ask parks the session's execution.

| Method | Consumers | Notes |
|---|---|---|
| `listPermissionRequests(): Promise<PermissionRequest[]>` | `opencode/useSessionRequests.ts` | Across ALL sessions; seeds asks that predate the event stream. |
| `replyPermission(sessionId, requestId, decision): Promise<void>` | `hooks/usePermissionJudge.ts`, `opencode/useSessionRequests.ts` | `decision`: `"once" \| "always" \| "reject"`. |
| `listForms(): Promise<FormRequest[]>` | `opencode/useSessionRequests.ts` | Questions ride the form system. |
| `replyForm(sessionId, formId, answer): Promise<void>` | `opencode/useSessionRequests.ts` | |
| `cancelForm(sessionId, formId): Promise<void>` | `opencode/useSessionRequests.ts` | The waiting tool sees "cancelled". |
| `listSavedPermissions(projectID?): Promise<SavedPermission[]>` | `hooks/usePermissionsPanel.ts` | Durable "always allow" grants. |
| `removeSavedPermission(id): Promise<void>` | `hooks/usePermissionsPanel.ts` | The only way to revoke one. |

### 3.6 Files — `FsBackend`

| Method | Consumers | Notes |
|---|---|---|
| `readTextFile(directory, name): Promise<string \| null>` | `components/chat/AttachmentPreview.tsx`, `components/chat/useGateCards.ts`, `components/composer/BranchPicker.tsx`, `opencode/configFiles.ts`, `opencode/defaultWorkspace.ts`, `opencode/planDocuments.ts`, `opencode/projectPermissions.ts`, `opencode/sessionWhitelistSync.ts`, `components/stats/DocumentPreviewBody.tsx`, `opencode/useDirectoryBranch.ts`, `opencode/useExtensions.ts`, `opencode/useLuminaTools.ts`, `opencode/useOfficeTools.ts` | `null` = absent. Every other failure THROWS — a failed read must never be treated as absent. |
| `readFileBlob(directory, name): Promise<Blob \| null>` | `components/chat/AttachmentPreview.tsx`, `components/chat/Markdown.tsx`, `opencode/planDocuments.ts`, `components/stats/DocumentPreviewBody.tsx` | Binary twin of the above. |
| `writeTextFile(absolutePath, content): Promise<void>` | `components/chat/useGateCards.ts`, `opencode/defaultWorkspace.ts`, `opencode/projectPermissions.ts`, `opencode/sessionWhitelistSync.ts`, `components/settings/ModelSettings.tsx`, `opencode/useExtensions.ts`, `opencode/useLuminaTools.ts`, `opencode/useOfficeTools.ts` | Absolute paths; creates parent directories. |
| `writeBinaryFile(absolutePath, bytes): Promise<void>` | `opencode/visionAttachments.ts` | Binary twin of the above. |

### 3.7 Shells — `ShellBackend`

| Method | Consumers | Notes |
|---|---|---|
| `listShells(directory?): Promise<ShellInfo[]>` | `opencode/sessionShellsStore.ts` | RUNNING shells only. |
| `getShell(id, directory?): Promise<ShellInfo>` | `opencode/sessionShellsStore.ts` | |
| `removeShell(id, directory?): Promise<void>` | `opencode/sessionShellsStore.ts` | |
| `shellOutput(id, opts?): Promise<ShellOutput>` | `components/stats/TerminalsSection.tsx` | Cursor-paged combined output. |
| `spawnShell(command, cwd): Promise<ShellInfo>` | `opencode/appMode.ts`, `opencode/gitRepo.ts`, `opencode/mcpLogs.ts`, `opencode/workspaceDocuments.ts`, `opencode/worktreeSync.ts` | ONE command string through the USER'S LOGIN SHELL (§5). |
| `awaitShell(id): Promise<{exit, output}>` | same five | Polls until the shell exits (60s cap). |

### 3.8 Diffs — `DiffBackend`

| Method | Consumers | Notes |
|---|---|---|
| `workspaceDiff(directory, opts?): Promise<WorkspaceDiffEntry[]>` | `opencode/workspaceDiffStore.ts` | Working copy vs HEAD for a directory, untracked files included. Renamed from `vcsDiff`. |
| `turnDiff(sessionId, from, opts?): Promise<WorkspaceDiffEntry[]>` | `opencode/turnEdits.ts` | The files ONE turn changed; `from` is a user message id. Renamed from `sessionTurnDiff`. |

### 3.9 Version control — `VcsBackend`

| Method | Consumers | Notes |
|---|---|---|
| `listBranches(directory): Promise<string[]>` | `components/composer/BranchPicker.tsx` | RAW entries: local branches, bare remote names and remote refs interleaved. Shaped by `gitInfo.shapeBranchList`. |
| `createWorktree(input): Promise<{directory}>` | `opencode/useSessionFlow.ts` | A linked worktree behind branch-bound sessions. |

## 4. Events

The event bus is typed. `EventMap` (in `src/backend/events.ts`) names every
event the frontend consumes and its payload; `BackendEvent` is the
discriminated union derived from it, so a handler comparing `event.type` gets
`event.data` narrowed for free:

```ts
export type BackendEvent = {
    [K in keyof EventMap]: {type: K; data: EventMap[K]};
}[keyof EventMap];

export type BackendEventHandler = (event: BackendEvent) => void;
```

`EVENT_TYPES` is the runtime twin of `EventMap`'s keys with a compile-time
exhaustiveness check. The OpenCode adapter converts each wire frame with
`toBackendEvent()` and DROPS frames whose type is not in `EVENT_TYPES` — adding
a consumed event means adding it to `EventMap` first.

The vocabulary, by group:

| Group | Events |
|---|---|
| Session lifecycle | `session.created` `session.updated` `session.deleted` `session.renamed` `session.agent.selected` `session.model.selected` `session.revert.committed` |
| Input inbox | `session.inbox.enqueued` `session.inbox.delivered` `session.inbox.cancelled` |
| Execution | `session.execution.started` `session.execution.succeeded` `session.execution.failed` `session.execution.interrupted` |
| Step | `session.step.started` `session.step.ended` `session.step.failed` |
| Text | `session.text.started` `session.text.delta` `session.text.ended` |
| Reasoning | `session.reasoning.started` `session.reasoning.delta` `session.reasoning.ended` |
| Tool | `session.tool.input.started` `session.tool.input.ended` `session.tool.called` `session.tool.progress` `session.tool.success` `session.tool.error` `session.tool.failed` |
| Usage | `session.usage.updated` |
| Attention | `permission.asked` `permission.replied` `form.created` `form.replied` `form.cancelled` |
| Invalidations (empty payload — re-fetch) | `credential.updated` `config.updated` `plugin.updated` `mcp.status.changed` |
| Shells (global, no sessionID envelope) | `shell.created` `shell.exited` |

`subscribe()` outlives connection instances by design: handlers register once
for the app's lifetime and keep receiving across reconnects and credential
rotations (the stores re-seed through the CURRENT handle, never a dead one).

## 5. Rules any backend must honor

These are behavioral clauses of the contract, not method signatures. A
self-hosted backend that breaks one breaks the frontend in ways no type check
catches.

1. **Streamed content exists only on the bus.** A message snapshot read from
   the server carries `""` for a part that is still streaming. A transcript is
   never rebuilt from a snapshot alone; the client folds bus deltas into it.
2. **Message paging.** Pages are newest-first with a cursor toward older
   pages, `MESSAGES_PAGE_SIZE` (200) rows each. A page SHORTER than the limit
   means the session's beginning is reached; `cursor.next` is not trusted
   (it is non-null on every non-empty page on OpenCode).
3. **`listSessions().complete === false` is a stand-down signal.** The client
   owns a persisted session whitelist and prunes it against the session list;
   against a possibly-truncated list it must prune nothing.
4. **Session identity.** A subagent's child session carries `parentID`; roots
   have none. `metadata` is create-only on OpenCode (§8, quirk 7) — the
   frontend stamps `{source: "lumina-code"}` at creation and never updates it.
5. **Client-minted ids sort first.** Optimistic rows use `local-*` ids and rely
   on them sorting BEFORE every server message id (the revert-boundary rule
   drops everything from the boundary onward and must spare them).
6. **Shells run through the user's login shell.** The command is a single
   string executed by whatever shell the user logs in with (fish, PowerShell,
   bash…), so every command a client composes sticks to the common subset of
   those dialects. The exit code comes from the shell record, never from
   echoing `$?`.
7. **`readTextFile` contract.** `null` means absent. Every other outcome
   throws, and callers must not write on the assumption that a failed read
   means "file missing".
8. **Pending input survives an interrupt.** Interrupting stops the in-flight
   execution only; rows parked in the inbox stay until cancelled or delivered
   (§8, quirk 5).
9. **An idle session has no pending asks.** Permission and form requests
   block their session; the client's badges and notifications assume a
   pending ask implies a session that cannot progress until answered.
10. **Config changes take effect without a restart**, but not instantly:
    OpenCode hot-reloads documents within 1–2 seconds (§8, quirk 8).

## 6. Host-specific surface

The following needs have NO neutral shape yet. They stay on the concrete
`OpenCodeBackend`, are reached through `asOpenCode(api)`, and are the reason
the allowlist in §10 exists. Each is a design question for milestone 4.

| Need | Surface | Consumers | Why it is host-specific |
|---|---|---|---|
| Where the backend keeps its config | `listConfigEntries()` | `opencode/configFiles.ts`, `opencode/sessionWhitelistSync.ts`, `opencode/useExtensions.ts`, `opencode/useLuminaTools.ts`, `opencode/useOfficeTools.ts`, `opencode/visionAttachments.ts` | The frontend discovers the global config DIRECTORY and then reads/writes documents there through the neutral fs methods. |
| Loaded plugins | `listPlugins()` | `opencode/useExtensions.ts` | Plugin sources (`builtin` / `local` / `package`) are OpenCode's. |
| MCP servers | `listMcpServers()` | `opencode/useExtensions.ts` | The status shape is OpenCode's; toggling is a config-document rewrite. A `needs_auth` entry carries the `integrationID` its sign-in goes through (quirk 12). |
| Provider authentication | `listIntegrations()`, `getIntegration()`, `connectIntegrationKey()`, `deleteCredential()`, `activateCredential()` | `components/settings/ModelSettings.tsx`, `components/settings/ProviderDetail.tsx`, `opencode/useExtensions.ts` | The integrations catalog (key / env / OAuth methods) is OpenCode's. `getIntegration()` also reaches the integrations remote MCP servers register for themselves at runtime (quirk 12). |
| Browser OAuth | `startIntegrationOAuth()`, `getIntegrationOAuthStatus()`, `cancelIntegrationOAuth()` | `hooks/useIntegrationOAuth.ts`, consumed by `components/settings/ModelSettings.tsx` and `opencode/useExtensions.ts` | The backend listens on the loopback redirect. MCP sign-in rides the same machine (quirk 12). |
| Web search providers | `listWebSearchProviders()` | `components/settings/WebSearchPane.tsx` | The registry of the server's built-in `websearch` tool is OpenCode's (five providers on v2.0.11), and the choice is a config-document edit. The list is the whole registry — credentials are read from the integrations catalog. The provider the AI picks inside the tool's own in-chat form is stored in the server's database, not the config file, and has no read endpoint: the pane shows the config file's value only. |
| Raw connection coordinates | `baseUrl`, `authorization` | `hooks/useServerFrp.ts` | Remote access registers the backend's own password and port with lumina-code-server. |
| Process lifecycle | `invoke("opencode_start")`, `listen("opencode-status")` | `src/backend/opencode/useOpenCode.ts` | The Rust shell spawns and supervises the sidecar. |

Host-specific code never branches on a backend name by itself: it narrows the
contract handle with `asOpenCode(api)` (the adapter's public entry) and
treats a `null` result as "this backend cannot do that" — skip, disable the
pane, stay local-only — which is the degradation each site already had for a
disconnected backend.

Beyond methods, these OpenCode MECHANISMS are still driven from the frontend
(all of them through the neutral fs surface, all of them config-document
edits): installing the lumina-tools and office-tools plugins, defining the
helper agents (`lumina-daily`, `lumina-permission-judge`, `lumina-vision`) and
the managed slash commands (`/mcp`, `/plugin`), the permission-mode
fingerprints (`opencode/permissionModes.ts`), custom providers and the
web-search provider choice (the top-level `websearch` field — both in
`components/settings/modelConfig.ts`), plugin and MCP toggles
(`opencode/pluginsMcp.ts`), and Lumina's OWN settings — the custom system
prompt, the vision model and the judge model — which live inside the
lumina-tools plugin entry of `opencode.json`. Custom providers and the
web-search field share one locked read→merge→write (`updateGlobalConfig`,
`opencode/configFiles.ts`); the others run their own batches under the same
config write lock.

## 7. What OpenCode provides today

The parity list. Each row is something Lumina Code's features rely on; a
self-hosted backend needs an equivalent for every row it wants to keep.

**Runtime**

- Sessions with steps; a step is one model call that streams reasoning, text
  and tool parts as bus events.
- Two prompt deliveries: `steer` (joins the running turn at the next step
  boundary) and `queue` (parks in a persisted inbox, drains as a fresh turn
  when the run ends — visible to every client).
- Interrupt; revert with FILE undo (snapshot-based).
- Per-turn diffs from the same snapshots (authoritative — includes subagent
  and shell edits).
- Background shells with completion notifications.
- Subagents: child sessions with `parentID`, live-streaming.
- Context compaction.

**Configuration**

- `opencode.json` / `.opencode/…` documents, merged by directory ancestry,
  hot-reloaded on save; JSONC supported.
- `AGENTS.md` loaded for every session under a directory (the daily mode's
  behavioral half rides on this).

**Extension mechanisms**

- The plugin API: custom tools (`editor.add`), the session API
  (`create / prompt / wait / context / interrupt / switchAgent / get`), the
  `context` hook (pushes system-prompt text before every model call).
- Config-defined agents (`agents` section) with per-agent permissions and
  request overrides.
- Slash commands (markdown templates or JSON entries, with shell blocks).
- MCP servers.

**Models**

- The provider catalog (~226 integrations; API key, env var, browser OAuth).
- Thinking-depth variants, capability declarations (image input), context and
  output limits.

**Permissions**

- Ordered rule evaluation (last match wins), asks with `action` + `resources`,
  replies, durable "always" grants, agent-level denies.

**Lumina features living on top of those mechanisms**

- The plan workflow (`plan_mode` + the `plan_submit / task_complete /
  plan_amend / work_submit` gates, `.lumina/tasks/` documents) — a plugin whose
  tool executors block as the approval gate.
- Vision delegation (a text-only model asks a vision model through a transient
  helper session).
- The AI permission judge (a helper session pinned to a restricted agent).
- Office tools (`write_document` / `read_document`).
- The daily-mode agent persona, the `/mcp` and `/plugin` commands, the
  context-hook protocol text (host identity, plan protocol, anti-loop
  warnings, config guides).

## 8. OpenCode quirk register

Milestone 1 absorbs only quirk 1. The rest are still handled in the domain
layer and move behind the adapter in milestone 2 unless noted.

| # | Quirk | Handled today in | Target |
|---|---|---|---|
| 1 | `GET /api/session` has a HIDDEN default `limit=50` and no paging; a large `limit` is the only way to get the whole storage | the adapter passes a fixed large limit and reports `complete` | **milestone 1** |
| 2 | The FIRST VCS call per location returns `[]` while the backend lazily initializes | `opencode/workspaceDiffStore.ts`, `components/composer/BranchPicker.tsx` (re-check once) | milestone 2 |
| 3 | `cursor.next` is non-null on every non-empty message page | `opencode/messageStore.ts` (short page = done) | contract rule (§5.2) |
| 4 | `fs/read` on a directory that does not exist yet answers 500, not 404 | `opencode/projectPermissions.ts`, `opencode/defaultWorkspace.ts`, `opencode/useLuminaTools.ts`, `opencode/sessionWhitelistSync.ts` | milestone 2 |
| 5 | The interrupt does NOT clear the session inbox; parked rows survive the stop | `opencode/sessionRunFence.ts` (the sweep) | milestone 2 — `interruptSession(id, {purgePending})` |
| 6 | There is no current-branch endpoint, and the branch list interleaves local branches, bare remote names and remote refs | `opencode/gitInfo.ts`, `opencode/useDirectoryBranch.ts` (reads `.git/HEAD`), `gitInfo.shapeBranchList` | milestone 2 — a shaped `{current, local, remote}` |
| 7 | Session `metadata` is CREATE-ONLY: a PATCH silently drops it | `opencode/sessionRegistry.ts`, `opencode/sessionWhitelistSync.ts` (a shared whitelist file) | product semantics — keep |
| 8 | A config write takes ~1–2s to hot-reload; asserting right after a write can evaluate against the stale ruleset | `opencode/permissionJudgeRunner.ts`, `hooks/usePermissionsPanel.ts` | milestone 2 |
| 9 | Shell commands run through the user's LOGIN SHELL; argv-style arguments are ignored | the five `spawnShell` callers compose dialect-neutral commands | contract rule (§5.6) |
| 10 | `GET /api/websearch/provider` answers `[]` on the first call per server while the registry lazily initializes (~250 ms on v2.0.11) | `components/settings/WebSearchPane.tsx` (re-check once) | milestone 2 |
| 11 | `POST /api/session/{id}/permission` answers `deny` on a session's FIRST TWO evaluations, whatever the action — a warmup artifact, not a policy verdict | no runtime consumer (the tool path asserts long after a session's services are warm); every SPIKE over this endpoint must discard two evaluations first | probe-only — keep |
| 12 | A remote MCP server in `needs_auth` has NO dedicated auth endpoint (binary- + curl-verified v2.0.11; the v2.7.0 OpenAPI is the same). Each `type: "remote"` server with OAuth enabled registers an integration at runtime (`integrationID` = `mcp_<hash>`, exactly one `oauth` method); signing in IS an OAuth attempt against that integration, and `POST /api/experimental/mcp/{server}/connect` only reconnects — it answers `needs_auth` again without starting an authorization | `opencode/useExtensions.ts` (`signInMcp` resolves the method through `getIntegration()`, the shared OAuth machine runs the attempt) | product semantics — keep |

Already absorbed inside the transport and invisible to the domain layer: the
`{"data": …}` and `{location, data}` envelopes, the bracket-form
`location[directory]` query parameter, the octet-stream requirement of the
write endpoint, the `?projectID=` semantics of saved permissions, the
request deadlines on upload-shaped calls.

## 9. Semantic coupling register

The frontend still encodes OpenCode's VOCABULARY in places no import rule can
see. None of it is addressed by milestone 1; milestone 3 is where it goes.

| Coupling | Where |
|---|---|
| Agent ids: `build`, `plan` | `opencode/planWorkflow.ts`, `opencode/useSessionFlow.ts`, `opencode/notificationTriggers.ts`, `opencode/gateDecisions.ts`, `components/chat/useGateCards.ts`, `components/stats/TodoSection.tsx`, `components/stats/WorkspaceStatsCard.tsx`, `components/composer/ComposerSettingsControls.tsx`, `components/composer/PermissionMenu.tsx`, `hooks/useNotifications.ts` |
| Agent id: `lumina-daily` (the daily persona, config-defined) | `opencode/appMode.ts`, `opencode/planWorkflow.ts`, `opencode/toolPluginConfig.ts`, `opencode/useSessionFlow.ts`, `components/chat/ChatView.tsx`, `components/chat/useGateCards.ts`, `components/composer/ComposerSettingsControls.tsx`, `components/composer/PermissionMenu.tsx` |
| Helper agent ids: `lumina-permission-judge`, `lumina-vision` | `opencode/permissionJudgeRunner.ts`, `opencode/toolPluginConfig.ts`, `hooks/usePermissionJudge.ts` |
| The helper-session marker `{source: "lumina-tools"}` (sidebar-hidden, deleted once idle) | `opencode/sessionRegistry.ts`, `opencode/useSessions.ts`, `opencode/messageStore.ts` |
| Tool names — display table | `components/chat/toolMeta.ts` (`TOOL_META`: bash, shell, power_shell, edit, apply_patch, patch, write, read, grep, glob, list, todowrite, todoread, webfetch, websearch, question, subagent, task, skill, vision, plan_mode, plan_submit, task_complete, plan_amend, work_submit, write_document, read_document) |
| Tool names — behavior | `opencode/sessionActivity.ts` (shells, subagents, mutations), `opencode/planWorkflow.ts` (the gate tools), `components/chat/toolDiff.ts` (the patch family), `components/chat/ToolCard.tsx` (markdown-flagged tools) |
| Tool-result metadata keys | `metadata.sessionID` (subagent link: `opencode/sessionActivity.ts`, `components/chat/SubagentCard.tsx`, `components/chat/useSubagentRequests.ts`), `metadata.shellID` (background shells), `metadata.files` (patch diffs), `metadata.kind === "question"` (`components/chat/QuestionCard.tsx`) |
| Session metadata keys | `metadata.mode` (`opencode/appMode.ts`), `metadata.source` |
| Marker messages | `model-switched` (`opencode/chatMessages.ts`, `components/chat/transcript.ts`, `components/chat/ModelChangeDivider.tsx`), `idle` / `shell` / `synthetic` |
| Permission action names | `edit`, `read`, `shell`, `external_directory` (`opencode/permissionModes.ts`, `opencode/permissionJudge.ts`, `components/chat/PermissionCard.tsx`) |

## 10. The boundary guard

`src/backend/boundary.test.ts` scans the source tree (comments stripped) and
fails the test run on any violation:

| Rule | Content |
|---|---|
| R1 transport privacy | Outside `src/backend/opencode/`, the only importable adapter module is `backend/opencode/index.ts`. `src/App.tsx` may additionally import `backend/opencode/useOpenCode.ts` (the composition root). |
| R2 host allowlist | Importing `backend/opencode/index.ts` is allowed only for the files listed below, each with its reason. |
| R3 no stale entries | Every allowlisted file must still import the adapter — an entry that no longer does fails the test until it is pruned. |
| R4 the contract is a leaf | A file directly under `src/backend/` imports only its siblings there, React and the node builtins — never the adapter, the domain layer, a component or a Tauri API. |
| R5 process seam | The literals `opencode_start` and `opencode-status` appear only under `src/backend/opencode/`. |
| R6 no SDK | Nothing under `src/` imports `@opencode-ai/sdk`. |

`src/plugins/` is not scanned: it is server-side extension code. The guard
scans everything else but its own file, which necessarily names what it
forbids. Every rule was verified to fail on a planted violation of its own.

### Allowlist — the remaining coupling

25 files (20 source, 5 test). `HOST_SPECIFIC` in the guard is the
source of truth; this table mirrors it.

| File | Reason |
|---|---|
| `src/opencode/configFiles.ts` | global config target discovery + the shared locked config write |
| `src/opencode/configFiles.test.ts` | tests the locked config write against a real adapter instance |
| `src/opencode/useLuminaTools.ts` | installs the lumina-tools plugin + config entry |
| `src/opencode/useOfficeTools.ts` | installs the office-tools plugin + config entry |
| `src/opencode/useExtensions.ts` | plugin / MCP lists and toggles; MCP sign-in through the integration OAuth |
| `src/opencode/pluginsMcp.ts` | pure merge logic over opencode.json plugin / MCP toggles |
| `src/opencode/pluginsMcp.test.ts` | tests `pluginsMcp.ts` against config-document shapes |
| `src/opencode/visionAttachments.ts` | the divert target is the config directory |
| `src/opencode/visionAttachments.test.ts` | tests it against a real adapter instance |
| `src/opencode/sessionWhitelistSync.ts` | the shared whitelist file lives in the config directory |
| `src/opencode/sessionWhitelistSync.test.ts` | tests it against a real adapter instance |
| `src/hooks/useServerFrp.ts` | registers the backend's HTTP port + password for remote access |
| `src/hooks/useIntegrationOAuth.ts` | browser OAuth for providers |
| `src/hooks/usePermissionJudge.ts` | reads the judge model from the OpenCode config document |
| `src/hooks/useSettingsSync.ts` | syncs settings stored in the OpenCode config |
| `src/components/settings/ModelSettings.tsx` | the host hub: integrations, credentials, the config document |
| `src/components/settings/ProviderDetail.tsx` | provider credentials (the integrations API) |
| `src/components/settings/ProviderNavRail.tsx` | types its rows with the integrations catalog |
| `src/components/settings/AddProviderModal.tsx` | offers the integrations catalog |
| `src/components/settings/modelConfig.ts` | pure merge logic over the integrations catalog and config documents |
| `src/components/settings/modelConfig.test.ts` | tests `modelConfig.ts` against the wire shapes |
| `src/components/settings/ToolModelPane.tsx` | saves the vision / judge model into the plugin options |
| `src/components/settings/WebSearchPane.tsx` | reads the search-provider registry, saves the web-search setting into the config document |
| `src/components/settings/SystemPromptSection.tsx` | saves the system prompt into the plugin options |
| `src/components/settings/ExtensionsSettings.tsx` | renders the plugin / MCP lists (`useExtensions`) |

To shrink it, move the need onto `Backend` and implement it in the adapter;
the guard then fails rule R3 until the entry is removed.

## 11. Milestones

| Milestone | Scope | Status |
|---|---|---|
| **1 — the seam** | `src/backend/` contract, the OpenCode adapter, typed events, the boundary guard, this document. Behavior-neutral. | landed |
| 2 — contract hygiene | absorb quirks 2, 4, 5, 6, 8 behind the adapter; a neutral application-data directory; drop redundant event casts. | planned |
| 3 — roles | agent ROLES (plan / execute / daily / judge / vision) replace id literals; tool names through contract constants; plan state delivered by a first-class interface or event instead of being re-derived from tool parts in the transcript. | planned |
| 4 — host surface | settings storage, permission modes, extension management and provider authentication become contract sub-interfaces; the OpenCode adapter implements them over config documents. | planned |
| 5 — native server features | the plan workflow, vision delegation, the permission judge and office tools stop being OpenCode plugins and become backend capabilities. The largest piece. | planned |
| 6 — a second backend | a contract conformance suite, then the first self-hosted skeleton. | planned |

Cosmetic and optional: renaming `src/opencode/` to `src/domain/`, and the
`api` handle to `backend`.
