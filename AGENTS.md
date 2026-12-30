# AGENTS.md

This document describes Lumina Code's architecture, design principles, and
the rules any AI (or human) contributor must follow so the codebase stays
high-cohesion / low-coupling and does not regress into duplication.

> Read this **before** making changes. If a change would violate a rule below,
> extract or refactor first rather than adding another copy.
> Before doing any large changes, AI should enter the plan mode of the harness
> tool instead of writing a spec document.

Lumina Code is a Tauri + React desktop GUI for [OpenCode](https://opencode.ai/v2/docs/).
It shares its chrome conventions with the sibling project `lumina-terminal`
(glass surfaces, motion presets, custom title bar, logging) — code ported
between the two keeps a comment noting its origin.

This project does not use tools like OpenSpec to record the changes in each session.
Instead, we use the plan mode in each harness, especially in large changes.
If you are an AI, you should enter the plan mode by yourself (if you are in lumina code, you should have this ability),
or ask the user to enter the plan mode for you.

---

## 1. Commands & Toolchain

| Purpose | Command |
|---------|---------|
| Install | `pnpm install` |
| Fetch pinned OpenCode server sidecar (~200 MB, once per version bump) | `pnpm fetch:opencode` (also: `--all` for every target / explicit Rust triples) |
| Fetch the sidecar into the CEF shell's binaries/ | `pnpm fetch:opencode:cef` (same args; sets `LUMINA_BINARIES_DIR`) |
| Fetch the pinned frpc resource sidecar (~13 MB, remote access) | `pnpm fetch:frp` (same args as fetch:opencode; `FRP_MIRROR=<prefix>` pins a GitHub mirror, mirror chain otherwise; `:cef` variant too) |
| Fetch the pinned Obscura resource sidecar (~70 MB, the headless browser behind the web_screenshot tool) | `pnpm fetch:obscura` (same args; `OBSCURA_MIRROR=<prefix>` pins a mirror; verified against the digests pinned IN the script; `:cef` variant too) |
| Run the app (default webkit shell) | `pnpm tauri dev` |
| Run the app (CEF/Chromium shell, Linux) | `pnpm dev:cef` — needs `~/.local/share/cef/cef_linux_x86_64` (the shared CEF binary distribution; the first cold build downloads it into OUT_DIR otherwise — through a proxy if the direct route stalls) |
| Release-build the webkit shell | `pnpm tauri build` |
| Release-build the CEF shell | `pnpm build:cef` |
| Mobile web bundle dev / build (second vite entry, port 1421) | `pnpm dev:mobile` / `pnpm build:mobile` |
| Android release APK (local, arm64; needs SDK/NDK, see mobile/README.md) | `cd mobile && pnpm exec tauri android build --apk --target aarch64` |
| Typecheck + build frontend | `pnpm build` (`tsc && vite build`) |
| Unit tests (pure frontend logic) | `pnpm test` (`node --test "src/**/*.test.ts" "src/**/*.test.js"`) |
| Point dev at a different server binary | `OPENCODE_BIN=/path/to/opencode pnpm tauri dev` |
| Regenerate Material file-type icons (after bumping `material-icon-theme`) | `pnpm gen:icons` (output is committed) |
| Rebuild the office-tools plugin's vendored engines (after bumping `docx`/`pptxgenjs`/`pdfjs-dist`) | `pnpm gen:office-vendor` (esbuild bundles into `src/plugins/officeToolsVendor/`, committed — CI never runs it) |

- `pnpm fetch:opencode` is a **prerequisite** for `tauri dev`/`tauri build`:
  the `resources` maps in `tauri.linux/macos/windows.conf.json` reference
  `src-tauri/binaries/opencode` (stable name, fetched per platform), and the
  file must exist or the bundle step — even `cargo check` — fails. Binaries
  are gitignored. The sidecar is also a hard
  dependency of the BUILD SCRIPT — `cargo check` alone fails without it, and
  every CI job fetches it first. `pnpm fetch:frp` feeds the SAME
  mechanism for `binaries/frpc` (remote access) and `pnpm fetch:obscura`
  for `binaries/obscura` (the headless browser behind the web_screenshot
  tool) — same CI prerequisite. The two fetch scripts share their
  download/verify/extract plumbing (`scripts/sidecar-fetch-lib.mjs`, zero
  npm imports so plain `node` runs them); its stall timeout covers the
  response BODY (a mirror that answers with headers and then sends nothing
  used to hang the script forever), with a total-time backstop for a
  route that trickles forever.
  Version note: the frpc pin (FRP_VERSION, GitHub releases) and the
  compose frps image tag MAY briefly differ — snowdreamtech's Docker
  Hub repository lags fatedier's releases (0.71.1 era: Hub had no
  0.71.1, compose pinned 0.71.0-alpine while frpc shipped 0.71.1);
  the cross-version login/auth is verified compatible (local
  end-to-end + production wss), resync both when the Hub catches up.
- There is no lint/format config; `pnpm build` is the
  guardrail — tsconfig is strict with `noUnusedLocals` /
  `noUnusedParameters` / `noFallthroughCasesInSwitch`, so unused imports and
  vars fail the build. Run it (and `pnpm test`) before claiming done.
- Rust backend: `cargo check` / `cargo build` via
  `--manifest-path src-tauri/Cargo.toml`. The lib crate is
  `lumina_code_lib` (needed if you ever add integration tests).

### CI & Release (GitHub Actions)

Mirrors lumina-terminal's pipeline (keep the two in sync when fixing one):

- **ci-frontend.yml** — every push/PR: `pnpm test` + `pnpm build` on
  ubuntu-latest.
- **ci-backend.yml** — every push/PR: `cargo check --locked` across
  Linux/Windows/macOS for the webkit shell, PLUS a `check-cef` job (ubuntu,
  gtk4 deps) for the CEF shell — the dual check keeps the single-source
  shared modules compiling under both tauri majors. Fetches the host
  sidecar (`LUMINA_BINARIES_DIR` for the CEF leg; tauri-build needs it even
  for check) and drops a placeholder `dist/index.html` for
  `generate_context!`.
- **release.yml** — on a **published GitHub release** (or manual dispatch
  with a `tag` input): builds the 5-target matrix (linux amd64/arm64,
  windows x64, macos amd64/arm64), fetching the sidecar for the exact
  matrix target first, and attaches bundles to the release. Hand-written
  release notes are snapshotted and echoed back so the concurrent matrix
  never overwrites them. No updater signing (the Tauri updater is not
  configured for this app). The `publish-android` job adds the mobile APK
  (`Lumina.Code_<ver>_android-arm64.apk`, arm64-only, version-synced via
  bump-version.sh) built with the CLI directly (tauri-action has no
  android mode) and signed through the four `ANDROID_KEYSTORE_*` secrets
  feeding the conditional signingConfig in
  mobile/src-tauri/gen/android/app/build.gradle.kts — the job fails fast
  with setup instructions when the secrets are missing rather than
  uploading an uninstallable unsigned APK; see mobile/README.md for the
  one-time keystore/secret setup.
- **release-ohos.yml** — on a published GitHub release (or manual dispatch
  with a `tag`): builds the HarmonyOS HAP (mobile/, the feat/open-harmony
  tauri line) — arm64, **unsigned** for now (HarmonyOS release signing
  needs AGC-issued certificates; signing stays a local user step until AGC
  publishing lands — the upload step auto-prefers a signed artifact once
  one exists, see mobile/README.md's 鸿蒙 Release 流水线 section). Kept a
  SEPARATE workflow from release.yml on purpose: the ohos toolchain is the
  most volatile release leg (branch-pinned `cargo install tauri-cli` +
  `ohrs`, the Huawei command-line-tools mirrored on GitHub at
  ErBWs/ohos-sdk `26.0.0.821` — same version as the local DevEco / API 26
  — with two symlinks reshaping its flat SDK layout into the DevEco layout
  cargo-mobile2 expects) and must never block the desktop/Android chain.
  Asset: `Lumina.Code_<ver>_ohos-arm64-unsigned.hap`.
- **pkg-trigger.yml → aur.yml / copr.yml** — after Release succeeds,
  republish the .deb/.rpm assets as `lumina-code-bin` (AUR) and `lumina-code`
  (Fedora COPR) from the `.aur/PKGBUILD` / `.copr/lumina-code.spec`
  templates. One-time repo secrets: `AUR_SSH_PRIVATE_KEY`, `COPR_CONFIG`
  (plus a manually created COPR project `iewnfod/lumina-code`).
- **docker-server.yml** — builds the lumina-code-server image and pushes it
  to Docker Hub (`docker.io/iewnfod/lumina-code-server`, multi-arch
  amd64+arm64 via QEMU — better-sqlite3 ships prebuilt musl bindings,
  the cross-build never compiles). The server rides the repo's ONE
  version line: `scripts/bump-version.sh` bumps `server/package.json`
  in lockstep with the app (twelve files total; the image tag itself
  still derives from the release tag). Two lanes: master pushes touching
  the image's inputs (server/, the workspace manifests, the workflow
  file) → `:edge`; published Releases → `:<version>` + `:latest`
  (version = the release tag, sans v). Deliberately NOT on the
  pkg-trigger dispatch chain — it needs no repo-API calls, so it
  triggers on the release event directly. One-time secrets:
  `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` (Read & Write; plus the
  manually created Docker Hub repo, so visibility is an explicit
  choice).

Release notes are written by hand (see `docs/RELEASE_PROMPT.md`), then the
release publish fills in the assets. Asset names derive from productName
"Lumina Code" → `Lumina.Code_<ver>_amd64.deb`, `Lumina.Code-<ver>-1.x86_64.rpm`.

### The OpenCode version pin (two-way sync)

The bundled server version is pinned in **two places that must move
together**:

1. `OPENCODE_VERSION` in `scripts/fetch-opencode.mjs` (downloads the binary),
2. `EXPECTED_OPENCODE_VERSION` in `src-tauri/src/opencode/mod.rs` (enforced
   at startup against the sidecar).

Bumping one without the other breaks the startup check.

There is no third leg: `@opencode-ai/sdk` is not a dependency. Nothing
imported it (§4 rule 10 — its generated shapes drifted), the frontend's types
are the backend contract's own (`src/backend/types.ts`), and the boundary
guard's rule R6 keeps the package out of `src/`.

---

## 2. Source Map

### Frontend (`src/`)

```
src/
├── App.tsx                # Layout shell only: chrome (glass frame, sidebar,
│                          #   title bar) + OpenCode wiring via hooks
│                          #   (useOpenCode, useSessionFlow) and the
│                          #   session ↔ welcome ↔ settings surface swap
│                          #   (SessionSurface, also defined here). Split in two since the
│                          #   context refactor: InnerApp is the
│                          #   connection/theme shell (useOpenCode + palette
│                          #   + the three providers below), AppBody
│                          #   consumes the contexts and hosts the flow +
│                          #   chrome. SESSION SURFACE CHOREOGRAPHY: the swap
│                          #   is SEQUENTIAL (lib/surfacePhases.ts, pure) —
│                          #   click starts the old surface's exit
│                          #   (.lum-surface-exit) AND the successor's store
│                          #   warm (ensureSessionSeeded) in parallel; the
│                          #   exit plays to completion; an unready
│                          #   successor shows the looping .lum-loading dots
│                          #   until its newest page has seeded
│                          #   (useSessionSeeded), then enters via .lum-enter
│                          #   with its FIRST FRAME already carrying content —
│                          #   the entrance starts exactly when there is
│                          #   something to reveal, so it covers the load
│                          #   whatever the latency. App() wraps InnerApp
│                          #   with useMaximized/usePaddingOffset/
│                          #   useDragRegionDoubleClick. Also owns the
│                          #   conversation surface geometry: the content is
│                          #   a FLEX ROW — conversation (flex-1, the swap
│                          #   inside it) + the workspace stats panel as a
│                          #   REAL sibling, KEYED BY DIRECTORY
│                          #   (same-directory session switches keep it
│                          #   mounted; cross-directory switches go
│                          #   through StatsCardSwap — the SEQUENTIAL
│                          #   twin of the conversation swap: the
│                          #   LEAVING card renders on as a frozen-
│                          #   snapshot ghost (.lum-card-hold, in flow
│                          #   so a wide-container ghost keeps the
│                          #   flex slot, its own entrance
│                          #   suppressed) playing lum-surface-exit's
│                          #   rise-out ALONE, then the successor
│                          #   mounts with .lum-enter once the hold
│                          #   ends — the conversation swap's 250ms +
│                          #   250ms cadence; never on the welcome
│                          #   screen). App
│                          #   measures
│                          #   NOTHING: the row (.lum-row) is a CSS size
│                          #   CONTAINER — the column's width cap + gutters
│                          #   (.lum-column) and the stats panel's
│                          #   flow/float (.lum-stats) are container queries
│                          #   in main.css, and flex pushes the conversation
│                          #   left as the panel's width transitions. App
│                          #   also derives the ONE SurfaceColors palette
│                          #   (useSurfaceColors) and provides it via
│                          #   ColorsProvider (hooks/colors.tsx) + the
│                          #   --lum-wash hover vars on the root.
│                          #   AppBody's last child is the BOOT GATE
│                          #   (BootScreen) covering the whole chrome
│                          #   until the app is genuinely usable — see
│                          #   components/BootScreen.tsx.
├── main.tsx               # ReactDOM entry (React.StrictMode) + attachConsole
│                          #   + the persistence gate: initPersistedState()
│                          #   seeds the state file BEFORE the App bundle is
│                          #   dynamically imported (see lib/persistedStore.ts).
├── constants.ts           # CHROME_TITLE_BAR_HEIGHT
├── i18n/                  # en-us.ts (source of truth: keys ARE the English
│                          #   strings) + zh-cn.ts (partial OK; per-lookup fallback)
│
├── plugins/               # Plugin SOURCES shipped with the app (plain JS, no
│   ├── luminaTools.js     #   imports — a bare default export loads on server
│                          #   v2.0.11). The custom-tools host: Lumina Code
│                          #   ensures this file lives under the global config's
│                          #   `plugins/lumina-tools/` and is referenced from
│                          #   opencode.json's `plugins` array with per-tool
│                          #   options (see opencode/useLuminaTools.ts, the
│                          #   connect-time installer); the server hot-reloads
│                          #   on config change. TOOLS registry inside = one
│                          #   entry per tool (enabled/agentId/tool).
│                          #   ON-DEMAND CONFIG GUIDES: the context hook
│                          #   reads the user's LATEST message (ctx.session
│                          #   .context, the stallWarning pattern) and, on
│                          #   an MCP ask (mcp / model context protocol)
│                          #   or a plugin ask (plugin/插件/扩展/extension
│                          #   + an action verb — the double condition
│                          #   keeps development chatter from firing it),
│                          #   pushes MCP_GUIDE / PLUGIN_GUIDE for every
│                          #   step of that turn: config-file locations +
│                          #   entry shapes + edit-not-CLI, because most
│                          #   users never discover the managed /mcp +
│                          #   /plugin commands. A message starting with
│                          #   MANAGED_COMMAND_MARK (an expanded command —
│                          #   the constant mirrors toolPluginConfig's)
│                          #   short-circuits: the template already carries
│                          #   the full manual with a live config snapshot.
│                          #   HOST_IDENTITY carries the always-on tail:
│                          #   config JSON hot-reloads on save, never run
│                          #   the PATH `opencode` CLI (an unrelated
│                          #   install — models used to conclude OpenCode
│                          #   was missing on machines without one).
│                          #   configGuideFor is the pure half,
│                          #   node-tested. HARNESS-PERFORMANCE SPLIT
│                          #   (2026-10): the
│                          #   context hook branches per agent — the
│                          #   lumina-daily primary agent (config-defined;
│                          #   DAILY_AGENT_ID mirrors toolPluginConfig's
│                          #   LUMINA_DAILY_AGENT_ID) gets the COMPACT
│                          #   plan protocol, every other primary gets
│                          #   the full protocol + a static DEV_DISCIPLINE
│                          #   anti-loop rule; the helper skip-set is the
│                          #   TOOLS registry's agentIds
│                          #   (HELPER_AGENT_IDS — a "lumina-" prefix
│                          #   check would swallow the daily agent). The
│                          #   RUNTIME anti-loop half: for EXECUTION
│                          #   agents (isExecutionAgent — build/
│                          #   lumina-daily, mirroring planWorkflow.ts)
│                          #   the hook scans the trailing transcript
│                          #   (ctx.session.context) every model call and
│                          #   pushes a stall warning at the system tail
│                          #   when the same normalized error survives 2
│                          #   settles (errorFingerprint folds numbers/
│                          #   hex/dirs, keeps file names) or — build
│                          #   only — ≥3 trailing steps ran tools with no
│                          #   file edits (daily sessions legitimately
│                          #   read a lot); pure halves node-tested.
│                          #   DOCUMENT-TOOL GUIDANCE & VISION GATING:
│                          #   the builtin read returns PDFs/images as
│                          #   binary ATTACHMENTS, and the SERVER's send
│                          #   layer swaps unsupported ones (per the
│                          #   catalog's capabilities.input) for
│                          #   "ERROR: Cannot read … this model does not
│                          #   support pdf/image input" IN THE PROVIDER
│                          #   REQUEST ONLY (transcript storage keeps the
│                          #   file part intact). Two halves: (1) per-call
│                          #   CAPABILITY RESOLUTION in the context hook
│                          #   (spike-verified on v2.0.11: ctx.model.list()
│                          #   returns {data: Model[]}, event.model is
│                          #   {providerID, id}, and deleting
│                          #   event.tools.vision strips the tool from
│                          #   the provider request — the built-in patch/
│                          #   websearch pattern): resolveModelInputCapabilities
│                          #   checks image/pdf support; image-capable
│                          #   models have `vision` deleted from
│                          #   event.tools so they never mis-assume they
│                          #   lack vision, and documentToolHintFor emits
│                          #   capability-specific guidance (image-capable
│                          #   models confirm native image viewing via
│                          #   attachments/`read` without mentioning
│                          #   `vision`; non-PDF models go straight to
│                          #   read_document; unknown capabilities fall
│                          #   back to the neutral DOCUMENT_TOOL_HINT and
│                          #   keep `vision`); (2) documentReadCorrection,
│                          #   a transcript detector over the SAME single
│                          #   context read (the hook fetches
│                          #   ctx.session.context ONCE per model call,
│                          #   shared by the guide + stall + correction
│                          #   consumers) firing while a completed read
│                          #   on a .pdf/.docx/.pptx/.doc/.ppt path left
│                          #   a file part with NO read_document attempt
│                          #   on the same basename afterwards (any
│                          #   outcome — an erred read_document still
│                          #   proves the model found the tool); applies
│                          #   to ALL primary agents including plan
│                          #   (read-only reads documents too); pure
│                          #   halves node-tested.
│                          #   DIAGRAM GUIDANCE (static, every primary
│                          #   agent — DIAGRAM_GUIDE, pushed right after
│                          #   the helper gate beside the document hint):
│                          #   the GUI renders ```mermaid fences
│                          #   (MermaidBlock) but nothing else told the
│                          #   model, so it drew boxes and arrows out of
│                          #   ASCII / box-drawing characters; the block
│                          #   names the fence + the diagram types, two
│                          #   exceptions (the user asks for a text
│                          #   diagram; content that IS text — a file
│                          #   tree, terminal output, a diff) and the
│                          #   write_document boundary (no diagram block
│                          #   type → numbered steps / a table). The daily
│                          #   workspace AGENTS.md seed is NOT the place
│                          #   (seeds write only on a missing file).
│                          #   ALSO search_tools (always-on native): the
│                          #   discovery window onto tools a mode HIDES
│                          #   (the daily agent's deny rules) — a static
│                          #   TOOL_GUIDES table + filterToolGuides query
│                          #   matching, answering with what the tool
│                          #   does and what to tell the user instead.
│                          #   v2.0.11
│                          #   facts encoded here: plugin tools default to
│                          #   CODE MODE exposure — `codemode: false` makes
│                          #   them NATIVE tools (verified live; the code-mode
│                          #   path has a step budget and degrades to
│                          #   hallucinated text when exhausted); the agent
│                          #   transform has no add() — restricted helper
│                          #   agents are defined in the config's `agents`
│                          #   section (written by opencode/toolPluginConfig.ts);
│                          #   the plugin ctx has no session delete — helper
│                          #   sessions carry metadata {source:
│                          #   "lumina-tools"} and the frontend deletes them
│                          #   (useSessions.ts); tool executors receive
│                          #   context.{sessionID, agent, signal}. Residents:
│                          #   vision (识图) — a text-only model asks a
│                          #   configured vision model about an image file via
│                          #   a transient helper session (askModel), gated on
│                          #   its model option; the description is
│                          #   FALLBACK-FIRST — a model that can already see
│                          #   inline image content must read it directly and
│                          #   NOT call the tool (priority decided by the
│                          #   model's own vision ability), the call being
│                          #   reserved for path-referenced images (the
│                          #   attachments note's name→path map) and workspace
│                          #   images it cannot view — and plan_mode (always-on
│                          #   while the plugin loads): the model switches ITS
│                          #   OWN session into OpenCode's Plan Mode (the
│                          #   builtin `plan` agent) via ctx.session.switchAgent
│                          #   — verified against v2.0.11 source: the runner
│                          #   re-resolves the agent EVERY step, so the step
│                          #   after the tool result already runs under plan;
│                          #   one-way by design, returning to build is the
│                          #   user's call (the composer's mode picker; the
│                          #   switch broadcasts session.agent.selected, which
│                          #   useSessions patches live). THE PLAN WORKFLOW
│                          #   (always-on): plan_submit / task_complete /
│                          #   plan_amend / work_submit close the loop
│                          #   around plan mode — the plan agent submits
│                          #   {title, plan, todos} and the executor
│                          #   BLOCKS as the approval gate (Route A):
│                          #   v2.0.11 has NO execution-time permission
│                          #   check for plugin tools (binary-verified:
│                          #   options.permission only filters tool
│                          #   VISIBILITY; asking is builtin-internal),
│                          #   so the gate is a poll loop — every 400ms
│                          #   the executor re-reads the session's
│                          #   agent; APPROVAL ARRIVES AS THE SWITCH
│                          #   itself (Lumina Code's approval card
│                          #   calls switchAgent "build"; the model's
│                          #   next step already runs under build),
│                          #   rejection as the executor's abort signal
│                          #   (the card interrupts), 10-min deadline
│                          #   otherwise. CAVEAT (live-observed
│                          #   2026-09-28): an interrupt does NOT
│                          #   reliably abort a plugin executor's
│                          #   context.signal — a rejected gate's
│                          #   executor can keep polling as a zombie, so
│                          #   both poll gates carry a per-session
│                          #   GENERATION FENCE (claimGate/gateIsCurrent):
│                          #   each new plan_submit/work_submit claim
│                          #   supersedes older loops, which exit at
│                          #   their next tick without touching disk.
│                          #   RESTART ORPHANS (live-observed 2026-09-30,
│                          #   opencode.db取证): the server persists a
│                          #   tool part as running AT CALL START and
│                          #   never settles it when the app dies
│                          #   mid-gate — the part stays frozen running
│                          #   in storage while its executor is gone.
│                          #   Because "approved" IS the agent switch,
│                          #   the folds on BOTH sides adopt agent-as-
│                          #   truth: a plan_submit frozen running under
│                          #   agent "build" counts as APPROVED
│                          #   (planStateFromEntries' agentNow param —
│                          #   todos read from the frozen part's input),
│                          #   unblocking task_complete/plan_amend/
│                          #   work_submit after recovery; under any
│                          #   other agent it is a genuinely waiting (or
│                          #   rejected) gate. The frontend twin:
│                          #   sessionActivity.ts's GateContext. The
│                          #   acceptance twin is the review MARKER
│                          #   itself (durable on disk) + the session-
│                          #   hook SWEEPER (sweepOrphanAcceptance): any
│                          #   marker readable while the session holds
│                          #   no live gate claim is by definition
│                          #   unconsumed — the sweeper archives the
│                          #   plan and clears it (fires on Lumina
│                          #   Code's orphan-acceptance wake prompt;
│                          #   hot-reload restarts kill the old
│                          #   instance's executors the same way, so a
│                          #   fresh instance's map cannot skip a marker
│                          #   that still has an owner). The GUI's
│                          #   recovery: ChatView renders the pending
│                          #   card in INTERRUPTED mode when the session
│                          #   is idle and delivers the verdict as a
│                          #   WAKE PROMPT (switchAgent + sendPrompt) —
│                          #   see gateDecisions.ts.
│                          #   Task titles must be SHORT
│                          #   (protocol text). Build then reports via
│                          #   task_complete {title} under STRICT
│                          #   validation (title must equal the NEXT
│                          #   open task's title, whitespace-normalized,
│                          #   no skipping/revisiting; blocked:true +
│                          #   reason is the honest exit), plan_amend
│                          #   {todos} replaces the remaining tail; once
│                          #   EVERY task is settled, work_submit
│                          #   {report} is the ACCEPTANCE gate — archival
│                          #   certifies "the user TESTED this", never
│                          #   the AI's own claim (same Route A shape:
│                          #   approval arrives as the marker file the
│                          #   WorkReviewCard writes, rejection as the
│                          #   interrupt). Validation state is DERIVED
│                          #   FROM THE TRANSCRIPT each call
│                          #   (ctx.session.context: last completed
│                          #   plan_submit + subsequent completed
│                          #   task_complete/plan_amend/work_submit
│                          #   parts — planStateFromEntries; no
│                          #   plugin-side mutable state; a COMPLETED
│                          #   work_submit marks the plan archived =
│                          #   terminal, later calls refuse; subagent
│                          #   child sessions self-scope-out, their
│                          #   transcripts hold no plan). Every result
│                          #   echoes the checklist (compaction
│                          #   self-healing). THE ON-DISK MIRROR
│                          #   (.lumina/tasks/<slug>/ under the
│                          #   SESSION's directory — resolved via
│                          #   ctx.session.get's location.directory,
│                          #   NEVER ctx.location which is the single
│                          #   plugin instance's CWD, live-verified):
│                          #   every plan/report SUBMISSION (approved or
│                          #   not) writes a history/<kind>-<ts>.md
│                          #   snapshot plus the newest plan.md /
│                          #   report.md — each file's header anchors it
│                          #   to its session id, so the fold stays
│                          #   stateless and resubmissions reuse (and
│                          #   version) their own directory while other
│                          #   sessions' same-title plans get -2
│                          #   siblings; tasks.md is HOST-maintained
│                          #   (generated from the structured todos,
│                          #   never parsed from plan markdown) and
│                          #   fully rewritten after approval and every
│                          #   progress event — its existence marks the
│                          #   directory as an APPROVED plan. All file
│                          #   ops run INSIDE the executors through
│                          #   dynamic `await import("node:fs")`
│                          #   (live-verified on v2.0.11 — the HTTP fs
│                          #   API has no delete/move, so the plugin is
│                          #   the only side that can archive); the
│                          #   pure naming/composition/zip helpers are
│                          #   named exports covered by
│                          #   src/plugins/luminaTools.test.js. On
│                          #   ACCEPTANCE the executor archives:
│                          #   plan.md + report.md + tasks.md + history/
│                          #   become one stored zip (hand-rolled, no
│                          #   deps) at .lumina/archived/<slug>.zip
│                          #   (tmp+rename atomic) and the task
│                          #   directory is removed. The acceptance
│                          #   marker itself lives at a FIXED path
│                          #   (.lumina/review/<sessionID>.json) both
│                          #   sides derive without knowing the task
│                          #   directory's collision suffix. setup() also
│                          #   rides the v2.0.11 session hook —
│                          #   ctx.session.hook("context", async e =>
│                          #   e.system.push) appends HOST_IDENTITY (the
│                          #   harness identity: "you run inside Lumina
│                          #   Code, the desktop GUI
│                          #   client for OpenCode — not the TUI") and the
│                          #   PLAN_WORKFLOW protocol to every model call
│                          #   (binary-verified; runtime-probed,
│                          #   degrades to tool descriptions when absent)
│                          #   — plus, for non-helper agents, a one-line
│                          #   digest of the directory's UNARCHIVED plans
│                          #   (tasks.md scan; activePlansNote — the
│                          #   callback is async and resolves the
│                          #   session's own directory, both
│                          #   live-verified), so a NEW session can
│                          #   resume a plan and a compacted context
│                          #   re-learns where the documents live. The
│                          #   SAME gate also carries the user's CUSTOM
│                          #   SYSTEM PROMPT (General settings): the
│                          #   plugin-level `systemPrompt` option,
│                          #   pushed after everything the server itself
│                          #   assembled (built-in prompt + AGENTS.md /
│                          #   instructions), skipped for lumina-*
│                          #   helper agents.
│                          #   WEB SCREENSHOTS (2026-12): the `web_screenshot`
│                          #   tool — the AI's way to SEE how a page renders
│                          #   (layout, styling, its own frontend change on a
│                          #   dev server). It runs the bundled Obscura
│                          #   headless browser (a Tauri RESOURCE sidecar,
│                          #   fetch-obscura.mjs) as a RESIDENT `obscura mcp`
│                          #   child speaking JSON-RPC over stdio — the CLI's
│                          #   `fetch --screenshot` takes no `--font-dir`
│                          #   and renders CJK as boxes, the mcp server loads
│                          #   font directories). WHICH FONTS: Obscura holds every
│                          #   font file it is given WHOLE in resident memory
│                          #   (measured on v0.2.9 — this dev machine's full system
│                          #   font dirs, 941 files / 1.1 GB on disk, held 1.1–1.3
│                          #   GB RSS), so the plugin never hands it the system
│                          #   directories outright: planFontDirs scans them and,
│                          #   when they exceed a budget, selectFontFiles picks by
│                          #   file name — the CJK sans family (budget-exempt, the
│                          #   reason fonts are loaded), then a broad Latin face, a
│                          #   monospace face, a serif Latin face, the other-script
│                          #   Noto faces and, LAST, a serif CJK face; regular and
│                          #   bold weights only; 32 MB for everything past the CJK
│                          #   sans. A system that fits the budget, or an empty
│                          #   selection, gets the full directories back. The chosen
│                          #   files are COPIED into one staging directory
│                          #   (<tmp>/lumina-obscura-fonts — shared across
│                          #   instances, incremental by file size, copy-then-
│                          #   rename): Obscura's --font-dir silently SKIPS symbolic
│                          #   links (verified: links rendered CJK as boxes at the
│                          #   no-font memory; copies rendered and held 93 MB RSS on
│                          #   this machine, down from 1.34 GB). createBrowserHost
│                          #   keeps
│                          #   ONE child per ACCESS CLASS (`public` without
│                          #   `--allow-private-network`, `loopback` with it
│                          #   — a public page's scripts can never reach the
│                          #   private network through the loopback slot):
│                          #   lazy start, captures serialized per class (one
│                          #   page session per process), a 45 s capture
│                          #   deadline that recycles a wedged process, idle
│                          #   shutdown after 60 s (it holds its fonts until
│                          #   then), restart after a crash;
│                          #   the loopback child runs without proxy env (an
│                          #   HTTP_PROXY set makes even localhost go to the
│                          #   proxy). One call = navigate → optional
│                          #   `script` (awaited; it may change the layout
│                          #   a scroll target sits in) → optional
│                          #   `waitFor` selector → a metadata read →
│                          #   optional `scrollTo` → `browser_screenshot`.
│                          #   THE CAPTURE IS A WINDOW: width×height
│                          #   (default 1280×720, height 240–4096 — the
│                          #   bound is the model's legibility, 1280×2400
│                          #   measured fine; the engine's own ceiling is
│                          #   16 megapixels) laid out at that size by the
│                          #   screenshot call WITHOUT touching the live
│                          #   page's innerWidth. `scrollTo` takes a pixel
│                          #   offset, "top"/"bottom", a CSS selector or
│                          #   page text (the first heading containing it,
│                          #   else the deepest element that does) and runs
│                          #   as an evaluate script — NOT the engine's
│                          #   browser_scroll or scrollIntoView: Obscura
│                          #   reports a ZERO box for inline anchors
│                          #   (`<span id="History">`), which send every
│                          #   scroll back to 0, so the script walks up to
│                          #   the first ancestor with a layout box
│                          #   (verified on a Wikipedia article:
│                          #   #References lands at offset 14857, where the
│                          #   section is). `fullPage` captures the page's
│                          #   own height, and refuses a page above the
│                          #   height bound with that height and the
│                          #   scrollTo advice. The summary text says which
│                          #   window of the page the capture is (scroll
│                          #   offset, page height, the next offset to ask
│                          #   for) and names a capped size or a `scrollTo`
│                          #   that matched nothing — both only warn.
│                          #   ANIMATION (2026-12): the engine records NO
│                          #   video (verified on v0.2.9 — PNG/JPEG frames
│                          #   only; the CDP screencast is activity-driven,
│                          #   2 frames in 3 s for a page animating at 60
│                          #   fps; `document.getAnimations()` is absent, so
│                          #   an animation can neither be paused nor
│                          #   seeked) and a model cannot watch one anyway,
│                          #   so animation is read as FRAMES and NUMBERS.
│                          #   Page time advances between screenshots (~60
│                          #   rAF ticks per second on the live session),
│                          #   and fidelity is split: transform / opacity
│                          #   animations and script-driven changes
│                          #   interpolate exactly, a CSS animation of a
│                          #   LAYOUT property (left/top/width/…) does not —
│                          #   it jumps from start to end value halfway. The
│                          #   tool description and BROWSER_GUIDE say so.
│                          #   `frames` (2–8) + `intervalMs` (100–2000):
│                          #   framePlan caps the asks, each frame is
│                          #   preceded by a page-clock read (the real
│                          #   moments are reported, not the cadence), and
│                          #   stitchFrames then stacks the frames into ONE
│                          #   picture IN THIS PROCESS from their PNG bytes:
│                          #   decodePng (8-bit truecolor with or without
│                          #   alpha, non-interlaced, all five row filters;
│                          #   node:zlib inflates, the container is
│                          #   hand-rolled and the CRC is buildStoredZip's),
│                          #   resizeRgba (an area mean), a 24 px label band
│                          #   per frame drawn in a 5×7 bitmap face
│                          #   ("frame 3/6 — 14424 ms" — never an overlay on
│                          #   the frame; a model reads it back at 68 %),
│                          #   encodePng (RGBA, rows unfiltered: adaptive
│                          #   filtering measured 1–4 % smaller for 5–10×
│                          #   the time). About 0.5 s for 6–8 real frames, and
│                          #   no page call. THE SHEET USED TO BE THE
│                          #   ENGINE'S (the live document rewritten with the
│                          #   frames as data-URI <img>s, then captured) and
│                          #   that HUNG, measured on v0.2.9: with a real
│                          #   1280×720 frame in it the markup never finished
│                          #   entering the document — document.write and
│                          #   body.innerHTML alike, on a fresh process too,
│                          #   while the same markup from a lighter frame
│                          #   answered in 20 ms (a test session's two
│                          #   filmstrip calls came back "undefined", the
│                          #   failure exit's old shape — see below);
│                          #   file:// navigation is "disabled for MCP"; and
│                          #   the evaluate's timeoutMs did not end the call
│                          #   either (44–162 s). filmstripPlan gives every
│                          #   frame an equal share of the capture height
│                          #   bound, its band unscaled: 8 × 720 → 488 px a
│                          #   frame, 68 %, 868×4096, the last frame ending
│                          #   ON the bound (rounding a shrunk frame up
│                          #   instead cut the last frame's bottom 32 px —
│                          #   the engine-rendered sheet had that too). A
│                          #   sheet that cannot be built (a frame that is
│                          #   not a readable PNG) falls back to the first
│                          #   frame with the reason; `fullPage` and `frames`
│                          #   refuse each other.
│                          #   `sample: {selector, durationMs}` (100–5000):
│                          #   SAMPLE_SCRIPT awaits, in the page, one
│                          #   getBoundingClientRect + getComputedStyle per
│                          #   animation frame for the duration. TWO ENGINE
│                          #   FACTS it rests on (both measured): layout
│                          #   boxes follow the live animation time on their
│                          #   own, but computed styles do NOT move until
│                          #   something invalidates the document's styles —
│                          #   a pure CSS animation leaves opacity/transform
│                          #   at their first-frame values through rAF, timers
│                          #   and even screenshots — so every read is
│                          #   preceded by a write to a namespaced custom
│                          #   property on the root. It runs BEFORE the
│                          #   frames (it waits real time; the frames then
│                          #   show the page after the watched interval).
│                          #   summarizeSample keeps raw samples out of the
│                          #   context (300 frames would be tens of KB):
│                          #   frame rate and the longest frame gap (stutter),
│                          #   each of x/y/width/height/opacity as first →
│                          #   last with range and largest step, the transform,
│                          #   and x over time thinned to 16 points; numbers
│                          #   are rounded to 3 decimals (11.800000000000011).
│                          #   A sample that gives nothing only warns. All
│                          #   halves node-tested (the page scripts against
│                          #   fake DOMs, runCapture with scripted calls and
│                          #   an injected no-op sleep; the PNG codec
│                          #   against files ImageMagick wrote and ffmpeg
│                          #   read back).
│                          #   THE FAILURE EXIT (2026-12): every executor
│                          #   keeps returning `{error: reason}` as its
│                          #   plain failure value, and throwingFailures —
│                          #   the ONE exit, applied where setup registers
│                          #   the tools — throws it instead. Measured on
│                          #   v2.0.11 with probe tools: a RETURNED
│                          #   `{error}` is stored as the completed output
│                          #   "undefined" (the model sees no reason and
│                          #   guesses — a test session read two failed
│                          #   filmstrip calls as "this parameter has no
│                          #   output"); a THROWN Error is stored as the
│                          #   tool's error with its message. All 33 return
│                          #   sites of this file (and officeTools.js's 24,
│                          #   the same wrapper — plugin files cannot import
│                          #   each other) were unreadable to the model
│                          #   until then. CAPTURE DEADLINE: the host's 45 s
│                          #   is one capture's; run(…, extraMs) widens it
│                          #   by what a call adds — (frames−1) × (interval
│                          #   + 6 s per frame) + the sample's duration
│                          #   (measured: 8 frames of a slow-loading page
│                          #   overshot the 45 s) — and a timeout's message
│                          #   names the ask and how to retry. `script`
│                          #   may be a bare function: a model hands
│                          #   `async () => {…}` instead of a call, the
│                          #   engine evaluates it to a function and echoes
│                          #   its source — nothing runs (live-observed
│                          #   twice in one test session);
│                          #   callBareFunction detects a script that IS a
│                          #   function expression (bracket-matched past
│                          #   strings and comments; an IIFE, a declaration
│                          #   + its call, or any statement is left alone)
│                          #   and calls it. A script's result is cut at
│                          #   2000 characters (was 500) with a note saying
│                          #   how to read more. THE ENGINE IS NOT CHROMIUM,
│                          #   and the guide + the tool description say so
│                          #   (a test session spent a dozen steps
│                          #   diagnosing the page for what was the engine's):
│                          #   no WebGL (a page waiting for a WebGL first
│                          #   frame stays on its loading cover), no
│                          #   document.getAnimations(), no performance paint
│                          #   entries, an empty document.fonts, `clip-path`
│                          #   and some newer CSS not applied, only
│                          #   transform/opacity animations interpolating —
│                          #   "suspect the engine first and say so".
│                          #   The result is a markdown summary plus the
│                          #   picture INLINE as a `{type:"file", uri: data:…}`
│                          #   part (the server's Tool.FileContent shape —
│                          #   e2e-verified on v2.0.11: a vision model
│                          #   describes the picture; a text-only model gets
│                          #   the server's "does not support image input"
│                          #   swap and the summary's saved path for the
│                          #   `vision` tool) and the PNG under
│                          #   `<session>/.lumina/screenshots/` (30 kept).
│                          #   classifyTarget refuses non-http(s) (Obscura
│                          #   reads file://) and private ranges at the tool
│                          #   boundary. The tool registers only while the
│                          #   Rust host handed the sidecar path over
│                          #   (LUMINA_OBSCURA_BIN — never under the TUI) and
│                          #   the `browser` option is on; BROWSER_GUIDE
│                          #   rides the context hook's DIAGRAM_GUIDE slot
│                          #   while it is (use webfetch to only READ a
│                          #   page; the built-in `browser` tools are not
│                          #   available here), and TOOL_GUIDES gained a
│                          #   browser entry. setup() returns an unload
│                          #   cleanup that disposes the host (the server
│                          #   closing stdin already ends the children —
│                          #   e2e-verified: none survive the server).
│                          #   Pure halves + the host (injected `spawn`,
│                          #   fake child in tests) + runCapture (scripted
│                          #   `call`) are named-exported and node-tested.
│   ├── officeTools.js     #   The OFFICE-TOOLS plugin host — a SEPARATE
│                          #   plugin from lumina-tools on purpose (that
│                          #   one is the OpenCode system-enhancement
│                          #   layer; this one is a domain capability:
│                          #   Word/PPT documents). Same plugin shape
│                          #   (bare default export with id, dynamic
│                          #   node:* imports, named exports for node
│                          #   tests — officeTools.test.js drives the
│                          #   builders end-to-end through the SAME
│                          #   vendor bundles). TWO TOOLS, both native
│                          #   (codemode: false): write_document — the
│                          #   official way to produce office
│                          #   deliverables: the model passes a
│                          #   STRUCTURED block list (docx:
│                          #   heading/paragraph/list/table/image; pptx:
│                          #   slides with layout title|titleContent|
│                          #   twoContent|blank + bullets/image/notes)
│                          #   and the plugin renders deterministically
│                          #   through the vendored npm engines (docx +
│                          #   pptxgenjs, esbuild-bundled to single-file
│                          #   ESM under officeToolsVendor/, installed
│                          #   beside the plugin as vendor/*.mjs) — never
│                          #   AI-written scripts; every write ALSO drops
│                          #   a structure SIDECAR at
│                          #   .lumina/docstruct/<name>.json ({version,
│                          #   source, file, format, size, generatedAt,
│                          #   blocks|slides} — the app's in-app preview
│                          #   reads it; the TS mirror is
│                          #   opencode/docstruct.ts) — and read_document
│                          #   — content extraction to markdown (sidecar
│                          #   fast path, else a hand-rolled zip reader
│                          #   over node:zlib + conservative OOXML
│                          #   regexes with a degraded raw-text fallback;
│                          #   reads may point outside the workspace,
│                          #   writes are confined to it —
│                          #   resolveDocumentPath's confine flag).
│                          #   PDF (2026-11): read_document ALSO reads
│                          #   .pdf — READ_FORMATS vs WRITE_FORMATS split
│                          #   the format sets (the plugin never
│                          #   GENERATES PDFs). The pdf.js v6 trio rides
│                          #   the same vendor mechanism: loadPdfEngine
│                          #   (lazy cached promise, failure resets)
│                          #   imports vendor/pdf.min.mjs +
│                          #   pdfData.mjs and wraps an
│                          #   InlineBinaryDataFactory (v6's
│                          #   BinaryDataFactory param, useWorkerFetch:
│                          #   false) over the INLINED cmaps +
│                          #   standard_fonts table — no on-disk resource
│                          #   dir; pdfToMarkdown → per-page
│                          #   getTextContent → pdfItemsToLines (baseline
│                          #   + hasEOL line grouping, pure) with
│                          #   semantic errors: password / invalid /
│                          #   no-text (the scanned-PDF shape — the tool
│                          #   tells the model to fall back to vision).
│                          #   Fake-worker facts (spike-verified 2026-11
│                          #   on node 24 + bun 1.4): pdf.js disables
│                          #   real workers in Node-like runtimes and
│                          #   dynamically imports ./pdf.worker.mjs —
│                          #   the SAME relative-import mechanism as the
│                          #   docx engine (which the 2026-10-23 sidecar
│                          #   spike proved); v6 fingerprints need
│                          #   Uint8Array.prototype.toHex, which
│                          #   pdfData.mjs shims (JSC/Bun ships it, Node
│                          #   does not).
│                          #   SPIKE-VERIFIED 2026-10-23 on the bundled
│                          #   v2.0.11 sidecar: the Bun-compiled server
│                          #   resolves the plugin's DYNAMIC RELATIVE
│                          #   vendor imports (await import("./vendor/
│                          #   docx.mjs")) against the installed plugin
│                          #   directory, and both engines generate valid
│                          #   documents (incl. CJK) from inside setup();
│                          #   write_document registers ONLY when the
│                          #   engines load, read_document always (the
│                          #   PDF engine loads per-call inside execute —
│                          #   an engine-less install still reads
│                          #   docx/pptx).
│                          #   Images: content-sniffed kind + PNG/JPEG
│                          #   header dimensions (imageDimensions),
│                          #   width-capped at 560px (imageBox); the
│                          #   docx default font pair is Calibri +
│                          #   Microsoft YaHei (Word/WPS both ship it).
│                          #   THE FAILURE EXIT (2026-12): both tools are
│                          #   registered through throwingFailures, the
│                          #   wrapper luminaTools.js describes — the
│                          #   server (v2.0.11) stores a plugin tool's
│                          #   RETURNED `{error}` as the output "undefined"
│                          #   and only a THROWN Error reaches the model
│                          #   with its reason; the 24 `{error}` returns
│                          #   here were unreadable to it before.
│   └── officeToolsVendor/ #   GENERATED by scripts/build-plugin-vendor.mjs
│                          #   (pnpm gen:office-vendor; committed — the
│                          #   gen:icons doctrine; CI never rebuilds).
│                          #   docx.mjs (456 KB) + pptxgenjs.mjs (392 KB),
│                          #   both esbuild ESM with node:* externals so
│                          #   the server runtime provides the builtins;
│                          #   PLUS the pdf.js v6 trio — pdf.min.mjs
│                          #   (448 KB) + pdf.worker.mjs (1.2 MB, COPIED
│                          #   VERBATIM from the official minified builds,
│                          #   the worker keeping its NON-min file NAME —
│                          #   pdf.js's fake-worker fallback hard-codes
│                          #   import("./pdf.worker.mjs")) + pdfData.mjs
│                          #   (2.5 MB: the full cmaps/*.bcmap (168) +
│                          #   standard_fonts (14) inlined as base64 with
│                          #   a binaryResource(kind, filename) resolver
│                          #   and the Uint8Array.toHex shim).
│                          #   devDps: docx, pptxgenjs, pdfjs-dist,
│                          #   esbuild (MIT/Apache-2.0).
│
├── backend/              # THE BACKEND CONTRACT (docs/BACKEND_CONTRACT.md) —
│   │                      #   what the frontend needs from an agent runtime,
│   │                      #   in the frontend's OWN vocabulary, plus the
│   │                      #   OpenCode adapter that satisfies it. The whole
│   │                      #   app depends on `Backend` and nothing else:
│   │                      #   stores, hooks and components never see a wire
│   │                      #   type, an endpoint path or a server quirk, so
│   │                      #   OpenCode is ONE compatible backend and a
│   │                      #   self-hosted one can be built against the same
│   │                      #   contract, capability by capability. The
│   │                      #   document is the prose twin: the per-method
│   │                      #   inventory, the rules every backend must honor,
│   │                      #   the quirk register, the milestone roadmap.
│   ├── types.ts           # The contract's domain types (sessions, models,
│   │                      #   permission/form requests, shells, diffs, the
│   │                      #   message page). First observed on OpenCode
│   │                      #   v2.0.x — per-type comments cite where a shape
│   │                      #   CAME FROM; field names are deliberately not
│   │                      #   renamed (a second backend adopts them). Also
│   │                      #   SessionList / SessionCreateBody / PromptFile +
│   │                      #   fileRefToPromptFile; re-exports chatMessages.ts.
│   │                      #   ToolContentPiece models a tool-result piece:
│   │                      #   text, or a file `{type:"file", uri, mime,
│   │                      #   name}` (web_screenshot's inline picture — a
│   │                      #   file piece has no `text`; filter on `type`).
│   ├── chatMessages.ts    # The transcript's message VIEW MODEL: Assistant*Part,
│   │                      #   ChatUserMessage (with the LOCAL-ONLY
│   │                      #   localKey/sendFailed/command fields of the
│   │                      #   optimistic UI), the ChatMessage union, the type
│   │                      #   guards + nextLocalId() (the collision-proofed
│   │                      #   `local-*` id every optimistic row mints).
│   ├── events.ts          # THE EVENT VOCABULARY: EventMap (every bus event
│   │                      #   the frontend consumes + its payload), EVENT_TYPES
│   │                      #   (its runtime twin, compile-time-checked against
│   │                      #   the map), isEventType, and BackendEvent — the
│   │                      #   discriminated union handlers receive, so an
│   │                      #   `event.type` comparison narrows `event.data`.
│   ├── backend.ts         # The `Backend` interface: one interface per domain
│   │                      #   (Info / Session / Usage / Catalog / Attention /
│   │                      #   Fs / Shell / Diff / Vcs) composed into ONE
│   │                      #   FLAT handle — call sites read `api.sendPrompt(…)`.
│   │                      #   No capability flag, no registry: one backend at
│   │                      #   a time, picked at the composition root. A pure
│   │                      #   helper takes a `Pick<Backend, …>` slice of what
│   │                      #   it calls (tests fake exactly that, no cast);
│   │                      #   ShellRunner is the shared shell slice.
│   │                      #   BackendStatus + ConnectionErrorReason too.
│   ├── connectionContext.tsx # THE CONTEXT SPLIT, base layer: ConnectionProvider
│   │                      #   + useConnection() distribute the connected
│   │                      #   `Backend` handle (`api`, null while disconnected;
│   │                      #   every consumer handles that shape), the
│   │                      #   app-lifetime event bus (`subscribe` — handlers
│   │                      #   outlive connection instances and credential
│   │                      #   rotations) and the status to anything needing a
│   │                      #   raw handle (settings' credential flows, composer
│   │                      #   file/command lookups, terminal output polling).
│   ├── boundary.test.ts   # THE BOUNDARY GUARD (node:test, pure file scan):
│   │                      #   R1 the adapter's transport is private — only
│   │                      #   backend/opencode/index.ts is importable outside
│   │                      #   it (App.tsx may also import the connection
│   │                      #   hook); R2 only the HOST_SPECIFIC allowlist
│   │                      #   imports that entry, each file with its reason;
│   │                      #   R3 no stale allowlist entries — the list's
│   │                      #   length IS the remaining OpenCode coupling, and
│   │                      #   it only ever shrinks; R4 the contract is a leaf
│   │                      #   (siblings, react, node builtins only); R5 the
│   │                      #   Rust spawn commands are named only in the
│   │                      #   adapter; R6 no @opencode-ai/sdk import.
│   │                      #   src/plugins/ is not scanned (server-side code).
│   └── opencode/          # THE OpenCode adapter — the ONLY directory that
│       │                  #   knows OpenCode's wire. `class OpenCodeBackend
│       │                  #   … implements Backend` is the compile-time proof
│       │                  #   that OpenCode is a compatible backend. Its two
│       │                  #   host-specific domains (integrations, config)
│       │                  #   are NOT on the contract: reached only through
│       │                  #   asOpenCode() by the allowlisted files.
│       ├── index.ts       # The adapter's PUBLIC entry (rule R1): re-exports
│       │                  #   OpenCodeBackend, asOpenCode() (an instanceof
│       │                  #   narrowing — null means "this backend cannot do
│       │                  #   that", each caller's existing degradation) and
│       │                  #   the wire types. Everything below is private.
│       ├── events.ts      # toBackendEvent — the event-stream BOUNDARY: one
│       │                  #   wire frame becomes one contract BackendEvent,
│       │                  #   or null for every event the frontend does not
│       │                  #   consume (dropped at the door). A pass-through
│       │                  #   while OpenCode's vocabulary IS the contract's.
│       ├── wire.ts        # Wire types with no contract home: config entries,
│       │                  #   plugin info, MCP server info, the integrations
│       │                  #   catalog — the host-specific surface's shapes.
│       ├── useOpenCode.ts # The OpenCode CONNECTION lifecycle (the former
│       │                  #   opencode/useOpencode.ts). DESKTOP: invoke
│       │                  #   ("opencode_start") → OpenCodeBackend + the SSE
│       │                  #   stream; the server lifecycle is Rust-owned (the
│       │                  #   effect cleanup never stops it, so StrictMode
│       │                  #   cannot tear it down; "opencode-status" surfaces
│       │                  #   async exits). MOBILE: the frp route's remote
│       │                  #   branch, unchanged — liveness-first connect
│       │                  #   (ping()), the 30s credential watch. Owns THE
│       │                  #   EVENT BOUNDARY: every wire frame goes through
│       │                  #   toBackendEvent() before the app-lifetime
│       │                  #   handler set sees it.
│       ├── eventStream.ts # SSE transport: the raw OpencodeEvent envelope +
│       │                  #   streamServerEvents (fetch-based; the
│       │                  #   Authorization header rules out native
│       │                  #   EventSource) with backoff reconnect; onOpen
│       │                  #   after every successful (re)connection).
│       └── api/           # THE opencode REST client — OpenCodeBackend's
│       │                  #   transport, private to the adapter (rule R1).
│       │                  #   Split 2026-11
│       │                  #   from the former 963-line api.ts by endpoint
│       │                  #   domain (the design note updated: the surface is
│       │                  #   pinned in ONE LIBRARY against SDK drift, not one
│       │                  #   file): transport.ts (ApiTransport — the protected-
│       │                  #   for-composition fetch plumbing: request/
│       │                  #   requestRaw/Text/Blob + httpError/locationQuery/
│       │                  #   requestLocationData + UPLOAD_TIMEOUT_MS) +
│       │                  #   sessions.ts (lifecycle/prompts/inbox/revert,
│       │                  #   the endpoint map) + vcs.ts (diffs/branches/
│       │                  #   worktrees) + shell.ts (incl. awaitShell) +
│       │                  #   catalog.ts (models/agents/providers/projects/
│       │                  #   commands/switches) + requests.ts (permissions/
│       │                  #   forms/saved) + integrations.ts (auth/OAuth/
│       │                  #   credentials; getIntegration also reads the
│       │                  #   integrations remote MCP servers register at
│       │                  #   runtime — the entry point of the MCP
│       │                  #   sign-in) + config.ts (config/plugins/mcp) +
│       │                  #   websearch.ts (the built-in search-provider
│       │                  #   registry — v2.0.11's five providers; the
│       │                  #   first call per server answers []) + fs.ts
│       │                  #   (location-confined reads, absolute writes).
│       │                  #   Each domain exports `export interface XxxApi` +
│       │                  #   a ThisType<ApiTransport>-bound method object;
│       │                  #   index.ts merges the interfaces onto the class
│       │                  #   (declaration merging) and Object.assigns the
│       │                  #   objects onto the prototype — types and runtime
│       │                  #   in lockstep, zero inference gymnastics. The
│       │                  #   domain files import NOTHING outside the library
│       │                  #   but the contract (types.ts + backend.ts, type-only) — the
│       │                  #   library boundary is absolute. OpenCodeBackend: hand-rolled typed
│       │                  #   REST client (fetch + basic auth, `{"data": …}` envelope unwrap).
│       │                  #   UPLOAD_TIMEOUT_MS: requestRaw takes an optional
│       │                  #   abort deadline (AbortController + timer, no
│       │                  #   AbortSignal.timeout engine dependency) —
│       │                  #   sendPrompt and the divert's writeBinaryFile
│       │                  #   pass 120s: they carry the base64 attachment
│       │                  #   bodies, the mobile frp route's biggest
│       │                  #   uploads, and a dropped tunnel would park the
│       │                  #   fetch forever (reads as an endless send).
│       │                  #   Hand-rolled on purpose: the SDK's generated
│       │                  #   client drifts from the installed v2.0.x server
│       │                  #   (paths & body encoding); the SDK is not imported
│       │                  #   at all. Server quirks documented inline:
│       │                  #   messages `limit` caps at 200; session create sends
│       │                  #   `location.directory` (a flat `directory` is silently
│       │                  #   ignored) and ACCEPTS `metadata` (curl-verified
│       │                  #   v2.0.11, echoed + listed — the cross-instance
│       │                  #   whitelist stamp, see sessionRegistry.CLIENT_SOURCE);
│       │                  #   `?roots=true` doesn't work (root sessions are
│       │                  #   filtered client-side); questions are forms on this
│       │                  #   server generation; GET /api/session/active seeds busy
│       │                  #   state predating the event stream. Also the session
│       │                  #   REVERT trio (stage/clear/commit — the
│       │                  #   edit-last-message primitive, v2.0.11): staging
│       │                  #   at message M undoes the file changes of the
│       │                  #   turns after M immediately, committing deletes
│       │                  #   M AND everything after it, and clearing
│       │                  #   re-applies the undone files. Plus the binary
│       │                  #   fs/read (readFileBlob → Blob, same
│       │                  #   location-confined shape as readTextFile)
│       │                  #   feeding the attachment-chip image previews.
│       │                  #   Plus turnDiff — the per-TURN diff
│       │                  #   (GET /api/session/{id}/diff?from=<userMsg>,
│       │                  #   binary-verified v2.0.11) feeding the run
│       │                  #   footers' edit summaries: snapshot-based, so
│       │                  #   subagent/bash edits count and the `from`
│       │                  #   must be a USER message id (a turn spans
│       │                  #   prompt → next idle; steered prompts join
│       │                  #   the same turn). Plus the BRANCH/WORKTREE
│       │                  #   trio feeding the title-bar chip and the
│       │                  #   branch-bound sessions (all curl-verified
│       │                  #   v2.0.11): listBranches (GET /api/vcs/branch
│       │                  #   — markerless list, same warmup-empty-first-
│       │                  #   call race as workspaceDiff) and createWorktree
│       │                  #   (/api/worktree, projectID-addressed; create
│       │                  #   checks out DETACHED at the branch tip. The
│       │                  #   list / remove routes are deliberately NOT
│       │                  #   wrapped — removal is never automatic, see
│       │                  #   worktreeSessions.
│       │                  #   Current branch = readTextFile of
│       │                  #   .git/HEAD + gitInfo.parseGitHead. PLUS the
│       │                  #   SHELL EXECUTION PRIMITIVE feeding the worktree
│       │                  #   write-back (worktreeSync.ts): spawnShell
│       │                  #   (POST /api/shell — single command string via
│       │                  #   the user's LOGIN SHELL, argv-style args
│       │                  #   silently ignored, curl-verified) + awaitShell
│       │                  #   (polls the shell RECORD until exited; the
│       │                  #   exit code comes from data.exit — echoing $?
│       │                  #   would be a bashism under fish). PLUS THE
│       │                  #   SESSION INBOX trio feeding the interrupt
│       │                  #   sweep AND the queued-prompt mirror
│       │                  #   (source-verified v2.0.11):
│       │                  #   listSessionInbox (GET /api/session/{id}/inbox
│       │                  #   — the PERSISTED pending input table, rows
│       │                  #   ordered by enqueued_seq; a prompt POSTed
│       │                  #   mid-run without `delivery` parks there as
│       │                  #   a steer row until a step boundary promotes
│       │                  #   it, while delivery:"queue" rows are the
│       │                  #   SERVER-NATIVE queued prompts — invisible
│       │                  #   to the running turn, auto-drained as fresh
│       │                  #   turns when it ends, and readable by every
│       │                  #   client; see promptQueue.ts) +
│       │                  #   cancelSessionInbox (DELETE
│       │                  #   /api/session/{id}/inbox/{inboxID} — no-op
│       │                  #   on already-delivered rows; emits
│       │                  #   session.inbox.cancelled) — the server's
│       │                  #   interrupt endpoint does NOT clear the
│       │                  #   inbox, so "stop means stop" needs the sweep
│       │                  #   (useSessionMessages.interrupt). sendPrompt
│       │                  #   takes an optional delivery:"queue" — the
│       │                  #   POST RESPONSE IS the inbox row (id +
│       │                  #   delivery + payload, curl-verified), which
│       │                  #   is what lets the optimistic queue row
│       │                  #   adopt the server id without text matching.
├── opencode/              # THE domain layer — backend-AGNOSTIC since the
│   │                      #   backend contract: everything here consumes the
│   │                      #   `Backend` handle (src/backend/) through the
│   │                      #   context split or the use* hooks, never OpenCode
│   │                      #   itself — the directory keeps its historical
│   │                      #   name. The few files that DO need an OpenCode-only
│   │                      #   mechanism are on the boundary guard's allowlist
│   │                      #   (docs/BACKEND_CONTRACT.md §10).
│   ├── configFiles.ts     # globalConfigTarget — where the global opencode.json
│   │                      #   lives, derived from GET /api/config (pure), plus
│   │                      #   readGlobalConfig — the ONE discovery+read step
│   │                      #   (listConfigEntries → target → name → readTextFile)
│   │                      #   every server-config editor shares (ModelSettings,
│   │                      #   SystemPromptSection) — and updateGlobalConfig,
│   │                      #   the ONE locked read→merge→write over that
│   │                      #   document (pluginConfigShared's
│   │                      #   serializeConfigWrite; re-reads INSIDE the lock,
│   │                      #   a failed read never reaches the builder) behind
│   │                      #   the custom-provider saves and the web-search
│   │                      #   field.
│   │                      #   node-testable via a fake api (configFiles.test.ts).
│   ├── serverAuth.ts     # The shared lumina-code-server ACCOUNT flow — the ONE
│   │                      #   sign-in/sign-out implementation behind the
│   │                      #   settings' Server pane (desktop) and the mobile
│   │                      #   login screen (both previously carried verbatim
│   │                      #   clones): validateSignInInput (bad-url /
│   │                      #   missing-credentials), nextServerFormState (the
│   │                      #   custom/official toggle's reset rule),
│   │                      #   performServerSignIn (login + device label) and
│   │                      #   signOutServer (best-effort revoke + clear — a
│   │                      #   network failure must not strand the user).
│   │                      #   Callers own their connection-store writes + UI
│   │                      #   state. node-testable (serverConnection's
│   │                      #   parameter-property constructor was made explicit
│   │                      #   for the node strip loader).
│   ├── settingsSync.ts   # THE MULTI-CLIENT SETTINGS SYNC, pure planning
│   │                      #   half (server twin: server/src/lib/settings.ts;
│   │                      #   engine: hooks/useSettingsSync.ts). The
│   │                      #   settings that follow the USER across devices
│   │                      #   (SYNCED_KEYS whitelist: systemPrompt +
│   │                      #   visionModel + the judge's two keys —
│   │                      #   permissionJudge (model) and
│   │                      #   permissionJudgeLevel (the high-risk
│   │                      #   threshold; absent = "standard"), two keys
│   │                      #   on ONE plugin namespace, each landing only
│   │                      #   its own field so neither resets the other —
│   │                      #   the global
│   │                      #   opencode.json's plugin options; modelVisibility, the
│   │                      #   disabled-models/disabled-providers pair as
│   │                      #   ONE key so a provider toggle's double write
│   │                      #   stays atomic; sessionPins — the
│   │                      #   pinned-session id SET, whose inert-entry
│   │                      #   rule (an id matching no sidebar row is
│   │                      #   ignored) is what makes it safe to sync
│   │                      #   across desktops with entirely different
│   │                      #   opencode storages; and the daily/dev pair
│   │                      #   from appMode.ts — appMode (the stored mode
│   │                      #   PREFERENCE "daily"|"dev", never the effective
│   │                      #   mode: a git-less machine forces daily at read
│   │                      #   time and must not upload it over another
│   │                      #   device's dev) and modeSwitcherVisible
│   │                      #   (boolean, default true), TWO keys so a mode
│   │                      #   switch never resends the visibility another
│   │                      #   device changed), reconciled against the
│   │                      #   account's authoritative KV on
│   │                      #   lumina-code-server. CONFLICT POLICY: pure
│   │                      #   LAST-WRITE-WINS by server write order, NO
│   │                      #   revision gate — a PUT is an intentional
│   │                      #   overwrite, not a read-modify-write (the
│   │                      #   race that matters — an in-flight reconcile
│   │                      #   landing over an edit made mid-await — is
│   │                      #   closed client-side by the ENGINE's
│   │                      #   pre-apply dirty re-check; JS is
│   │                      #   single-threaded, so the guard has no
│   │                      #   window). planSettingsSync is the pure
│   │                      #   decision table: dirty keys upload (local
│   │                      #   wins), clean keys adopt the server copy,
│   │                      #   with a FIRST-SYNC guard (a pre-sync
│   │                      #   non-default local value uploads instead of
│   │                      #   being overwritten) and skip rules for
│   │                      #   unavailable locals (JSONC config) and
│   │                      #   malformed server values (forward
│   │                      #   compatibility). The dirty/everSynced
│   │                      #   flags persist (createPersistedStore — a
│   │                      #   restart keeps pending uploads pending);
│   │                      #   markSettingsSyncDirty is what UI SAVE paths
│   │                      #   call (SystemPromptSection/ToolModelPane/
│   │                      #   useDisabledModels/useSessionPins). pluginOptionIo is the
│   │                      #   plugin keys' IO adapter with its
│   │                      #   dependencies INJECTED (readGlobalConfig +
│   │                      #   ensureLuminaToolsPlugin live in the engine
│   │                      #   — useLuminaTools pulls the plugin source
│   │                      #   through vite's ?raw and would break
│   │                      #   node-testability here); applyLocal
│   │                      #   re-reads the config FRESH and merges only
│   │                      #   its key, so concurrent saves of the OTHER
│   │                      #   plugin field survive. node-testable
│   │                      #   (settingsSync.test.ts).
│   ├── appMode.ts         # THE DAILY/DEV MODE SPLIT. A persistedStore
│   │                      #   ("lumina-code:app-mode", the useThemePreference
│   │                      #   pattern) remembering which half of the app the
│   │                      #   user is in — default "daily" (the product's
│   │                      #   non-developer stance), the last choice kept
│   │                      #   across restarts. THE GIT GATE: dev's features
│   │                      #   all assume a git machine (branch pickers,
│   │                      #   worktrees, diffs), so a machine WITHOUT git
│   │                      #   gets a DISABLED dev tab — probeGitAvailability
│   │                      #   runs `git --version` through the server's
│   │                      #   shell API once per connection (spawnShell, the
│   │                      #   worktreeSync precedent; the command is legal
│   │                      #   in every login-shell dialect incl. PowerShell),
│   │                      #   records the verdict in a module store, and
│   │                      #   useAppMode() FORCES "daily" on a CONFIRMED
│   │                      #   absence (an UNKNOWN probe keeps the stored
│   │                      #   choice — a flaked probe must not yank a
│   │                      #   restored dev session to the welcome screen;
│   │                      #   the switcher renders once the probe SETTLES:
│   │                      #   confirmed-absent keeps the dev tab visible
│   │                      #   but disabled + install-git hover hint,
│   │                      #   unknown hides the row entirely).
│   │                      #   The probe's ATTEMPT also settles a probed
│   │                      #   flag (gitProbed/useGitProbed) that feeds the
│   │                      #   BOOT GATE (BootScreen): the reveal's first
│   │                      #   frame must carry the final mode state —
│   │                      #   verdict OR probe failure (unknown is a
│   │                      #   stable conservative UI), never a hung
│   │                      #   attempt (the 15s valve covers that). The
│   │                      #   probe MOUNTS at the connection level
│   │                      #   (AppBody's useGitProbe, beside the
│   │                      #   connect-time installers): the phone
│   │                      #   layout's SessionBar is lazily mounted in
│   │                      #   the drawer, so a sidebar mount point would
│   │                      #   leave boot waiting on a probe that never
│   │                      #   starts.
│   │                      #   SESSION-SIDE: modeMetadata is the creation-time
│   │                      #   stamp (beside CLIENT_SOURCE, create-only
│   │                      #   metadata) and sessionMode derives it back —
│   │                      #   unstamped sessions (pre-mode builds, TUI/CLI
│   │                      #   strangers, imports) read as "dev". ALSO
│   │                      #   pickableAgents (pure): the mode picker's SCOPE
│   │                      #   rule — dev never lists lumina-daily, daily
│   │                      #   lists ONLY it (the plan agent stays reachable
│   │                      #   via the model's own plan_mode switch; the
│   │                      #   picker is the escape hatch back); passes the
│   │                      #   list through unchanged when lumina-daily is
│   │                      #   absent (install failed / catalog loading) so
│   │                      #   daily never faces an empty picker. Shared by
│   │                      #   ComposerToolbar's picker and useSessionFlow's
│   │                      #   staged/default agent derivations. THE
│   │                      #   SWITCHER VISIBILITY preference (the
│   │                      #   settings page's "Show mode switcher"
│   │                      #   switch; store key
│   │                      #   lumina-code:mode-switcher-visible, default
│   │                      #   on, the default persisting as absence)
│   │                      #   hides only the sidebar's switcher ROW —
│   │                      #   the two-page slider, the keyboard shortcut
│   │                      #   and the settings row keep switching modes.
│   │                      #   BOTH the mode and the visibility are
│   │                      #   MULTI-CLIENT SYNCED settings (the "appMode"
│   │                      #   and "modeSwitcherVisible" keys of
│   │                      #   opencode/settingsSync.ts — the sessionPins
│   │                      #   pattern for pure client-local state):
│   │                      #   setAppMode / setModeSwitcherVisible mark
│   │                      #   their key dirty on a CHANGE, the engine
│   │                      #   lands other devices' values through the
│   │                      #   SILENT applySyncedAppMode /
│   │                      #   applySyncedModeSwitcherVisible, and the
│   │                      #   IO adapters appModeIo /
│   │                      #   modeSwitcherVisibleIo read the STORED
│   │                      #   preference — never the effective mode a
│   │                      #   git-less machine forces. A landing re-renders
│   │                      #   exactly like a user switch, so useSessionFlow's
│   │                      #   mode-switch effect moves the view to the new
│   │                      #   half on the adopting device.
│   │                      #   node-testable (storage-stub + query re-import).
│   ├── defaultWorkspace.ts # THE DAILY WORKSPACE: ~/Documents/LuminaWorkspace
│   │                      #   — the mode's fixed working AREA (a
│   │                      #   non-developer never picks folders).
│   │                      #   defaultWorkspacePath (pure join, trailing-slash
│   │                      #   tolerant), resolveDefaultWorkspace (GET
│   │                      #   /api/location = the spawned server's cwd =
│   │                      #   $HOME), ensureDefaultWorkspace — the first send
│   │                      #   materializes the folder by seeding README.md +
│   │                      #   AGENTS.md through experimental/fs/write
│   │                      #   (creates parents); each file is written ONLY on
│   │                      #   a 404 read (never overwrites; a FAILED read is
│   │                      #   not "absent" — the readOrNull contract), and the
│   │                      #   AGENTS.md IS the daily mode's behavioral half:
│   │                      #   the server reads it for every session under
│   │                      #   the workspace (OpenCode loads AGENTS.md
│   │                      #   upward toward home — subfolder sessions
│   │                      #   included), no app-level mode system needed.
│   │                      #   PER-SESSION SUBDIRECTORIES: every NEW daily
│   │                      #   session gets its own folder at
│   │                      #   <workspace>/Sessions/<name>/ —
│   │                      #   sessionFolderName mints a readable name from
│   │                      #   the FIRST PROMPT (CJK kept verbatim, quotes
│   │                      #   dropped, other non-alphanumerics folded to
│   │                      #   dashes, capped; empty → 会话-timestamp
│   │                      #   fallback) and resolveSessionDirectory
│   │                      #   dedupes -2, -3… against the hidden marker
│   │                      #   .lumina-session.json (its fs/write IS the
│   │                      #   materialization — the server's bash needs the
│   │                      #   cwd to exist; 500-missing-dir reads as free,
│   │                      #   unreadable probes return null rather than
│   │                      #   guess). The session's directory IS that
│   │                      #   folder, so documents stay isolated per
│   │                      #   session; failures fall back to the workspace
│   │                      #   ROOT (sendFirst). Session directories are
│   │                      #   create-only — the name never follows the
│   │                      #   later AI-generated title.
│   │                      #   node-testable (fake api).
│   ├── obscuraSidecar.ts # The Obscura sidecar's status as the Rust host
│   │                      #   reports it (src-tauri/src/obscura.rs's
│   │                      #   `obscura_status` command — the only naming of
│   │                      #   it on this side; change both or never): the
│   │                      #   resolved path, the `--version` line, or the
│   │                      #   probe's error. Feeds the 网页截图 settings
│   │                      #   pane's status row. The sidecar itself is run
│   │                      #   by the PLUGIN inside the opencode server
│   │                      #   process (see luminaTools.js), not here.
│   ├── useLuminaTools.ts  # The custom-tools plugin's install half:
│   │                      #   ensureLuminaToolsPlugin(api, options?) writes the
│   │                      #   plugin file + the config entry (diff-gated — the
│   │                      #   server hot-reloads on every config write), and
│   │                      #   useLuminaToolsInstall (AppBody, once per
│   │                      #   connection) keeps both current so the always-on
│   │                      #   plan_mode tool exists from the first prompt on.
│   │                      #   BESIDE the daily-agent probe, luminaJudgeAgent
│   │                      #   Missing (toolPluginConfig) is a second upgrade
│   │                      #   trigger: while the permission judge's model is
│   │                      #   configured, a missing judge agent rewrites the
│   │                      #   config once (see permissionJudge.ts).
│   │                      #   The same rewrite ALSO plants the MANAGED SLASH
│   │                      #   COMMANDS (/mcp, /plugin — toolPluginConfig's
│   │                      #   managedCommandsCurrent probe is an upgrade
│   │                      #   trigger beside luminaDailyAgentMissing), so
│   │                      #   teaching-models-how-to-configure commands ship
│   │                      #   with the plugin. Passing options REPLACES the
│   │                      #   stored options wholesale (per-tool namespaces
│   │                      #   AND plugin-level fields like the General tab's
│   │                      #   systemPrompt — save sites spread the
│   │                      #   read-back current options first);
│   │                      #   omitting them preserves what's configured.
│   │                      #   Failures log and degrade to "tool absent".
│   │                      #   builtinBrowserRuleCurrent is the third
│   │                      #   upgrade trigger beside the agent and command
│   │                      #   probes: an install written before the built-in
│   │                      #   `browser` tool set's deny rule existed (or a
│   │                      #   hand edit that dropped it) rewrites the file
│   │                      #   once even though the options are unchanged.
│   ├── toolPluginConfig.ts # Pure custom-tools config logic (moved out of
│   │                      #   components/settings when useLuminaTools needed
│   │                      #   it — layering, §3.1): the lumina-tools plugin
│   │                      #   entry upsert/read-back/entry-present probe in
│   │                      #   the global opencode.json's `plugins` array
│   │                      #   (per-tool options + the PLUGIN-LEVEL
│   │                      #   systemPrompt — the General tab's custom
│   │                      #   system prompt, set/cleared through
│   │                      #   withSystemPrompt; foreign entries preserved;
│   │                      #   the entry is ALWAYS written now — plan_mode
│   │                      #   ships always-on) + the restricted helper agents
│   │                      #   in the config's `agents` section (v2.0.11 has
│   │                      #   no plugin-side agent add) + the MANAGED SLASH
│   │                      #   COMMANDS in the config's `commands` section —
│   │                      #   /mcp and /plugin, JSON command entries
│   │                      #   (spike-verified 2026-10-25 against the pinned
│   │                      #   sidecar: JSON `commands` entries list beside
│   │                      #   markdown files via GET /api/command, `$ARGUMENTS`
│   │                      #   substitutes, `!`cat <path>`` shell blocks run
│   │                      #   server-side at submission, and the only
│   │                      #   built-ins are init/review — no collisions):
│   │                      #   each template (mcpCommandTemplate /
│   │                      #   pluginCommandTemplate, the config file's
│   │                      #   ABSOLUTE path baked in) teaches the model to
│   │                      #   edit the JSON directly (mcp.servers shapes /
│   │                      #   plugins array shapes, global vs project
│   │                      #   documents, merge-don't-rewrite) and NEVER run
│   │                      #   the `opencode` CLI — the PATH binary is an
│   │                      #   unrelated install beside the app's bundled
│   │                      #   sidecar. MANAGED_COMMAND_MARK (the templates'
│   │                      #   first line) is the ownership marker: a
│   │                      #   user-defined same-name command is respected
│   │                      #   verbatim, and the plugin's configGuideFor
│   │                      #   recognizes an expanded command by it (no
│   │                      #   duplicate guide injection). managedCommands
│   │                      #   Current is the installer's stale-template
│   │                      #   probe. + the vision-capable
│   │                      #   model filter. ALSO the PERMISSION JUDGE's
│   │                      #   options (permissionJudge.model — the
│   │                      #   frontend judge's selected model, NOT a
│   │                      #   plugin tool; systemPrompt precedent — and
│   │                      #   permissionJudge.level, JudgeLevel: the
│   │                      #   high-risk auto-approve threshold, absent =
│   │                      #   standard, judgeLevelOf normalizes) and
│   │                      #   its restricted helper agent
│   │                      #   lumina-permission-judge (planted while the
│   │                      #   model is configured: hidden, steps:1,
│   │                      #   deny-all, request.body {max_tokens:300,
│   │                      #   temperature:0} — the per-agent request
│   │                      #   override is a spike-verified v2.0.11
│   │                      #   field; its SYSTEM TEXT follows the level —
│   │                      #   standard asks unless low-risk AND clearly
│   │                      #   what the user asked, aggressive makes allow
│   │                      #   the default — so luminaJudgeAgentCurrent
│   │                      #   compares against the configured level's
│   │                      #   definition: a level switch rewrites the
│   │                      #   agent like a stale one;
│   │                      #   luminaJudgeAgentMissing is the
│   │                      #   installer's upgrade probe; the definition
│   │                      #   carries no `model` — the frontend pins it
│   │                      #   per call — see permissionJudge.ts).
│   │                      #   ALSO OWNS the
│   │                      #   HARNESS-PERFORMANCE config half
│   │                      #   (LUMINA_DAILY_AGENT_ID, spike-verified
│   │                      #   2026-10-23): lumina-daily — a PRIMARY agent
│   │                      #   whose `system` replaces build's
│   │                      #   developer persona and whose permissions DENY
│   │                      #   bash (a deny {action, resource:"*"} rule
│   │                      #   removes the tool from the agent's tool list
│   │                      #   ENTIRELY — v2.0.11 has NO agent.tools map;
│   │                      #   the SDK's tools/prompt/name fields are
│   │                      #   NEWER than the server and silently
│   │                      #   stripped, the real ones are
│   │                      #   system/description/mode/permissions),
│   │                      #   written ALWAYS with the plugin —
│   │                      #   luminaDailyAgentMissing feeds the
│   │                      #   installer's upgrade-path rewrite (options
│   │                      #   unchanged would otherwise skip it) — plus
│   │                      #   the top-level tool_output ceiling
│   │                      #   ({max_lines, max_bytes}, user-set values
│   │                      #   preserved). NOTE: the plan workflow's
│   │                      #   approval gate deliberately has NO config
│   │                      #   rule — plugin tools have no execution-time
│   │                      #   permission check on v2.0.11 (see the
│   │                      #   plugin source's Route A poll gate).
│   │                      #   node-testable.
│   ├── pluginConfigShared.ts # The plugins-array mechanics shared by every
│   │                      #   Lumina plugin installer (extracted when
│   │                      #   officePluginConfig needed the same moves):
│   │                      #   parseRoot/pluginsSection/findOwnEntry/
│   │                      #   upsertPluginEntry (foreign entries
│   │                      #   preserved verbatim; options embedded only
│   │                      #   when given) PLUS the config WRITE LOCK
│   │                      #   (serializeConfigWrite — a promise chain
│   │                      #   serializing every read→merge→write batch:
│   │                      #   the lumina-tools and office-tools
│   │                      #   connect-time installers race on the same
│   │                      #   file, and interleaved batches would
│   │                      #   clobber each other's entries). Consumed
│   │                      #   by toolPluginConfig + useLuminaTools +
│   │                      #   officePluginConfig + useOfficeTools.
│   │                      #   node-testable (through its consumers +
│   │                      #   officePluginConfig.test.ts's lock cases).
│   ├── officePluginConfig.ts # Pure office-tools config logic (the simple
│   │                      #   twin of toolPluginConfig — the plugin reads
│   │                      #   no options and defines no helper agents):
│   │                      #   entry upsert/read-back/entry-present over
│   │                      #   the shared mechanics. node-testable
│   │                      #   (officePluginConfig.test.ts, incl. the
│   │                      #   dual-installer coexistence shape).
│   ├── useOfficeTools.ts  # The office-tools plugin's install half (the
│   │                      #   useLuminaTools pattern): ensureOfficeTools
│   │                      #   Plugin writes index.js + vendor/docx.mjs +
│   │                      #   vendor/pptxgenjs.mjs + the pdf.js trio
│   │                      #   (pdf.min.mjs / pdf.worker.mjs /
│   │                      #   pdfData.mjs, ~5 MB total — written once,
│   │                      #   then diff-gated; each file checked
│   │                      #   against the committed sources pulled in
│   │                      #   via ?raw) plus the config entry, the whole
│   │                      #   batch under the shared write lock;
│   │                      #   useOfficeToolsInstall (AppBody, beside
│   │                      #   useLuminaToolsInstall) keeps all current
│   │                      #   so write_document/read_document exist from
│   │                      #   the first prompt on. Failures degrade to
│   │                      #   "tool absent" (logged).
│   ├── docstruct.ts       # The frontend half of the office-tools SIDECAR
│   │                      #   contract (see the plugin source — this TS
│   │                      #   module is its mirror): block/slide types,
│   │                      #   lenient parseDocstruct (unknown version /
│   │                      #   foreign source / missing arrays → null =
│   │                      #   "no preview"; unknown block TYPES kept —
│   │                      #   the renderer skips them, forward-compatible
│   │                      #   with a newer plugin), isOfficeDocument,
│   │                      #   docstructSidecarPath (the same join the
│   │                      #   plugin performs) and docstructStale (byte-
│   │                      #   count mismatch = edited in Word since).
│   │                      #   node-testable (docstruct.test.ts).
│   ├── pluginsMcp.ts    # Pure read/merge logic for the Plugins & MCP
│   │                      #   manager (useExtensions.ts +
│   │                      #   settings/ExtensionsSettings.tsx). All
│   │                      #   verified live + against source on v2.0.11:
│   │                      #   the MCP toggle is `mcp.servers.<name>
│   │                      #   .disabled` (legacy `mcp.<name>.enabled`)
│   │                      #   in the DECLARING document; the plugin
│   │                      #   toggle is a `"-<pluginId>"` REMOVE
│   │                      #   directive in the `plugins` array (matches
│   │                      #   the plugin's DECLARED id, never its
│   │                      #   package path; directives apply across
│   │                      #   documents in priority order, later wins —
│   │                      #   so a directive lands in the highest
│   │                      #   document that DECLARES the plugin, else
│   │                      #   the global one for auto-discovered
│   │                      #   locals). A disabled plugin is INVISIBLE to
│   │                      #   GET /api/plugin — the disabled rows come
│   │                      #   from the directives (disabledPluginIds).
│   │                      #   mcpServerTypes derives local/remote labels
│   │                      #   (the status endpoint carries no type).
│   │                      #   Both writes HOT-RELOAD. node-testable
│   │                      #   (pluginsMcp.test.ts).
│   ├── useExtensions.ts # The manager's STATEFUL half (mounted in
│   │                      #   ExtensionsSettings): loads /api/plugin +
│   │                      #   /api/mcp + /api/config, refreshes on
│   │                      #   plugin.updated / mcp.status.changed /
│   │                      #   config.updated (one debounced re-pull per
│   │                      #   burst), and performs the toggles — read
│   │                      #   raw document → merge → fs/write, with
│   │                      #   optimistic rows, refusal reasons
│   │                      #   (jsonc / no-document / read / merge /
│   │                      #   write) surfaced per row and every error
│   │                      #   logged. Also exposes the global config
│   │                      #   directory (the log reader's shell cwd). MCP
│   │                      #   SIGN-IN: a `needs_auth` server has NO
│   │                      #   dedicated auth endpoint (binary- +
│   │                      #   curl-verified v2.0.11; v2.7.0's OpenAPI is
│   │                      #   the same) — each remote server with OAuth
│   │                      #   registers an integration for itself at
│   │                      #   runtime (`integrationID`, one oauth method)
│   │                      #   and the sign-in IS an OAuth attempt against
│   │                      #   it (the TUI's /mcps does the same;
│   │                      #   /api/experimental/mcp/{server}/connect only
│   │                      #   reconnects). signInMcp resolves the method
│   │                      #   (getIntegration) and hands the flow to the
│   │                      #   SHARED OAuth machine (hooks/
│   │                      #   useIntegrationOAuth — opens the URL, polls,
│   │                      #   cancels); the server reconnects the MCP
│   │                      #   server on completion and mcp.status.changed
│   │                      #   reloads the rows. Exposes mcpSignIn (the
│   │                      #   flow filed onto its row), authErrors (per-
│   │                      #   row start failures), signInMcp /
│   │                      #   cancelMcpSignIn. ONE flow at a time (the
│   │                      #   machine's constraint).
│   ├── mcpLogs.ts       # ONE MCP server's log, read out of the
│   │                      #   machine-wide opencode main log
│   │                      #   (<XDG_DATA_HOME || ~/.local/share>/
│   │                      #   opencode/log/opencode.log — the ONLY
│   │                      #   data source; verified on v2.0.11 AND
│   │                      #   v2.1-dev: no per-MCP log API/event, the
│   │                      #   MCP protocol's logging notifications are
│   │                      #   never captured). The file is 50MB→25MB
│   │                      #   compacted and fs/read has no ranges, so
│   │                      #   the read rides the SHELL API (the
│   │                      #   worktreeSync.ts precedent): server-side
│   │                      #   `grep -F -s 'server=<name>' | tail -n
│   │                      #   200`, ~200 newest lines back. SHELL
│   │                      #   DIALECT SAFETY (live-observed: this dev
│   │                      #   machine's login shell is fish, which
│   │                      #   rejects POSIX VAR=value and ${VAR:-x}) —
│   │                      #   every command sticks to the fish/POSIX/
│   │                      #   PowerShell common subset (quoted
│   │                      #   commands, `;`, `|`, bare $VAR), so the
│   │                      #   data-dir resolution is its own two-line
│   │                      #   probe (echo $XDG_DATA_HOME; echo $HOME)
│   │                      #   and the grep takes an ABSOLUTE path with
│   │                      #   zero expansion; grep exit 1 ("no match")
│   │                      #   is the empty state, exit 2+/spawn-fail
│   │                      #   falls back to the PowerShell pipeline.
│   │                      #   Probe cached per modal session
│   │                      #   (ExtensionsSettings's dataDirRef). Pure
│   │                      #   halves node-testable (mcpLogs.test.ts).
│   ├── visionAttachments.ts # The vision tool's sending half (pure planning +
│   │                      #   one api-bound writer): when the model a prompt is
│   │                      #   bound for lacks image input (catalog
│   │                      #   capabilities.input; unknown = keep inline, zero
│   │                      #   regression), image attachments are NOT inlined as
│   │                      #   prompt parts but written under the global
│   │                      #   config's attachments/ (api.writeBinaryFile) and a
│   │                      #   one-line note is appended to the prompt mapping
│   │                      #   each image's ORIGINAL name to its saved path (a
│   │                      #   JSON {name, path} array — the disk name sanitizes
│   │                      #   CJK away, so the note is the model's only way to
│   │                      #   match "看看 截图.png" to a file) — the model then
│   │                      #   calls the vision tool on them. The note is
│   │                      #   PROTOCOL, hidden from the user: UserBubble
│   │                      #   strips it (splitAttachmentNote, pure — also
│   │                      #   parses the legacy comma-joined format) and shows
│   │                      #   the diverted images as attachment chips instead;
│   │                      #   editResend re-appends the original note so an
│   │                      #   edited prompt keeps its image paths. A failed
│   │                      #   write falls back to inline. THE DIVERT TARGET'S
│   │                      #   RESILIENCE: the config-directory probe
│   │                      #   (GET /api/config) runs once per app run with
│   │                      #   ONE silent retry, every success is remembered
│   │                      #   durably (persistedStore
│   │                      #   "lumina-code:config-directory"), and a dead
│   │                      #   probe falls back to the remembered directory
│   │                      #   across cold starts — on the mobile frp route
│   │                      #   the probe is a full round-trip and its
│   │                      #   transient failure used to degrade a
│   │                      #   text-only model's images to inline, which the
│   │                      #   provider then rejects (live-observed
│   │                      #   glm-5.3: "this model does not support image
│   │                      #   input"); a stale remembrance self-corrects
│   │                      #   (fs/write creates parents, the vision tool
│   │                      #   reads the path just written, the next healthy
│   │                      #   probe re-pins). Only a dead probe with
│   │                      #   NOTHING remembered falls back to inline.
│   │                      #   Wired into BOTH send
│   │                      #   paths (ChatView.handleSend,
│   │                      #   useSessionFlow.sendFirst). node-testable
│   │                      #   (the divert cases re-import the module per
│   │                      #   query — fresh per-run memo + a shared
│   │                      #   localStorage stub re-seeding each instance's
│   │                      #   persisted store).
│   ├── messageStore.ts    # Pure per-session message reducer: applyEvent (bus →
│   │                      #   list), applySeedPage/applyOlderPage (server merges that
│   │                      #   never truncate streamed content). Clone-on-write —
│   │                      #   untouched messages keep identity so memoized rows
│   │                      #   skip re-render. node-testable.
│   │                      #   THE invariant: streamed reasoning/text deltas exist ONLY
│   │                      #   on the event bus (the server persists a part when it
│   │                      #   ENDS, carrying "" until then), so a list must never be
│   │                      #   rebuilt from a server snapshot alone.
│   │                      #   INTERRUPT SETTLE: v2.0.11 emits NO per-tool
│   │                      #   settle event when a run is interrupted
│   │                      #   (only session.step.failed + the run-level
│   │                      #   session.execution.interrupted), so the
│   │                      #   reducer settles in-flight tool parts on
│   │                      #   the run-level event — without it a running
│   │                      #   part (e.g. a blocking plan_submit) hangs
│   │                      #   every derived pending state (approval
│   │                      #   cards, tool rows) until a re-seed.
│   │                      #   TOOL.PROGRESS MERGE: session.tool.progress
│   │                      #   is the ONLY bus signal carrying a running
│   │                      #   subagent's child metadata.sessionID
│   │                      #   (fires at spawn; tool.called has no
│   │                      #   metadata and the server PERSISTS the
│   │                      #   running part with metadata:{} — both
│   │                      #   binary-verified via live probes), so the
│   │                      #   reducer merges its metadata into
│   │                      #   unsettled SUBAGENT parts only: a
│   │                      #   foreground SHELL's progress also carries a
│   │                      #   shellID its settled state will NOT keep
│   │                      #   (only background shells keep one), and
│   │                      #   merging it would flash foreground commands
│   │                      #   through the terminals list. The seed merge
│   │                      #   backs this up: equal-rank tool parts take
│   │                      #   the page's state EXCEPT its empty
│   │                      #   metadata never wipes a local child link
│   │                      #   (mergePart's metadata rescue) — else every
│   │                      #   re-seed mid-run would hide the subagent
│   │                      #   from the stats panel again.
│   │                      #   SUBAGENT LINK BACKFILL: the progress
│   │                      #   frame is ONE-SHOT (spawn) and the
│   │                      #   server's running snapshot has no child
│   │                      #   id, so any client that MISSED the frame
│   │                      #   (remote SSE gap, cold start into a
│   │                      #   session that is already running — the
│   │                      #   MOBILE norm; desktop loopback SSE
│   │                      #   essentially never drops it) can never
│   │                      #   link the part from the stream alone.
│   │                      #   needsSubagentBackfill (cheap scan) +
│   │                      #   backfillSubagentLink re-link it from the
│   │                      #   SESSION LIST (parentID reverse lookup):
│   │                      #   conservative one-to-one — exactly one
│   │                      #   unlinked running part ∧ exactly one
│   │                      #   candidate child (parentID match, not
│   │                      #   referenced by any part's metadata, not a
│   │                      #   lumina-tools helper, created at/after
│   │                      #   the calling part — the time bound
│   │                      #   rejects an errored earlier turn's
│   │                      #   orphaned child, since error settle
│   │                      #   carries NO metadata); ambiguity keeps
│   │                      #   the list unchanged rather than guess.
│   │                      #   Wired into EVERY seed path by
│   │                      #   useSessionMessages (requestSeed →
│   │                      #   backfillSubagentLinks), so the remote
│   │                      #   reconnect heal re-runs it per gap.
│   │                      #   EDIT-LAST-MESSAGE: dropFromBoundary + the
│   │                      #   session.revert.committed event case truncate a
│   │                      #   list at the first id >= boundary (the TUI's
│   │                      #   cache rule; `local-` bubbles sort before
│   │                      #   `msg_` ids and survive) — the revert commit
│   │                      #   emits no per-message removal events.
│   ├── pendingCommands.ts # Pure registry of pending slash-command submissions
│   │                      #   (compact `/name args` forms stamped onto the
│   │                      #   confirming enqueue event; per-session FIFO + undo).
│   ├── sessionStopping.ts # The per-session STOPPING marker (module store +
│   │                      #   useSyncExternalStore binding, the
│   │                      #   useSessionMessages snapshot pattern):
│   │                      #   OpenCode's interrupt is NOT instantaneous —
│   │                      #   the POST returns once the abort is REQUESTED,
│   │                      #   the run-end event only when it unwinds — so
│   │                      #   useSessionMessages.interrupt() marks the
│   │                      #   session the moment the button is pressed and
│   │                      #   the tail's working indicator force-shows
│   │                      #   "Stopping" through the gap. The bus fold
│   │                      #   (applyStoppingBusEvent, called from
│   │                      #   useSessions' global handler) settles it on
│   │                      #   execution.succeeded/failed/interrupted /
│   │                      #   started (superseded) / session.deleted; the
│   │                      #   interrupt call itself clears on a false
│   │                      #   response (idle session — no end event would
│   │                      #   come) or a throw. Event-vs-response order is
│   │                      #   safe both ways (clearing is idempotent, a
│   │                      #   true response never re-marks); a stale
│   │                      #   marker is inert — the indicator also needs
│   │                      #   busy, and the next execution.started clears.
│   │                      #   The marker ALSO fences sends: send() and
│   │                      #   editResend() refuse to POST while it is up
│   │                      #   (see useSessionMessages — a prompt landing
│   │                      #   during the stop's cleanup would restart the
│   │                      #   run server-side).
│   ├── permissionModes.ts # THE PERMISSION-MODE LADDER (pure, node-
│   │                      #   tested): strict / balanced / full, each a
│   │                      #   small FIXED fingerprint rule set appended
│   │                      #   to the END of a project config's
│   │                      #   `permissions` array (last-match-wins ⇒ the
│   │                      #   mode decides; manual repo rules survive
│   │                      #   verbatim — applyPermissionMode strips only
│   │                      #   fingerprint members). BALANCED HAS
│   │                      #   GENERATIONS: V2 (2026-11) = V1's two asks
│   │                      #   + three public-temp-dir allowances
│   │                      #   (/tmp/**, /private/tmp/** for macOS symlink
│   │                      #   canonicalization, /var/tmp/** — spike-
│   │                      #   verified via POST /api/session/{id}/
│   │                      #   permission: the assert's resource is the
│   │                      #   external path's DIRNAME + "/*" and rules
│   │                      #   match with minimatch semantics, so only
│   │                      #   `**` covers nested paths; ~/.opencode
│   │                      #   stays asked — writing opencode.json =
│   │                      #   MCP/plugin injection = escalation, that
│   │                      #   call belongs to the AI judge below);
│   │                      #   identification uses the V1 MINIMAL set
│   │                      #   forever (V2 ⊇ V1; older configs still read
│   │                      #   as balanced) and needsPermissionUpgrade
│   │                      #   drives the panel's V1→V2 self-heal.
│   │                      #   identifyPermissionMode
│   │                      #   reads a config back to a mode with NO
│   │                      #   fourth "default" rung: no fingerprint ⇒
│   │                      #   strict (VIRTUAL — the server's no-rules
│   │                      #   state is permissive: built-in base policy
│   │                      #   `*/*→allow` + `.env` asks + external_
│   │                      #   directory `*→ask`, all spike-verified
│   │                      #   v2.0.11, which CONTRADICTS the docs' claimed
│   │                      #   external default), so usePermissionsPanel
│   │                      #   self-heals it to disk. Also hosts
│   │                      #   permissionActionLabelKey (action → i18n
│   │                      #   phrase, shared by PermissionCard and the
│   │                      #   picker's approved-access rows) and
│   │                      #   sortSavedPermissions. KNOWN EDGE: strict's
│   │                      #   `edit *→ask` overrides the plan agent's
│   │                      #   built-in edit deny (built-in agent add-ons
│   │                      #   load BEFORE project rules) — plan flips to
│   │                      #   "ask the user", matching strict's intent.
│   ├── permissionJudge.ts # THE PERMISSION JUDGE (L2 of the AI permission
│   │                      #   evaluation) — the PURE planning half; the
│   │                      #   stateful runner is hooks/usePermissionJudge
│   │                      #   .ts (mounted beside useSessionRequests in
│   │                      #   SessionDataProvider). When a permission
│   │                      #   .asked arrives: cheapGate (enabled /
│   │                      #   action ∈ {external_directory, shell} —
│   │                      #   shell's resources ARE the command line,
│   │                      #   observed live as action "shell" /
│   │                      #   HARD_PROTECTED credential paths no verdict
│   │                      #   may ever allow / the level's SHELL table
│   │                      #   (judgeCommands.ts — never auto-allowed,
│   │                      #   never even judged) / verdict cache) → async
│   │                      #   directory-mode check (balanced ONLY — a
│   │                      #   strict user chose "ask me for everything")
│   │                      #   → ONE model call through a transient
│   │                      #   helper session (agent lumina-permission-
│   │                      #   judge from toolPluginConfig: hidden,
│   │                      #   steps:1, deny-all, request.body
│   │                      #   {max_tokens:300, temperature:0} the hard
│   │                      #   speed/schema caps; model = the Tools tab's
│   │                      #   user-selected one, pinned at createSession
│   │                      #   — agent/model are create-body fields,
│   │                      #   spike-verified 2026-11; metadata {source:
│   │                      #   "lumina-tools"} = sidebar-hidden +
│   │                      #   notification-filtered + swept). resolve-
│   │                      #   JudgeContext pulls the triggering tool
│   │                      #   call (the ask's source part — its NAME
│   │                      #   separates read from edit) + the user's
│   │                      #   latest message; parseVerdict leniently
│   │                      #   extracts one flat JSON {decision, reason},
│   │                      #   ANYTHING malformed reading as "ask" (the
│   │                      #   fail-safe that makes a misbehaving judge
│   │                      #   model harmless). SILENT HOLD: an ask the
│   │                      #   judge is going to look at is INVISIBLE
│   │                      #   from the instant it arrives — no card, no
│   │                      #   sidebar badge, no desktop notification —
│   │                      #   and an allowed one never becomes visible.
│   │                      #   markHeld/releaseHeld (this module's store)
│   │                      #   are CALLED by permissionJudgeRunner.ts,
│   │                      #   which owns the timing; useSessionRequests
│   │                      #   mirrors the store as STATE in the same
│   │                      #   lane as its request list and returns only
│   │                      #   the non-held asks (ONE filter for every
│   │                      #   consumer); allow → reply "once" (NEVER a
│   │                      #   saved rule) — a 5s transient audit line
│   │                      #   (JudgeAuditRow, ChatView) previews it, the
│   │                      #   PERSISTED audit store (50 entries,
│   │                      #   createPersistedStore — survives restarts;
│   │                      #   each entry carries the level that allowed)
│   │                      #   is queried in the AI 权限评估 settings
│   │                      #   page (JudgeAuditHistory), and the log
│   │                      #   carries the authoritative line; the belt-
│   │                      #   and-braces auto-release (JUDGE_TIMEOUT_MS +
│   │                      #   5s, re-armed by every markHeld) lifts a
│   │                      #   hold whose event was lost. The 5-min
│   │                      #   verdict cache is keyed by signatureOf =
│   │                      #   action + resources + the triggering tool's
│   │                      #   NAME (a read's allow is never replayed for
│   │                      #   a write on the same directory); the shell
│   │                      #   table behind cheapGate depends on the
│   │                      #   LEVEL (toolPluginConfig's JudgeLevel —
│   │                      #   judgeCommands.ts). Also hosts
│   │                      #   createJudgeScheduler, the keyed concurrency
│   │                      #   limiter the runner queues under.
│   │                      #   node-tested.
│   ├── judgeCommands.ts  # The judge's SHELL-command risk tables (pure,
│   │                      #   node-tested). isDangerousCommand — the
│   │                      #   STANDARD level's literal, over-matching
│   │                      #   table (a hit ANYWHERE in the text stays off
│   │                      #   the model; over-matching only costs a
│   │                      #   card). isCriticalCommand — the AGGRESSIVE
│   │                      #   level's: escalation, format tools, block
│   │                      #   devices and pipe-to-shell anywhere in the
│   │                      #   text, the rest only in COMMAND POSITION
│   │                      #   (shellSimpleCommands + wrapper stripping,
│   │                      #   NO quote parsing — over-splitting errs
│   │                      #   toward "more critical"), `systemctl` only
│   │                      #   outside its read-only subcommands, and
│   │                      #   recursive rm/chmod/chown only on a BROAD
│   │                      #   target (the root, home, current or parent
│   │                      #   directory). The triggering tool call's JSON
│   │                      #   `command` field is analyzed too (the wire
│   │                      #   sometimes carries only a command PREFIX as
│   │                      #   the resource).
│   ├── permissionJudgeRunner.ts # The judge's ORCHESTRATION —
│   │                      #   dependency-injected (api, bus, config,
│   │                      #   session list, transcripts, child→parent
│   │                      #   lookup, log), no React: createJudgeRunner
│   │                      #   (deps) → {onAsked, onReplied,
│   │                      #   invalidateModes, drain};
│   │                      #   hooks/usePermissionJudge.ts is its thin
│   │                      #   wiring (mounted beside useSessionRequests
│   │                      #   in SessionDataProvider). THE HOLD'S TIMING:
│   │                      #   onAsked marks it SYNCHRONOUSLY, before the
│   │                      #   first await — the same bus dispatch in
│   │                      #   which the ask joins the list (marking it
│   │                      #   after the async directory-mode read left
│   │                      #   one fs/read round trip in which the card
│   │                      #   mounted and the notification fired); an
│   │                      #   ALLOW is released by the permission.replied
│   │                      #   EVENT alone, the dispatch that also removes
│   │                      #   the ask from the list (releasing on the
│   │                      #   reply's HTTP response flashed the card
│   │                      #   while the removal was still in flight);
│   │                      #   every other exit releases in the runner
│   │                      #   (not judged / ask / timeout / failure).
│   │                      #   ORDER INSTEAD OF CARDS: asks beyond
│   │                      #   JUDGE_MAX_CONCURRENT queue under their
│   │                      #   signature (held) instead of surfacing
│   │                      #   un-judged; same-signature jobs never
│   │                      #   overlap, so a burst on one directory costs
│   │                      #   ONE model call. An UNRESOLVED tool call
│   │                      #   replays only a cached ask, or an allow
│   │                      #   younger than 5s (the wave it queued with).
│   │                      #   SUBAGENT CHILDREN: an ask from a session
│   │                      #   outside the root-only list is judged under
│   │                      #   the PARENT conversation's directory, mode
│   │                      #   and intent (findSessionParent), its tool
│   │                      #   call pulled from the child's newest message
│   │                      #   page once. node-tested end to end (fake
│   │                      #   backend + bus: the hold, the queue, every
│   │                      #   release path).
│   ├── projectPermissions.ts # The permission mode's PROJECT-CONFIG half
│   │                      #   (pure planning + api-bound runner, node-
│   │                      #   tested with a fake fs): locate the
│   │                      #   directory's opencode document (existing
│   │                      #   opencode.json / .jsonc / .opencode/…
│   │                      #   wins; a fresh directory gets
│   │                      #   `.opencode/opencode.json`), read it back to
│   │                      #   a mode, and the LOCKED read→merge→write
│   │                      #   that switches modes (serializeConfigWrite;
│   │                      #   unrelated fields preserved verbatim).
│   │                      #   JSONC documents are read-only to us
│   │                      #   (machine rewrites would kill comments —
│   │                      #   the pluginsMcp refusal pattern; write
│   │                      #   refuses with reason "jsonc"). fs/read's
│   │                      #   500-missing-directory quirk reads as
│   │                      #   absent here (fresh workspaces). Feeds
│   │                      #   hooks/usePermissionsPanel.
│   ├── planWorkflow.ts    # The plan workflow's transcript derivations —
│   │                      #   the FRONTEND MIRROR of the plugin's
│   │                      #   planStateFromEntries fold, split from
│   │                      #   sessionActivity.ts along domain lines:
│   │                      #   collectSessionTodos (the LAST plan_submit
│   │                      #   defines the list; task_complete/plan_amend/
│   │                      #   work_submit advance it), planApprovalPending
│   │                      #   / workApprovalPending (Route A's two gates
│   │                      #   over lastUnsettledPart), findPlanSubmitInput,
│   │                      #   GateContext, isExecutionAgent (build OR
│   │                      #   lumina-daily count as "the gate opened" —
│   │                      #   approvals switch a session into its mode's
│   │                      #   execution agent; mirrored in the plugin
│   │                      #   source). sessionActivity re-exports it
│   │                      #   (imports unchanged); keep in sync with the
│   │                      #   plugin source.
│   ├── promptQueue.ts    # The per-session QUEUED-PROMPT store — now a MIRROR
│   │                      #   of the SERVER's native queue (v2.0.11
│   │                      #   `delivery:"queue"`, curl-verified): prompts
│   │                      #   composed mid-run POST with delivery:"queue"
│   │                      #   and park in the server's PERSISTED inbox
│   │                      #   (session_pending table, enqueued_seq order)
│   │                      #   — every client of the server (desktop
│   │                      #   windows AND the mobile app) reads the same
│   │                      #   rows, and they survive app kills (the old
│   │                      #   in-memory queue never synced across
│   │                      #   devices, which was the bug). Division of
│   │                      #   labor (binary- + live-verified): PARKING —
│   │                      #   steer-mode drain never sees queue rows, so
│   │                      #   the running turn is untouched; FLUSH — the
│   │                      #   SERVER does it (the POST's wake lingers as
│   │                      #   pendingWake="input"; the run's natural end
│   │                      #   drains queue rows as fresh turns — multiple
│   │                      #   queued rows chain inside one successor
│   │                      #   execution); DISPLAY — rows render above the
│   │                      #   composer ONLY (messageStore's enqueued case
│   │                      #   skips delivery:"queue" user rows; the
│   │                      #   delivered frame appends the transcript
│   │                      #   message under the SAME id); STOP — the
│   │                      #   interrupt's inbox sweep cancels every
│   │                      #   pending row server-side. The store itself
│   │                      #   (module store + useSyncExternalStore, the
│   │                      #   sessionStopping pattern): seeded from GET
│   │                      #   /api/session/{id}/inbox on every
│   │                      #   requestSeed (mount / surface warm / the
│   │                      #   mobile SSE-reconnect heal), live-patched
│   │                      #   from the bus (applyQueueBusEvent in
│   │                      #   useSessions: enqueued/cancelled/delivered/
│   │                      #   session.deleted; the pending-command
│   │                      #   stamp is consumed HERE — messageStore
│   │                      #   leaves it for queue rows). In-flight POSTs
│   │                      #   render optimistically (local-* sending
│   │                      #   rows); the POST RESPONSE IS the inbox row
│   │                      #   (live-verified), so adoption is a straight
│   │                      #   id swap; a dead POST keeps a failed row
│   │                      #   (retry affordance). Queued COMMANDS ride
│   │                      #   as their expanded template text (the
│   │                      #   command endpoint takes no delivery
│   │                      #   parameter). REORDER (drag) has no server
│   │                      #   API — the commit REWRITES the queue
│   │                      #   (cancel + re-POST in the new order,
│   │                      #   useSessionMessages.rewriteQueuedOrder).
│   │                      #   "STOP AND SEND" (⚡) still never steers the
│   │                      #   running turn: the queue's content is
│   │                      #   snapshotted locally (the sweep deletes the
│   │                      #   server rows), the run interrupted, and
│   │                      #   ChatView's flush effect re-POSTs the batch
│   │                      #   in the first idle window — expedited first
│   │                      #   (click order), the rest in queue order
│   │                      #   (takeExpeditedBatch; the first POST
│   │                      #   executes immediately, the rest park and
│   │                      #   chain). "edit" loads text + attachments
│   │                      #   back into the composer via queuedRowToDraft
│   │                      #   (divert note stripped, saved images
│   │                      #   re-referenced as file:// chips; ChatInput's
│   │                      #   draftLoad prop — mention nodes degrade to
│   │                      #   plain @path text). Node-testable pure
│   │                      #   halves: mergeSeedRows / foldQueuedRows /
│   │                      #   planQueueRewrite / mergeExpeditedSnapshot
│   │                      #   (promptQueue.test.ts). KNOWN EDGE: after a
│   │                      #   SERVER restart, idle leftover queue rows
│   │                      #   have no wake — they drain with the user's
│   │                      #   next POST (seq order), acceptable.
│   ├── turnEdits.ts      # The per-turn EDIT SUMMARY store (module store +
│   │                      #   useSyncExternalStore, the sessionStopping
│   │                      #   pattern): one entry per (session, user
│   │                      #   message) holding the files that prompt's
│   │                      #   TURN changed + summed line counts, fetched
│   │                      #   from api.turnDiff (the server's
│   │                      #   SNAPSHOT-based per-turn diff — authoritative,
│   │                      #   includes subagent/bash edits no client-side
│   │                      #   fold over tool inputs can see). A turn's
│   │                      #   diff is immutable once the turn ended, so
│   │                      #   entries cache FOREVER with in-flight
│   │                      #   dedupe (RunFooter mounts trigger
│   │                      #   ensureTurnEdits); session.deleted drops a
│   │                      #   session's entries (applyTurnEditsBusEvent,
│   │                      #   folded from useSessions' global handler
│   │                      #   next to applyStoppingBusEvent). Snapshot-less
│   │                      #   projects (no git / snapshot:false) settle as
│   │                      #   error and the footer chip stays hidden — no
│   │                      #   snapshot data, no summary. summarizeTurnDiff
│   │                      #   is pure + node-testable (turnEdits.test.ts).
│   ├── catalogContext.tsx # Settings-domain layer: CatalogProvider hosts
│   │                      #   useModelCatalog ONCE; useCatalog() feeds the
│   │                      #   composer pickers, ChatView's image-capability
│   │                      #   check and useSessionFlow's fallback pick.
│   │                      #   Separate from session data on purpose — the
│   │                      #   catalog changes on credential/config events,
│   │                      #   not with the session list.
│   ├── sessionDataContext.tsx # Session-domain layer: SessionDataProvider hosts
│   │                      #   useSessions + useSessionRequests ONCE;
│   │                      #   useSessionData() (list/busy/CRUD/pending
│   │                      #   asks + the IMPORT surfaces —
│   │                      #   foreignSessions/importSessions for
│   │                      #   ImportSessionsModal and the sidebar's
│   │                      #   count badge),
│   │                      #   useSessionTranscript(sessionId) (message store
│   │                      #   binding — mounting it still seeds an unseeded
│   │                      #   session), usePendingRequests(sessionId),
│   │                      #   useWorkspaceDiffOf/useSessionActivityOf (the
│   │                      #   stats card's scopes). Views stop caring whether
│   │                      #   data comes from the module caches or off the
│   │                      #   wire; the stores themselves are untouched.
│   │                      #   The surface choreography's readiness protocol
│   │                      #   builds on this provider (see ensureSessionSeeded).
│   ├── sessionRegistry.ts # THE sidebar's session WHITELIST (the fix for
│   │                      #   the recurring "untitled session in the home
│   │                      #   dir" strangers): the ids of sessions created
│   │                      #   by THIS app's UI, persisted via the factory
│   │                      #   ("lumina-code:session-registry") — membership
│   │                      #   is granted at the creation choke-point
│   │                      #   (useSessions.create ← sendFirst), by USER
│   │                      #   IMPORT (useSessions.importSessions ←
│   │                      #   ImportSessionsModal, fed by
│   │                      #   importableSessions — the root sessions the
│   │                      #   server lists but the registry does not
│   │                      #   hold), and AUTOMATICALLY for sessions
│   │                      #   stamped {source: "lumina-code"} by ANY
│   │                      #   Lumina Code client (CLIENT_SOURCE +
│   │                      #   autoRegisterClientSessions — every create
│   │                      #   stamps it, the seed/relist folds register
│   │                      #   stamped strangers: another desktop window
│   │                      #   or the MOBILE app joins the sidebar without
│   │                      #   manual import; the whitelist isolates
│   │                      #   subagents + third-party OpenCode software,
│   │                      #   never Lumina Code's own instances), and
│   │                      #   revoked on every deletion path
│   │                      #   (useSessions.remove, the session.deleted
│   │                      #   event, seed-time prune); sessions created
│   │                      #   by anything else (TUI/CLI, other instances
│   │                      #   — OpenCode storage is shared) stay out of
│   │                      #   the sidebar until imported. Also the ROOT
│   │                      #   predicate (isRootSession: no parentID, not
│   │                      #   a lumina-tools helper — the server's
│   │                      #   ?roots=true does not work) shared by the
│   │                      #   sidebar view, the import candidates and
│   │                      #   the one-time ADOPTION. `null` = NOT YET
│   │                      #   ADOPTED (key absent / malformed — write(null)
│   │                      #   removes the key, the factory's absence
│   │                      #   semantics): the first successful session list
│   │                      #   after connect adopts the visible root
│   │                      #   sessions wholesale (one-time migration;
│   │                      #   upgrade-time strangers need one manual
│   │                      #   delete), after which even an EMPTY list
│   │                      #   persists as "[]". The seed also prunes ids
│   │                      #   the server no longer lists — but an empty
│   │                      #   server list prunes NOTHING (the documented
│   │                      #   transient-empty storage race must never wipe
│   │                      #   the registry; missingRegisteredIds guards).
│   │                      #   NOR does a POSSIBLY-TRUNCATED list prune:
│   │                      #   GET /api/session has a HIDDEN default
│   │                      #   limit=50 (curl-verified v2.0.11 — see
│   │                      #   the adapter's sessions domain; the client
│   │                      #   reads a bounded list reporting `complete`),
│   │                      #   and pruning/compacting against a partial
│   │                      #   list silently deleted membership for every
│   │                      #   session beyond the cut — the "吞会话" bug
│   │                      #   (live-diagnosed 2026-11: 47 visible vs
│   │                      #   465 roots in storage, 183 client-stamped;
│   │                      #   the seed's `truncated` flag stands down
│   │                      #   BOTH the local prune and the shared-file
│   │                      #   compact — auto-register/union still run,
│   │                      #   so recovery of lost membership is
│   │                      #   automatic on the next full list).
│   │                      #   Plain-function accessors, no React binding
│   │                      #   (mutations always coincide with useSessions'
│   │                      #   own list updates); array order = registration
│   │                      #   order, the substrate for future pin /
│   │                      #   fixed-sort features. DirectoryPicker's
│   │                      #   quick-picks share the membership check
│   │                      #   (unionMembership). node-testable (storage-stub + dynamic-import
│   │                      #   pattern; parseRegistryRaw exported for the
│   │                      #   read-shape cases). This store is the LOCAL
│   │                      #   HALF of membership only — derivation is
│   │                      #   always local ∪ shared
│   │                      #   (sessionWhitelistSync.ts, the entry right
│   │                      #   below); the local layer doubles as the
│   │                      #   offline buffer and the lost-update healing
│   │                      #   source (each seed union-pushes it into the
│   │                      #   shared file), and the one-time ADOPTION
│   │                      #   prefers the shared file's ids (a fresh
│   │                      #   device starts with the SAME sidebar as
│   │                      #   every other client) before falling back
│   │                      #   to the visible roots.
│   ├── sessionWhitelistSync.ts # THE SERVER-SHARED half of the session
│   │                      #   whitelist (sessionRegistry.ts is the local
│   │                      #   half): one id array at <global config
│   │                      #   dir>/lumina/whitelist.json on the machine
│   │                      #   running the opencode server — membership
│   │                      #   every Lumina Code client (desktop windows,
│   │                      #   CEF shell, mobile) can read AND write via
│   │                      #   the same fs channel the lumina-tools
│   │                      #   installer uses (fs/read location-confined,
│   │                      #   experimental/fs/write absolute + creates
│   │                      #   parents, curl-verified v2.0.11). WHY a
│   │                      #   file: session metadata is create-only on
│   │                      #   v2.0.11 (PATCH /api/session/{id} silently
│   │                      #   drops a metadata field, only title sticks
│   │                      #   — live-verified), so the create-time
│   │                      #   CLIENT_SOURCE stamp can never be
│   │                      #   retrofitted onto existing sessions, and
│   │                      #   per-device registries diverge (import on
│   │                      #   one device never reached the others —
│   │                      #   the cross-device import-list mismatch).
│   │                      #   SEMANTICS: membership = local ∪ file,
│   │                      #   derived at every seed/relist; the file
│   │                      #   only GROWS by union (every writer reads
│   │                      #   fresh, unions, writes back — mergeWhitelist
│   │                      #   is the ONE write primitive) and only
│   │                      #   shrinks by server-confirmed deletion or
│   │                      #   dead-id compaction against the live
│   │                      #   session list (empty list compacts
│   │                      #   nothing — the same transient-empty guard
│   │                      #   as missingRegisteredIds). Direction
│   │                      #   guarantee: a sync race can delay one
│   │                      #   registration from appearing elsewhere
│   │                      #   (the victim's next seed re-pushes from
│   │                      #   its local layer and converges) but can
│   │                      #   NEVER remove a live session from a
│   │                      #   sidebar. Unknown read failures abort the
│   │                      #   pending write (no clobbering over the
│   │                      #   unknowable); the documented fs/read
│   │                      #   500-missing-dir quirk reads as absent;
│   │                      #   no config target degrades everything to
│   │                      #   local-only behavior. Exposes a
│   │                      #   synchronous snapshot serverWhitelistIds()
│   │                      #   (empty until the first read — the derive
│   │                      #   then equals the old local-only world).
│   │                      #   The pure halves (unionIds, the merge math
│   │                      #   over a fake api) are node-testable
│   │                      #   (sessionWhitelistSync.test.ts).
│   ├── useSessions.ts     # Sidebar list: a WHITELIST view over the server
│   │                      #   session list — only members of the local
│   │                      #   registry ∪ the shared whitelist file
│   │                      #   (sessionRegistry.ts +
│   │                      #   sessionWhitelistSync.ts) are listed. Seeded from
│   │                      #   GET /api/session, live-patched
│   │                      #   from the bus; root sessions only (subagent children carry
│   │                      #   parentID and would flood the list; the tools plugin's
│   │                      #   helper sessions hide via their {source:
│   │                      #   "lumina-tools"} metadata marker — still checked
│   │                      #   for the registry's ADOPTION filter — and are DELETED
│   │                      #   by this hook once their execution ends, plus a
│   │                      #   one-per-connection sweep of leftovers, because
│   │                      #   v2.0.11's plugin API has no session delete);
│   │                      #   session.agent.selected patches the mode in place
│   │                      #   (covers the model switching itself into Plan
│   │                      #   Mode via the plan_mode tool); busy set seeded from
│   │                      #   GET /api/session/active (a stale busy id blocks the
│   │                      #   composer forever — the seed must not resurrect ids watched
│   │                      #   end); create/remove/patch (optimistic model/agent; create also
│   │                      #   stamps metadata.mode beside CLIENT_SOURCE — which sidebar half
│   │                      #   the session belongs to, derived back by appMode.sessionMode)
│   │                      #   also grant/revoke the whitelist membership —
│   │                      #   PLUS rename (PATCH title, optimistic with
│   │                      #   re-list rollback — the ⋯ menu's entry, the
│   │                      #   server's session.renamed event keeps every
│   │                      #   client's sidebar in step) —
│   │                      #   and create STAMPS {source: CLIENT_SOURCE},
│   │                      #   the cross-instance marker whose stamped
│   │                      #   strangers the seed/relist folds auto-register
│   │                      #   (another window / the mobile app joins the
│   │                      #   sidebar live, no manual import).
│   │                      #   THE IMPORT HALF: foreignSessions — the same
│   │                      #   list's root-session complement (server roots
│   │                      #   NOT in the registry — TUI/CLI/other-instance
│   │                      #   sessions in the shared storage), maintained by
│   │                      #   the same seed/relist folds — feeds the import
│   │                      #   picker (ImportSessionsModal via the session-
│   │                      #   data context), and importSessions(ids) grants
│   │                      #   membership (registerSession + relist; the
│   │                      #   session itself already lives on the server —
│   │                      #   importing moves nothing but the whitelist
│   │                      #   entry; busy state is id-tracked globally and
│   │                      #   just works).
│   ├── useSessionMessages.ts # The message domain's React bindings + barrel: the
│   │                      #   useSessionMessages/useSessionMessagesSnapshot/
│   │                      #   useSessionSeeded hooks live here; the MODULE STORE
│   │                      #   itself is sessionMessageStore.ts, the stop
│   │                      #   discipline sessionRunFence.ts (stopInFlight +
│   │                      #   interruptSessionRun — App's keyboard shortcut
│   │                      #   imports it directly), the queue action set
│   │                      #   sessionQueueActions.ts (plain (api, sid)
│   │                      #   functions). This file re-exports them all — the
│   │                      #   historical single-module import surface, consumer
│   │                      #   imports unchanged. The value-import cycle with
│   │                      #   useOpenCode dissolved: reseedAllSessions now
│   │                      #   imported from the store file (the BackendEventHandler
│   │                      #   back-edge stays type-only). One entry per
│   │                      #   session, surviving ChatView unmounts AND webview reloads
│   │                      #   — backgrounded sessions keep accumulating deltas; entries
│   │                      #   drop on session.deleted). One global bus handler applies
│   │                      #   events to every tracked session. Cursor-based loadOlder;
│   │                      #   `seeding` tells consumers whether an empty list is still
│   │                      #   loading. The messages state seeds from the store at FIRST
│   │                      #   RENDER (not first effect) — a session switched back to
│   │                      #   paints in the mounting commit. Exports
│   │                      #   subscribeSessionMessages/peekSessionMessages for the
│   │                      #   activity store's background freshness, plus
│   │                      #   useSessionMessagesSnapshot — a read-only
│   │                      #   useSyncExternalStore binding for consumers that
│   │                      #   outlive session switches (the stats card) — AND THE
│   │                      #   READINESS PROTOCOL of the surface choreography:
│   │                      #   ensureSessionSeeded(api, id) warms an unopened
│   │                      #   session's store without mounting its view (called at
│   │                      #   switch/hover time), useSessionSeeded(id) is its
│   │                      #   boolean useSyncExternalStore mirror, and a FAILED seed
│   │                      #   still sets seeded+notify (otherwise the loading phase
│   │                      #   would loop forever). Every seed path also runs
│   │                      #   backfillSubagentLinks — the missed-
│   │                      #   tool.progress recovery (a running subagent
│   │                      #   part re-linked from the session list's
│   │                      #   parentID; see messageStore's SUBAGENT LINK
│   │                      #   BACKFILL) — so a remote client heals a
│   │                      #   dropped child link at the next seed,
│   │                      #   including the SSE-reconnect reseed.
│   │                      #   prepareCommandSubmission pre-creates the entry so a
│   │                      #   first-send slash command keeps its enqueue frame;
│   │                      #   a session.model.selected event re-pulls the newest
│   │                      #   page — the model-switch marker it persists has no
│   │                      #   message frame, so the divider lands live.
│   │                      #   EDIT-LAST-MESSAGE: editResend(message,
│   │                      #   text, editFiles?) is the whole flow — stage
│   │                      #   the revert AT the message, commit (deletes
│   │                      #   it + the turn after, undoing their file
│   │                      #   changes), drop the range from the store
│   │                      #   EAGERLY (the confirming bus event is then
│   │                      #   a no-op), then re-send the edited text
│   │                      #   with the composer's staged attachments or
│   │                      #   the ORIGINAL ones (no vision-diversion
│   │                      #   rerun — the composer edits the note-free
│   │                      #   text, so the ORIGINAL message's note is
│   │                      #   parsed back out and re-appended, keeping
│   │                      #   a text-only model's image paths).
│   │                      #   A failed commit unwinds via clearRevert
│   │                      #   and returns false. FAILED-SEND SEMANTICS:
│   │                      #   a POST that dies (network, the mobile frp
│   │                      #   route, sendPrompt's 120s abort) does NOT
│   │                      #   drop the optimistic bubble — markOptimistic
│   │                      #   Failed keeps it as a sendFailed row whose
│   │                      #   UserBubble renders an always-visible
│   │                      #   "Failed to send" + retry (ChatView.
│   │                      #   handleRetrySend: drop the row, filesFrom
│   │                      #   Message rebuilds the attachments, deliver
│   │                      #   re-runs — the divert note already rides
│   │                      #   the stored text, so the re-divert pass
│   │                      #   appends no second note); the welcome
│   │                      #   screen's first send has no bubble yet, so
│   │                      #   sendFirst's failure goes through the
│   │                      #   exported appendFailedPrompt (a ready-made
│   │                      #   failed row straight into the new session's
│   │                      #   store). Self-healing duplicates are
│   │                      #   impossible: the enqueued event ADOPTS the
│   │                      #   failed row by text (a timeout whose POST
│   │                      #   actually landed), and a re-seed's merge
│   │                      #   drops local rows the page already carries.
│   │                      #   THE INTERRUPT SWEEP +
│   │                      #   SEND FENCE (v2.0.11, source-verified):
│   │                      #   the server's interrupt kills ONLY the
│   │                      #   in-flight execution — prompts POSTed
│   │                      #   mid-run (a raw steer — this client no
│   │                      #   longer produces them, see promptQueue's
│   │                      #   "stop and send") park in the PERSISTED session
│   │                      #   inbox as pending steer rows (a delivery-less
│   │                      #   POST defaults to steer; only a step boundary promotes them
│   │                      #   into the turn), and they SURVIVE the stop:
│   │                      #   a POST landing after the interrupt restarts
│   │                      #   the run as a successor execution, and rows
│   │                      #   left parked resurrect inside the NEXT turn's
│   │                      #   first promotion. The stop discipline
│   │                      #   lives at MODULE LEVEL as
│   │                      #   interruptSessionRun(api, sid) — the
│   │                      #   immediate stopping marker, idempotent
│   │                      #   in-flight fence and inbox sweep — shared
│   │                      #   by the hook's interrupt() and the
│   │                      #   interruptSession keyboard shortcut.
│   │                      #   interrupt() therefore (1)
│   │                      #   SWEEPS the inbox after the interrupt POST
│   │                      #   (list + DELETE every pending row — the adapter's
│   │                      #   listSessionInbox/cancelSessionInbox; best-
│   │                      #   effort, logged) and (2) FENCES send()/
│   │                      #   editResend() on the stopping marker: a
│   │                      #   prompt whose POST would fire inside the
│   │                      #   stop window is dropped instead (stop means
│   │                      #   stop). messageStore drops the cancelled
│   │                      #   rows' ghost bubbles on
│   │                      #   session.inbox.cancelled. ALSO THE QUEUE
│   │                      #   ACTION SET (the server-native queue's
│   │                      #   client half, see promptQueue.ts):
│   │                      #   sendQueued (the busy-path POST with
│   │                      #   delivery:"queue" — optimistic row, the
│   │                      #   POST response adopts the server id, a
│   │                      #   dead POST keeps a retryable failed row),
│   │                      #   retryQueued / removeQueued (cancel +
│   │                      #   restore-on-failed-cancel) /
│   │                      #   deliverQueuedRows (the "stop and send"
│   │                      #   re-POST batch) / rewriteQueuedOrder (drag
│   │                      #   reorder = cancel + re-POST, no server
│   │                      #   reorder API); every requestSeed also seeds
│   │                      #   the queue mirror, and the bus handler
│   │                      #   appends a delivered queue row's transcript
│   │                      #   message from the row content it holds
│   │                      #   (appendUserMessage, id = the inboxID).
│   ├── useSessionFlow.ts  # App-level session flow: active session id + composer
│   │                      #   staging (pendingModel/pendingAgent/pendingDirectory
│   │                      #   seeded from lib/persist.ts, plus the NOT-persisted
│   │                      #   pendingBranch — the welcome picker's staged branch
│   │                      #   binding; a branch is staged per composition, a
│   │                      #   restart starts fresh), changeModel/changeAgent/
│   │                      #   changeStagedBranch/changeDirectory/newSession/
│   │                      #   deleteSession, sendFirst (create-then-deliver with
│   │                      #   the slash-command fallback; MODE-SPLIT directory rules — daily
│   │                      #   resolves + ensures the fixed LuminaWorkspace (opencode/
│   │                      #   defaultWorkspace.ts) and lands each NEW session in its
│   │                      #   own <workspace>/Sessions/<name>/ folder (resolveSession
│   │                      #   Directory — first-prompt name, marker-materialized,
│   │                      #   root fallback on failure) so per-session documents stay
│   │                      #   isolated, dev REQUIRES a
│   │                      #   staged project (no default — sendBlocked refuses a bare send)
│   │                      #   and creates the linked worktree for a staged branch; a branch-bound send
│   │                      #   FIRST creates the linked worktree via
│   │   │                  #   resolveBranchDirectory — POST /api/worktree with
│   │                      #   projectID from worktreeSessions, recorded in the
│   │                      #   worktree map, every failure falling back to the
│   │                      #   MAIN worktree with a log), newSession seeding a
│   │                      #   worktree session's successor on the MAIN repo
│   │                      #   (mainDirFor; an explicit folder "+" still takes
│   │                      #   the worktree dir literally — shared-checkout
│   │                      #   semantics on the pinned branch), and the
│   │                      #   cross-restart save. MODE-SPLIT AGENTS
│   │                      #   (harness performance): modeDefaultAgent —
│   │                      #   daily sessions START on the lumina-daily
│   │                      #   agent (sendFirst switches when the catalog
│   │                      #   lists it) while dev keeps build; the
│   │                      #   persisted `agent` records only the user's
│   │                      #   EXPLICIT staged pick (never the derived
│   │                      #   default — an upgrade's daily user must not
│   │                      #   re-land on a frozen "build"); and
│   │                      #   approveAgent — the agent a plan approval
│   │                      #   switches the ACTIVE session into (build /
│   │                      #   lumina-daily by the session's mode),
│   │                      #   threaded App → ChatView → useGateCards
│   │                      #   (switching a daily session to build would
│   │                      #   strand it on the developer persona).
│   │                      #   MODE-SWITCH MEMORY: each half remembers the
│   │                      #   session it had open when left (modeSessionsRef,
│   │                      #   null = welcome screen, persisted as ui-state
│   │                      #   daily/devSessionId) and switching back
│   │                      #   RESTORES it — only if it still exists and
│   │                      #   belongs to that half (else the welcome
│   │                      #   screen; the sync effect's ownership guard
│   │                      #   keeps the switch render's stale activeId out
│   │                      #   of the new half's entry — and the mode-switch
│   │                      #   effect has the MIRROR guard: an activeId that
│   │                      #   already belongs to the NEW half (mode + id
│   │                      #   switched in ONE batch — App's tray-driven
│   │                      #   openSessionFromTray) is never written into the
│   │                      #   left half's memory, so switching back still
│   │                      #   reopens where the user left off). Consumes the context split
│   │                      #   (connection handles + catalog + the
│   │                      #   provider-hosted session list) — no parameters.
│   ├── useSessionRequests.ts # Pending server→user asks across ALL sessions (permission
│   │                      #   requests + forms), seeded from the list endpoints then
│   │                      #   bus-maintained; a pending ask blocks the session's
│   │                      #   execution server-side. Global, not per-session, so sidebar
│   │                      #   badges work for inactive sessions. The plan workflow's
│   │                      #   pending APPROVAL folds into the same pendingCounts via
│   │                      #   a module store over the message transcript
│   │                      #   (planApprovalPending + workApprovalPending
│   │                      #   — Route A's two gates; see
│   │                      #   PlanApprovalCard / WorkReviewCard) — same
│   │                      #   badge as questions. Deliberately STATUS-ONLY
│   │                      #   (no GateContext): a badge on a restart-
│   │                      #   orphaned gate draws the user to the session
│   │                      #   whose card waits in recovery mode — the card
│   │                      #   site (ChatView) reads the full context. Also
│   │                      #   exports peekGateFlags (the plan/work flags'
│   │                      #   read-only peek — the notification composer
│   │                      #   asks WHICH attention kind appeared;
│   │                      #   pendingCounts only carries counts; also
│   │                      #   findSessionParent — refresh + one-child
│   │                      #   lookup, the permission judge's owner
│   │                      #   resolution). THE JUDGE'S SILENT HOLD rides
│   │                      #   this hook: the returned `permissions` is
│   │                      #   the VISIBLE list (held asks withheld) and
│   │                      #   pendingCounts derives from it — one filter
│   │                      #   for every card, badge and notification. The
│   │                      #   held set is mirrored as STATE (useHeldIds),
│   │                      #   not useSyncExternalStore: a store
│   │                      #   subscription renders on the SyncLane, which
│   │                      #   react-dom flushes alone, before the
│   │                      #   DefaultLane update that adds/removes the
│   │                      #   ask in the same bus dispatch — that commit
│   │                      #   pairs the new held set with the OLD list (a
│   │                      #   released ask still listed = its card mounts
│   │                      #   for a frame, the flash on every auto-allow);
│   │                      #   as state it takes the list's own lane, so
│   │                      #   the two always commit together (the hold's
│   │                      #   timing: permissionJudgeRunner.ts).
│   │                      #   The optimistic reply/cancel settle is 404-TOLERANT:
│   │                      #   the server's reject/always replies CASCADE over the
│   │                      #   session's other pending asks (and grouped identical
│   │                      #   asks are answered with several replies), so a 404
│   │                      #   means "already settled" — no restore, or the card
│   │                      #   would zombie (api.requestRaw attaches the status).
│   ├── sessionActivity.ts # Pure stats-card derivations from a session's messages:
│   │                      #   SLIMMED: the plan-workflow folds live in
│   │                      #   planWorkflow.ts (re-exported here); this file
│   │                      #   keeps the tool-name predicates, toolParts /
│   │                      #   inputRecord / metaString low-level helpers and
│   │                      #   the shells/subagents/mutation collectors.
│   │                      #   background shells (tool-part metadata.shellID — only
│   │                      #   background results carry it) with their completion
│   │                      #   notifications (marker messages with metadata.source ===
│   │                      #   "shell"), subagent child sessions (part metadata.sessionID,
│   │                      #   deduped — continuation reuses the child id), each item
│   │                      #   stamped currentTurn (spawned/re-referenced at/after the
│   │                      #   last user message — the stats card hides COMPLETED items
│   │                      #   from earlier turns; running ones stay, filtered in
│   │                      #   useSessionActivity where running state is known), the
│   │                      #   mutation signature (file-mutation count + last confirmed
│   │                      #   user message id — streamed frames never move it), and
│   │                      #   the PLAN-WORKFLOW state: collectSessionTodos (the LAST
│   │                      #   plan_submit part defines the list — status "error" =
│   │                      #   rejected, no active plan; running = pendingApproval —
│   │                      #   and subsequent COMPLETED task_complete/plan_amend parts
│   │                      #   advance it, a COMPLETED work_submit marks it archived
│   │                      #   (terminal — acceptance happened); the FRONTEND MIRROR of
│   │                      #   the plugin's planStateFromEntries fold — keep the two
│   │                      #   in sync; the plan folds take an optional GATECONTEXT
│   │                      #   {agent, decided} — RESTART RECOVERY: a part frozen
│   │                      #   running under agent "build" reads as APPROVED (the
│   │                      #   switch IS the approval, mirroring the plugin's
│   │                      #   agentNow rule) and a locally recorded verdict
│   │                      #   (gateDecisions.ts, partId-keyed) settles a frozen
│   │                      #   gate the storage can't; payloads carry partId) +
│   │                      #   findPlanSubmitInput (locates a pending request's plan
│   │                      #   payload via its permission source part id, falling
│   │                      #   back to the last plan_submit; a located-but-malformed
│   │                      #   source never substitutes another plan) +
│   │                      #   planApprovalPending (the LAST plan_submit
│   │                      #   part while still running — Route A's
│   │                      #   pending-approval signal, driving the
│   │                      #   approval card) + workApprovalPending (its
│   │                      #   work_submit twin — the pending ACCEPTANCE,
│   │                      #   driving WorkReviewCard).
│   │                      #   node-testable.
│   ├── gateDecisions.ts # Locally recorded verdicts for RESTART-ORPHANED gate
│   │                      #   parts (the plan workflow's second recovery pillar
│   │                      #   beside agent-as-truth): a createPersistedStore
│   │                      #   ("lumina-code:gate-decisions", session → partId →
│   │                      #   "rejected"|"accepted") written by ChatView's
│   │                      #   orphan decision handlers and read by the
│   │                      #   sessionActivity folds via GateContext.decided, so
│   │                      #   a decided card never resurfaces after another
│   │                      #   restart. Plan APPROVALS need no record (the agent
│   │                      #   switch is server-persisted); work ACCEPTANCES are
│   │                      #   doubly durable as the review marker file. Entries
│   │                      #   are deliberately never cleaned (rare, inert for
│   │                      #   deleted sessions).
│   ├── notificationTriggers.ts # The desktop-notification DECISION layer (pure,
│   │                      #   node-testable — hooks/useNotifications.ts owns
│   │                      #   the subscribing/sending half): the three-tier
│   │                      #   mode (off / minimal = run ends only / full =
│   │                      #   run ends + every user-attention event), the
│   │                      #   focus-mute rule (suppress only while the
│   │                      #   window is focused AND the event belongs to
│   │                      #   the OPEN session — background sessions still
│   │                      #   notify), interrupted excluded BY TYPE (an
│   │                      #   interrupt can only be user-initiated from
│   │                      #   this window), attention-kind priority
│   │                      #   (work > plan > question > permission) and
│   │                      #   the i18n title keys + notifySubject (title →
│   │                      #   folderLabel(directory) → "Lumina Code").
│   ├── useSessionActivity.ts # Stats-card state — the WIRING layer (bus handler
│   │                      #   + message watcher + the useWorkspaceDiff/
│   │                      #   useSessionActivity/prefetchSessionActivity hooks)
│   │                      #   over TWO module stores split 2026-11:
│   │                      #   workspaceDiffStore.ts (the per-directory diff
│   │                      #   cache + debounce/warmup logic) and
│   │                      #   sessionShellsStore.ts (per-session running-shell
│   │                      #   sets + the shellBus). Both over
│   │                      #   MODULE-LEVEL stores (the useSessionMessages
│   │                      #   pattern): (1) the WORKSPACE DIFF — one entry
│   │                      #   per DIRECTORY (GET /api/vcs/diff?mode=working,
│   │                      #   HEAD vs the working copy, untracked included),
│   │                      #   shared by every session in the directory so a
│   │                      #   same-directory switch paints identical numbers
│   │                      #   with no re-entry. This REPLACED the per-session
│   │                      #   diff endpoint (GET /api/session/{id}/diff),
│   │                      #   which compares whole-worktree snapshot trees
│   │                      #   over the session's TIME WINDOW — sessions in
│   │                      #   one directory share one physical worktree and
│   │                      #   snapshot repo, so a sibling session's edits
│   │                      #   leaked into an idle session's "own" diff.
│   │                      #   (2) the active session's TERMINALS + SUBAGENTS
│   │                      #   (running shells seeded from GET /api/shell,
│   │                      #   patched by the global shell bus; collections
│   │                      #   from the message store via the read-only
│   │                      #   useSessionMessagesSnapshot binding — the card
│   │                      #   outlives same-directory session switches and
│   │                      #   must not show the previous session's rows for
│   │                      #   a frame). A message-store watcher re-pulls a
│   │                      #   directory's diff (debounced) when any of its
│   │                      #   sessions' mutation signatures move, so
│   │                      #   backgrounded sessions keep the numbers fresh.
│   │                      #   (3) the active session's plan-workflow TODOS —
│   │                      #   a pure collectSessionTodos fold over the same
│   │                      #   snapshot (identity-cached like the others), no
│   │                      #   endpoints or bus of its own.
│   │                      #   prefetchSessionActivity (sidebar hover, wired
│   │                      #   in App) warms the scopes ahead of the click.
│   │                      #   Derived arrays are identity-stable across
│   │                      #   streamed frames.
│   ├── workspaceDocuments.ts # THE DAILY SIDE of the workspace panel —
│   │                      #   what useSessionActivity's git diff is for dev,
│   │                      #   done for a plain folder of DOCUMENTS where
│   │                      #   line counts are meaningless. PER-SESSION
│   │                      #   SCOPE: a daily session's directory is its
│   │                      #   private <workspace>/Sessions/<name>/ folder
│   │                      #   (defaultWorkspace.ts), so the scan IS the
│   │                      #   isolation — each session's panel lists only
│   │                      #   its own files; the same predicate serves
│   │                      #   LEGACY root-level sessions (both scan
│   │                      #   commands skip the Sessions container's
│   │                      #   contents — an old session no longer lists
│   │                      #   newer sessions' documents) and the hidden
│   │                      #   session marker never shows (POSIX find
│   │                      #   skips dotfiles; the PowerShell fallback
│   │                      #   lists them — filterSessionMarkers drops
│   │                      #   them by basename). Scanning rides
│   │                      #   the SHELL API (fs routes can't list
│   │                      #   directories): one POSIX pass (`find <dir>
│   │                      #   -type f -not -path '*/.*' -not -path
│   │                      #   '<dir>/Sessions/*' -exec wc -c {} +`
│   │                      #   — find hands paths to wc as argv, so spaces
│   │                      #   and CJK survive; legal in fish/POSIX alike)
│   │                      #   falling back to a PowerShell pipeline on
│   │                      #   failure (the mcpLogs dialect ladder). The
│   │                      #   ROLLING BASELINE: each scan diffs against the
│   │                      #   previous one — files that appeared or changed
│   │                      #   SIZE wear 新增/变更 chips (a docx is rewritten
│   │                      #   wholesale by python-docx, so a size delta IS
│   │                      #   the change signal), settling to a plain
│   │                      #   inventory on the next scan; deletes just drop
│   │                      #   off. Stateful half = the directory-keyed
│   │                      #   module store + useWorkspaceDocuments (the
│   │                      #   useWorkspaceDiff pattern; mounted via
│   │                      #   sessionDataContext's useWorkspaceDocumentsOf,
│   │                      #   refreshed on run-end bus events debounced +
│   │                      #   busy→idle). Pure halves (parseSizeLines —
│   │                      #   wc's total rows dropped, CRLF tolerated, cap
│   │                      #   MAX_DOC_ROWS; diffDocs; sortDocRows;
│   │                      #   humanSize) node-testable.
│   ├── useModelCatalog.ts # Providers/agents/models + server default, fetched per
│                          #   connection AND re-fetched whenever the bus reports
│                          #   credential.updated / config.updated (connecting a key
│                          #   in the model-config modal, writing custom providers…).
│                          #   Exposes catalogOnly (only the free Zen catalog = the
│                          #   picker's "no models configured" state). Free-catalog
│                          #   (OpenCode Zen) models hidden
│                          #   unless they're all the user has. Provider/agent reads
│                          #   RETRY on transient empties (a second opencode instance
│                          #   holding the shared storage lock) — an empty provider list
│                          #   must never leak into the filter (`every()` is vacuously
│                          #   true on [] and would unhide the free catalog).
│                          #   Also exposes loaded — the INITIAL load's
│                          #   settle flag (success or final failure;
│                          #   reset only on api identity change, NOT on
│                          #   revision refetches) feeding the boot gate
│                          #   (components/BootScreen.tsx).
│   ├── gitInfo.ts         # THE branch-parsing pure layer (node-testable):
│                          #   parseGitHead (a `.git/HEAD` text → branch name |
│                          #   detached sha — the server has NO current-branch
│                          #   endpoint; `/api/vcs/branch` is a markerless LIST,
│                          #   verified live), shapeBranchList (that list's raw
│                          #   entries interleave local branches, bare remote
│                          #   NAMES ("origin") and remote refs ("origin/x") —
│                          #   the prefix relation classifies them; local names
│                          #   may contain slashes, so the "/" split alone
│                          #   doesn't), shortSha, PLUS the default-branch
│                          #   pair feeding BranchPicker's 「主分支」chip:
│                          #   parseRemoteHead (`.git/refs/remotes/<remote>/HEAD`
│                          #   symref → the remote's default branch; symrefs
│                          #   are always loose files, so fs/read is reliable)
│                          #   and pickDefaultBranch (remote HEAD wins when
│                          #   local, else conventional main → master, else
│                          #   null — no chip rather than a guess). Feeds the
│                          #   title-bar chip and the picker's branch section.
│   ├── gitRepo.ts        # The dev-mode NON-REPO check + fix (node-testable
│                          #   with a fake api, the worktreeSync.test.ts
│                          #   pattern): probeDirectoryInRepo — `git rev-parse
│                          #   --is-inside-work-tree` through the server's
│                          #   shell (exit-code semantics; repo SUBDIRS count
│                          #   as inside; a failed probe → null = UNKNOWN,
│                          #   which must never read as "no repo") — and
│                          #   initGitRepo — bare `git init` (the user's
│                          #   default-branch config decides the branch name;
│                          #   no first commit), failures folding git's own
│                          #   output into {ok:false}. Feeds the picker's
│                          #   NonGitRepoModal confirmation.
│   ├── useDirectoryBranch.ts # The title bar's per-directory branch, cached in
│                          #   a MODULE store keyed by directory (the
│                          #   useSessionActivity directory-map pattern —
│                          #   same-directory session switches paint instantly):
│                          #   managed-worktree directories read their binding's
│                          #   branch (authoritative — server worktrees are
│                          #   DETACHED at the branch tip, their .git/HEAD is a
│                          #   sha), anything else fetches `.git/HEAD` through
│                          #   fs/read (REPO ROOTS only — a session in a repo
│                          #   subdirectory hides the chip honestly). Refreshes
│                          #   on directory change, window focus (the user may
│                          #   have checked out in their own terminal) and on
│                          #   worktree-record changes (a branch session just
│                          #   created).
│   ├── worktreeSessions.ts # THE branch-bound session bookkeeping: a
│                          #   persistedStore.ts map ("lumina-code:worktree-dirs")
│                          #   worktreeDir → {branch, mainDir} — the app's ONLY
│                          #   branch truth for managed worktrees (detached HEAD
│                          #   + the server's worktree list carries no branch on
│                          #   this build). Written by sendFirst when it
│                          #   creates a branch worktree (POST /api/worktree);
│                          #   read by useDirectoryBranch, the sidebar's
│                          #   PROJECT grouping + per-row branch chips
│                          #   (sessionGrouping/SessionFolder) and
│                          #   newSession's seeding (a
│                          #   worktree session's successor seeds the MAIN repo).
│                          #   Entries never cleaned — worktree REMOVAL is never
│                          #   automatic (a detached commit doesn't dirty the
│                          #   tree, so even force:false removal loses commits;
│                          #   cleanup is an explicit user action, future work).
│                          #   Also projectIdForDirectory (pure): resolve the
│                          #   worktree routes' projectID from GET /api/project
│                          #   — duplicate canonicals exist (observed live);
│                          #   prefer the vcs:"git" entry, newest first.
│   ├── worktreeSync.ts    # THE worktree→local-branch WRITE-BACK, pure
│   │                      #   planning + api-bound runner (types-only
│   │                      #   imports — node-testable, the
│   │                      #   sessionActivity pattern). Fixes the
│   │                      #   isolation trap: AI edits land in the
│   │                      #   worktree (uncommitted changes and/or
│   │                      #   detached-HEAD commits) while the LOCAL
│   │                      #   branch ref never moves, so the user's
│   │                      #   own checkout looks untouched. All git
│   │                      #   sequences curl-verified against server
│   │                      #   v2.0.11's shell API (POST /api/shell —
│   │                      #   see the adapter's spawnShell): commit the dirty
│   │                      #   tree on the detached HEAD (`git add -A &&
│   │                      #   git commit`, fixed message, "nothing to
│   │                      #   commit" race tolerated), then advance the
│   │                      #   local branch — `git merge --ff-only` when
│   │                      #   the main checkout HOLDS the branch (ref +
│   │                      #   working copy together), `git branch -f`
│   │                      #   otherwise (linked worktrees share the
│   │                      #   object db). DIVERGENCE (branch tip not an
│   │                      #   ancestor of the wt HEAD, via
│   │                      #   merge-base --is-ancestor's exit code read
│   │                      #   off the shell RECORD — no $? bashism)
│   │                      #   REFUSES before touching anything: manual
│   │                      #   merge is the user's call, never an
│   │                      #   automatic one. probeWorktreeDrift is the
│   │                      #   read-only half (HEAD/tip shas, dirty
│   │                      #   count, commitsAhead, diverged);
│   │                      #   outcomes (up-to-date / synced / diverged
│   │                      #   / error incl. branch-missing) RETURN —
│   │                      #   the runner never throws.
│   └── useWorktreeSync.ts # The write-back's STATEFUL half (drift store
│                          #   + sync action, keyed by worktree
│                          #   directory — the turnEdits module-store
│                          #   pattern): one entry per MANAGED worktree
│                          #   dir holding the drift snapshot, the
│                          #   syncing flag and the last sync's outcome;
│                          #   probes are event-driven (mount via
│                          #   useWorktreeSyncOf, stats-panel expand, the
│                          #   active session's run end, every sync's
│                          #   own re-probe — never timers). Logs through
│                          #   the plugin logger at every outcome
│                          #   (§3.5); syncWorktreeNow guards re-entry.
│
├── lib/                   # Pure, framework-agnostic (NO React) — ported from
│   │                      #   lumina-terminal; keep in sync with its sibling when fixed.
│   ├── platform.ts        # isMacOS / isLinux
│   ├── glass.ts           # glassSurface / windowOutline — the ONLY place
│   │                      #   backdrop-filter is written (Wayland fallback lives
│   │                      #   here). THREE glass modes: supportsGlass → tint +
│   │      backdrop-filter; compositorBlur (native
│   │      ext-background-effect-v1 or Blur my Shell — see
│   │      hooks/useBlurMyShell.ts) → the SAME translucent tint with
│   │      NO filter (the compositor blurs behind the whole window);
│   │      neither → opaque adjustColor fallback. A
│   │      lumina-code addition, deliberately diverged from lumina-terminal.
│   ├── color.ts           # color math (luminance, foreground, adjust,
│   │                      #   withAlpha — the rgba() feed of the compositor-
│   │                      #   blur window base)
│   ├── blurMyShell.ts     # The compositor-blur PURE decision layer
│   │                      #   (node-testable): the Blur my Shell half —
│   │                      #   bmsWildcardMatch mirrors the extension's
│   │                      #   whitelist matcher (wildcards * / ?, everything
│   │                      #   else literal, case-insensitive —
│   │                      #   wildcardToRegex in its applications.js),
│   │                      #   deriveBmsStatus walks the extension's own
│   │                      #   gate chain (unsupported / notInstalled /
│   │                      #   extensionDisabled / disabled / notListed /
│   │                      #   blacklisted / active{staticBlur, opacity})
│   │                      #   over the Rust probe's raw snapshot,
│   │                      #   composeWhitelist appends our wmClass without
│   │                      #   duplicating an already-covering pattern —
│   │                      #   PLUS deriveBlurActive, the ONE render
│   │                      #   decision the whole app consumes: the
│   │                      #   persisted pref AND (native-available OR
│   │                      #   BMS active), native priority.
│   ├── motion.ts          # The framer-motion RESIDUE: only the button
│   │                      #   hover/tap spring (whileHoverTap +
│   │                      #   springSnappy) and RollingTitle's timer
│   │                      #   constant survive — every other animation
│   │                      #   is the CSS utilities in main.css (§3.7).
│   ├── surfacePhases.ts   # The session-surface phase machine (pure,
│   │                      #   node-testable): shown / exiting / waiting
│   │                      #   with events retarget·exitEnded·becameReady.
│   │                      #   The sequencing brain of App's SessionSurface —
│   │                      #   strictly sequential (exit completes before the
│   │                      #   successor may mount), idempotent transitions
│   │                      #   (duplicate exitEnded from the fallback timer
│   │                      #   is a no-op), and rapid mid-exit retargets
│   │                      #   re-aim the successor without canceling the
│   │                      #   exit.
│   ├── path.ts            # folderLabel (last path segment) + displayPath
│   │                      #   (project-relative file paths) — shared by the
│   │                      #   sidebar, directory picker and tool cards. node-testable.
│   ├── fileIcons.ts       # fileIconName/fileIconUrl — file path → Material
│   │                      #   Icon Theme SVG (public/icons/files, generated
│   │                      #   by `pnpm gen:icons`; maps in
│   │                      #   fileIcons.generated.ts) + the FOLDER twin
│   │                      #   folderIconName/folderIconUrl (folder-name →
│   │                      #   folder-icon map, no extension ladder — the
│   │                      #   read tool's directory listings wear it, see
│   │                      #   toolMeta.readOutputIsDirectory). Used by
│   │                      #   composer mentions/suggestions/attachment
│   │                      #   chips and tool-card file lines. node-testable.
│   ├── theme.ts           # appThemeFor(systemTheme) — lumina-code follows the system
│   │                      #   light/dark (no per-profile palettes like lumina-terminal)
│   ├── typography.ts      # Custom typography for the General settings:
│   │                      #   sanitize/persist shape, CSS family-stack builder
│   │                      #   (quoted custom family + @theme fallback), and
│   │                      #   applyTypography — runtime overrides of
│   │                      #   --font-sans/--font-mono (verified: preflight
│   │                      #   resolves html's font through them), root
│   │                      #   font-size (UI 字号 = rem zoom) and
│   │                      #   --lum-code-size. node-testable.
│   ├── persist.ts         # loadState/saveState — cross-restart UI state in
│   │                      #   localStorage ("lumina-code:ui-state": open session,
│   │                      #   model, agent, directory). Never throws; built over
│   │                      #   persistedStore.ts like every persisted preference,
│   │                      #   keeping its subscriber-less load/save shape.
│   ├── moduleStore.ts     # THE in-memory store factory (node-testable,
│   │                      #   moduleStore.test.ts): createListeners (the
│   │                      #   listeners+notify+subscribe triple a dozen
│   │                      #   stores hand-rolled before) +
│   │                      #   createModuleStore (single value, eq
│   │                      #   short-circuit) + createKeyedStore (Map +
│   │                      #   lazy entryOf + identity-stable snapshot()
│   │                      #   for useSyncExternalStore). The IN-MEMORY
│   │                      #   counterpart of persistedStore.ts; the
│   │                      #   reference-stable-snapshot and mutable-entry
│   │                      #   disciplines live here, seq in-flight guards
│   │                      #   stay at call sites.
│   ├── persistedStore.ts  # THE persistence factory (node-testable):
│   │                      #   createPersistedStore({key, label, read, write, eq})
│   │                      #   is the ONE implementation behind every
│   │                      #   persisted store — key naming, error
│   │                      #   handling + logging, same-value short-circuit and
│   │                      #   the absence-means-default write semantics (write()
│   │                      #   returning null removes the key) live here and
│   │                      #   nowhere else. MEDIUM: tauri-plugin-store — ONE
│   │                      #   file, state/state.json under the app data dir
│   │                      #   (plugin auto-resolves the path, autoSave
│   │                      #   debounces disk writes), values are the
│   │                      #   per-store serialized strings.
│   │                      #   initPersistedState() — awaited by BOTH entries
│   │                      #   (main.tsx / mobile kv.ts) BEFORE the app bundle
│   │                      #   imports — seeds an in-memory Map from the file,
│   │                      #   which is what keeps every store's creation-time
│   │                      #   read SYNCHRONOUSLY before React mounts
│   │                      #   (typography/language/theme before first paint).
│   │                      #   One-time MIGRATION: legacy `lumina-code:*`
│   │                      #   localStorage keys are harvested into the file
│   │                      #   (flushed first), then removed. Degradation
│   │                      #   ladder: no invoke (plain-browser dev) →
│   │                      #   localStorage; no localStorage (node tests) →
│   │                      #   memory. set() never throws: a failed write is
│   │                      #   logged while the in-memory value still updates
│   │                      #   + notifies.
│   ├── clipboard.ts       # copyText — clipboard write with an execCommand
│   │                      #   fallback for webviews lacking the async API
│   ├── imageCompress.ts   # MOBILE attachment compression (DOM-bound,
│   │                      #   React-free): compressImageFile re-encodes
│   │                      #   images through a canvas — longest edge
│   │                      #   2048, JPEG 0.85 (3–8MB camera photos →
│   │                      #   0.3–0.8MB; also normalizes HEIC picks
│   │                      #   providers can't read). Never a gate:
│   │                      #   non-images, undecodable inputs and
│   │                      #   no-gain results return the ORIGINAL file.
│   │                      #   Wired in ChatInput.addFiles under
│   │                      #   isMobileApp() — the desktop's loopback
│   │                      #   upload keeps originals (the base64 prompt
│   │                      #   POST is the mobile frp route's biggest
│   │                      #   body; see the transport's UPLOAD_TIMEOUT_MS).
│   ├── dragRegionDoubleClick.ts # pure predicate behind the title-bar double-click
│   ├── backStack.ts      # The mobile BACK-LEVEL STACK (node-testable,
│   │                      #   the persistedStore degradation pattern):
│   │   │                  #   the frontend half of the system-back
│   │                      #   integration — every open "page level"
│   │                      #   (modal, settings second-level page,
│   │                      #   drawer, popover menu, expanded stats
│   │                      #   overlay) pushes one {lumId} history
│   │                      #   entry, and a popstate landing below the
│   │                      #   stack top closes levels down to it
│   │                      #   (wry's back routing — re-enabled in
│   │                      #   MainActivity — turns the system back
│   │                      #   gesture into exactly those pops; at the
│   │                      #   root it falls through to finish, the
│   │                      #   Android convention). UI closes drop
│   │                      #   their entries in one COALESCED
│   │                      #   microtasked go(-n), SKIPPED when a push
│   │                      #   followed the drop batch in the same
│   │                      #   commit (drawer→import, StrictMode
│   │                      #   remount — go would pop the successor);
│   │                      #   those buried stales are eaten by the
│   │                      #   CASCADE (a popstate landing on a stale
│   │                      #   lumId with no live levels issues one
│   │                      #   more go(-1), chaining to the base) so
│   │                      #   "close via X, then back" never dead-
│   │                      #   presses. Consumed ONLY through
│   │                      #   hooks/useBackLevel (isMobileApp-gated).
│   ├── exitGate.ts     # Exit-engine logic (node-testable): the animation/
│                        #   transition end-event matchers (target must BE
│                        #   the host; bubbled child events never count),
│                        #   the app-wide EXIT BUDGET ledger (caps
│                        #   concurrent exit holds — bursts skip the
│                        #   choreography instead of dropping frames),
│                        #   mergeExitOrder (a leaving list row collapses
│                        #   IN PLACE, interleaved at its original
│                        #   position between surviving neighbors), and
│                        #   the ENTRANCE gate: rowEnteringKeys — which
│                        #   keys of a list update are live appends
│                        #   (unfurl via .lum-row-enter) vs bulk-mounted
│                        #   history (instant) — over isWholesaleSwap
│                        #   (non-empty prev, zero survivors), which
│                        #   ExitList's enter mode also uses to skip
│                        #   per-row exit holds (instant on BOTH edges).
│                        #   First observation and wholesale swaps (a
│                        #   session switch) are bulk; an EMPTY prev is
│                        #   a watched list sitting empty, so its first
│                        #   arrival IS an append; keys coming back from
│                        #   an exit hold never re-unfurl.
│   └── shortcuts.ts     # THE keyboard-shortcut pure core (node-testable,
│                        #   shortcuts.test.ts): the SHORTCUTS action
│                        #   registry (id + default chord + i18n label —
│                        #   MATCH ORDER: a conflicting chord fires the
│                        #   first-listed action, the documented rule the
│                        #   settings pane warns about) + the chord
│                        #   algebra: canonical form "mod+ctrl+alt+shift+
│                        #   <key>" (mod = Meta on mac / Ctrl elsewhere —
│                        #   folded at EVENT time so storage + settings
│                        #   are platform-blind; non-mac Super/meta never
│                        #   matches), chordFromEvent (bindable gate: a
│                        #   real modifier OR a bare F1–F12 — plain/shift-
│                        #   only letters never bind; IME/dead/pure-
│                        #   modifier events dropped), parseChord/
│                        #   isBindableChord (reserved: escape/tab, f5,
│                        #   mod-family text keys a/c/v/x/z/y/r —
│                        #   mod(+shift) with no alt), resolveBindings
│                        #   (custom ?? default, string | undefined — the
│                        #   UNBOUND_CHORD "none" sentinel override yields
│                        #   undefined: the action fires on NO key),
│                        #   matchChord, findConflicts (unbound actions
│                        #   sit out — no phantom bucket),
│                        #   formatChord (⌘⇧N / Ctrl+Shift+N display) and
│                        #   sanitizeCustomBindings (storage read side,
│                        #   keeps the unbound sentinel).
│                        #   Consumers: hooks/useKeyboardShortcuts.ts
│                        #   (dispatch), hooks/useShortcutBindings.ts
│                        #   (persistence), settings/ShortcutsSettings.tsx
│                        #   (customization UI).
│
├── hooks/                 # React hooks (start with `use`; i18n.tsx provides JSX context)
│   ├── i18n.tsx           # useI18n() → dictionary indexed by TranslationKey;
│   │                      #   language = stored choice → system (zh*) → en-us
│   ├── colors.tsx         # ColorsProvider + useColors() — the app-wide
│   │                      #   SurfaceColors context (App derives the ONE
│   │                      #   palette and provides it; components read
│   │                      #   useColors() instead of threading a colors
│   │                      #   prop through every level).
│   ├── maximized.ts       # useMaximized — computed ONCE in App, passed as prop
│   ├── paddingOffset.ts   # usePaddingOffset(isMaximized) — from App, never from a child
│   ├── surfaceColors.ts   # useSurfaceColors(bg) → derived border/overlay/accent colors
│   ├── useGlass.ts        # backdrop-filter capability (disabled on Linux/WebKitGTK);
│   │                      #   ONLY about the in-page filter — window-level
│   │                      #   translucency on Linux is useBlurMyShell below
│   ├── useBlurMyShell.ts  # The compositor-blur stateful half — TWO
│   │                      #   providers behind ONE render capability:
│   │                      #   (1) NATIVE ext-background-effect-v1
│   │                      #   (Mutter 51 / GNOME 51, KWin 6.7+, COSMIC
│   │                      #   — src-tauri/src/background_effect.rs
│   │                      #   speaks the protocol over GDK's own
│   │                      #   connection), PREFERRED everywhere it is
│   │                      #   advertised: no extension, no whitelist —
│   │                      #   a plain toggle like macOS/Windows glass.
│   │                      #   probeNativeBlur runs ONCE (availability is
│   │                      #   fixed for the connection's lifetime);
│   │                      #   ensureNativeBlur drives the effect with
│   │                      #   ~1s of retries (the wl_surface doesn't
│   │                      #   exist until the window is mapped — called
│   │                      #   from useWindowFirstShow right after
│   │                      #   show() and from setCompositorBlurEnabled
│   │                      #   on toggle; every retry failing retracts
│   │                      #   availability so the render heals to
│   │                      #   opaque instead of translucent-with-
│   │                      #   nothing-blurring; a latest-wins token
│   │                      #   cancels superseded loops); (2) Blur my
│   │                      #   Shell — the old-GNOME fallback (the
│   │                      #   extension matches wm_class/app_id against
│   │                      #   a GSettings whitelist and blurs BEHIND
│   │                      #   whitelisted windows; "integration" =
│   │                      #   render translucent pixels + join the
│   │                      #   whitelist + detect the state, so non-BMS
│   │                      #   systems keep the opaque fallback — never
│   │                      #   translucentize unconditionally). Module
│   │                      #   snapshot stores (the sessionStopping
│   │                      #   pattern; probes deduped through one
│   │                      #   in-flight promise) over the
│   │                      #   blur_my_shell_probe / background_effect_
│   │                      #   probe Rust commands; addToBmsWhitelist
│   │                      #   writes our wmClass into the extension's
│   │                      #   whitelist (BMS re-scans all windows on the
│   │                      #   key's changed:: signal, so it takes effect
│   │                      #   immediately); useCompositorBlurActive is
│   │                      #   the RENDER capability (lib/blurMyShell's
│   │                      #   deriveBlurActive: the persisted
│   │                      #   lumina-code:compositor-blur pref AND
│   │                      #   (native available OR BMS active) — native
│   │                      #   priority) consumed by App's root bg + the
│   │                      #   chrome glass surfaces via glassSurface's
│   │                      #   compositorBlur option. Probes fire BEFORE
│   │                      #   the window is shown (first visible frame
│   │                      #   already correct; a 400ms race caps the
│   │                      #   wait), on focus REGAIN debounced (BMS only
│   │                      #   — the user toggles the extension while we
│   │                      #   are unfocused; a stale active would leave
│   │                      #   the window see-through with nothing
│   │                      #   blurring behind it), when the settings
│   │                      #   row mounts (BMS), and after our own
│   │                      #   whitelist write.
│   ├── useSystemTheme.ts  # OS light/dark (module-cached)
│   ├── useThemePreference.ts # Manual light/dark override ("system" follows
│   │                      #   the OS) — a persistedStore.ts store, consumed
│   │                      #   once in App to resolve appThemeFor's input.
│   ├── useIsWayland.ts    # cached invoke("is_wayland")
│   ├── useWindowOutline.ts # Linux window-outline toggle (App's inset
│   │                      #   box-shadow edge for DEs without compositor
│   │                      #   shadows): a persistedStore.ts store, default
│   │                      #   on; the settings row is
│   │                      #   Linux-only but App gates on isLinux() too.
│   ├── useSidebarWidth.ts # The sidebar's expanded width — dragged via the
│   │                      #   resize seam (components/SidebarResizer.tsx)
│   │                      #   and persisted across restarts: a
│   │                      #   persistedStore.ts store (absence = 240
│   │                      #   default, clamped [200, 480]) that SessionBar
│   │                      #   reads itself (the sessionStopping module-
│   │                      #   store pattern — per-pointermove re-renders
│   │                      #   stay inside the sidebar, AppBody never
│   │                      #   re-renders). Also hosts the NOT-persisted
│   │                      #   resizing flag (useSidebarResizing) that
│   │                      #   suppresses SessionBar's width transition
│   │                      #   mid-drag. node-testable (dynamic-import
│   │                      #   pattern — the store reads localStorage at
│   │                      #   module load).
│   ├── useStatsPanelMode.ts # Session-activity panel expansion mode
│   │                      #   ("auto" — mounts collapsed, outside click
│   │                      #   / Escape collapse it; "always" — mounts
│   │                      #   expanded and stays open; a manual collapse
│   │                      #   lasts until the card remounts): a
│   │                      #   persistedStore.ts store (legacy
│   │                      #   boolean "false" reads as "always").
│   │                      #   Also exports useStatsExpanded — the
│   │                      #   panel's MANUAL expansion as an in-memory
│   │                      #   module store SURVIVING the card's
│   │                      #   directory-keyed remounts (a session
│   │                      #   switch must not collapse an open panel
│   │                      #   and drop its docked lane; a fresh run
│   │                      #   starts collapsed in "auto" mode, while
│   │                      #   "always" force-expands at every mount).
│   │                      #   Consumed by SessionStatsCard; the
│   │                      #   segmented OptionRow is in GeneralSettings.
│   │                      #   PLUS the cross-surface DRILL request
│   │                      #   store (a StatsDrillRequest union —
│   │                      #   requestStatsFileDrill /
│   │                      #   requestStatsSubagentDrill /
│   │                      #   usePendingStatsDrill): the transcript
│   │                      #   asks the panel — a flex sibling at App
│   │                      #   level, not an ancestor — to expand into
│   │                      #   one detail: a turn-edit row (chat/
│   │                      #   RunFooter) at a file's diff view, a
│   │                      #   SubagentCard row's click at its child
│   │                      #   session's live transcript
│   │                      #   (SessionStatsCard consumes + clears in an
│   │                      #   effect; its outside-click collapse spares
│   │                      #   [data-lum-stats-drill] rows so the re-aim
│   │                      #   doesn't jank through a collapse).
│   ├── useTypography.ts   # Custom fonts/sizes (a persistedStore.ts
│   │                      #   store): applies lib/typography.ts's
│   │                      #   overrides on load + change. Load-order note:
│   │                      #   main.tsx imports main.css BEFORE the App
│   │                      #   tree so the @theme stacks exist at init.
│   ├── useDisabledModels.ts # Models switched OFF in the model settings
│   │                      #   (hidden from the picker — the server has no
│   │                      #   per-model enable API, so this is client-side
│   │                      #   only): a persistedStore.ts store, keys are
│   │                      #   "providerID/modelID". BOTH stores (disabled
│   │                      #   models + the provider-disable snapshots) are
│   │                      #   one of the MULTI-CLIENT SYNCED settings —
│   │                      #   the "modelVisibility" key (opencode/
│   │                      #   settingsSync.ts): every user edit marks the
│   │                      #   key dirty, and modelVisibilityIo() is the
│   │                      #   sync engine's read/silent-replace adapter
│   │                      #   (applySyncedModelVisibility never marks
│   │                      #   dirty — landing must not bounce back).
│   ├── useNotificationMode.ts # The desktop-notification preference: a
│   │                      #   persistedStore.ts store ("lumina-code:
│   │                      #   notifications") holding {mode: off/minimal/
│   │                      #   full, muteFocusedCurrent: boolean}, default
│   │                      #   full + mute on, field-level read fallback,
│   │                      #   defaults persist as absence. Consumed by the
│   │                      #   General pane and re-read at EVENT time by
│   │                      #   useNotifications (a change applies to the
│   │                      #   very next notification).
│   ├── useSettingsSync.ts # The MULTI-CLIENT SETTINGS SYNC engine (AppBody,
│   │                      #   beside useServerFrp): reconciles the
│   │                      #   SYNCED_KEYS whitelist against the account's
│   │                      #   authoritative copy on lumina-code-server
│   │                      #   (LuminaServerApi.settingsGet/settingsPut).
│   │                      #   Connection: the desktop's Server-pane
│   │                      #   connection or the mobile account connection,
│   │                      #   whichever THIS client has (both hooks called
│   │                      #   unconditionally; the pick is isMobileApp) —
│   │                      #   no connection = idle, local edits keep
│   │                      #   marking dirty and flush when one appears.
│   │                      #   Triggers: start, 5-min poll,
│   │                      #   visibilitychange→visible (mobile resume /
│   │                      #   desktop refocus — when another device's edit
│   │                      #   should surface), and ~2s after any dirty
│   │                      #   flag (a local save uploads promptly; rapid
│   │                      #   toggles coalesce). Each round: GET → read
│   │                      #   locals (per-key IO; JSONC/read-failure keys
│   │                      #   skip) → planSettingsSync → PUT uploads
│   │                      #   (dirty clears only on success) → land
│   │                      #   applies with the PRE-APPLY dirty re-check
│   │                      #   (THE race guard). A GET 404 (older server,
│   │                      #   official deployments upgrade separately)
│   │                      #   disables the engine for the session with ONE
│   │                      #   info line; failures warn + keep the retry
│   │                      #   state.
│   ├── useNotifications.ts # The desktop-notification SUBSCRIBING half,
│   │                      #   mounted once in AppBody: run ends read
│   │                      #   straight off the bus (succeeded/failed only —
│   │                      #   the busy set's diff carries no reason),
│   │                      #   root sessions only (execution events fire
│   │                      #   for subagent/helper sessions too), fired
│   │                      #   after a 1500ms delay cancelled by a restart
│   │                      #   or a new ask in the same session; user
│   │                      #   attention rides pendingCounts' 0→N
│   │                      #   transitions (first snapshot = baseline, so
│   │                      #   connect-time seeds never replay), kinds from
│   │                      #   permissions/forms + peekGateFlags. The
│   │                      #   permission judge's silent hold needs NO rule
│   │                      #   here: an ask under judgment is absent from
│   │                      #   pendingCounts (useSessionRequests), so its
│   │                      #   arrival is not a 0→N edge — the count moves
│   │                      #   only when the judge hands the ask BACK (its
│   │                      #   card and this notification appear together),
│   │                      #   never when the judge allows it. Sending =
│   │                      #   @tauri-apps/plugin-notification with one
│   │                      #   OS-permission resolution per run (denied
│   │                      #   latches with a warn; transient failures
│   │                      #   retry next event); focus via
│   │                      #   onFocusChanged into a ref. SENDING is
│   │                      #   platform-split: Linux goes through the
│   │                      #   persistent-connection desktop_notify
│   │                      #   command (src-tauri/src/notify.rs) — the
│   │                      #   plugin's per-send D-Bus connection gets
│   │                      #   GNOME 46+ to DESTROY the app-attributed
│   │                      #   source (sender bus name vanishes) with
│   │                      #   banner AND tray entries, live-verified;
│   │                      #   macOS/Windows keep the plugin.
│   ├── useDragRegionDoubleClick.ts # capture-phase mousedown + explicit maximize toggle
│   ├── useBackLevel.ts # Registers one mobile "page level" into the
│   │                      #   system-back navigation (lib/backStack.ts):
│   │                      #   useBackLevel(active, onClose) pushes a
│   │                      #   history entry while active and drops it on
│   │                      #   cleanup — popstate (system back) and the
│   │                      #   UI's own close both land in the same
│   │                      #   onClose, idempotently. Inert on desktop
│   │                      #   (isMobileApp-gated). Wired into Modal
│   │                      #   (every modal), SettingsPage (its own
│   │                      #   close + the pushed pane), App's drawer,
│   │                      #   PopoverMenu (every
│   │                      #   picker/menu) and the stats overlay's
│   │                      #   expanded state.
│   ├── useLayoutMode.ts  # The mobile app's LAYOUT mode (tablet mode):
│   │                      #   a persistedStore.ts store
│   │                      #   ("lumina-code:mobile-layout", auto |
│   │                      #   phone | desktop, default auto) splitting
│   │                      #   isMobileApp()'s two jobs apart — the
│   │                      #   DEVICE/connection semantics (remote frp
│   │                      #   route, system-back stack, window
│   │                      #   controls, touch delete surfaces, soft-
│   │                      #   keyboard focus guard) stay on
│   │                      #   isMobileApp() forever, while the LAYOUT
│   │                      #   branches (drawer vs docked sidebar,
│   │                      #   SidebarResizer, two-level settings vs tab
│   │                      #   rail, fullscreen vs centered modals, the
│   │                      #   welcome cluster, mobile.css's phone
│   │                      #   adaptations) read usePhoneLayout() —
│   │                      #   tablet mode (layout "desktop") renders
│   │                      #   the DESKTOP chrome with the remote
│   │                      #   connection untouched. auto resolves by
│   │                      #   the Material breakpoint (shortest side
│   │                      #   >= 600px; WebView CSS px ≈ dp — phones
│   │                      #   ~410, 7" tablets 600, foldables OPENED
│   │                      #   ~674) and tracks viewport changes
│   │                      #   (rotation/fold/split); pinned modes are
│   │                      #   stable. The General tab's Layout row
│   │                      #   (mobile-only) edits it; src/mobile/App.tsx
│   │                      #   mirrors the resolved layout onto #root as
│   │                      #   data-lum-layout DURING RENDER (first
│   │                      #   paint correct — an effect would flash),
│   │                      #   which is mobile.css's hook for scoping
│   │                      #   the phone-sized overrides. The stats
│   │                      #   panel needs NO gating: its always-overlay
│   │                      #   phone behavior is just the phone row
│   │                      #   never reaching the 79rem flex-sibling
│   │                      #   container-query tier — a tablet row
│   │                      #   docks it like the desktop's.
│   ├── useFollowBottom.ts # stream-follow stickiness for inner scroll regions;
│   │                      #   also exposes top/bottom edge flags for the
│   │                      #   conditional .lum-fade-* fades on its boxes
│   ├── useScrollEdges.ts  # scroll-edge tracking (top/bottom/left/right)
│   │                      #   for static scrollers wearing the CONDITIONAL
│   │                      #   edge fades: lists, menus, request cards, the
│   │                      #   shared BodyBox/ToolBodyBox/subagent boxes
│   │                      #   self-track through it (a ResizeObserver
│   │                      #   catches layout-driven flips). The FADE SYSTEM
│   │                      #   (main.css .lum-fade-top/-bottom/-left/
│   │                      #   -right — composable via end-color vars):
│   │                      #   the mask rides the SCROLLER, never a painted
│   │                      #   surface (bordered/washed boxes split
│   │                      #   chrome-outside + scroller-inside); THREE
│   │                      #   TIER classes size the band — .lum-fade-lg
│   │                      #   (51px, transcript-strength: plan/report
│   │                      #   cards, thinking, document previews),
│   │                      #   .lum-fade-md (28px: stats panel, composer
│   │                      #   surfaces, menus, settings panes, output
│   │                      #   boxes), default 12px (small strips);
│   │                      #   padded reading surfaces wear BOTH classes
│   │                      #   statically (padding covers the band —
│   │                      #   resting content stays crisp, no JS); flush
│   │                      #   content goes CONDITIONAL (fade a side only
│   │                      #   while it has hidden content, so short lists
│   │                      #   render fade-free); horizontal fades are
│   │                      #   WIDTH-AWARE (Markdown.tsx's MdPre/MdTable
│   │                      #   overrides — a code block or table that
│   │                      #   fits its column renders mask-free; the
│   │                      #   .lum-md-table wrap hugs at fit-content).
│   ├── useNow.ts          # A ticking "now" for relative-age labels (the
│   │                      #   sidebar + import picker's 30s tickers,
│   │                      #   previously hand-rolled in both).
│   ├── useOutsideDismiss.ts # Capture-phase outside-pointerdown + Escape
│   │                      #   dismissal (PopoverMenu + the stats panel's
│   │                      #   overlay collapse — verbatim-duplicated
│   │                      #   effects before; exempt/escapeBusy params
│   │                      #   carry the stats panel's drill/modal rules).
│   ├── useWindowFirstShow.ts # Show the hidden window after first paint,
│   │                      #   racing BOTH blur probes (BMS + native
│   │                      #   background-effect — App's old inline
│   │                      #   effect, extracted); once show() resolves,
│   │                      #   ensureNativeBlur pushes the native effect
│   │                      #   (the wl_surface only exists once mapped).
│   ├── useTraySessions.ts # The system tray's RUNNING-SESSION segment,
│   │                      #   frontend half (Rust half: src-tauri/src/
│   │                      #   tray.rs). UP: App feeds it the busy rows
│   │                      #   (sessionGrouping.ts's traySessionRows, in
│   │                      #   sidebar order) and it pushes them to the
│   │                      #   native menu through the `tray_set_sessions`
│   │                      #   command whenever the VALUE changes (a JSON
│   │                      #   key, module-level — App rebuilds the array
│   │                      #   every render and StrictMode remounts must
│   │                      #   not push twice; UNSET at start so the first
│   │                      #   effect always pushes, empty list included —
│   │                      #   Rust drops an identical list, and a webview
│   │                      #   reload that lost a session meanwhile still
│   │                      #   converges the menu). DOWN: `listen("lumina-open-
│   │                      #   session")` — clicking an entry (Rust showed
│   │                      #   the window already) calls onOpen(id) through
│   │                      #   a ref, so App's openSessionFromTray can
│   │                      #   switch the daily/dev half + selectSession in
│   │                      #   one batch (useSessionFlow's memory guard
│   │                      #   keeps the left half's last session). Inert
│   │                      #   on mobile and the CEF runtime (neither shell
│   │                      #   registers the command — zero IPC, zero
│   │                      #   logs); a failed push latches (warn once).
│   │                      #   CROSS-BOUNDARY STRINGS: the command name,
│   │                      #   the event name and the {sessions:
│   │                      #   [{id, title}]} payload mirror tray.rs.
│   ├── useChromeThemeSync.ts # HeroUI dark-class sync + the mobile
│   │                      #   setChromeBackground push (App's old inline
│   │                      #   effects, extracted; the glassSurfaceEquivalent
│   │                      #   derivation note lives there).
│   ├── useIntegrationOAuth.ts # The Model pane's browser-OAuth state machine
│   │                      #   (extracted from ModelSettings.tsx): start /
│   │                      #   2s poll / cancel over one flow at a time.
│   ├── useCopy.ts         # copy feedback shared by run footers and the user
│   │                      #   bubble: copied flag + ✓ linger reset
│   ├── useTranscriptScroll.ts # ChatView's scroll machinery: bottom-follow with
│                              #   programmatic-scroll guards, prepend anchoring
│                              #   around render-window growth, geometry re-pin,
│                              #   visibilitychange catch-up, content-shrink-aware
│                              #   unpin (fold collapses above must not read as
│                              #   the reader leaving — the follow used to die
│                              #   mid-stream), and snapToBottom (user actions
│                              #   from mid-history re-arm the follow).
│   ├── useKeyboardShortcuts.ts # THE global shortcut listener, mounted ONCE
│   │                      #   in AppBody: capture-phase document keydown
│   │                      #   (runs before Lexical/target handlers; a
│   │                      #   MATCHED chord is consumed — preventDefault +
│   │                      #   stopPropagation — unmatched events pass
│   │                      #   through untouched, never shadowing typing
│   │                      #   or the Escape system). Actions arrive as a
│   │                      #   callback map read through a ref (listener
│   │                      #   registers once); bindings resolve from the
│   │                      #   override store. Also hosts the RECORDING
│   │                      #   gate (setShortcutRecording — the settings
│   │                      #   pane's recorder raises it so the combination
│   │                      #   being captured cannot fire its current
│   │                      #   action mid-record).
│   ├── useShortcutBindings.ts # Custom shortcut OVERRIDES over the
│   │                      #   persistedStore factory (the useSidebarWidth
│   │                      #   pattern): only overrides persist — absence
│   │                      #   = registry default (lib/shortcuts.ts), so
│   │                      #   default bumps propagate; read side
│   │                      #   sanitizes via sanitizeCustomBindings,
│   │                      #   setShortcutBinding refuses non-bindable
│   │                      #   chords (the last line of defense).
│   ├── useComposerFocus.ts # Cross-surface composer FOCUS requests (the
│                          #   useStatsPanelMode drill-request pattern):
│                          #   requestComposerFocus() bumps a token that
│                          #   the ONE mounted ChatInput (session or
│                          #   welcome surface) subscribes to — the
│                          #   focusComposer shortcut's landing (AppBody
│                          #   and the composer are strangers in the tree;
│                          #   a mounted-present ChatInput also focuses on
│                          #   mount when the token is already > 0, so a
│                          #   request that fires during a surface swap is
│                          #   honored by the successor).
│   ├── useAppSurfaces.ts # App's overlay-surface orchestration — the settings
│   │                      #   page state (open/tab + open/close/toggle/
│   │                      #   setSettingsTab), the MOBILE drawer and the
│   │                      #   session-import modal. Extracted from AppBody.
│   └── usePermissionsPanel.ts # The merged Mode menu's PERMISSION state
│                          #   half (its consumer: ComposerToolbar's
│                          #   ComposerSettingsControls at the BUTTON
│                          #   level — the label shows the active rung
│                          #   while executing; the menu body renders
│                          #   it): what the directory's config expresses
│                          #   (projectPermissions.ts) plus the
│                          #   directory's SAVED APPROVALS
│                          #   (api.listSavedPermissions, filtered by
│                          #   projectIdForDirectory; optimistic revoke,
│                          #   404-tolerant). Also exports
│                          #   usePermissionDirectory — WHICH directory
│                          #   the ladder targets (DEV: staged/current
│                          #   project; DAILY: the workspace ROOT via
│                          #   resolveDefaultWorkspace, null on failure).
│                          #   THE VIRTUAL-STRICT SELF-HEAL: a read that
│                          #   comes back strict is best-effort WRITTEN
│                          #   to disk once per app run per directory
│                          #   (idempotent — see permissionModes for why
│                          #   "no rules" is permissive and the display
│                          #   must never lie). Refresh:
│                          #   permission.replied / config.updated events,
│                          #   debounced; api identity + directory are the
│                          #   effect deps.
│
└── components/
    ├── TitleBar.tsx       # Drag region + chrome buttons (window controls in
    │                      #   ui/WindowControls.tsx, language menu inline) +
    │                      #   the right-side BRANCH chip (GitBranch icon +
    │                      #   name, non-interactive; null = no repo, hidden)
    │                      #   — App feeds it useDirectoryBranch's reading,
    │                      #   or the welcome screen's STAGED branch. ALL
    │                      #   PLATFORMS: an optional ⋯ menu (SessionMenu,
    │                      #   onTogglePin + onRenameSession + onDeleteSession
    │                      #   props, App passes them while a session is open)
    │                      #   carrying 置顶/取消置顶 + 重命名（RenameSession
    │                      #   Modal, PATCH title — useSessions.rename）+
    │                      #   删除会话 — the always-visible
    │                      #   pin/rename/delete surface, originally relocated from
    │                      #   the sidebar rows because a finger press
    │                      #   synthesizes hover and reveals the row's
    │                      #   hover-only buttons mid-tap on touch (the tap
    │                      #   meant to open the session would hit them);
    │                      #   desktop keeps the sidebar row affordances
    │                      #   beside it. NOTE the bar's root
    │                      #   wears relative z-50: its glass backdrop-filter
    │                      #   creates a STACKING CONTEXT, so the downward
    │                      #   menu panel needs the whole bar hoisted above
    │                      #   the content sibling or it paints UNDER the
    │                      #   conversation (live-observed on Android).
    ├── SessionBar.tsx     # Left glass sidebar shell: brand row, THE MODE
    │                      #   SWITCHER (HeroUI Tabs — 日常/开发, rendered
    │                      #   once the git probe SETTLES: confirmed
    │                      #   git-less keeps the dev tab visible but
    │                      #   DISABLED (isDisabled + the install-git
    │                      #   hover hint; .lum-mode-tabs restores
    │                      #   pointer-events on the disabled tab so the
    │                      #   hint can fire), still-unknown hides the
    │                      #   row entirely (the probe itself fires at
    │                      #   the CONNECTION
    │                      #   level in AppBody — this bar is lazily
    │                      #   mounted in the phone drawer; appMode.ts;
    │                      #   the settings page's "Show mode switcher"
    │                      #   switch — appMode's modeSwitcherVisible,
    │                      #   default on, account-synced — hides the ROW
    │                      #   only: the slider, the shortcut and the
    │                      #   settings row keep switching modes),
    │                      #   INACTIVE-TAB STATUS: the mode NOT in
    │                      #   focus wears the sidebar row's own
    │                      #   indicators — the breathing lavender dot
    │                      #   (a run in flight) + the orange pending
    │                      #   count pill (sessionGrouping's
    │                      #   summarizeModeActivity over that half's
    │                      #   sessions; the focused tab shows none —
    │                      #   its rows sit right below) — each in an
    │                      #   INLINE unfurl slot (Reveal with
    │                      #   .lum-inline-enter/-exit, the column twin
    │                      #   of .lum-row-*): grows in from zero width
    │                      #   and collapses out so the label glides;
    │                      #   the tabs stay equal-width
    │                      #   (.lum-mode-tabs, no flex gap — the slot
    │                      #   carries its own spacer),
    │                      #   the TWO-PAGE session
    │                      #   slider (both halves stay MOUNTED inside a
    │                      #   w-[200%] strip that translates between them —
    │                      #   collapsed folders, scroll positions and show-
    │                      #   more states survive a switch; a git-less
    │                      #   machine renders the plain single daily page),
    │                      #   folder collapse/expand state (the DEV
    │                      #   half's set is persisted across restarts
    │                      #   via hooks/useCollapsedFolders.ts, the
    │                      #   sidebar-width pattern; the DAILY half's
    │                      #   timeline sections fold through a
    │                      #   MEMORY-ONLY set — bucket ids shift
    │                      #   meaning across midnight, persisting
    │                      #   them would fold tomorrow's sessions
    │                      #   under today's verdict; the active
    │                      #   session's group never folds in either
    │                      #   half, "show more" reveal levels stay
    │                      #   session-memory only),
    │                      #   relative-age ticker,
    │                      #   bottom action rows — SETTINGS leads the
    │                      #   group (the row the old Plugins & MCP
    │                      #   entry occupied; onSettings/settingsOpen
    │                      #   → App's toggleSettings — the accent-lit
    │                      #   toggle that swaps in the SettingsPage
    │                      #   SURFACE, the VS Code shape; the old
    │                      #   title-bar gear is gone; the Plugins & MCP
    │                      #   entry MOVED INTO the settings page — the
    │                      #   extensions tab), then the IMPORT entry
    │                      #   (FolderInput icon; the trailing count
    │                      #   badge = importable foreign sessions,
    │                      #   AppBody feeds onImport/importableCount and
    │                      #   mounts ImportSessionsModal), then
    │                      #   new-session; groups render
    │                      #   through SessionFolder — the DEV half
    │                      #   keyed by PROJECT directory
    │                      #   (groupByDirectory + the worktree
    │                      #   bindings — branch sessions merge into the
    │                      #   main repo's folder), the DAILY half a
    │                      #   TIMELINE (groupByTime: 今天 / 昨天 /
    │                      #   7 天内 / 30 天内 / 更早 — local
    │                      #   CALENDAR-day buckets over updatedAt; the
    │                      #   30s relative-age tick re-buckets across
    │                      #   midnight). PER-PROJECT PINS: the
    │                      #   user's pinned sessions (hooks/
    │                      #   useSessionPins.ts, a persisted id set —
    │                      #   the collapsed-folders pattern) float to
    │                      #   the top of their folder (orderSessions)
    │                      #   and BYPASS the reveal cap (default
    │                      #   visible = pinnedCount + cap; "show more"
    │                      #   entries store the absolute target) — in
    │                      #   the DAILY half they lift OUT of the
    │                      #   timeline entirely into a headerless
    │                      #   always-visible top region (a pinned
    │                      #   month-old session must not sink into
    │                      #   「更早」), which is also what keeps
    │                      #   flatSessionOrder's plain branch equal
    │                      #   to the on-screen row order.
    │                      #   Session-row hover
    │                      #   fires onSessionHover → App's
    │                      #   prefetchSessionActivity (warms the stats
    │                      #   card's data before the click). Expanded
    │                      #   width comes from the sidebar-width store
    │                      #   (useSidebarWidth) — transition suppressed
    │                      #   while the seam is dragged.
    ├── ImportSessionsModal.tsx # The session-import picker (the sidebar's
    │                      #   Import row): external OpenCode sessions —
    │                      #   TUI/CLI/other-instance roots in the shared
    │                      #   storage — joining the whitelist. Data via
    │                      #   useSessionData (foreignSessions, live-patched
    │                      #   by the same folds as the sidebar, so another
    │                      #   client's new session appears while open);
    │                      #   importSessions grants membership, the rows
    │                      #   collapse away through ExitList and land in
    │                      #   the sidebar's project folders (nothing is
    │                      #   copied — the transcript already lives on
    │                      #   the server). Grouped like the sidebar
    │                      #   (groupByDirectory + worktree bindings, "" →
    │                      #   "Other Sessions"); the whole row is the
    │                      #   action; "Import All" when >1; busy foreign
    │                      #   sessions wear the pulse dot.
    ├── RenameSessionModal.tsx # The session-rename dialog (the title bar's
    │                      #   ⋯ menu entry, App mounts it while a session
    │                      #   is the live surface): one prefilled input
    │                      #   (focus-selects — a rename usually replaces
    │                      #   the name wholesale), Enter/保存 submits
    │                      #   through useSessions.rename (optimistic;
    │                      #   session.renamed confirms), a failed PATCH
    │                      #   keeps the dialog open with the error. The
    │                      #   NonGitRepoModal chrome pattern.
    ├── SidebarResizer.tsx # The drag seam between the sidebar and the
    │                      #   conversation area: an invisible OVERLAY sash
    │                      #   (VS Code style) absolutely positioned over the
    │                      #   boundary in AppBody's root (left = stored width
    │                      #   − overlap; .lum-sidebar-resizer in main.css
    │                      #   sizes it and fades in a 2px hairline on
    │                      #   hover/drag). Pointer-capture drag →
    │                      #   setSidebarWidth per move; double-click resets
    │                      #   to the default; mid-drag it raises the
    │                      #   resizing flag + the body[data-lum-sidebar-
    │                      #   resizing] attribute (kills text selection
    │                      #   app-wide). Hint documents the double-click
    │                      #   reset.
    ├── SessionTitle.tsx   # Single-line label: edge-fade truncation + a
    │                      #   hover-debounced HeroUI tooltip when overflowing.
    ├── SessionFolder.tsx  # One PROJECT group: collapsible header (+/chevron),
    │                      #   animated session rows (the left INDICATOR
    │                      #   SLOT is three-state: busy → pulsing dot,
    │                      #   pinned → always-on filled pin (DESKTOP:
    │                      #   click unpins; MOBILE: display-only,
    │                      #   pointer-events-none — a phone's pin TOGGLE
    │                      #   surface is the title-bar ⋯ menu), else a
    │                      #   hover-revealed pin outline that pins, the
    │                      #   delete-X pattern (desktop only); MOBILE
    │                      #   renders the busy dot + the static pinned
    │                      #   pin, never the outline button;
    │                      #   branch-worktree
    │                      #   sessions wear their branch as a quiet chip after
    │                      #   the title — hint carries the worktree path;
    │                      #   pending badge, age and close button share one
    │                      #   cross-fade slot; deleted rows collapse in place
    │                      #   via ExitList, budget-limited), "Show more/less"
    │                      #   expander (thresholds shift by pinnedCount —
    │                      #   pins never hide). `plain` carries the DAILY
    │                      #   half's two shapes: with a `label` it is a
    │                      #   TIMELINE section header (今天 / 昨天 / … —
    │                      #   no new-session button, no path hint, folds
    │                      #   through the same onToggleFolder), without
    │                      #   one the headerless always-open PINNED region
    │                      #   (SessionBar's renderGroups(list, plain)).
    │                      #   MOBILE rows carry NO delete X and no
    │                      #   hover fade (synthetic hover on touch would
    │                      #   reveal the X mid-tap — deleting on an open
    │                      #   tap); deleting goes through the title-bar ⋯
    │                      #   menu (TitleBar's onDeleteSession).
    ├── sessionGrouping.ts # Pure sidebar mapping: SessionInfo view-model,
    │                      #   relativeAge, groupByDirectory + projectDirOf —
    │                      #   the DEV half groups by PROJECT directory: a
    │                      #   managed worktree's sessions merge into their
    │                      #   main repo's ONE folder (the branch rides the
    │                      #   row as a chip in SessionFolder, never forks a
    │                      #   second block); an unbound worktree dir falls
    │                      #   back to grouping under itself — PLUS the
    │                      #   DAILY half's groupByTime / timeBucketOf: a
    │                      #   FIXED bucket ladder (today / yesterday /
    │                      #   week / month / earlier) over LOCAL CALENDAR
    │                      #   days (7/30-day buckets INCLUDE today, a
    │                      #   missing updatedAt reads as the oldest
    │                      #   bucket, clock-skew futures as today), the
    │                      #   server's recency order preserved inside each
    │                      #   bucket — the buckets partition that order
    │                      #   contiguously, so flatSessionOrder's plain
    │                      #   branch (pinned-first + list order) stays
    │                      #   equal to the on-screen rows. ALSO the
    │                      #   shortcut cycle's order source:
    │                      #   flatSessionOrder (the sidebar's visible rows
    │                      #   flattened — plain straight-through, grouped
    │                      #   buckets each pinned-first, EXACTLY what
    │                      #   SessionBar renders) + cycleSessionId
    │                      #   (wrapping next/prev; null activeId lands on
    │                      #   the first/last row — the welcome screen's
    │                      #   entry point) + traySessionRows (the system
    │                      #   tray's running-session rows: the BUSY
    │                      #   sessions of a list in its own order, titled
    │                      #   by SessionInfo.name and capped at 60 CODE
    │                      #   POINTS — a native menu entry never wraps, and
    │                      #   a UTF-16 cut could split an emoji; the
    │                      #   `tray_set_sessions` payload shape, see
    │                      #   hooks/useTraySessions.ts).
    │                      #   node-testable.
    ├── SessionSurface.tsx  # The session ↔ welcome ↔ settings
    │                      #   SEQUENTIAL surface swap (extracted from
    │                      #   App.tsx; the phase logic in
    │                      #   lib/surfacePhases.ts: the exit plays out
    │                      #   alone, a not-yet-seeded successor shows the
    │                      #   loading dots, the entrance starts only when
    │                      #   the first frame is renderable. The settings
    │                      #   PAGE is the third peer surface — always
    │                      #   ready, so it enters right after the exit).
    ├── StatsCardSwap.tsx  # The stats card's DIRECTORY-keyed SEQUENTIAL
    │                      #   swap (extracted from App.tsx): a
    │                      #   cross-directory switch (daily↔dev mode
    │                      #   switch, cross-project jump) holds the
    │                      #   previous card as a frozen snapshot
    │                      #   (.lum-card-hold) playing lum-surface-exit's
    │                      #   rise-out ALONE — the successor stays
    │                      #   unmounted until the hold ends, then mounts
    │                      #   with .lum-enter (the conversation swap's
    │                      #   cadence; see SessionSurface).
    ├── ChatPlaceholder.tsx # Welcome-screen logo + greeting
    │                      #   (picked once per mount via greetings.ts).
    ├── BootScreen.tsx     # THE BOOT GATE (mobile-first): a full-screen
    │                      #   opaque overlay over the whole chrome from
    │                      #   the first frame (MOBILE) / past a 1s grace
    │                      #   (DESKTOP fast path never mounts it) until
    │                      #   the app is genuinely USABLE — connected ∧
    │                      #   sessionsLoaded ∧ catalogLoaded (the
    │                      #   catalog's initial-settle flag, see
    │                      #   useModelCatalog) ∧ the dev-mode git
    │                      #   probe settled (verdict OR failure —
    │                      #   appMode's probed flag; the probe mounts
    │                      #   in AppBody, so it runs in parallel)
    │                      #   ∧ the restored session's
    │                      #   message store seeded (warmed HERE at
    │                      #   mount via ensureSessionSeeded, parallel
    │                      #   with the list/catalog fetches — the mobile
    │                      #   route saves a serial round trip; the
    │                      #   reveal lands exactly when the session
    │                      #   surface's entrance starts, both keying the
    │                      #   same seeded flag). ONE-WAY reveal with
    │                      #   three exits: ready / connection error
    │                      #   (immediately — the welcome subtitle keeps
    │                      #   showing the error + settings access, the
    │                      #   mobile credential loop self-heals
    │                      #   underneath) / a 15s valve (the gate only
    │                      #   ADDs a loading state, never traps longer
    │                      #   than the pre-gate UI). Visuals all reused:
    │                      #   CO wordmark + .lum-loading dots +
    │                      #   ExitPresence's .lum-fade-exit; mounted as
    │                      #   AppBody's last child (App.tsx).
    ├── greetings.ts       # Pure welcome-greeting picker: per-language pools
    │                      #   (independent id sets — zh-only memes don't leak
    │                      #   to en), probability-gated special occasions
    │                      #   (1024, Thursday KFC, late night, Friday deploy,
    │                      #   Monday, weekend), {project} interpolation — ALL
    │                      #   SPLIT BY daily/dev mode (GreetingMode mirrors
    │                      #   AppMode structurally; mode-scoped sibling
    │                      #   occasions): daily gets life-assistant wording
    │                      #   and never a coder meme, dev keeps the original
    │                      #   set; ChatPlaceholder feeds useAppMode() through.
    │                      #   node-testable.
    ├── WelcomeScreen.tsx  # The no-session surface: greeting + the staged
    │                      #   composer (session created on first send).
    │                      #   MOBILE: the composer's settings controls
    │                      #   (mode/project/branch via
    │                      #   ComposerSettingsControls + model/depth via
    │                      #   ComposerSelectors) render as a centered,
    │                      #   wrap-friendly cluster BELOW the box and the
    │                      #   toolbar reduces to attach + send
    │                      #   (toolbarMinimal) — five labeled controls
    │                      #   cannot fit one phone row.
    ├── ui/                # Shared primitives (one of each thing)
    │   ├── IconButton.tsx # THE chrome button — never hand-roll <button> hover swaps
    │   ├── Button.tsx     # THE labeled button (primary/ghost) — shared by request
    │   │                  #   cards (re-exported as CardButton) and modals
    │   ├── AttachmentChip.tsx # The ONE attachment-chip family (§3.8):
    │   │                  #   ATTACHMENT_CHIP_CLASS (h-7, radius-sm,
    │   │                  #   activeOverlay — composer staging + message
    │   │                  #   bubbles had drifted apart) + AttachmentChipIcon
    │   │                  #   (image thumb vs file-type icon).
    │   ├── Hint.tsx       # THE hover hint — HeroUI tooltip wrapper (the only
    │   │                  #   replacement for native `title` attributes; falsy
    │   │                  #   label renders the child untouched)
    │   ├── ExitPresence.tsx # THE exit engine (CSS animates; this decides
    │   │                  #   when an exiting element may leave the DOM):
    │   │                  #   ExitPresence holds the children mounted with
    │   │                  #   `closing` until the exit animation/transition
    │   │                  #   actually ENDS on the bound host element
    │   │                  #   (matched by name+target; exitMs is the
    │   │                  #   fallback timer), budget-limited; ExitList is
    │   │                  #   the list form — rows leaving `items` collapse
    │   │                  #   in place (.lum-row-exit grid-rows keyframes).
    │   │                  #   Replaced the old useExitPresence timers.
    │   │                  #   THE ENTRANCE TWIN: ExitList's opt-in `enter`
    │   │                  #   mounts rows APPENDED to a surviving list
    │   │                  #   (rowEnteringKeys gating, render-time against
    │   │                  #   the keys the last commit PAINTED — holds
    │   │                  #   included) through .lum-row-enter (grid
    │   │                  #   0fr→1fr unfurl, the mirror of .lum-row-exit:
    │   │                  #   old content untouched, the bottom edge
    │   │                  #   sweeps down through the new row, and every
    │   │                  #   content-driven container around it — the
    │   │                  #   stats card's border — grows along frame by
    │   │                  #   frame; no pixel anywhere, the browser
    │   │                  #   computes the real height). Children receive
    │   │                  #   `entering` as a 4th render-prop arg and drop
    │   │                  #   their own .lum-enter on those rows (the
    │   │                  #   unfurl already fades them in; a rise on top
    │   │                  #   would compound). WHOLESALE swaps are instant
    │   │                  #   on BOTH edges (isWholesaleSwap: a
    │   │                  #   same-directory session switch skips the
    │   │                  #   per-row exit holds too — no cascade of
    │   │                  #   collapses, no budget burn). Reveal is the
    │   │                  #   single-element form: one optional block that
    │   │                  #   unfurls in on a false→true flip of `present`
    │   │                  #   and collapses out through ExitPresence
    │   │                  #   (.lum-row-exit on the same host,
    │   │                  #   budget={false} — the fold-body doctrine: the
    │   │                  #   container animates while the frozen ghost
    │   │                  #   children just exist, so a section's exit is
    │   │                  #   never budget-dropped; mounted-present renders
    │   │                  #   instantly — callers keep it mounted and hand
    │   │                  #   the old conditional as present; as="span"
    │   │                  #   keeps button innards legal HTML;
    │   │                  #   enterClassName/exitClassName swap in the
    │   │                  #   COLUMN twin .lum-inline-enter/-exit for an
    │   │                  #   element inside a flex ROW — the mode
    │   │                  #   switcher's status indicators).
    │   ├── Modal.tsx      # Portal-rendered modal chrome (fadeIn backdrop +
    │   │                  #   scaleIn panel, Escape/backdrop close; optional
    │   │                  #   onBack renders a back arrow before the title —
    │   │                  #   the mobile settings pages' header)
    │   ├── MaskedSurface.tsx # SVG rounded-rect clip exposing the glass chrome corners
    │   ├── PopoverMenu.tsx   # Shared dropdown menu. PORTAL mode
    │                      #   (portal prop): the panel renders under
    │                      #   <body> with FIXED placement for triggers
    │                      #   inside scrolling containers (the
    │                      #   transcript's run-footer usage card) —
    │                      #   measured at open, following the trigger
    │                      #   on resize/scroll, above the drawer scrim
    │                      #   and under modals. bodyScroll={false}
    │                      #   opts out of the single scrolling list: the
    │                      #   panel keeps its surface/max-height chrome
    │                      #   while the CALLER owns the body layout
    │                      #   (the model picker's two-column menu).
    │                      #   Also exports the
    │                      #   details-card primitives MenuRow (static
    │                      #   label/value row) and MenuDivider, shared
    │                      #   by UsageRing and RunFooter's cards.
    │   ├── RollingTitle.tsx # Ellipsized title that scrolls on hover
    │   └── WindowControls.tsx # minimize/maximize/close cluster (non-macOS)
    ├── chat/              # The conversation surface
    │   ├── ChatView.tsx   # Transcript column + composer for the active session.
    │   │                  #   SLIMMED in the structure refactor: the queue
    │   │                  #   rows + drag reorder live in QueuedPromptList,
    │   │                  #   the plan-workflow gates in useGateCards, the
    │   │                  #   edit-last-message wiring in useEditLastMessage
    │   │                  #   (all in this directory).
    │   │                  #   Data via the context split (transcript through
    │   │                  #   useSessionTranscript, pending asks through
    │   │                  #   usePendingRequests, catalog through useCatalog) —
    │   │                  #   App's surface choreography has ALREADY seeded
    │   │                  #   the store before this view mounts, so its first
    │   │                  #   frame paints with content. Bounded DOM: only a
    │   │                  #   WEIGHT-BUDGETED window of the newest entries
    │   │                  #   mounts (renderWeight.ts — the old fixed count
    │   │                  #   of 60 said nothing about what one entry costs,
    │   │                  #   and sixty formula- or diagram-heavy messages
    │   │                  #   froze the view on open). The window is ANCHORED
    │   │                  #   on its topmost entry: streaming growth, finished
    │   │                  #   answers and prepended older pages never unmount
    │   │                  #   what is mounted. An IntersectionObserver on the
    │   │                  #   top sentinel grows it by one budget step (and
    │   │                  #   fetches older pages) on scroll-up; the observer
    │   │                  #   is re-created after every step (the callback
    │   │                  #   changes with the window), so its first
    │   │                  #   observation keeps filling while the sentinel is
    │   │                  #   in view — a heavy session's short first window
    │   │                  #   fills the viewport one step per frame, and the
    │   │                  #   page request is skipped while one is in flight.
    │   │                  #   Scrolling lives in
    │   │                  #   hooks/useTranscriptScroll.ts; block folding in
    │   │                  #   transcript.ts; rendering in TranscriptList.tsx.
    │   │                  #   The stats panel is GONE from here (it is a flex
    │   │                  #   sibling of this view at App level); the
    │   │                  #   columns' responsive cap + gutters arrive
    │   │                  #   via the .lum-column container queries.
    │   │                  #   VIRTUALIZATION LESSON: two broader schemes
    │   │                  #   were tried on this transcript and reverted —
    │   │                  #   a hand-rolled flow-windowed virtual list
    │   │                  #   (spacer/anchor compensation fought the
    │   │                  #   scroller) and content-visibility: auto
    │   │                  #   (never-rendered rows materializing from the
    │   │                  #   intrinsic-size estimate shifted the viewport
    │   │                  #   on WebKitGTK). Don't re-add without a plan
    │   │                  #   for those two failure modes. Also owns the
    │   │                  #   plan-workflow's TWO GUI gates (Route A):
    │   │                  #   the APPROVAL — the plan_submit executor
    │   │                  #   blocks inside its call, planApprovalPending
    │   │                  #   derives the pending payload from the
    │   │                  #   transcript, and PlanApprovalCard pins above
    │   │                  #   the composer (approve = switchAgent only —
    │   │                  #   the PLUGIN writes the plan documents into
    │   │                  #   .lumina/tasks/; reject = interrupt) — and
    │   │                  #   the ACCEPTANCE — workApprovalPending /
    │   │                  #   WorkReviewCard (approve = write the
    │   │                  #   .lumina/review/<sessionID>.json marker the
    │   │                  #   blocked executor polls, which then ARCHIVES
    │   │                  #   the plan; reject = interrupt). RESTART
    │   │                  #   ORPHANS: while the session is IDLE a
    │   │                  #   still-running gate part means its executor
    │   │                  #   died with the app (frozen running in
    │   │                  #   storage) — the cards render INTERRUPTED
    │   │                  #   (warning line) and the decisions deliver
    │   │                  #   the verdict as a WAKE PROMPT (approve:
    │   │                  #   switchAgent + sendPrompt with the task
    │   │                  #   list; reject: sendPrompt + gateDecisions
    │   │                  #   record; work-accept also writes the marker
    │   │                  #   for the plugin's sweeper and wakes the
    │   │                  #   session into archival); a zombie work gate
    │   │                  #   whose marker is already on disk is probed
    │   │                  #   once and mirrored into the record. And the
    │   │                  #   EDIT-LAST-
    │   │                  #   MESSAGE state: editingMessageId +
    │   │                  #   lastEditableId (the last plain user
    │   │                  #   message, connected — the pencil is
    │   │                  #   hover-revealed even while BUSY for
    │   │                  #   discoverability but DISABLED mid-run:
    │   │                  #   a revert needs an idle session) fed to
    │   │                  #   TranscriptList as one stable edit bundle
    │   │                  #   (which bubble shows the pencil / the
    │   │                  #   highlight ring); the COMPOSER is the edit
    │   │                  #   surface — ChatView passes editMessage +
    │   │                  #   cancel/submit callbacks to ChatInput;
    │   │                  #   submit = editResend (revert + resend),
    │   │                  #   success snaps to bottom and ends the
    │   │                  #   edit, failure keeps the composer editing.
     │   │                  #   THE QUEUED-PROMPT SITE too: handleSend
     │   │                  #   branches on busy (queue POST vs deliver) —
     │   │                  #   deliverQueued is deliver's twin (same
     │   │                  #   vision divert) feeding the server-native
     │   │                  #   queue POST, and the flush effect is now
     │   │                  #   ONLY the "stop and send" re-POST batch
     │   │                  #   (the regular flush is the SERVER's — see
     │   │                  #   opencode/promptQueue.ts); the rows'
     │   │                  #   ExitList sits at the top of
     │   │                  #   the pinned stack above the composer.
    │   ├── transcript.ts  # Pure blockify(): folds runs of activity-only
    │   │                  #   assistant messages into TranscriptBlocks; a persisted
    │   │                  #   model-switched marker becomes its own model-change
    │   │                  #   divider block (first selection / variant-only changes
    │   │                  #   stay silent). node-testable.
    │   ├── TranscriptList.tsx # Renders the mounted slice as MessageItems /
    │   │                  #   cross-message ActivityGroups + model-switch dividers
    │   │                  #   + run footers. Owns
    │   │                  #   entrance gating: only tail-appended content that
    │   │                  #   appeared live (new ids after the last known one,
    │   │                  #   freshly completed footers) animates in — history
    │   │                  #   bulk-mounted on open/scroll-up renders instantly
    │   │                  #   (concurrent-entrance bursts were the frame drops).
    │   ├── ModelChangeDivider.tsx # The model-switched marker: a hairline broken by
    │   │                  #   the `old → new` names (catalog-resolved, raw-id
    │   │                  #   fallback; absent catalog in subagent transcripts).
    │   ├── MessageItem.tsx # One message: user bubble or assistant document
    │   │                  #   (segmented via messageParts.ts); `enter` prop =
    │   │                  #   apply this message's .lum-enter CSS entrance or not.
    │   │                  #   The user bubble STRIPS the vision-divert note
    │   │                  #   (splitAttachmentNote): it's protocol for a
    │   │                  #   text-only model, never shown — the diverted
    │   │                  #   images surface as attachment chips (original
    │   │                  #   name + file-type icon, hover shows the saved
    │   │                  #   path) and copy/edits work on the clean text;
    │   │                  #   an image-only divert renders chips and no
    │   │                  #   bubble at all. The attachment chips are
    │   │                  #   CLICKABLE previews (attachmentPreview.ts +
    │   │                  #   AttachmentPreview.tsx): one chip at a time
    │   │                  #   expands under the row through ExitPresence —
    │   │                  #   images inline, text/code in the workspace
    │   │                  #   display. The user bubble also carries the EDIT-LAST-
    │   │                  #   MESSAGE entry point: a pencil in the quiet
    │   │                  #   actions row (only the row whose id matches
    │   │                  #   the edit bundle's editableMessageId —
    │   │                  #   ChatView derives "last plain prompt"),
    │   │                  #   hover-revealed like copy INCLUDING mid-run
    │   │                  #   (where it renders disabled: dimmer,
    │   │                  #   inert via an onClick guard — a native
    │   │                  #   disabled button would kill the tooltip —
    │   │                  #   and the tooltip says the AI must be
    │   │                  #   stopped first) — it loads the message
    │   │                  #   into the
    │   │                  #   COMPOSER (ChatInput's edit mode); the row
    │   │                  #   being edited wears a focusRing highlight.
    │   │                  #   The bundle rides TranscriptList
    │   │                  #   → MessageItem as ONE stable prop so memoized
    │   │                  #   rows skip re-renders; subagent transcripts
    │   │                  #   pass none of it.
    │   ├── attachmentPreview.ts # Pure planning for the attachment-chip
    │   │                  #   previews: previewKind (mime wins, file-name
    │   │                  #   extension as the fallback — staged files
    │   │                  #   often carry an EMPTY mime), splitFilePath
    │   │                  #   (file:// URI or absolute path → fs/read's
    │   │                  #   flat directory + name), the per-chip source
    │   │                  #   resolution (data-URI/base64 bytes ride the
    │   │                  #   message → ready source; file:// mentions and
    │   │                  #   the vision divert's saved paths → server
    │   │                  #   read), attachmentChips (the ONE chip item
    │   │                  #   list the chip row and the preview resolve
    │   │                  #   against — keys can't drift), and
    │   │                  #   capPreviewLines (2000-line DOM guard).
    │   │                  #   ALSO the PATH → in-app-preview rules the
    │   │                  #   workspace panel and the Markdown renderer
    │   │                  #   share: isMarkdownPath (.md/.markdown),
    │   │                  #   isPreviewableDocument (office ∪ image ∪
    │   │                  #   markdown — the ONE rule behind
    │   │                  #   DocumentsSection's row clicks AND
    │   │                  #   Markdown.tsx's MdLink chips),
    │   │                  #   absoluteWorkspacePath (href/src → absolute
    │   │                  #   path: relative values join the workspace,
    │   │                  #   %-decoded; scheme/`//`/empty → null) and
    │   │                  #   resolveMarkdownImage (a local image →
    │   │                  #   fs/read's flat pair, else render as given
    │   │                  #   — MdImg's planner).
    │   │                  #   node-testable.
    │   ├── AttachmentPreview.tsx # The expanded half of the attachment
    │   │                  #   chips: renders one source. Ready sources
    │   │                  #   paint immediately; `read` sources fetch via
    │   │                  #   fs/read (image Blob → object URL, revoked
    │   │                  #   on unmount/swap; text via readTextFile) with
    │   │                  #   .lum-loading / error states. Text/code
    │   │                  #   borrows the WORKSPACE display: the whole
    │   │                  #   file through fragmentHunks → DiffViewBody —
    │   │                  #   as ADDED rows (git-diff-view DROPS
    │   │                  #   all-context hunks: no add/del ⇒ zero rows,
    │   │                  #   verified vs 0.1.7), with the diff semantics
    │   │                  #   (green wash, "+" signs, marker strips, the
    │   │                  #   synthesized hunk header) neutralized by the
    │   │                  #   .lum-attachment-diff scope in diffView.css —
    │   │                  #   plain numbered, highlighted code; truncated
    │   │                  #   past the line cap with a footnote. Mounted
    │   │                  #   KEYED per chip (MessageItem) so switches
    │   │                  #   remount fresh; entrance/exit animation is
    │   │                  #   the parent's ExitPresence.
    │   ├── messageParts.ts # Pure part segmentation: segmentContent,
    │   │                  #   effectiveTailPart, stable part keys.
    │   ├── userMentions.ts # Pure `@path` segmentation of a SENT user
    │   │                  #   prompt (splitUserMentions): the wire text
    │   │                  #   keeps the "@relative" form the server
    │   │                  #   resolves, but the user bubble renders the
    │   │                  #   mentions like the composer's token —
    │   │                  #   icon + file name, no "@" (UserMentionText
    │   │                  #   in MessageItem, the shared
    │   │                  #   .lum-file-mention chrome). CJK-aware
    │   │                  #   boundary + path-shape rules keep emails and
    │   │                  #   plain @words plain; ASCII/CJK punctuation
    │   │                  #   closes a token. node-testable.
    │   ├── ActivityGroup.tsx # Folded run of tool calls / thoughts
    │   │                  #   (a group whose running parts have no live run
    │   │                  #   around them renders FROZEN — stop glyph, no
    │   │                  #   spinner: a restart orphan, see ToolCard)
    │   ├── ThinkingBlock.tsx # Reasoning disclosure (live while streaming)
    │   ├── ToolCard.tsx   # One tool call as a FoldRow (detail/accent lines;
    │   │                  #   a picture the tool attached (web_screenshot's
    │   │                  #   inline data-URI file part) renders as a
    │   │                  #   bordered thumbnail above the text, straight
    │   │                  #   from the transcript;
    │   │                  #   file-mutating tools expand to a git-diff view;
    │   │                  #   failed calls show ONLY the error reason — no
    │   │                  #   attempted diff, no accent counts — and fold
    │   │                  #   themselves after ERROR_DISCLOSURE_MS;
    │   │                  #   markdown-flagged tools (webfetch/websearch/
    │   │                  #   vision — output markdown BY SPEC, see
    │   │                  #   toolOutputIsMarkdown) render their expanded
    │   │                  #   output through the Markdown component as
    │   │                  #   prose; every other tool stays the plain mono
    │   │                  #   pre-wrap — verbatim output must never be
    │   │                  #   mangled by a renderer; FROZEN rendering — a
    │   │                  #   running part on an idle session (its run died
    │   │                  #   with the app; the server never settles orphan
    │   │                  #   parts) shows the stop glyph + "已中断" detail
    │   │                  #   suffix instead of pulsing forever, display-only
    │   │                  #   — the parents derive it from the message-level
    │   │                  #   streaming flag, which for a part-carrying
    │   │                  #   message equals the session's busy state)
    │   ├── DiffViewBody.tsx # Shared @git-diff-view/react wrapper (Unified
    │   │                  #   mode, built-in lowlight highlighting keyed off
    │   │                  #   the file name, wrap, theme from SurfaceColors)
    │   │                  #   for BOTH diff surfaces: ToolCard's diff body
    │   │                  #   and ChangesSection's FileDiffBody. Hunks are
    │   │                  #   precomputed in toolDiff.ts and memoized by
    │   │                  #   callers (DiffView rebuilds its DiffFile on data
    │   │                  #   identity change). diffView.css scopes the
    │   │                  #   overrides: transparent rows over the recessed
    │   │                  #   glass, soft add/del washes, the settings
    │   │                  #   code size (!important vs the lib's inline px),
    │   │                  #   and a single narrow NEW-number gutter (the
    │   │                  #   lib's dual old|new one collapsed to one
    │   │                  #   column; content lines AND hunk rows must be
    │   │                  #   overridden together or rows misalign).
    │   ├── toolMeta.ts    # Pure tool display table + input-shape helpers
    │   │                  #   (TOOL_META, toolDisplayName, errorText,
    │   │                  #   inputFilePath for the diff's language
    │   │                  #   detection; patch shares edit's entry;
    │   │                  #   web_screenshot — the lumina-tools plugin's
    │   │                  #   Obscura capture — is a Globe-family markdown
    │   │                  #   entry beside webfetch/websearch).
    │   │                  #   node-testable.
    │   ├── toolDiff.ts    # Pure diff model for edit/apply_patch/write inputs
    │   │                  #   (LCS line diff, patchText coloring, changed-line
    │   │                  #   counts) PLUS the hunk sources git-diff-view
    │   │                  #   renders: patchHunks (real patches keep real line
    │   │                  #   numbers), fragmentHunks (fragment-relative
    │   │                  #   synthesis), toolHunksFor (null exactly where
    │   │                  #   toolDiffFor is, so counts and view agree) —
    │   │                  #   the server never stores the pre-edit file, so
    │   │                  #   diffs derive from tool input alone. The PATCH
    │   │                  #   FAMILY (name `patch` on server v2.0.x, renamed
    │   │                  #   `apply_patch` upstream; GPT-family models ONLY —
    │   │                  #   the server deletes edit/write for them, everyone
    │   │                  #   else never sees it) is multi-file: one call mixes
    │   │                  #   Add/Update(+Move)/Delete sections in an
    │   │                  #   apply_patch envelope (*** Begin Patch …, hunks
    │   │                  #   WITHOUT line numbers). toolPatchFiles builds
    │   │                  #   per-file views — preferring the completed part's
    │   │                  #   metadata.files (server-computed unified diffs
    │   │                  #   with real line numbers), falling back to parsing
    │   │                  #   the envelope (running tools); toolDiffFor
    │   │                  #   flattens them for the accent counts and ToolCard
    │   │                  #   stacks one DiffBody per file. node-testable.
    │   ├── SubagentCard.tsx # Subagent tool renderer. A part carrying
    │   │                  #   metadata.sessionID (running via
    │   │                  #   tool.progress, settled afterwards) has its
    │   │                  #   row CLICK drill the workspace panel into
    │   │                  #   the child's live transcript
    │   │                  #   (requestStatsSubagentDrill) instead of
    │   │                  #   toggling the inline report fold — looks
    │   │                  #   unchanged otherwise; the wrapper div's
    │   │                  #   data-lum-stats-drill exempts the click
    │   │                  #   from the panel's outside-click collapse.
    │   │                  #   Parts without a link keep the fold
    │   ├── CopyButton.tsx  # The transcript's ONE copy affordance — Hint-wrapped
    │   │                  #   icon button (copied check swap + i18n hint) shared
    │   │                  #   by RunFooter / UserBubble / Markdown's code blocks;
    │   │                  #   the reveal/wash styling arrives per host via
    │   │                  #   className (always-on vs hover-revealed vs
    │   │                  #   .lum-md-copy), useCopy stays at the call site.
    │   ├── useSubagentRequests.ts # Subagent children's pending asks (permission
    │   │                  #   groups + forms, keyed by child id) derived for the
    │   │                  #   conversation surface — extracted from ChatView's
    │   │                  #   inline memos; same collector + identity discipline
    │   │                  #   as the stats panel. Reads the context's
    │   │                  #   permission list, which already withholds asks
    │   │                  #   the permission judge is evaluating — a child's
    │   │                  #   ask under judgment gets no card here either.
    │   ├── RunFooter.tsx + runFooters.ts # Per-turn summary footer (pure collector in
    │   │                  #   runFooters.ts — node-testable; the footer
    │   │                  #   info carries the run's opening userMessageId).
    │   │                  #   Beyond copy + duration, the TURN TOKEN
    │   │                  #   READOUT (the harness-performance
    │   │                  #   observability seat): ↑ the context
    │   │                  #   footprint (the run's LAST usage step's
    │   │                  #   prompt side — input + cache read/write;
    │   │                  #   prompt tokens are a SNAPSHOT, never summed
    │   │                  #   across steps — each step's input contains
    │   │                  #   the whole prior context, summing would
    │   │                  #   grow quadratically, see usageStats) and ↓
    │   │                  #   the turn's output (output + reasoning +
    │   │                  #   cost, summed — outputs are independent per
    │   │                  #   step); CLICKING the readout opens the
    │   │                  #   details card (UsageRing's MenuRow
    │   │                  #   presentation over a PORTAL PopoverMenu —
    │   │                  #   the footer lives inside the transcript's
    │   │                  #   scroller, where an in-root absolute panel
    │   │                  #   would clip at the edge) decomposing the
    │   │                  #   numbers, and comparing the ↑ readout
    │   │                  #   across agents/modes is how prompt-shrink
    │   │                  #   wins are measured. ALSO a turn that EDITED
    │   │                  #   files gets the turns-edits CARD below the
    │   │                  #   row — a recessed bordered box (useColors)
    │   │                  #   whose header "N files changed +A −D"
    │   │                  #   expands through the .lum-fold pattern into
    │   │                  #   the file rows (type icon + gray directory
    │   │                  #   prefix + name + per-file counts,
    │   │                  #   DIFF_ADD/DIFF_DEL accents) — and each row
    │   │                  #   DRILLS the right-side stats panel into that
    │   │                  #   file's diff via requestStatsFileDrill
    │   │                  #   (useStatsPanelMode.ts's cross-surface
    │   │                  #   request store; the rows carry
    │   │                  #   data-lum-stats-drill so the panel's
    │   │                  #   outside-click collapse spares them). Data
    │   │                  #   from useTurnEdits.
    │   ├── TailWorking.tsx + tailActivity.ts # The transcript tail's "still
    │   │                  #   working" loop: a label followed by three
    │   │                  #   quiet dots (.lum-loading's small .lum-loading-tail
    │   │                  #   variant) hung under the last transcript
    │   │                  #   block while the session is busy but the
    │   │                  #   tail is SILENT — the first-token wait after
    │   │                  #   a prompt, the gap between model steps (a
    │   │                  #   completed tool, the next step's message not
    │   │                  #   open yet), mid-answer stalls, steps opened
    │   │                  #   with no parts. ANTI-FLICKER state machine
    │   │                  #   (TailWorking's hook): the dots appear only
    │   │                  #   after the tail stays quiet TAIL_QUIET_MS
    │   │                  #   (progress resets via tailProgressSignature,
    │   │                  #   a VALUE signature — array identity is
    │   │                  #   useless under ChatView's per-render
    │   │                  #   filter), ride out the rest of the run once
    │   │                  #   shown, and stand down no sooner than
    │   │                  #   TAIL_MIN_SHOW_MS (the min-dwell idea from
    │   │                  #   useExpansion). Suppressed while the tail
    │   │                  #   self-animates (pending/running tool's
    │   │                  #   pulsing icon — tailSelfAnimating) or the
    │   │                  #   session waits on the USER (ChatView's
    │   │                  #   waitingForUser: permission/question/plan
    │   │                  #   approval cards — a decision, not work); a
    │   │                  #   stalled reasoning stream deliberately still
    │   │                  #   shows it. Label via tailWorkLabel
    │   │                  #   ("Thinking" fresh turn → "Working" once
    │   │                  #   the run has output — no ellipsis; the
    │   │                  #   pulsing dots are the ongoing signal, and
    │   │                  #   the "..." variants belong to ThinkingBlock
    │   │                  #   / ActivityGroup, which have no dots). A
    │   │                  #   PENDING STOP overrides everything: while the
    │   │                  #   sessionStopping marker is up (busy &&
    │   │                  #   stopping), the row force-shows IMMEDIATELY —
    │   │                  #   skipping TAIL_QUIET_MS and the
    │   │                  #   self-animation/waiting suppressions (a running
    │   │                  #   tool is exactly when users press stop) — as
    │   │                  #   "Stopping" instead of the derived label.
    │   │                  #   Subagent transcripts pass busy and
    │   │                  #   get the dots too (SubagentsSection); they
    │   │                  #   never pass stopping.
    │   │                  #   tailActivity.ts is pure + node-testable.
    │   ├── UsageRing.tsx + usageStats.ts # Context/cost ring (pure math in usageStats.ts)
    │   ├── Markdown.tsx   # Shared react-markdown + remark-gfm; links via plugin-opener.
    │   │                  #   MATH (2026-10): remark-math + rehype-katex
    │   │                  #   render `$…$` / `$$…$$` through KaTeX
    │   │                  #   (colors inherit currentColor; both themes
    │   │                  #   work untouched). LaTeX's own `\(…\)` /
    │   │                  #   `\[…\]` delimiters fold into dollar form
    │   │                  #   FIRST by markdownMath.ts (pure,
    │   │                  #   node-tested) — CommonMark escapes would
    │   │                  #   otherwise eat the backslashes; block `$$`
    │   │                  #   follows FENCE syntax (delimiter alone on its
    │   │                  #   line — a carrying delimiter drops its text),
    │   │                  #   which the normalizer splits out, and
    │   │                  #   markdownBlocks.ts tracks open `$$` blocks so
    │   │                  #   blank lines inside a formula never cut a
    │   │                  #   chunk. THREE interlocking gotchas
    │   │                  #   (live-observed 2026-11, each one broke math
    │   │                  #   in a different way): (1) VERSION LOCK —
    │   │                  #   katex must stay 0.16.x, the SAME line
    │   │                  #   rehype-katex@7 resolves (^0.16): a 0.19
    │   │                  #   stylesheet beside 0.16 DOM silently breaks
    │   │                  #   script sizing (0.16 emits class "sizing",
    │   │                  #   0.19's rules select ".katex-sizing"); (2)
    │   │                  #   rehypeStyles.ts — react-markdown's
    │   │                  #   hast→JSX layer DROPS every inline style:
    │   │                  #   style-to-js (its parser dep) is a
    │   │                  #   pre-exports CJS build whose default export
    │   │                  #   interop fails ("styleToJs is not a
    │   │                  #   function", silently caught) — the plugin
    │   │                  #   after rehype-katex objectifies style
    │   │                  #   strings (the converter's object path never
    │   │                  #   calls the broken parser), restoring
    │   │                  #   KaTeX's vlist positioning; (3) the
    │   │                  #   stylesheet import lives in MAIN.TSX (the
    │   │                  #   entry js) — a component-level css import can
    │   │                  #   miss a long-lived dev webview's HMR, and a
    │   │                  #   main.css bare-specifier @import gets inlined
    │   │                  #   through the Tailwind v4 plugin's stale-able
    │   │                  #   expansion cache; the entry import rides
    │   │                  #   vite's standard css-module pipeline.
    │   │                  #   Font prewarm in main.tsx closes the lazy-
    │   │                  #   load race (WebKitGTK reflows late-arriving
    │   │                  #   fonts unreliably — a formula laid out with
    │   │                  #   fallback metrics keeps the wrong layout).
    │   │                  #   Truncated formulas mid-stream show KaTeX's
    │   │                  #   red error text and settle when the closer
    │   │                  #   arrives; `$5 and $6` currency CAN
    │   │                  #   false-positive into math (accepted
    │   │                  #   trade-off, same as every mainstream client).
    │   │                  #   Splits text into memoized block chunks (only the
    │   │                  #   tail chunk re-parses per streamed delta) and gates
    │   │                  #   the CSS entrance fade to `live` (streaming)
    │   │                  #   messages — see markdownBlocks.ts + main.css.
    │   │                  #   Fenced blocks dispatch from MdPre via
    │   │                  #   mdCodeText.ts (pure, node-testable: raw text +
    │   │                  #   `mdCodeLanguage`): ```mermaid renders through
    │   │                  #   MermaidBlock and every other fence renders
    │   │                  #   through CodeBlock, both sharing CodeBlockCard's
    │   │                  #   Recessed card chrome + header bar (hooks stay
    │   │                  #   isolated; MarkdownLiveContext passes the
    │   │                  #   streaming flag without breaking chunk
    │   │                  #   memoization).
    │   │                  #   WORKSPACE PATHS: MdLink (the `a` override)
    │   │                  #   and MdImg (the `img` override) — both
    │   │                  #   module-scoped for identity stability — read
    │   │                  #   MarkdownWorkspaceContext, provided by
    │   │                  #   AssistantBlock with the session directory
    │   │                  #   and by the workspace panel's MARKDOWN
    │   │                  #   preview (DocumentPreviewBody) with the
    │   │                  #   previewed file's own directory (a context
    │   │                  #   so the memoized blocks keep stable
    │   │                  #   identities; every other Markdown consumer —
    │   │                  #   gate cards, tool outputs, todos, subagent
    │   │                  #   reports — stays un-provided: plain links,
    │   │                  #   images as given). (1) DOCUMENT LINKS: an
    │   │                  #   href resolving to a PREVIEWABLE document —
    │   │                  #   .docx/.pptx, an image or a .md/.markdown
    │   │                  #   (attachmentPreview.ts's
    │   │                  #   isPreviewableDocument, the workspace
    │   │                  #   panel's own row rule; absolute, or relative
    │   │                  #   to the context directory via
    │   │                  #   absoluteWorkspacePath — %-decoding
    │   │                  #   tolerated, scheme URLs excluded) — renders
    │   │                  #   as the @-file chip look (.lum-file-mention +
    │   │                  #   button.lum-md-doc in main.css) whose click
    │   │                  #   drills the workspace panel into the
    │   │                  #   document's preview
    │   │                  #   (requestStatsDocumentDrill with size 0 =
    │   │                  #   unknown-fresh; the panel's refresh swaps in
    │   │                  #   the scanned row). The write_document tool
    │   │                  #   RESULT instructs the model to emit these
    │   │                  #   [名.docx](./名.docx) links; a local .md
    │   │                  #   link drills the same way (a daily reader
    │   │                  #   has no editor for the file). (2) LOCAL
    │   │                  #   IMAGES: a src resolving (via
    │   │                  #   resolveMarkdownImage) to an image file —
    │   │                  #   absolute, or relative to the context
    │   │                  #   directory — loads its own bytes through
    │   │                  #   api.readFileBlob into a blob URL (revoked
    │   │                  #   on swap/unmount, the AttachmentPreview
    │   │                  #   lifecycle); http(s) URLs and non-image
    │   │                  #   paths render as given; a failed read shows
    │   │                  #   a quiet alt-text placeholder instead of the
    │   │                  #   browser's broken-image glyph. KNOWN BOUNDARY:
    │   │                  #   react-markdown's defaultUrlTransform empties
    │   │                  #   `file:`/`data:` srcs (and Windows drive
    │   │                  #   letters) before the component sees them —
    │   │                  #   those stay out of reach.
    │   ├── markdownBlocks.ts # Pure markdown chunker: cuts at blank-line
    │   │                  #   boundaries outside fenced code, conservatively
    │   │                  #   (loose lists / indented continuations / ref-defs
    │   │                  #   / html blocks never cut — refs & html fall back
    │   │                  #   to a single chunk). Chunks freeze once a later
    │   │                  #   chunk exists, which is what per-chunk memoization
    │   │                  #   relies on. Also exports the FENCE_OPEN /
    │   │                  #   FENCE_CLOSE line matchers for renderWeight.ts.
    │   │                  #   node-testable.
    │   ├── renderWeight.ts # THE TRANSCRIPT RENDER-WINDOW BUDGET (pure,
    │   │                  #   node-testable) — the sizing rule behind
    │   │                  #   ChatView's render window. The window used to be
    │   │                  #   a fixed entry count (60), which says nothing
    │   │                  #   about what an entry costs to mount; it is sized
    │   │                  #   by WEIGHT now. messageRenderWeight prices one
    │   │                  #   entry from its content — text volume, inline +
    │   │                  #   display formulas (either delimiter syntax, via
    │   │                  #   markdownMath's normalization), Mermaid diagrams
    │   │                  #   and fenced-code lines (code is never mistaken
    │   │                  #   for math), one unit per folded activity part;
    │   │                  #   windowStartByWeight walks back from the tail
    │   │                  #   and admits entries while the accumulated weight
    │   │                  #   stays within a budget (a min guarantee, a max
    │   │                  #   cap, lazily priced — only the entries the walk
    │   │                  #   looks at). transcriptEntryKey is the window's
    │   │                  #   anchor key, shared with TranscriptList's row
    │   │                  #   key. The constants are an INITIAL CALIBRATION —
    │   │                  #   order-of-magnitude estimates, not measurements:
    │   │                  #   budget 120 ≈ the old 60 entries for typical
    │   │                  #   chat, ~5 entries when every reply carries a
    │   │                  #   dozen formulas, the 2-entry guarantee for
    │   │                  #   five-diagram replies. KNOWN BOUNDARY: a single
    │   │                  #   heavy entry still mounts whole — the window
    │   │                  #   decides how many entries mount, it never splits
    │   │                  #   one (chunk-level deferral inside Markdown.tsx
    │   │                  #   is the same estimate-vs-real-height risk as the
    │   │                  #   reverted virtualizations); such an entry
    │   │                  #   exceeds a step alone, so an expansion admits it
    │   │                  #   by itself. Weights are priced only while the
    │   │                  #   window is (re)sized, never per streaming frame.
    │   ├── CodeBlockCard.tsx # Shared Recessed card shell + 32px header bar +
    │   │                  #   CODE_BLOCK_ACTION_BTN_CLASS used by both
    │   │                  #   CodeBlock and MermaidBlock (one single source
    │   │                  #   for fenced-block border, radius, wash and button
    │   │                  #   chrome).
    │   ├── CodeBlock.tsx + codeHighlightSupport.ts # Syntax-highlighted fenced
    │   │                  #   code blocks (all non-Mermaid fences). Renders
    │   │                  #   inside CodeBlockCard with the formatted language
    │   │                  #   label (or localized "Plain text") on the left,
    │   │                  #   CopyButton on the right, and a non-selectable
    │   │                  #   line-number gutter beside an independently
    │   │                  #   horizontally scrolling code pane. Blocks
    │   │                  #   exceeding CODE_BLOCK_MAX_LINES (20) clamp inline
    │   │                  #   height (vertical scroll with conditional edge
    │   │                  #   fades) and add a Mermaid-style expand button
    │   │                  #   opening a full-code Modal viewer. Reuses
    │   │                  #   @git-diff-view/react's bundled lowlight engine
    │   │                  #   (zero new deps) converting HAST to React spans
    │   │                  #   with GitHub Light/Dark `.hljs-*` tokens in
    │   │                  #   main.css (matching DiffViewBody). codeHighlight-
    │   │                  #   Support.ts is pure + node-tested (display names,
    │   │                  #   alias fallbacks, line counting/formatting,
    │   │                  #   size/line bounds, safe fallback).
    │   ├── MermaidBlock.tsx + mermaidRenderer.ts + mermaidSupport.ts # Lazy
    │   │                  #   Mermaid v11 renderer for ```mermaid fenced
    │   │                  #   blocks. mermaidSupport.ts is pure + node-tested
    │   │                  #   (language check, bounded LRU SVG cache, SVG
    │   │                  #   dimension parser, concise error normalizer,
    │   │                  #   zoom clamp). mermaidRenderer.ts dynamically
    │   │                  #   imports `mermaid` on first diagram, serializes
    │   │                  #   initialize+render calls through one queue
    │   │                  #   (securityLevel:"strict",
    │   │                  #   suppressErrorRendering:true, light/dark theme,
    │   │                  #   bundled Noto Sans font stack), and serves
    │   │                  #   synchronous cache hits on remount. MermaidBlock
    │   │                  #   rides CodeBlockCard with source/diagram
    │   │                  #   toggle, CopyButton, zoomable Modal viewer
    │   │                  #   (holding the inline SVG unmounted while open +
    │   │                  #   through Modal's exit to prevent `<marker id>`
    │   │                  #   collisions), debounced quiet streaming, and
    │   │                  #   `.lum-md-mermaid-svg` prose-margin isolation
    │   │                  #   for `<foreignObject>` labels in main.css.
    │   ├── FoldRow.tsx + useExpansion.ts # Disclosure rows with anti-flash minimum open
    │   │                  #   plus a timed self-collapse for terminal error
    │   │                  #   disclosures (the failed-call reason shows itself,
    │   │                  #   then folds like any successful row)
    │   ├── PermissionCard.tsx / QuestionCard.tsx # RequestCards — the ONLY way a blocked
    │   │                  #   session moves forward (answers go to the reply endpoints).
    │   │                  #   All request cards FLOAT ABOVE the composer (the composer is
    │   │                  #   never hidden — a prompt typed while an ask waits queues behind
    │   │                  #   the blocked run). IDENTICAL permission asks (same action +
    │   │                  #   resources — the server fires one assert per tool invocation
    │   │                  #   with no dedup, so parallel external reads stack duplicates)
    │   │                  #   merge into ONE card via permissionGroups.ts (pure,
    │   │                  #   node-testable): one decision replies to the whole group,
    │   │                  #   "always" only to the first (the rule saves once) + "once" to
    │   │                  #   the rest. Shared chrome in RequestCardChrome.tsx; answer
    │   │                  #   rules in formLogic.ts (pure, node-testable).
    │   ├── GateCard.tsx       # The plan workflow's shared GATE chrome — title
    │   │                      #   + icon, restart-orphan warning line, markdown
    │   │                      #   reading area (conditional fades) and the
    │   │                      #   reject/approve pair; PlanApprovalCard and
    │   │                      #   WorkReviewCard are thin wrappers (they were
    │   │                      #   95% identical before this extraction).
    │   ├── QueuedPromptList.tsx # The queued rows above the composer AND their
    │   │                      #   pointer-drag reorder (window listeners +
    │   │                      #   elementFromPoint + the portaled fixed ghost,
    │   │                      #   extracted from ChatView — HTML5 DnD proved
    │   │                      #   unreliable on WebKitGTK). Entrance/exit is
    │   │                      #   the .lum-queue-enter/-exit synced pair.
    │   ├── useGateCards.ts    # The gate cards' DERIVATION + DECISION hook (see
    │   │                      #   ChatView's old inline block): pendingPlan/
    │   │                      #   pendingWork over the transcript with the
    │   │                      #   restart-recovery GateContext, the plan/work
    │   │                      #   decision handlers (switchAgent / the
    │   │                      #   .lumina/review marker file / interrupt),
    │   │                      #   the wake-prompt recovery for restart
    │   │                      #   orphans and the zombie marker probe.
    │   ├── useEditLastMessage.ts # Edit-last-message wiring (ChatView's old
    │   │                      #   inline block): which message qualifies,
    │   │                      #   editing state, the edit bundle threaded to
    │   │                      #   memoized rows, submit = editResend +
    │   │                      #   snapToBottom on success.
    │   ├── UserBubble.tsx     # The USER half of a transcript entry (split from
    │   │                      #   MessageItem.tsx): the accent bubble,
    │   │                      #   attachment chips + previews, the send-failed
    │   │                      #   retry row, the edit pencil — plus
    │   │                      #   TranscriptEditProps (MessageItem re-exports).
    │   ├── AssistantBlock.tsx # The ASSISTANT half of a transcript entry (split
    │   │                      #   from MessageItem.tsx): reasoning disclosure,
    │   │                      #   markdown text, tool cards — folded into
    │   │                      #   activity groups by messageParts.
    │   ├── PlanApprovalCard.tsx # The plan workflow's approval card
    │   │                  #   (Route A): the plan_submit executor
    │   │                  #   BLOCKS inside its tool call, so ChatView
    │   │                  #   derives the pending state from the
    │   │                  #   transcript (sessionActivity.
    │   │                  #   planApprovalPending — a still-running
    │   │                  #   part IS a pending decision) and pins this
    │   │                  #   card above the composer via ExitPresence.
    │   │                  #   批准 = switchAgent("build") (the plugin
    │   │                  #   itself persists the plan documents);
    │   │                  #   驳回 = interrupt (aborts the executor →
    │   │                  #   revision prompt). A malformed payload
    │   │                  #   offers rejection only.
    │   ├── WorkReviewCard.tsx # The plan workflow's ACCEPTANCE card (the
    │   │                  #   second gate): the work_submit executor
    │   │                  #   BLOCKS until the user has TESTED the
    │   │                  #   delivered work — archival certifies
    │   │                  #   "tested and working", never the AI's own
    │   │                  #   claim (workApprovalPending derives the
    │   │                  #   pending report from the transcript).
    │   │                  #   Renders the report markdown + 批准并归档 /
    │   │                  #   驳回; approval = the marker file the
    │   │                  #   executor polls (ChatView writes
    │   │                  #   .lumina/review/<sessionID>.json — the
    │   │                  #   executor then archives to .lumina/archived/
    │   │                  #   and the card collapses as the part
    │   │                  #   settles); rejection = interrupt → fix and
    │   │                  #   resubmit.
    │   ├── QueuedPromptRow.tsx # One queued-prompt row (opencode/
    │   │                  #   promptQueue.ts): recessed row with a drag-
    │   │                  #   grip REORDER — POINTER-EVENT drag
    │   │                  #   coordinated by ChatView (HTML5 DnD proved
    │   │                  #   unreliable in the WebKitGTK webview: the
    │   │                  #   grip's pointerdown opens the session,
    │   │                  #   window listeners resolve the row under
    │   │                  #   the pointer via elementFromPoint — the row
    │   │                  #   root carries data-queued-id — and pointerup
     │   │                  #   root carries data-queued-id — and pointerup
     │   │                  #   commits the rewrite (rewriteQueuedOrder —
     │   │                  #   cancel + re-POST, no server reorder API);
     │   │                  #   Esc/release
     │   │                  #   outside cancels, source dims, target
     │   │                  #   outlines, and a FIXED ghost copy of the
     │   │                  #   row follows the pointer — portaled to
     │   │                  #   document.body (a fixed element inside the
     │   │                  #   tree gets caught by .lum-row's
     │   │                  #   container-type containment and offsets
     │   │                  #   from the cursor), imperative
     │   │                  #   transform writes, pointer-events:none so
     │   │                  #   elementFromPoint still resolves the row
     │   │                  #   beneath it),
     │   │                  #   the text preview (a slash-command entry shows
     │   │                  #   its compact /name args form, not the expanded
     │   │                  #   template; a diverted send strips its
     │   │                  #   protocol note), and stop-and-send (snapshot +
     │   │                  #   interrupt, NEVER a mid-run steer — see
     │   │                  #   promptQueue.ts) / edit / remove. A row whose
     │   │                  #   queue POST DIED renders failed (danger-text
     │   │                  #   label + retry button; a `sending` row dims
     │   │                  #   with its actions disabled).
    │   │                  #   The edit pencil locks while edit-last-message
    │   │                  #   owns the composer (the two buffers must not
    │   │                  #   clobber each other). ENTRANCE is SYNCED
    │   │                  #   two-layer: the ExitList wrapper wears
    │   │                  #   .lum-queue-enter (grid track 0fr→1fr — the
    │   │                  #   content above is pushed up smoothly, in
    │   │                  #   lockstep) while `entering` puts
    │   │                  #   .lum-queue-rise on the row (translate+fade,
    │   │                  #   SAME easing — floats up out of the
    │   │                  #   composer); EXIT fades AND collapses the
    │   │                  #   wrapper's track (1fr→0fr — the remaining
    │   │                  #   rows glide up into the vacated space;
    │   │                  #   ExitList's exitClassName override).
    │   ├── RequestCardChrome.tsx # Card + CardButton + MONO_STYLE (mono
    │   │                  #   family + settings-driven --lum-code-size)
    │   │                  #   shared by the request kinds and tool cards;
    │   │                  #   MONO_ROW_STYLE adds the 1px baseline
    │   │                  #   correction for mono detail text inline in
    │   │                  #   a sans FoldRow row (items-center centers
    │   │                  #   line boxes, not baselines).
    │   └── formLogic.ts   # Pure form-answer rules: fieldVisible (`when`
    │                      #   conditions), normalize (per-type values).
    │
    ├── stats/            # The workspace stats panel — a FLEX SIBLING of
    │                      #   the conversation in App's row, OUTSIDE the
    │                      #   session swap: App mounts the
    │                      #   WorkspaceStatsCard wrapper beside ChatView,
    │                      #   KEYED BY DIRECTORY — same-directory session
    │                      #   switches keep the card mounted (content
    │                      #   swaps in place), cross-directory switches
    │                      #   remount it (the surface swap covers the
    │                      #   transition), and the welcome screen never
    │                      #   shows it. Data:
    │                      #   the directory's working-copy diff
    │                      #   (opencode/useWorkspaceDiff) + the ACTIVE
    │                      #   session's terminals/subagents
    │                      #   (opencode/useSessionActivity over the
    │                      #   message-store snapshot); the panel's
    │                      #   expansion state is useStatsExpanded
    │                      #   (survives the directory-keyed remounts);
    │                      #   expansion is
    │                      #   content-height (detail views cap at the
    │                      #   container's full height, the overview at
    │                      #   75vh); outside-click/Escape collapse is the
    │                      #   useStatsPanelMode "auto" mode)
    │   ├── WorkspaceStatsCard.tsx # The card's data owner: consumes the
    │                      #   context scope hooks (workspace diff by
    │                      #   directory, session terminals/subagents)
    │                      #   PLUS the worktree write-back scope
    │                      #   (useWorktreeSyncOf + the directory's
    │                      #   binding — null for non-managed
    │                      #   directories, hiding pill + section; the
    │                      #   active session's busy→idle flip is one of
    │                      #   the drift probe's refresh triggers),
    │                      #   then renders SessionStatsCard (colors via
    │                      #   context).
    │   ├── SessionStatsCard.tsx # The card (presentation + local
    │                      #   navigation only): collapsed summary rows
    │                      #   (branch-sync drift, plan progress ✓n/N,
    │                      #   +N −N lines, terminal/subagent counts)
    │                      #   expanding into
    │                      #   the detail panel (TodoSection rides ABOVE
    │                      #   BranchSyncSection ABOVE
    │                      #   ChangesSection — see stats/TodoSection;
    │                      #   the write-back's section/pill exist only
    │                      #   for managed-worktree directories with
    │                      #   drift or a last outcome).
    │                      #   ALL motion
    │                      #   is CSS (§3.7): the root wears .lum-enter /
    │                      #   .lum-fade-exit (the exit engine holds the
    │                      #   unmount), the WIDTH transitions between the
    │                      #   fixed overview/detail values while flex
    │                      #   reflows the conversation beside it frame by
    │                      #   frame, height is content-driven (capped by
    │                      #   max-height) and content swaps fade via
    │                      #   .lum-enter — no measuring, no pinning, no
    │                      #   shared-element flights, no settle/arming
    │                      #   protocol (the whole JS box machinery was
    │                      #   deleted). Position comes from the .lum-stats
    │                      #   container-query rule in main.css: collapsed
    │                      #   pill floats; an expanded panel becomes a
    │                      #   real flex sibling once the row fits the
    │                      #   widest panel beside the column's floor.
    │                      #   Kept: the useStatsExpanded module store,
    │                      #   outside-click/Escape collapse, "always" mode,
    │                      #   live drill-entry resolution, and the
    │                      #   same-directory session-switch view reset.
    │                      #   THE UNFURL CHOREOGRAPHY: every collapsible
    │                      #   slot is a Reveal — the four pill rows
    │                      #   (as="span", legal button innards) and the
    │                      #   four overview section slots stay MOUNTED
    │                      #   with their condition as `present`, so a
    │                      #   row/section APPEARING while the card is on
    │                      #   stage unfurls from zero height
    │                      #   (.lum-row-enter) — old content untouched,
    │                      #   the card's border growing along frame by
    │                      #   frame (content drives the outer size; the
    │                      #   section dividers' CSS keys on Reveal
    │                      #   wrappers containing a section via :has).
    │   ├── statsChrome.tsx # Shared stats-panel chrome: StatsSection
    │                      #   header, DrillChevron, StateChip, RollingValue /
    │                      #   FinishedTotal counters (RollingTitle drums),
    │                      #   BodyBox (the drill-body surface), statsRowClass
    │                      #   (the .lum-wash hover row).
    │   ├── ChangesSection.tsx # Whole-session git diff: file rows (icon +
    │   │                  #   status chip + net counts) → FileDiffBody (server
    │   │                  #   patch through chat/DiffViewBody + toolDiff.ts's
    │   │                  #   patchHunks — real line numbers). FileTitle /
    │   │                  #   file row & header layoutIds live here. The
    │   │                  #   file rows live in an ExitList with `enter`:
    │   │                  #   a file the AI newly touches unfurls in, a
    │   │                  #   reverted/checked-out file collapses away;
    │   │                  #   mere re-counts/re-orders render instantly.
    │   ├── DocumentsSection.tsx # THE DAILY workspace section (opencode/
    │   │                  #   workspaceDocuments.ts's data): the folder's
    │   │                  #   document inventory — icon + relative path +
    │   │                  #   新增/变更 chip + humanSize per row. A row
    │   │                  #   CLICK on a PREVIEWABLE file — office,
    │   │                  #   image or markdown (isPreviewableDocument,
    │   │                  #   attachmentPreview.ts's shared rule — the
    │   │                  #   same one Markdown's document links click
    │   │                  #   through) — DRILLS the
    │   │                  #   panel into its preview (DocumentPreviewBody
    │   │                  #   — setView {kind:"document"}, the same
    │   │                  #   overview→detail model as the file/terminal/
    │   │                  #   subagent rows; requestStatsDocumentDrill is
    │   │                  #   the transcript-side twin);
    │   │                  #   every other file
    │   │                  #   opens in the system's default application
    │   │                  #   (openPath — needs opener:allow-open-path,
    │   │                  #   in all three shells' capabilities). The
    │   │                  #   row-end button reveals it in the file
    │   │                  #   manager (revealItemInDir, opener:default).
    │   │                  #   Rows are DIVS (the nested reveal button
    │   │                  #   would be illegal inside a button) wearing
    │   │                  #   statsRowClass; same ExitList `enter`
    │   │                  #   choreography as the changes rows.
    │   │                  #   SessionStatsCard renders this INSTEAD of
    │   │                  #   ChangesSection for daily sessions
    │   │                  #   (activity.mode / documents —
    │   │                  #   WorkspaceStatsCard picks the scope).
    │   ├── DocumentPreviewBody.tsx # The DAILY side's document-preview
    │   │                  #   DRILL BODY: the office-tools plugin's
    │   │                  #   structure sidecar rendered back —
    │   │                  #   opencode/docstruct.ts's contract — for
    │   │                  #   office rows; a PIXEL preview for image
    │   │                  #   rows (isImagePath — the file's own bytes
    │   │                  #   via readFileBlob → blob URL, no sidecar;
    │   │                  #   subfolder-safe read target via
    │   │                  #   splitFilePath, size-keyed reload when the
    │   │                  #   AI rewrites the image); and a RENDERED
    │   │                  #   preview for markdown rows (isMarkdownPath —
    │   │                  #   the file's own text via readTextFile, no
    │   │                  #   sidecar, drawn by the shared Markdown
    │   │                  #   component with the FILE's own directory as
    │   │                  #   MarkdownWorkspaceContext so relative
    │   │                  #   links/images inside it resolve; capped at
    │   │                  #   512 KiB — checked on the row's bytes
    │   │                  #   before the read and on the text's length
    │   │                  #   after it, a link drill's size-0 row —
    │   │                  #   past it a notice + the system-app button;
    │   │                  #   select-text on the reader — the panel root
    │   │                  #   is select-none). Office detail: a docx
    │   │                  #   renders as a THEME-COLORED document flow
    │   │                  #   (headings/paragraphs/lists/tables/embedded
    │   │                  #   images — a CONTENT preview: docx pagination
    │   │                  #   is computed by Word's layout engine at
    │   │                  #   render time, so no pages, paper chrome or
    │   │                  #   fixed page width are simulated), a pptx as
    │   │                  #   one 16:9 card
    │   │                  #   per slide (title/bullets/image/notes footer
    │   │                  #   + page chip). Fidelity is "what the
    │   │                  #   document says", not how Word paginates —
    │   │                  #   the action row's system-app buttons cover
    │   │                  #   the real look. No sidecar (user's own/
    │   │                  #   foreign documents) → a notice + the
    │   │                  #   system-app button; a size mismatch (edited
    │   │                  #   in Word since generation) → the staleness
    │   │                  #   banner, still rendered. Images load as
    │   │                  #   blob URLs through readFileBlob (the
    │   │                  #   AttachmentPreview lifecycle — revoked on
    │   │                  #   swap/unmount); unknown block types render
    │   │                  #   as nothing (forward-compatible with a
    │   │                  #   newer plugin). The row resolves LIVE at
    │   │                  #   the card (a re-scan's byte count flows
    │   │                  #   into the staleness check).
    │   ├── TerminalsSection.tsx # Background-shell rows (ExitList with
    │   │                  #   `enter`: a shell moved off the foreground
    │   │                  #   unfurls in at the bottom of the list —
    │   │                  #   bulk mounts, including a same-directory
    │   │                  #   session switch's wholesale swap, keep the
    │   │                  #   plain crossfade; running pulse / exit chip;
    │   │                  #   a running row cross-fades its drill
    │   │                  #   chevron into a hover STOP button — manual kill
    │   │                  #   via DELETE /api/shell/{id}, optimistic in
    │   │                  #   useSessionActivity.stopShell) → TerminalBody:
    │   │                  #   cursor-paginated output polled
    │   │                  #   every 2s while running, follow-bottom, 200k-char tail
    │   │                  #   cap, falls back to the notification's embedded output
    │   │                  #   once the process-local shell registry 404s (a manual
    │   │                  #   stop removes the retained output too, so the
    │   │                  #   fallback is the normal path after one). The api
    │   │                  #   handle comes from useConnection().
    │   ├── SubagentsSection.tsx # Subagent rows (ExitList with `enter`,
    │   │                  #   like TerminalsSection; agent + task
    │   │                  #   label + running
    │                      #   state) → SubagentBody: read-only transcript
    │                      #   through useSessionTranscript (the shared
    │                      #   module-level message store + TranscriptList, so
    │                      #   background children stream in live; mounting the
    │                      #   body seeds the child session's store).
    │   └── TodoSection.tsx # The plan workflow's section — the approved
    │                      #   plan's task list with live statuses (○ pending,
    │                      #   ◐ in-progress = first pending task while the
    │                      #   session is busy — DERIVED, no task_begin tool;
    │                      #   ✓ completed struck through, ⏸ blocked with its
    │                      #   reason). Sits ABOVE ChangesSection by design:
    │                      #   the plan frames the work, the diff is residue.
    │                      #   Statuses swap in place; plan_amend's
    │                      #   structural edits animate — appended tasks
    │                      #   unfurl in, dropped tasks collapse away
    │                      #   (ExitList `enter`, keyed by TITLE — never
    │                      #   the index, so mid-list insertions don't
    │                      #   churn shifted rows into fake exits).
    │                      #   The header count swaps for state chips:
    │                      #   pendingApproval → "waiting for approval",
    │                      #   ALL tasks settled without acceptance →
    │                      #   "awaiting review" (the standing invitation
    │                      #   to test — archival is the user's call),
    │                      #   a completed work_submit → "archived"
    │                      #   (terminal; the record lives in
    │                      #   .lumina/archived/).
    │   └── BranchSyncSection.tsx # The worktree write-back's expanded
    │                      #   section (opencode/worktreeSync.ts runs
    │                      #   the git, useWorktreeSync.ts holds the
    │                      #   state): the binding line (branch → main
    │                      #   repo, full path on hover), the drift
    │                      #   counts (commits ahead / dirty files), the
    │                      #   同步到本地分支 button (disabled while the
    │                      #   session runs — hint explains why) and the
    │                      #   last outcome line (synced summary /
    │                      #   diverged + the exact `git -C <main> merge
    │                      #   <sha>` to run / error + git's own text).
    │                      #   The collapsed pill lives in
    │                      #   SessionStatsCard (attention signal:
    │                      #   drift or an in-flight sync).
    ├── composer/          # The prompt composer
        ├── ChatInput.tsx  # Composer shell: staged attachments (chips),
        │                  #   slash-command fetch (per-directory, retried),
        │                  #   LexicalComposer wiring, toolbar. ALSO THE
        │                  #   EDIT-LAST-MESSAGE surface: editMessage prop
        │                  #   (from ChatView) enters edit mode — the
        │                  #   message's text loads via the editor handle,
        │                  #   its attachments become removable chips, an
        │                  #   "Editing message" banner offers cancel, and
        │                  #   the in-progress draft is STASHED and
        │                  #   restored when the edit ends without a
        │                  #   submit (written back into the draft store
        │                  #   on mid-edit unmount); submit routes to
        │                  #   onSubmitEdit, whose false (revert failed)
        │                  #   keeps the whole buffer. ALSO THE QUEUED
        │                  #   EDIT surface: draftLoad {token, text,
        │                  #   files} (ChatView, from a QueuedPromptRow's
        │                  #   pencil) loads a queued prompt back into the
        │                  #   composer — normal mode only (the pencil
        │                  #   locks while an edit-last-message session is
        │                  #   active) — then fires onDraftLoaded. While
        │                  #   busy the placeholder switches to the
        │                  #   queue hint ("继续输入以排队发送").
        │                  #   toolbarMinimal (MOBILE welcome only)
        │                  #   reduces the toolbar to attach + send —
        │                  #   the below-composer cluster hosts the
        │                  #   settings controls + selectors.
        ├── ComposerCore.tsx # Editor internals: trigger-driven suggestions,
        │                  #   keyboard routing (Enter/arrows/Tab/Esc, IME-safe),
        │                  #   submit serialization, paste-to-attach.
        │                  #   Exposes the imperative handle (submit,
        │                  #   setText/setState — edit-mode entry and
        │                  #   full-fidelity draft restore); onSubmit may
        │                  #   resolve false to KEEP the buffer (edit's
        │                  #   revert failed); Esc with no popup open
        │                  #   cancels an active edit.
        ├── selectionContext.tsx # The composer's SELECTION channel —
        │                  #   ComposerSelectionProvider + useComposerSelection
        │                  #   carrying the 10 values (agent/model/directory/
        │                  #   stagedBranch + callbacks + usage) that used to
        │                  #   thread App → ChatView → ChatInput →
        │                  #   ComposerToolbar as pure pass-through props
        │                  #   (14→24→19). App provides ONCE (the value
        │                  #   useMemo'd via useComposerSelectionValue —
        │                  #   ChatInput's memo depends on the reference
        │                  #   stability); directory/usage switch source with
        │                  #   the surface (session-bound vs the welcome
        │                  #   screen's staged picks) exactly as the two former
        │                  #   prop call sites passed them. The branch-stage
        │                  #   wrapper (a pick on an EXISTING empty session
        │                  #   drops it and returns to the welcome screen)
        │                  #   lives at the App provider site.
        ├── ComposerToolbar.tsx # Bottom toolbar SHELL: attach + the send/stop
        │                  #   slot + the two composed clusters — slimmed to
        │                  #   ~130 lines when ComposerSettingsControls and
        │                  #   ComposerSelectors moved to their own files
        │                  #   (both are hosted directly by MOBILE's welcome
        │                  #   cluster too, below-composer; the model/agent/
        │                  #   branch/usage props they used to receive now
        │                  #   arrive through selectionContext).
        │                  #   left; usage ring, the merged model picker
        │                  #   (model list + the current model's thinking
        │                  #   depth) and send/stop on the right. The send/stop slot is CONTENT-
        │                  #   DRIVEN: text ready → send (mid-run it
        │                  #   QUEUES — opencode/promptQueue.ts — instead
        │                  #   of steering the run, and the title says so),
        │                  #   no text while running → stop, idle + empty →
        │                  #   send disabled. The settings controls and
        │                  #   selectors live in EXPORTED components
        │                  #   (same file): ComposerSettingsControls
        │                  #   (THE MERGED MODE MENU — the button's icon +
        │                  #   label mirror the selection: 计划模式's
        │                  #   clipboard on plan sessions with the active
        │                  #   PERMISSION RUNG appended in text (计划
        │                  #   模式 · 完全访问 — plan never hides the
        │                  #   permission state), the rung's shield +
        │                  #   name alone while executing — the rung IS
        │                  #   the mode you execute under;
        │                  #   the menu body is PermissionMenu: the only
        │                  #   agent row is 计划模式, a SELF-CONTAINED
        │                  #   toggle (the row itself enters plan /
        │                  #   returns to the executive agent); the
        │                  #   permission rungs only write the config
        │                  #   and never exit plan — plus the
        │                  #   pre-session directory/
        │                  #   branch pickers) and ComposerSelectors
        │                  #   (usage ring + THE MERGED MODEL OPTION with
        │                  #   ALL the catalog wiring: provider groups,
        │                  #   disabled-model filter, context-limit
        │                  #   resolution, variant-preserving switch, the
        │                  #   empty-state entry raising
        │                  #   onOpenModelConfig — the panel body is a
        │                  #   stacked layout (PopoverMenu
        │                  #   bodyScroll:false): the「视觉」badged model
        │                  #   list scrolls on top while the DepthSlider
        │                  #   section stays pinned under it, its ladder
        │                  #   rebuilt from the CURRENT model's variants;
        │                  #   the button label carries the active depth
        │                  #   suffix) — because MOBILE's
        │                  #   welcome screen hosts the whole cluster
        │                  #   BELOW the composer (five labeled controls
        │                  #   cannot fit a phone row) while the
        │                  #   in-session toolbar embeds both
        │                  #   (ComposerSelectors' align prop — the
        │                  #   centered welcome cluster passes "auto":
        │                  #   PopoverMenu measures at open and clamps
        │                  #   the panel into the viewport, since a
        │                  #   wrapping chip row has no stable screen
        │                  #   side); minimal={true} strips the
        │                  #   toolbar to attach + send and adds
        │                  #   .lum-toolbar-plain (send keeps its
        │                  #   right-edge spring, main.css).
        ├── ComposerSettingsControls.tsx # The pre-send SETTINGS controls (the
        │                  #   merged Mode menu + DEV's directory/branch
        │                  #   pickers) — its own file since the toolbar slim,
        │                  #   hosted by BOTH the in-session toolbar and
        │                  #   MOBILE's welcome cluster; reads agent/directory/
        │                  #   stagedBranch through selectionContext.
        ├── ComposerSelectors.tsx # The merged MODEL picker (provider-AGGREGATED
                          #   list — Map by providerID, first-appearance
                          #   order, NEVER adjacent-run merging: the
                          #   catalog's global release-date+name sort
                          #   interleaves providers (custom-provider
                          #   models carry no release date and scatter by
                          #   name — run-merging split them into repeated
                          #   same-label blocks),
        │                  #   list + the current model's DepthSlider ladder,
        │                  #   bodyScroll:false stacked panel) + the usage ring;
        │                  #   reads model/usage through selectionContext. Same
        │                  #   dual host as ComposerSettingsControls.
        ├── DepthSlider.tsx # The thinking-depth slider — the HORIZONTAL
        │                  #   gradient capsule pinned under the model
        │                  #   list inside the merged model picker (a
        │                  #   vertical twin was tried and set aside):
        │                  #   LEFT = 关, RIGHT = the model's strongest
        │                  #   variant (sliding right thinks harder); one
        │                  #   DISCRETE tick per variant the current model
        │                  #   offers (the ladder auto-adapts per model),
        │                  #   neutral pill track (activeOverlay — fences
        │                  #   the travel range) with FAINT tick marks —
        │                  #   two clip-path layers over the fill (one
        │                  #   per stop, no text): a BRIGHT white notch
        │                  #   where the gradient has passed, the plain
        │                  #   grey one ahead on the track, both clips
        │                  #   following the fill — + brand lavender→cinnabar
        │                  #   fill (left→handle) + elevated white knob
        │                  #   with a soft drop, fill and knob
        │                  #   transitioning in lockstep; pointer-capture
        │                  #   drag snapping to the nearest tick,
        │                  #   ←/→/Home/End keys on a role="slider"; no
        │                  #   tick labels — the active level reads out at
        │                  #   the section title's right edge. Pure
        │                  #   presentation — ids/labels/i18n arrive from
        │                  #   ComposerSelectors.
        ├── composerSerialize.ts # The composer's submit serialization — the
        │                  #   editor-state → {text, paths} walk (mention
        │                  #   tokens re-prefixed "@relative"; the
        │                  #   composerTriggers.ts precedent for extracted
        │                  #   Lexical node algorithms).
        ├── composerTriggers.ts # Lexical node-tree algorithms: `@`/`/` trigger
        │                  #   detection (CJK-aware) + atomic mention ←/→.
        ├── composerAttachments.ts # Data-URI attachment reader + size cap
        │                      #   (10MB; oversize/unreadable picks are
        │                      #   COUNTED back to ChatInput's red notice,
        │                      #   never silently dropped) + filesFromMessage
        │                      #   — the sent-message → attachments rebuild
        │                      #   shared by edit-mode chip staging AND the
        │                      #   failed-send retry (uri riders and
        │                      #   file:// refs pass through verbatim;
        │                      #   node-testable, composerAttachments.test.ts).
        ├── composerDrafts.ts  # In-memory composer draft store (Map keyed
        │                      #   by surface — WELCOME_DRAFT_KEY or the
        │                      #   session id): serialized Lexical
        │                      #   EditorState + staged attachments
        │                      #   survive the session-surface swap's
        │                      #   remounts; cleared on submit.
        ├── InputSuggestions.tsx # Autocomplete popup (@ / / triggers)
        ├── FileMentionNode.tsx / CommandMentionNode.tsx # Lexical token TextNodes
        ├── ToolbarButton.tsx # The composer's compact toolbar control
        ├── DirectoryPicker.tsx # Working-directory chooser (dialog + GET /api/project);
        │                      #   DEV ONLY (ComposerSettingsControls hides
        │                      #   it in daily mode — the workspace is fixed)
        │                      #   and with NO "default directory" item: dev
        │                      #   sessions must name a real project, the
        │                      #   unset state blocks sending
        │                      #   (useSessionFlow's sendBlocked) until a
        │                      #   choice is made, and an unstaged welcome
        │                      #   composer preselects the most recent dev
        │                      #   session's project. The BRANCH binding is
        │                      #   its own sibling button (BranchPicker) —
        │                      #   the two stay independent picks on the
        │                      #   toolbar. Every choice passes the NON-REPO
        │                      #   GATE (selectDirectory): quick picks marked
        │                      #   vcs by the server skip it, everything else
        │                      #   probes gitRepo.probeDirectoryInRepo first —
        │                      #   a confirmed non-repo opens NonGitRepoModal
        │                      #   instead of applying (unknown probes never
        │                      #   block; already-ACCEPTED directories skip
        │                      #   the whole gate — nonRepoAcceptance).
        ├── NonGitRepoModal.tsx # The dev-mode NON-REPO confirmation modal
        │                      #   (DirectoryPicker's gate; the warning
        │                      #   mark leads the modal TITLE, top-left):
        │                      #   无视风险并继续 (left) applies the
        │                      #   selection untouched AND records it in
        │                      #   nonRepoAcceptance (persisted — the
        │                      #   gate short-circuits before the probe,
        │                      #   never re-asking for an accepted
        │                      #   directory), 创建仓库 (right, primary)
        │                      #   runs gitRepo.initGitRepo in place (busy
        │                      #   state; failure keeps the modal open
        │                      #   with git's own output, retryable);
        │                      #   closing (X/Esc/backdrop/mobile back)
        │                      #   CANCELS — the staged directory stays
        │                      #   what it was.
        └── BranchPicker.tsx   # The pre-session BRANCH button (the project
                          #   picker's sibling): the plain LOCAL branch
                          #   list; picking a branch → sendFirst pins the
                          #   next session to a server worktree. The
                          #   repo's DEFAULT branch (remote HEAD symref
                          #   `.git/refs/remotes/<remote>/HEAD`, read via
                          #   fs/read → gitInfo.parseRemoteHead, with the
                          #   conventional main/master fallback of
                          #   pickDefaultBranch; none determinable → no
                          #   chip) wears a 「主分支」chip; the CURRENT
                          #   branch wears 「当前分支」 when it is not the
                          #   default, stays sorted to the TOP, and
                          #   selecting IT means the plain main worktree
                          #   (that row doubles as the default/null
                          #   binding — no isolation, the session runs
                          #   where the user's checkout already is; the
                          #   null binding is tied to the CHECKOUT, never
                          #   to the default branch — picking 「主分支」
                          #   from a `dev` checkout still pins a worktree).
                          #   Remote refs are classified away, not listed.
                          #   The button shows the STAGED branch, else the
                          #   CURRENT one (a "following" state); hidden
                          #   when the staged directory has no branch list
                          #   (no repo / subdir / probe failed). Branch
                          #   list fetched per mount (the vcs warmup
                          #   empty-first-call re-checked once), shaped by
                          #   gitInfo; a DIRECTORY retarget clears the
                          #   staged branch (useSessionFlow's
                          #   changeDirectory — the one place the siblings
                          #   meet).
        ├── PermissionMenu.tsx # THE MERGED MODE MENU's BODY (the whole
                          #   panel content of ComposerSettingsControls's
                          #   agent picker): the「模式」label (ROOT view
                          #   only — the approved-access subview replaces
                          #   ALL the chrome with its back row + list),
                          #   the single 计划模式 row, the three-rung
                          #   ladder (任何变更前需确认 / 有风险时需确认 /
                          #   完全访问 — permissionModes fingerprint rules
                          #   written into the directory's own opencode
                          #   config; the server hot-reloads and enforces;
                          #   each rung wears a NEUTRAL shield icon —
                          # strict=? / balanced=✓ / full=! (no status
                          # colors: a green check would endorse the risky
                          # full rung); the selected CHECK sits at
                          #   the row's RIGHT edge, icons inline with the
                          #   titles, descriptions indented to the title
                          #   text — the shared MenuOptionRow shape), and
                          #   the APPROVED-ACCESS SUBVIEW — the menu's
                          #   second level (a push view with a back row;
                          #   closing the menu unmounts and resets it):
                          #   every "always allow" ever granted to the
                          #   project, each revocable with one click. 计划模式 is a
                          #   SELF-CONTAINED toggle — the row itself is
                          #   the ONLY thing that enters/exits plan (the
                          #   host's onPlanSelect: into plan, or back to
                          #   the executive agent — pickableAgents's
                          #   head — when already on plan); RUNG PICKS
                          #   NEVER TOUCH THE AGENT — they only write
                          #   the directory config, which governs the
                          #   executive agent whenever the session
                          #   returns to it (a plan approval's
                          #   switchAgent included), so a plan session
                          #   can pre-pick its execution rung without
                          #   leaving plan.
                          #   Presentation only — the PANEL STATE lives at
                          #   the button level (ComposerSettingsControls
                          #   hosts usePermissionsPanel via
                          #   usePermissionDirectory, so the button label
                          #   shows the active rung while executing; also
                          #   exports MODE_LABEL_KEY for that label). No
                          #   target (panel.available false) renders the
                          #   plan row alone.

    └── settings/           # The settings PAGE (the sidebar's bottom-left
                           #   gear; layout follows lumina-terminal's
                           #   settings pages)
    ├── SettingsPage.tsx  # A PEER SURFACE of the session and welcome
    │                      #   screens: App's SessionSurface swaps to the
    │                      #   "settings" key like a session switch — the
    │                      #   leaving surface (conversation AND stats
    │                      #   panel) UNLOADS completely through the same
    │                      #   sequential exit/entrance choreography, and
    │                      #   transcripts/composer drafts survive in the
    │                      #   module stores exactly like a session
    │                      #   switch (always-ready: no seed, so it enters
    │                      #   right after the exit with no loading
    │                      #   phase). NO close button by design —
    │                      #   navigation is the sidebar gear row (toggle),
    │                      #   a sidebar session click (App's
    │                      #   selectSession/startNewSession leave the
    │                      #   surface), Escape, or the mobile back
    │                      #   gesture (both back levels declared in
    │                      #   order: page close first, the pushed pane's
    │                      #   pop second = stack top). While it is the
    │                      #   live surface the chrome reads like the
    │                      #   WELCOME screen (App's surfaceSession/
    │                      #   surfaceActiveId): no selected session row,
    │                      #   no session title/branch chip, no mobile ⋯
    │                      #   delete entry — never a second tab
    │                      #   coexisting with the session (the real
    │                      #   activeId survives underneath; closing
    │                      #   returns to it). It mounts only
    │                      #   while it is the live surface, so "open" is
    │                      #   implicit — App owns only the tab. TWO
    │                      #   LAYOUTS. Desktop: the HeroUI Tabs
    │                      #   component in its VERTICAL form (the mode
    │                      #   switcher's Tabs, SessionBar) wrapped in
    │                      #   Tabs.ListContainer — the component's OWN
    │                      #   container chrome (bg-default pill, the
    │                      #   theme radius 2.5×--radius = 20px,
    │                      #   ScrollShadow overflow), no hand-rolled
    │                      #   radius/background; the .lum-settings-tabs
    │                      #   scope only scrubs heroui's blue focus
    │                      #   ring (main.css) — as a w-56 rail (General /
    │                      #   Model / Usage / Server / Extensions /
    │                      #   About), NO header
    │                      #   (tab-like: the rail starts at the top); ONE
    │                      #   pane mounts at a time (mount doubles as the
    │                      #   pane's open → ModelSettings loads/resets on
    │                      #   mount), the pane column width-capped +
    │                      #   centered (max-w-[52rem] — a SettingRow's
    │                      #   label/control must not drift to a full-area
    │                      #   window's opposite ends). Mobile: TWO-LEVEL
    │                      #   page navigation — a full-width CATEGORY LIST
    │                      #   (the tab rows as h-11 chevron rows) pushes
    │                      #   the pane as a sliding page (.lum-m-page-in
    │                      #   from the right, an absolute overlay over the
    │                      #   always-mounted list, popping it out
    │                      #   through the exit engine, the frozen-pane
    │                      #   ghost kept by a lastPaneRef). The pushed
    │                      #   page renders BARE — its TITLE and BACK
    │                      #   live in the TITLE BAR (App feeds TitleBar
    │                      #   while the surface is live: the root list
    │                      #   shows 「设置」, a pushed pane shows
    │                      #   settingsTabLabel, and the bar's left
    │                      #   cluster swaps the drawer hamburger for a
    │                      #   back arrow). The
    │                      #   NULL tab is the mobile root list (desktop
    │                      #   reads null as "general"), so list rows and
    │                      #   the desktop rail share one onTabChange and
    │                      #   openSettings("model") lands directly on the
    │                      #   second level.
    ├── GeneralSettings.tsx # Language + appearance rows, the
    │                      #   SLIMMED: the system-prompt editor
    │                      #   (SystemPromptSection.tsx) and the Blur my
    │                      #   Shell rows (BlurMyShellSettings.tsx) are files
    │                      #   now; SectionHeader is shared with About.
    │                      #   The daily/dev "Current mode" OptionRow
    │                      #   (selected = the EFFECTIVE mode; dev
    │                      #   disabled unless git is confirmed — the
    │                      #   sidebar's git gate — with the reason in the
    │                      #   row description, OptionRow's `disabled`
    │                      #   option) + the "Show mode switcher" Switch
    │                      #   (both from appMode.ts, account-synced), the
    │                      #   activity-panel mode OptionRow (auto
    │                      #   collapse / always open), the desktop-
    │                      #   notification tier OptionRow + focus-mute
    │                      #   Switch (useNotificationMode), the
    │                      #   Linux-only window-outline Switch, the
    │                      #   Linux window-blur rows (native
    │                      #   compositor effect → a plain Switch, like
    │                      #   macOS/Windows; no native support → the
    │                      #   state-guided Blur my Shell rows:
    │                      #   notInstalled/disabled/blacklisted
    │                      #   hint, notListed offers the one-click
    │                      #   "接入" button — addToBmsWhitelist —
    │                      #   and active binds the translucent
    │                      #   render's Switch + the opacity/static-
    │                      #   blur advice lines; the pane mount
    │                      #   re-probes BMS), a Fonts
    │                      #   section (AboutSettings-style header; one
    │                      #   control per row — family input / size
    │                      #   stepper — plus reset), and the CUSTOM
    │                      #   SYSTEM PROMPT section — the pane's only
    │                      #   server-backed editor (SystemPromptSection:
    │                      #   loads the plugin-level systemPrompt option
    │                      #   from the global opencode.json on mount,
    │                      #   saves through ensureLuminaToolsPlugin with
    │                      #   withSystemPrompt, JSONC/read-failure
    │                      #   degrade to the manual-edit notice); the
    │                      #   rest acts instantly through
    │                      #   module stores (i18n, useThemePreference,
    │                      #   useStatsPanelMode, useWindowOutline,
    │                      #   useBlurMyShell, useTypography).
    ├── modelSettingsChrome.tsx # Shared chrome for the Model pane's sub-views
    │                      #   (split out of ModelSettings.tsx): Field (the
    │                      #   labeled form row), AccentBadge (the ONE accent
    │                      #   status badge — four hand-rolled copies' text
    │                      #   colors had already drifted), ModelBadge (the
    │                      #   model row's neutral pill — context "1M" /
    │                      #   「视觉」), ProviderAvatar (colored initial for
    │                      #   official providers, the cube for custom
    │                      #   ones), useModelsList (the cancel-safe
    │                      #   listModels effect ToolModelPane and
    │                      #   ProviderDetail both ran), and the TOOL-PANE
    │                      #   pieces every tool settings page is built from
    │                      #   (split out of ToolModelPane when WebSearchPane
    │                      #   needed the same shapes): ToolPaneHeader (icon +
    │                      #   title + Experimental pill + description + the
    │                      #   feature switch), ToolPaneRow (one selectable
    │                      #   list row — the label greys while the feature is
    │                      #   OFF; the button also stops taking input
    │                      #   mid-save) and ToolPaneUnavailable (JSONC /
    │                      #   document not loaded).
    ├── ToolModelPane.tsx # One "pick a model to enable a feature" pane —
    │                      #   the parameterized form (feature: "vision" |
    │                      #   "judge") of what the old single Tools page
    │                      #   crowded together, INSTANTIATED TWICE under
    │                      #   the provider nav rail's fixed bottom Tools
    │                      #   group (识图模型 ScanEye / AI 权限评估
    │                      #   ShieldCheck, beside WebSearchPane), each its
    │                      #   own page: picker rows + a switch where "on" =
    │                      #   a model is selected (header/row/unavailable
    │                      #   chrome shared via modelSettingsChrome.tsx). The FEATURES table fixes what the
    │                      #   two instances differ in — icon/titles, the
    │                      #   picker's model filter (vision-capable only
    │                      #   vs ANY model — the judge description nudges
    │                      #   toward a fast/cheap one since judging sits
    │                      #   on the ask's blocking path), which plugin
    │                      #   OPTION the choice lands in (vision.model /
    │                      #   permissionJudge.model), and which SYNCED
    │                      #   setting a save marks dirty (visionModel AND
    │                      #   permissionJudge both follow the user — an
    │                      #   older server rejecting the newer key
    │                      #   degrades per-key in the sync engine so the
    │                      #   established keys never stall; the server
    │                      #   itself now SKIPS unknown keys). Both save
    │                      #   through the
    │                      #   shared installer, options spread-first so
    │                      #   sibling fields survive — withOption receives
    │                      #   the CURRENT options, the judge namespace
    │                      #   holding a second field. The judge instance
    │                      #   carries a SECOND switch under its main one:
    │                      #   高风险模式 (FEATURES.highRiskSwitch), the
    │                      #   threshold the judge auto-approves under
    │                      #   (permissionJudge.level → the agent's system
    │                      #   text + judgeCommands' shell table) — its OWN
    │                      #   synced key (permissionJudgeLevel), disabled
    │                      #   while the judge is off, the stored level kept
    │                      #   across off/on. The ToolsTab file
    │                      #   it replaces is DELETED.
    ├── WebSearchPane.tsx  # The「网页搜索」tool pane — the nav rail's THIRD
    │                      #   Tools entry, the same shape as ToolModelPane
    │                      #   (the shared ToolPane* chrome) over a different
    │                      #   subject: web search is the SERVER's built-in
    │                      #   tool (`opencode.tool.websearch`, v2.0.11), so
    │                      #   its setting is the top-level `websearch` field
    │                      #   of the global opencode.json — `false`, or
    │                      #   `{provider: <id> | "random"}` — written through
    │                      #   updateGlobalConfig, never the plugin installer.
    │                      #   THREE states, one row each (readWebSearch /
    │                      #   writeWebSearch, modelConfig.ts):「未设置」(the
    │                      #   field is absent — the tool stays available and
    │                      #   the server asks the user to pick a provider
    │                      #   through an in-chat form on the AI's first
    │                      #   search; the row exists so the pane never shows
    │                      #   "off" for a tool that is on), off (`false`: the
    │                      #   server drops the tool from model requests; on
    │                      #   again restores the last pick seen in this
    │                      #   mount, else unset), and a provider — a fixed
    │                      #   id, or "random" (「自动」, fails over on a rate
    │                      #   limit). The rows come from the SERVER's registry
    │                      #   (listWebSearchProviders — five providers on
    │                      #   v2.0.11, each answering without a key; the
    │                      #   empty FIRST answer is the registry's warmup,
    │                      #   re-checked once after 400ms — the BranchPicker
    │                      #   precedent), never a list baked into the app; a
    │                      #   configured id the registry does not carry keeps
    │                      #   a row of its own (the raw id — a hand-written
    │                      #   value is shown as it is, never rewritten).
    │                      #   Credentials are reported, not managed: a
    │                      #   「已连接」badge, or the env var that would
    │                      #   connect the provider (its ProviderDetail page
    │                      #   owns the key). SCOPE: the GLOBAL document — a
    │                      #   project config's own `websearch` outranks it
    │                      #   (the footer says so), and the provider the AI
    │                      #   picked inside the tool's form lives in the
    │                      #   server's database with no read endpoint.
    ├── WebScreenshotPane.tsx # The「网页截图」tool pane — the nav rail's
    │                      #   FOURTH Tools entry: a ToolPaneHeader with the
    │                      #   feature switch plus one diagnostic status row
    │                      #   (obscuraSidecar.ts's probe: the engine's
    │                      #   version, its path on hover, or why it is
    │                      #   missing — a tool that silently stayed
    │                      #   unregistered would otherwise never explain
    │                      #   itself). The switch owns the lumina-tools
    │                      #   plugin's `web_screenshot` tool AND, with it,
    │                      #   the removal of the built-in `browser` tool
    │                      #   set: ON is the absent option, OFF is
    │                      #   `{"enabled": false}` (withBrowserEnabled), and
    │                      #   the installer writes or removes the deny rule
    │                      #   to match — one switch never leaves the model
    │                      #   with neither tool or with both. A machine-local
    │                      #   setting (no settings sync).
    ├── useToolsOptionSave.ts # The Tools panes' ONE save path
    │                      #   (ToolModelPane's model picks, the web
    │                      #   screenshot switch): the shared installer
    │                      #   re-reads and merges — its options argument
    │                      #   REPLACES the stored ones, so callers spread
    │                      #   the read-back current options first — and the
    │                      #   skipped/failed outcomes surface exactly as
    │                      #   before (extracted from ToolModelPane when
    │                      #   WebScreenshotPane needed the same moves).
    │                      #   Returns the in-flight flag and the saver.
    ├── ProviderDetail.tsx # One OFFICIAL provider's detail page (the
    │                      #   provider-nav redesign): header (avatar +
    │                      #   name + the Connected badge (env ones hint
    │                      #   their origin) + the provider-level
    │                      #   DISABLE switch — a CLIENT-side equivalent
    │                      #   (the server has no provider-disable API:
    │                      #   credentials present = active): OFF
    │                      #   SNAPSHOTS which of the provider's models
    │                      #   were already hidden (the
    │                      #   "lumina-code:disabled-providers" store),
    │                      #   hides them all, LOCKS the model rows and
    │                      #   bulk toggles below (an effect sweeps in
    │                      #   models that appear later); ON restores
    │                      #   the snapshot, so per-model choices
    │                      #   survive the round trip — deliberately
    │                      #   distinct from the bulk「全部禁用」+ the
    │                      #   ⋯ menu (align end) whose
    │                      #   danger「断开连接」 drops every stored
    │                      #   credential — deliberately NOT a switch:
    │                      #   off is a one-way deletion that removes
    │                      #   the provider from the rail too; the
    │                      #   custom providers' delete menu is the
    │                      #   same shape), the
    │                      #   ONE connect block (unconnected: the single
    │                      #   password field with the show/hide eye —
    │                      #   Enter or BLUR submits, no button, per the
    │                      #   design mock; connected: the stored
    │                      #   credential rows with activate/remove), the
    │                      #   OAuth buttons + device-code status block
    │                      #   (buttons only while unconnected), the env
    │                      #   hint, and the
    │                      #   model-list CARD (rows: name + the context
    │                      #   ("1M") /「视觉」badges — formatContextLimit
    │                      #   / modelSupportsImage — a copy-reference
    │                      #   button and the picker-visibility switch).
    ├── AddProviderModal.tsx # The「+ 添加供应商」picker: the FULL
    │                      #   integration catalog (~226, searchable —
    │                      #   filterIntegrations) the left rail
    │                      #   deliberately omits; picking an integration
    │                      #   selects it in the pane, the custom entry
    │                      #   hands the shell a blank custom draft.
    ├── CustomProviderDetail.tsx # One CUSTOM provider's detail page
    │                      #   (replaced the old CustomProviderForm):
    │                      #   header (cube avatar + the ⋯ delete menu),
    │                      #   inline fields (display name, Base URL,
    │                      #   the API-format picker — API_FORMATS,
    │                      #   openai-compatible vs anthropic vs
    │                      #   custom npm — the API key with show/hide,
    │                      #   stored as options.apiKey in PLAINTEXT,
    │                      #   warned inline) and the model-list card
    │                      #   with per-row INLINE editing (pencil — id,
    │                      #   name, plus the CAPABILITY fields: context
    │                      #   length + max output + a vision switch —
    │                      #   written as `limit` / `modalities.input`;
    │                      #   both API packages default to image input,
    │                      #   verified live on v2.0.11, so an unset row
    │                      #   edits as vision-ON). MODEL EDITS COMMIT
    │                      #   IMMEDIATELY: ✓/add/remove write the config
    │                      #   on the spot via commitModels (based on the
    │                      #   SAVED def, so unsaved top-level edits stay
    │                      #   in the draft; a brand-new provider draft
    │                      #   keeps the save-button flow — validation
    │                      #   needs its half-typed fields), and the row
    │                      #   badges read the DRAFT values — the config's
    │                      #   truth at ✓ time — because the server's
    │                      #   mirror lags the ~2s hot reload and the
    │                      #   model list only re-pulls on remount/length
    │                      #   changes (the picker-visibility Switch is
    │                      #   the one server-view consumer left); the
    │                      #   HEADER also carries the provider-level
    │                      #   DISABLE switch — the same client-side
    │                      #   snapshot mechanism the official providers
    │                      #   use (useDisabledModels' disableProvider/
    │                      #   enableProvider: OFF snapshots per-model
    │                      #   hides, hides all, locks row switches +
    │                      #   bulk actions and self-heals models added
    │                      #   later; ON restores; rides the synced
    │                      #   modelVisibility key), and the nav rail's
    │                      #   custom rows read its red dot like the
    │                      #   official ones;
    │                      #   validation + config-text building live in
    │                      #   modelConfig.ts (validateCustomProvider /
    │                      #   customProviderText).
    ├── SystemPromptSection.tsx # The General pane's custom system prompt
    │                      #   editor (split from GeneralSettings.tsx — a
    │                      #   server-config editor among instant-apply
    │                      #   rows): loads the plugin-level systemPrompt
    │                      #   option, saves through ensureLuminaToolsPlugin
    │                      #   with withSystemPrompt, JSONC/read-failure
    │                      #   degrade to the manual-edit notice.
    ├── BlurMyShellSettings.tsx # The window-blur rows (split from
    │                      #   GeneralSettings.tsx; the isLinux() gate lives
    │                      #   HERE — one check, not one per row): with
    │                      #   NATIVE compositor blur (the
    │                      #   ext-background-effect-v1 probe in
    │                      #   useBlurMyShell) a PLAIN toggle like
    │                      #   macOS/Windows glass; without it, the
    │                      #   state-guided Blur my Shell guide rows
    │                      #   (notInstalled/extensionDisabled/disabled/
    │                      #   blacklisted hints, notListed's one-click
    │                      #   接入 button, active's translucent-render
    │                      #   Switch + advice lines).
    ├── SectionHeader.tsx  # The one settings section-header look (General's
    │                      #   Typography group + About's Dependencies —
    │                      #   two identical inline copies before).
    ├── ProviderNavRail.tsx # The Model pane's provider NAV RAIL — the grouped
    │                      #   rows (connected providers with status dots,
    │                      #   custom providers, the fixed three-entry Tools
    │                      #   group: 识图模型 + AI 权限评估 — each a
    │                      #   ToolModelPane page — and 网页搜索, a
    │                      #   WebSearchPane page) shared by
    │                      #   BOTH layouts (the desktop rail + the phone root
    │                      #   page); NavSelection lives here. Extracted from
    │                      #   ModelSettings when the pane slimmed to shell +
    │                      #   detail wiring.
    ├── ModelSettings.tsx # The Model pane, redesigned as a provider NAV
    │                      #   + detail split (the design mock): the left
    │                      #   rail lists only CONFIGURED providers —
    │                      #   connected official integrations under
    │                      #   「供应商」, opencode.json entries under
    │                      #   「自定义供应商」, the Tools entries at the
    │                      #   bottom — while the full catalog moved into
    │                      #   AddProviderModal; the right pane is the
    │                      #   selected provider's detail (ProviderDetail
    │                      #   / CustomProviderDetail / ToolModelPane —
    │                      #   vision or judge — or WebSearchPane by
    │                      #   NavSelection). The shell owns the data loads
    │                      #   (integrations + global config), the shared
    │                      #   action state (busy / actionError), the
    │                      #   custom-provider config writes (via
    │                      #   configFiles.updateGlobalConfig) and the
    │                      #   default selection (first connected provider). PHONE layout:
    │                      #   the rail becomes the page and a selection
    │                      #   PUSHES the detail as a sliding page
    │                      #   (.lum-m-page-in, SettingsPage's pattern;
    │                      #   useBackLevel pops it). The OAuth state
    │                      #   machine is hooks/useIntegrationOAuth,
    │                      #   shared chrome in modelSettingsChrome.tsx.
    │                      #   The OAuth PENDING block renders the
    │                      #   attempt's `instructions` — device-code
    │                      #   flows (xAI/Grok SuperGrok, GitHub
    │                      #   Copilot, OpenAI Codex) embed the
    │                      #   verification code the browser asks the
    │                      #   user to compare/enter, so
    │                      #   modelConfig.ts's parseOAuthInstructions
    │                      #   (pure) splits it out for a prominent mono
    │                      #   display + copy; code-less instructions
    │                      #   (Snowflake etc.) show as a plain caption.
    ├── UsageSettings.tsx # The Usage pane — the stats endpoint's
    │                      #   model-share donut + per-model daily-trend
    │                      #   lines (data: GET /api/experimental/
    │                      #   session/stats, curl-verified v2.0.11 —
    │                      #   api.sessionStats; ONE whole-window query
    │                      #   for the header totals + ONE query per
    │                      #   LOCAL day for the per-model matrix, all
    │                      #   parallel: the endpoint's activity[] has
    │                      #   NO model split, so the time series is
    │                      #   assembled client-side from day windows;
    │                      #   a failed day drops out of its rows, a
    │                      #   failed summary degrades the header to the
    │                      #   series' own aggregate). Variants collapse
    │                      #   into providerID/modelID rows (thinking-
    │                      #   depth picks are one model). Range switch:
    │                      #   7/30 days. Charts are hand-rolled SVG in
    │                      #   UsageCharts.tsx (the UsageRing doctrine —
    │                      #   no chart library): UsageDonut (center
    │                      #   readout swaps to the hovered model's
    │                      #   share; a single model owning 100% renders
    │                      #   the evenodd full ring — an arc path
    │                      #   degenerates at 2π), UsageLegend and
    │                      #   UsageLines (niceTicks y grid +
    │                      #   xLabelIndices sparse date labels), all
    │                      #   three sharing ONE hover channel so a
    │                      #   sector, its legend row and the matching
    │                      #   line cross-highlight. Pure shaping
    │                      #   (variant folding, day windows, pie
    │                      #   geometry, tick math) + the fixed 8-color
    │                      #   palette (SVG attributes can't resolve
    │                      #   var()) live in usageOverview.ts,
    │                      #   node-testable (usageOverview.test.ts).
    ├── ExtensionsSettings.tsx # The Plugins & MCP pane (formerly the
    │                      #   sidebar-entry ExtensionsModal): every
    │                      #   user-manageable extension the server
    │                      #   loaded — plugins (non-builtin rows from
    │                      #   GET /api/plugin plus REMOVE-DIRECTIVE
    │                      #   rows the runtime list cannot see) and MCP
    │                      #   servers — each with an enable/disable
    │                      #   Switch. Toggles are config rewrites the
    │                      #   server HOT-RELOADS (opencode/
    │                      #   pluginsMcp.ts); data + actions live in
    │                      #   opencode/useExtensions.ts. lumina-tools
    │                      #   carries a built-in notice (disabling it
    │                      #   kills Plan Mode) but stays toggleable; a
    │                      #   plugin that failed before exporting an id
    │                      #   renders display-only. Each MCP row also
    │                      #   carries a LOG button expanding a
    │                      #   per-server log panel under the row
    │                      #   (Reveal unfurl; mono line list with
    │                      #   local-time + level colors, Refresh
    │                      #   re-pull, one panel at a time — data via
    │                      #   opencode/mcpLogs.ts). A `needs_auth` MCP row
    │                      #   carrying an integrationID shows a primary
    │                      #   「登录」 button (the server has no MCP auth
    │                      #   endpoint — the sign-in is an OAuth attempt
    │                      #   against that integration, see useExtensions);
    │                      #   pending: the button reads 「登录中…」 and the
    │                      #   row grows to show the server's instructions
    │                      #   with 「在浏览器中打开」/「取消登录」 (the
    │                      #   ProviderDetail OAuth block's actions);
    │                      #   failed/expired: a danger line, the button
    │                      #   returns. Rows without an integrationID
    │                      #   (remote + `oauth: false`) keep their error
    │                      #   text only — no flow to start.
    ├── ServerSettings.tsx # The Server pane — DUAL-PURPOSE by platform.
    │                      #   Desktop: sign in to a self-hosted
    │                      #   lumina-code-server (url + credentials → the
    │                      #   serverConnection store, picked up live by
    │                      #   useServerFrp), the remote-access Switch
    │                      #   + its LIVE frp connection status row
    │                      #   (useFrpStatus — colored dot + label:
    │                      #   connecting / connected / reconnecting /
    │                      #   retrying / no-frps / error; route id on
    │                      #   success, error text on failure), sign
    │                      #   out (revoke best-effort then clear).
    │                      #   Mobile: the app's
    │                      #   ACCOUNT page — the logged-in server
    │                      #   address + sign out (logout best-effort
    │                      #   then clearMobileConnection, which remounts
    │                      #   the whole tree back to the login screen).
    ├── ShortcutsSettings.tsx # The Keyboard Shortcuts pane (the settings
    │                      #   rail's second tab): one row per registry
    │                      #   action (label + keycap + per-row reset),
    │                      #   live REBINDING — clicking a keycap arms the
    │                      #   row, the pane then captures every keydown
    │                      #   (capture phase) while the global listener
    │                      #   stands down (setShortcutRecording); the next
    │                      #   valid chord commits instantly, Esc cancels,
    │                      #   Backspace restores the default, Delete
    │                      #   UNBINDS the action (no key fires it — the
    │                      #   keycap reads 未设置 until rebound/reset;
    │                      #   unsetShortcutBinding writes the
    │                      #   UNBOUND_CHORD sentinel), unbindable presses
    │                      #   flash 保留组合 and keep
    │                      #   waiting. Conflicts are permitted with a
    │                      #   per-row 已绑定 warning (the registry-first
    │                      #   winner — matchChord's rule). 全部重置 at
    │                      #   the bottom.
    ├── AboutSettings.tsx # About pane: centered identity hero (icon +
    │                      #   name + app version via getVersion), the
    │                      #   OpenCode server version as a key/value line,
    │                      #   and dependencies as a two-column grid —
    │                      #   whitespace-separated, no hairline rows.
    ├── SettingRow.tsx    # Settings row primitive (ported from
    │                      #   lumina-terminal, reduced to the control row;
    │                      #   the About pane renders its own fact lines).
    ├── Switch.tsx        # The settings pill switch (extracted from
    │                      #   ModelSettings when General needed one too).
    ├── TextInput.tsx     # The settings boxed text input (same extraction).
    ├── TextArea.tsx      # Its multiline twin (same surface language) for
    │                      #   paragraph values — the General tab's custom
    │                      #   system prompt.
    ├── modelConfig.ts    # Pure model-config logic: integration search,
    │                      #   custom-provider config merge/remove/read-back
    │                      #   incl. the model capability fields — `limit`
    │                      #   (the server REQUIRES context+output as a
    │                      #   pair: a limit missing output makes v2.0.11
    │                      #   silently drop the WHOLE provider entry,
    │                      #   verified live, so it is only ever written
    │                      #   and read back paired; parseLimitInput adopts
    │                      #   DEFAULT_MODEL_OUTPUT when the user enters a
    │                      #   context alone) and vision as
    │                      #   `modalities.input` (["text","image"] /
    │                      #   ["text"]; unset = the package default, image
    │                      #   on both) — plus the top-level `websearch`
    │                      #   field's pure read/write helpers
    │                      #   (readWebSearch / writeWebSearch /
    │                      #   WEBSEARCH_RANDOM — false | {provider} |
    │                      #   unset, preserving unrelated fields; invalid
    │                      #   shapes surfaced instead of rewritten) —
    │                      #   (globalConfigTarget itself lives in
    │                      #   opencode/configFiles.ts; the custom-tools
    │                      #   twin toolPluginConfig.ts also lives in
    │                      #   opencode/ now). node-testable.
    │                      #   ALSO OWNS the web screenshot switch (2026-12):
    │                      #   the `browser` option (ABSENT = on — the tool
    │                      #   ships on; `{"enabled": false}` is the opt-out,
    │                      #   withBrowserEnabled) and the rule that removes
    │                      #   the SERVER's built-in `browser` tool set while
    │                      #   it is on — BUILTIN_BROWSER_DENY_RULE
    │                      #   ({action:"browser", resource:"*",
    │                      #   effect:"deny"}, OpenCode's documented way to
    │                      #   drop the catalog; e2e-verified on v2.0.11) in
    │                      #   the GLOBAL `permissions` array, kept present
    │                      #   exactly once and LAST (last match wins; a
    │                      #   project config that allows `browser` again
    │                      #   still outranks it). mergeBuiltinBrowserRule
    │                      #   only ever moves that one exact rule — the
    │                      #   user's own browser rules stay — skips a
    │                      #   non-array `permissions` section (the rest of
    │                      #   the write proceeds) and drops the section
    │                      #   when the removal leaves it empty. The switch
    │                      #   is MACHINE-LOCAL: not in the settings sync.
```

### Backend (`src-tauri/src/`) — the webkit shell

Intentionally thin — server lifecycle only (plus the three odd ones out:
notify.rs, blur.rs and tray.rs — the notification sender, the gsettings
probe and the system tray). All business logic lives in the
frontend. `system.rs` plus the `opencode/` module:

```
src-tauri/src/
├── main.rs        # entry, calls lib::run()
├── lib.rs         # Tauri builder: plugins (log → LogDir "lumina-code" + Webview
│                  #   target, os, opener, dialog, notification, store — the
│                  #   last one being tauri-plugin-store, the file-backed
│                  #   persistence behind lib/persistedStore.ts's state file),
│                  #   Linux env workarounds set BEFORE
│                  #   GTK init (__NV_DISABLE_EXPLICIT_SYNC; GDK_DEBUG=gl-no-fractional
│                  #   for Wayland fractional scaling), invoke_handler, the Exit
│                  #   hook that kills the owned server (opencode::shutdown),
│                  #   PLUS THE CLOSE-TO-TRAY WIRING: single-instance
│                  #   (RELEASE-ONLY, registered FIRST — see tray.rs) wakes
│                  #   the hidden window on a second launcher click, setup()
│                  #   mounts the tray, and on_window_event turns the main
│                  #   window's CloseRequested into hide() — the process (and
│                  #   with it the opencode server, frpc, SSE streams, frp
│                  #   heartbeat) stays alive until the tray's 退出 runs
│                  #   app.exit(0) through the Exit hook. CEF shell: NOT wired
│                  #   there yet (close = exit, as before).
├── system.rs      # is_wayland command (XDG_SESSION_TYPE, WAYLAND_DISPLAY fallback)
├── tray.rs        # THE SYSTEM TRAY (desktop-only; not mounted by the CEF shell).
│                  #   Close-to-tray's visible handle: 「显示主界面」/「退出」
│                  #   menu (zh/en copy picked via sys-locale — a native menu
│                  #   never passes through the frontend i18n), left-click
│                  #   activate, tooltip, and the CO mark (two overlapping
│                  #   circles, white + soft shadow) as the icon —
│                  #   src/assets/CO-Shadow@4x.png (the designer's export;
│                  #   the shadow only exists in the PNG, the SVG source
│                  #   carries no filter) rendered into the 512² transparent
│                  #   icons/tray.png (magick trim + Lanczos resize + extent;
│                  #   a square canvas keeps libappindicator from squashing
│                  #   the banner; pure white = invisible on light panels,
│                  #   by design), compile-time
│                  #   embedded via include_bytes! and decoded through the
│                  #   image-png tauri feature — tauri 2.11's TrayIconBuilder
│                  #   does NOT pick up tauri.conf.json's app.trayIcon by
│                  #   itself (verified in its build path), the embedded
│                  #   decode with a default_window_icon fallback is the
│                  #   explicit way. show_main_window
│                  #   (show + unminimize + set_focus, then emits
│                  #   WINDOW_RESTORED_EVENT "lumina-window-restored" — the
│                  #   frontend twin re-pushes the native blur from
│                  #   useWindowFirstShow because a hide/show cycle rebuilds
│                  #   the wl_surface) is shared by the tray events and the
│                  #   single-instance callback. notify_hidden_once (Linux)
│                  #   rides notify.rs's persistent D-Bus connection for the
│                  #   "still running in the background" notice — ONCE EVER,
│                  #   not once per run: a marker file (app data dir,
│                  #   tray-notice-shown) is written after the first
│                  #   successful send, so restarts stay quiet (a failed
│                  #   send skips the marker; the AtomicBool only dedupes
│                  #   within a run). THE RUNNING-SESSION SEGMENT: the
│                  #   menu's top lists every session the frontend reports
│                  #   as busy — a disabled 「运行中的会话 (N)」header (zh/en
│                  #   via the same sys-locale texts()), one entry per
│                  #   session (menu id "session:<id>") and a divider, all
│                  #   inserted AHEAD of the static items so an idle app's
│                  #   menu is exactly the old three. Rust knows nothing
│                  #   about sessions: the frontend PUSHES the list through
│                  #   the `tray_set_sessions` command ({sessions:
│                  #   [{id, title}]} — the frontend owns the names and
│                  #   their language) and sync_session_items rebuilds the
│                  #   segment whole (an identical list is a no-op — a
│                  #   rebuild while the menu is open reshuffles it; the
│                  #   state is a managed TrayMenuState holding the Menu +
│                  #   the created items under one Mutex; every menu
│                  #   failure logs and continues, the bookkeeping tracks
│                  #   exactly the entries that were created so a
│                  #   half-applied rebuild self-heals). Titles escape `&`
│                  #   as `&&` — muda's cross-platform mnemonic rule (a
│                  #   bare "R&D" would drop its ampersand). Clicking an
│                  #   entry = show_main_window + emit "lumina-open-
│                  #   session" {id}; the frontend half (hooks/
│                  #   useTraySessions.ts) switches the surface to it,
│                  #   daily/dev half included. CROSS-BOUNDARY STRINGS:
│                  #   the command name, OPEN_SESSION_EVENT and the
│                  #   payload shape mirror that hook (rule 8).
│                  #   WHY single-instance must exist: with the window hidden
│                  #   the process outlives it, and a launcher click would
│                  #   otherwise spawn a SECOND opencode server sharing the
│                  #   storage (transiently-empty reads — see opencode/reap.rs);
│                  #   it is release-only because dev and release share the
│                  #   identifier (a dev launch would bounce onto the
│                  #   installed app). Packaging: the tray links
│                  #   libayatana-appindicator3 — deb Depends declared in
│                  #   tauri.conf.json (bundle.linux.deb.depends + app.trayIcon
│                  #   triggering the bundler's own), the COPR spec pins
│                  #   libayatana-appindicator-gtk3, and the AUR PKGBUILD
│                  #   already listed it; CI/release runners already install
│                  #   the -dev build dep.
├── lumina_http.rs # lumina_request: the lumina-code-server HTTP transport (the Rust
│                  #   half of opencode/serverConnection.ts's LuminaServerApi).
│                  #   WHY requests to the self-hosted server must NOT ride
│                  #   the webview's fetch (live-observed 2026-10-18, phone
│                  #   -hotspot network + local proxy): tauri/wry's WebKitGTK
│                  #   network stack (libsoup/GnuTLS) failed EVERY path to
│                  #   the server with an opaque `TypeError: Load failed`
│                  #   (system proxy / direct / clean env), while curl
│                  #   (OpenSSL), bare libsoup and a bare WebKitGTK page all
│                  #   succeeded against the same host — a backend channel
│                  #   must not drift with the user's proxy software or the
│                  #   network's TLS-fingerprint handling. So LuminaServerApi
│                  #   invokes this instead of fetch: plain reqwest
│                  #   (native-tls), proxies explicitly DISABLED, 20s
│                  #   timeout, one JSON-in/JSON-out shape ({baseUrl, token,
│                  #   method, path, body?} → {status, body}). Error
│                  #   contract: transport failures are the command's Err;
│                  #   HTTP responses always Ok — the client maps `{error}`
│                  #   bodies + tags `.status` (the old fetch shape). CEF
│                  #   shell mounts it single-source via #[path].
├── frp.rs         # REMOTE ACCESS: the frpc sidecar lifecycle (the tunnel's
│                  #   replacement). frp_start {addr, port, token, routeId,
│                  #   localPort, secure, healthUrl?} writes a throwaway
│                  #   frpc.toml into the app data dir (TOML-escaped, routeId
│                  #   charset-validated — it doubles as the frp proxy name
│                  #   AND the nginx /t/<id>/ segment) and spawns the
│                  #   resource sidecar (fetch-frp.mjs; $FRPC_BIN
│                  #   overrides); a monitor thread emits "frp-status"
│                  #   running/exited, frp_stop kills + removes the config,
│                  #   and the app-exit hook calls frp::shutdown so the
│                  #   route drops with the app. TWO crash-recovery halves
│                  #   (both born of the 2026-11-18 mobile blackout):
│                  #   (1) reap_stale_frpcs — before every spawn, a
│                  #   /proc cmdline scan (the reap.rs pattern, Linux-only)
│                  #   SIGTERMs any frpc still carrying OUR config path:
│                  #   a crashed/killed app leaves its frpc behind and the
│                  #   orphan KEEPS RECONNECTING, holding the proxy name so
│                  #   the next instance's frpc starves on `proxy already
│                  #   exists` (13 min in the incident); sibling instances'
│                  #   frpcs match too, deliberately — the caller just
│                  #   refreshed the password, the route must follow it or
│                  #   mobile deadlocks on 401. (2) the HEALTH WATCHDOG —
│                  #   frpc can wedge on a HALF-OPEN control connection
│                  #   (TCP established, no bytes; 17 min stuck while
│                  #   frp-status kept saying "running"), so when the
│                  #   frontend passes healthUrl (the same public
│                  #   /t/<routeId>/api/session path mobile takes) a
│                  #   watchdog thread probes it every 30s via
│                  #   reqwest-blocking with proxies OFF — 401 IS the
│                  #   healthy answer (opencode's unauthorized reply proves
│                  #   the whole chain) — and after 3 consecutive dead
│                  #   probes kills the child IN PLACE, letting the exit
│                  #   monitor's "exited" drive the frontend's 30s restart
│                  #   (the ONE recovery path; a generation counter in
│                  #   FrpState retires superseded watchdogs).
│                  #   TRANSPORT, by the secure
│                  #   flag (server's LUMINA_FRPS_CONTROL decides):
│                  #   secure=true → transport.protocol = "wss" — frpc
│                  #   dials wss://addr:port/~!frp (path FIXED in frp
│                  #   0.71.x) through nginx's WebSocket upgrade; the ONLY
│                  #   shape that passes Cloudflare (CF fronts HTTP(S)
│                  #   only and cuts frp's raw TCP frame — live-observed
│                  #   as "session shutdown"). secure=false → legacy raw
│                  #   TCP + frp's own TLS (direct-reach deployments).
│                  #   Binary resolution is the shared resource-sidecar
│                  #   ladder in opencode/resolve.rs
│                  #   (resolve_resource_sidecar: $FRPC_BIN → resource
│                  #   dir → dev checkout binaries/ → PATH — the same
│                  #   ladder obscura resolves through). The frontend half is
│                  #   hooks/useServerFrp.ts (registration/heartbeat live
│                  #   there — Rust only supervises the process).
├── obscura.rs    # The Obscura sidecar (the Rust headless browser behind the
│                  #   lumina-tools plugin's web_screenshot tool) — the
│                  #   frpc split with NO process to supervise: the PLUGIN,
│                  #   running inside the opencode server process, owns the
│                  #   `obscura mcp` child and its lifecycle. Rust only (1)
│                  #   locates the sidecar (resolve_obscura —
│                  #   resolve_resource_sidecar with the $OBSCURA_BIN dev
│                  #   override) and hands its path to the server as the
│                  #   LUMINA_OBSCURA_BIN environment variable at spawn time
│                  #   (opencode_start, the OPENCODE_SERVER_PASSWORD pattern;
│                  #   the plugin registers web_screenshot only while it is
│                  #   set — mirrored in src/plugins/luminaTools.js's
│                  #   OBSCURA_BIN_ENV, change both or never), and (2)
│                  #   probes it for the 网页截图 settings pane: the
│                  #   `obscura_status` command answers
│                  #   {path, version, error} — `<bin> --version` runs on a
│                  #   dedicated thread and the sync command waits on a
│                  #   5 s bounded channel, so a wedged binary never blocks
│                  #   the GTK main thread indefinitely. Mounted by BOTH
│                  #   shells (the CEF shell ships the sidecar too, and
│                  #   registers the same command); the mobile shell mounts
│                  #   neither — it talks to the desktop's server.
├── notify.rs      # desktop_notify: the Linux notification sender over a
│                  #   PERSISTENT zbus session connection (OnceLock, process
│                  #   lifetime). tauri-plugin-notification/notify-rust drops
│                  #   its per-send connection immediately, and GNOME 46+
│                  #   destroys an app-attributed notification source the
│                  #   moment its sender's bus name vanishes — our window
│                  #   matches the sender pid, so every plugin notification
│                  #   was annihilated (no banner, no tray entry;
│                  #   live-verified against GNOME 50.5 via D-Bus monitor +
│                  #   the extracted shell notificationDaemon source). The
│                  #   app_name matches the installed desktop entry, earning
│                  #   proper "Lumina Code" attribution + icon. Off-Linux the
│                  #   command is a never-routed stub (the plugin serves
│                  #   macOS/Windows); the zbus dep is Linux-gated (already
│                  #   in the tree via notify-rust).
├── background_effect.rs # NATIVE window blur — the ext-background-effect-v1
│                  #   Wayland protocol (wayland-protocols staging; Mutter 51
│                  #   / GNOME 51, KWin 6.7+, COSMIC 1.11+, niri), the
│                  #   PREFERRED compositor-blur path everywhere the
│                  #   compositor advertises it: no shell extension, a
│                  #   plain user toggle like macOS/Windows glass (Blur
│                  #   my Shell — blur.rs below — stays the old-GNOME
│                  #   fallback). GTK3 has no API for this protocol (and
│                  #   never will), so the module bridges to GDK's OWN
│                  #   Wayland connection: GDK symbols via
│                  #   dlopen("libgdk-3.so.0") — ZERO link-time
│                  #   dependency (a link-time extern would make the
│                  #   binary refuse to LOAD on a Wayland-less custom
│                  #   gtk3 build); gdk_display_get_name verifies the
│                  #   backend is Wayland before any gdk_wayland_* call
│                  #   (the X11 display is a different struct — UB
│                  #   otherwise); the wl_display/wl_surface are wrapped
│                  #   through wayland-client's system backend
│                  #   (Backend::from_foreign_display + ObjectId::from_ptr,
│                  #   private event queue whose roundtrips never touch
│                  #   GDK's proxies — the documented foreign-connection
│                  #   pattern); the wl_surface comes from tauri's
│                  #   gtk_window() + WidgetExt::window(). Protocol
│                  #   facts that shape the code: the INITIAL blur
│                  #   region is EMPTY (a full-surface rect must be set
│                  #   explicitly; NULL removes the effect), state lands
│                  #   on the next wl_surface.commit — which must be
│                  #   GDK's OWN commit (a third-party commit races
│                  #   GDK's frame state machine and Mutter 51 kills
│                  #   the connection, live-verified Gdk "Error 71";
│                  #   every apply accompanies a render change, so the
│                  #   next GDK commit always carries the state), there
│                  #   is NO radius
│                  #   parameter (compositor policy — no strength UI),
│                  #   ONE effect object per surface (a repeated
│                  #   get_background_effect raises a protocol error —
│                  #   created ONCE per surface generation, toggles
│                  #   never destroy it: off is set_blur_region(None),
│                  #   the protocol's official removal, because
│                  #   wayland-client's Proxy drop does NOT send the
│                  #   destructor request — a drop→recreate cycle
│                  #   raised background_effect_exists on the next
│                  #   create and Mutter 51 killed the connection
│                  #   (live-verified, the Gdk "Error 71" crash); the
│                  #   object goes inert
│                  #   once the wl_surface is destroyed (apply
│                  #   re-resolves the CURRENT surface pointer each
│                  #   call; NULL while unmapped — the frontend retries
│                  #   ~1s, then retracts availability so the render
│                  #   heals to opaque). SYNC commands on purpose: wry
│                  #   invokes sync handlers on the GTK main thread, and
│                  #   the Wayland proxies live in a thread_local (they
│                  #   are !Send) — background_effect_probe (windowless,
│                  #   runs before first show) / background_effect_apply.
│                  #   WEBKIT SHELL ONLY: the CEF shell (transparent:
│                  #   false — blur would be invisible) does not mount
│                  #   this file nor register the commands; the
│                  #   frontend's invoke rejects → native unavailable →
│                  #   BMS/opaque fallback unchanged.
├── blur.rs        # Blur my Shell integration, gsettings IO half (the pure
│                  #   decision layer is src/lib/blurMyShell.ts, the state/
│                  #   render half hooks/useBlurMyShell.ts) — the FALLBACK
│                  #   blur provider (the preferred one is
│                  #   background_effect.rs above). GNOME gives apps
│                  #   against its applications whitelist and blurs behind
│                  #   matched windows — but its config is PLAIN GSETTINGS
│                  #   (org.gnome.shell.extensions.blur-my-shell.applications),
│                  #   and the extension re-scans every window on changed::,
│                  #   so a third-party `gsettings set` works live. Two
│                  #   commands: blur_my_shell_probe (spawn_blocking; gate
│                  #   chain: XDG_CURRENT_DESKTOP GNOME token → schema
│                  #   REACHABLE → extension enabled → raw keys blur/
│                  #   enable-all/static-blur/opacity/whitelist/blacklist +
│                  #   our wmClass from current_exe's basename, never
│                  #   hardcoded; GVariant `as` parser — the typed-empty
│                  #   prints as `@as []`, items need trim after ", ")
│                  #   and blur_my_shell_set_whitelist (wholesale write,
│                  #   single-quote escaping). TWO REACHABILITY TRAPS
│                  #   (both live-verified on an extensions.gnome.org
│                  #   install): (1) the schema compiles INSIDE the
│                  #   extension's own schemas/ dir under
│                  #   ~/.local/share/gnome-shell/extensions/<uuid>/,
│                  #   which the gsettings CLI does NOT search (only the
│                  #   shell's in-process loader does) — resolution:
│                  #   plain get first (distro packages install into
│                  #   /usr/share/glib-2.0/schemas), else scan
│                  #   XDG_DATA_HOME/XDG_DATA_DIRS for <uuid>/schemas/
│                  #   gschemas.compiled (UUIDs @aunetx + legacy
│                  #   @aussiedev.me) and pass GSETTINGS_SCHEMA_DIR —
│                  #   LOOKUP-only, dconf storage is identical either
│                  #   way; the resolved source caches (OnceLock) on
│                  #   success only, so a mid-session install is found
│                  #   by the next probe; (2) a present schema ≠ an
│                  #   ENABLED extension — gnome-extensions list
│                  #   --enabled (locale-free UUID lines; failure reads
│                  #   true) gates the chain, else the row would say
│                  #   "active" while nothing blurs. Deliberately does
│                  #   NOT write the extension's global `blur` master
│                  #   switch — joining the whitelist is ours to offer,
│                  #   enabling the extension is the user's call (the
│                  #   settings row hints instead). KNOWN UPSTREAM BUG
│                  #   (BMS #809, open, no fix PR as of 2026-09,
│                  #   live-verified here on GNOME 50.5 + v72): DYNAMIC
│                  #   application blur renders as plain transparency
│                  #   on FLOATING windows ("ghosted") and only works
│                  #   maximized — affects many apps (flathub, Zen…),
│                  #   NOT our integration (the whole chain is proven
│                  #   by the maximized case). Not our bug to fix; do
│                  #   NOT add workarounds gated on maximize state —
│                  #   they become wrong the day upstream fixes it. The
│                  #   user-side fallback is BMS's STATIC blur (Mica-
│                  #   like wallpaper snapshot; works floating).
└── opencode/      # OpenCode server lifecycle, split by concern:
    ├── mod.rs     # Orchestration: OpencodeState/OpencodeConnection types,
    │              #   the `opencode_start` command (spawn `opencode serve` with a
    │              #   generated password + OPENCODE_SERVER_PASSWORD, the webview
    │              #   origin to --cors, version-pin enforcement, monitor thread
    │              #   emitting "opencode-status") and shutdown. It also
    │              #   spawns the server with LUMINA_OBSCURA_BIN set to the
    │              #   resolved Obscura sidecar path (see obscura.rs) — the
    │              #   server's environment is how the plugin inside it
    │              #   learns where its browser engine lives.
    ├── resolve.rs # Binary discovery ($OPENCODE_BIN → RESOURCE sidecar →
    │              #   dev checkout → PATH → ~/.opencode/bin) +
    │              #   resolve_resource_sidecar, the ladder the OTHER
    │              #   resource sidecars (frpc, obscura) share
    │              #   (`pub(crate)`, reached by crate::frp and
    │              #   crate::obscura): $<OVERRIDE_ENV> → resource dir →
    │              #   dev checkout → PATH, no version pin to enforce — and
    │              #   `--version` parsing. The sidecar ships as a Tauri
    │              #   RESOURCE (maps in tauri.*.conf.json) in the app's
    │              #   PRIVATE dir (/usr/lib/Lumina Code/ on Linux
    │              #   packages, Contents/Resources on macOS, install dir
    │              #   on Windows) — NEVER externalBin, whose next-to-exe
    │              #   layout becomes /usr/bin/opencode on deb/rpm (PATH
    │              #   pollution + collision with a user-installed
    │              #   opencode) and whose "next to exe" probe mistook any
    │              #   /usr/bin/opencode for the bundled sidecar.
    ├── probe.rs   # Spawn prerequisites + readiness: free_port, base64,
    │              #   generate_password, and the minimal HTTP GET that polls
    │              #   /api/session WITH auth (unknown routes serve the SPA HTML
    │              #   with HTTP 200, so the probe checks the body is JSON).
    └── reap.rs    # Orphan reaping: every spawn records
                   #   <app_data>/servers/<pid>.txt (body = port + the owning
                   #   app pid; the two-line body makes OLDER builds discard
                   #   instead of kill) and later runs kill only
                   #   provably-ours servers (cmdline check via /proc) whose
                   #   /proc PARENT is not a live app instance — the
                   #   process-tree gate is format-independent, so a sibling
                   #   window running ANY build keeps BOTH its server and its
                   #   record and two app instances coexist; dev rebuilds
                   #   strand several — two servers sharing the user's storage
                   #   cause transiently EMPTY provider reads).
```

### The CEF shell (`cef/src-tauri/`) — the second app crate

The SAME app shipped on the tauri v3 alpha line + `tauri-runtime-cef`
(bundled Chromium 152), Linux-only. It exists as a separate crate because
the dependency graphs are mutually exclusive (CEF requires tauri v3 alpha;
the webkit shell stays on v2 stable) and cargo features cannot switch
dependency versions.

- `cef/package.json` — the CLI package root (`@tauri-apps/cli` v3 alpha,
  own lockfile). The tauri CLI discovers `<cwd>/src-tauri`, which is why
  the shell must live at `cef/src-tauri` — there is no `--project` flag.
- `cef/src-tauri/src/lib.rs` — shell-only wiring: `.runtime(Cef)` (v3's
  DynRuntime — the shared modules' command signatures stay ungenericized),
  `cef_entry_point`, the `LUMINA_DEVTOOLS=1` hook. The backend modules
  (blur/notify/system/opencode/frp/obscura) are mounted **single-source** via
  `#[path = "../../../src-tauri/src/..."]` — child mods resolve relative to
  each file's own directory, so the whole `opencode/` tree comes along.
  **Invariant: the shared modules must compile under BOTH tauri majors**
  (ci-backend.yml checks both crates; a change breaking one shell fails CI).
- `cef/src-tauri/vendor/` — two local patches, both tracked for upstream
  removal (see their inline docs): `tauri-plugin-dialog` (xdg-portal path
  missing `use tauri::Manager`) and `tauri-runtime-cef` (Linux window
  dragging — the CEF browser's X child window starves gtk4-winit's
  `drag_window`; the patch sends the EWMH `_NET_WM_MOVERESIZE` message
  directly, see tauri-apps/tauri#14936).
- Distinguishing the flavors: identifier `com.iewnfod.lumina-code-cef`
  (own data + CEF profile dirs), productName `Lumina Code CEF` (desktop
  entry), `mainBinaryName lumina-code-cef` (parallel-installable with the
  webkit package). **Asset naming (live-observed v0.3.0)**: GitHub's
  release-asset upload replaces spaces with dots, so BOTH flavors' remote
  assets are dotted (`Lumina.Code_0.3.0_amd64.deb`,
  `Lumina.Code.CEF_0.3.0_amd64.deb`) even though the tauri v3 bundler keeps
  the spaces in the local filename — release tooling, PKGBUILD and spec all
  match the DOTTED names (no %20 escapes), while the IN-PACKAGE paths keep
  the spaces (`usr/lib/Lumina Code CEF/`). The v3 deb layout also moves
  the main binary to
  `/usr/share/Lumina Code CEF/` with a `/usr/bin` symlink, and its
  `Depends` list is still the bundler's static gtk3 one although the binary
  links only libgtk-4 (upstream alpha gap; AUR/COPR declare the real deps).
  The frontend detects the runtime via
  `isCefRuntime()` (`lib/platform.ts`, Linux + Chrome UA) and adapts —
  only WINDOW-level corner chrome turns off (the windowOutline inset arc;
  the opaque window's outer corners belong to the WM). The IN-PAGE
  content chrome (MaskedSurface corner clipping + the chrome-glass layer
  beneath the content) stays on under CEF: those corner cutaways expose
  an in-page layer, not the desktop, so the 拼接倒角 at the sidebar seam
  renders like the webkit shell's. One `dist/` serves
  both shells — the v2 npm `@tauri-apps/*` packages are protocol-compatible
  with the v3-alpha core (verified live; the CLI prints a version-mismatch
  notice at build time that is safe to ignore).
- `transparent: false` in its conf — the CEF webview cannot be transparent;
  window corners are the WM's native ones (hence the frontend gate).
- Path asymmetry to remember: config paths (`frontendDist`) are relative to
  the conf file's directory; commands (`beforeDevCommand`) run relative to
  the app dir (`cef/`) — hence `../../dist` vs `--dir ..`.

### The mobile app (`mobile/` + `src/mobile/`) — the desktop tree over the frp route

iOS/Android client on **stable crates.io Tauri 2** (`=`-pinned to the
desktop lock/npm versions — caret CANNOT stay on a minor, see
mobile/README.md). **v2 architecture — the desktop-tree takeover**: the
mobile app mounts the REAL desktop `App` (the whole UI tree: transcript,
composer, settings, drawer sidebar) and talks to the DESKTOP's opencode
**directly** through the server's frp route — `useOpenCode`'s
`isMobileApp()` remote branch fetches the credential from
`GET /api/frp/connect` (the account's current route id + the desktop's
opencode password) and connects to `<server>/t/<routeId>/` with
`Basic opencode:<password>`: nginx strips the prefix + rewrites Host to
`<routeId>.frp.internal`, frps routes on the Host, the desktop's frpc
pipes to 127.0.0.1 (spike-verified: SSE streams through with
sub-microsecond overhead; repeatable `--cors` origins let the preflight
through). The branch also owns the remote HEALS and the DESKTOP-ONLINE
GATE (liveness-first connect): the credential exchange succeeds even
with the desktop's frpc down, so the data path is probed
(listSessions, 5s retry; a 401 = password rotated → re-fetch
credentials and rebuild, else the probe loops) BEFORE the app flips to
connected — an unreachable desktop renders the welcome screen's status
line as an i18n error (BackendStatus error reason → App.tsx's
CONNECTION_ERROR_TEXT key map) while the retry loop waits, so a
re-opened signed-in app never lands in a silently broken surface; the
login screen does NO desktop pre-flight of its own (both entries and
re-opens share this one gate). Post-connect: SSE reconnects re-seed
every tracked session (the mobile-network heal) and a 30s credential
watch handles a 401 (desktop restarted → password rotated) by
re-fetching the connect info, rebuilding client + stream and reseeding
— the watch then KEEPS LOOPING (one-shot heals used to strand a SECOND
rotation on an SSE loop retrying stale credentials forever,
live-observed 2026-11-18).
The v1 custom screens (SessionList/Session/ComposerBar/ActivityPanel)
are DELETED; only LoginScreen + the kv gate remain under
src/mobile/ (kv.ts now only plants the __LUMINA_MOBILE__ flag and
awaits initPersistedState before importing the app — the old ArkWeb
localStorage shim is gone, replaced by tauri-plugin-store's invoke
channel; the Rust shell's kv_load/kv_set were removed with it).

The route's other halves: **server** `server/src/lib/frp.ts` +
`server/src/app/api/frp/**` (config / routes / connect — the credential
exchange over the `frp_routes` table, one CURRENT route per user with
fresh-route takeover; config also serves the CONTROL-CHANNEL WebSocket
ride `LUMINA_FRPS_CONTROL` → `{control:{host,port,secure}}` — CF-fronted
deployments MUST set it: Cloudflare passes only HTTP(S) and cuts frp's
raw TCP frame at the edge) + the frps container (server/deploy/frps.toml,
mounted by docker-compose: host ports are a contiguous block — 14600
web / 14601 the frpc control channel / 14602 the HTTP vhost (BOTH
published loopback-only by default — the control channel rides nginx's
`location = /~!frp` WebSocket upgrade (frp 0.71.x dials that exact path
with `transport.protocol = "wss"`, frps accepts ws on bindPort natively —
spike-verified); unset LUMINA_FRPS_CONTROL reverts to the legacy direct
TCP mode, which needs 14601 published publicly)); **desktop**
`src-tauri/src/frp.rs` (frpc child lifecycle, the opencode.rs pattern)
driven by `src/hooks/useServerFrp.ts` (AppBody, gated by the Server
settings' 远程访问开关 — registers the password + heartbeat, derives
the local port/password from the OpenCodeBackend handle) +
`scripts/fetch-frp.mjs` (the pinned frpc resource sidecar — mirror-
aware + sha256-verified; frpc 0.71.1 runs against the compose's
0.71.0-alpine frps — cross-version verified, see §1's version note).
The opencode password DOES live on the server now — a
deliberate trust-model change, documented in server/README.md.

Mobile chrome decisions live in the DESKTOP tree keyed off
`isMobileApp()` (lib/platform.ts — the window flag kv.ts plants before
the app bundle imports): sidebar → TitleBar-hamburger DRAWER (the only
session navigation), the stats panel mounted as an ALWAYS-OVERLAY over
the conversation (mobile.css widens the expanded panel to span the row;
the wide-row flex-sibling tier stays desktop's), SidebarResizer not
mounted, the Server
settings tab mounting as the app's ACCOUNT page (server address + sign
out — see ServerSettings' mobile branch), TitleBar's window controls
hidden. mobile.css carries the
narrow-layout adaptations + the login card — html/body get NO colors
(splash-era inline colors poison the app tree's inherited text) — plus
the settings page's second-level PAGE animations (.lum-m-page-in/-out,
the push/pop over the category list; see SettingsPage).
TABLET MODE splits that flag's two jobs (hooks/useLayoutMode.ts): the
LAYOUT half of those decisions (drawer, resize seam, settings
navigation, modal shape, welcome cluster, mobile.css's phone
adaptations via #root[data-lum-layout]) reads usePhoneLayout() instead
and resolves to the DESKTOP chrome on tablet-class screens (auto =
Material 600px shortest-side breakpoint; user-pinnable in General →
Layout — phone / auto / tablet), while the DEVICE/connection half
(remote frp-route opencode, system-back stack, hidden window controls,
touch delete surfaces, soft-keyboard focus guard, touch composer
height) stays on isMobileApp() regardless of layout — a tablet in
desktop layout still connects to the DESKTOP's opencode remotely.

- **Frontend = second vite entry**: `mobile/index.html` → `src/mobile/`
  (config `mobile/vite.config.ts`, port 1421, outDir `dist-mobile/`).
  main.css declares an explicit `@source` — Tailwind v4's content
  detection follows the VITE ROOT (mobile/), so without it the desktop
  tree's utilities silently drop out of the bundle.
- **beforeBuildCommand runs at the REPO ROOT** (`pnpm run build:mobile`).
- `gen/android`/`gen/ios` are committed project sources. iOS init/build
  needs macOS; Linux covers `pnpm build:mobile` +
  host/`aarch64-linux-android` `cargo check` only.
- **App icons: the master export is `mobile/src-tauri/icons/icon.png`
  (1024×1024)** — made from the designer's largest export (the
  2026-11 set: 5116×5116 `Code Icon.png`; the 2026-09 set was
  `Code Icon@3x.png`, 3837): Lanczos downscale to 1024, then **trim
  the transparent margins and scale the content back to the FULL
  canvas** (`magick src -filter Lanczos -resize 1024x1024 -trim
  +repage -resize 1024x1024`). The trim is load-bearing: the 2026-11
  export ships ~11%-per-side transparent margins (content bbox 77%),
  and an un-trimmed master renders as an icon floating inside a hollow
  ring of the layered background plate on device (live-observed on
  Mate 80 Pro; the 2026-09 set was 90% and passed). Both the ohos
  foreground (master AS-IS, gen-ohos-icons.mjs) and the tauri-CLI
  android foregrounds inherit the fill ratio from the master. Never
  re-render `src/assets/icon.svg` yourself and never let the CLI's
  512 re-encode become the master (the gen script
  git-restores icons/ after each run — the 1024 master must stay
  committed or reruns will silently drop it back to the old design). Desktop + CEF
  icon sets are committed as exported (512 era). The ANDROID half
  (`gen/android` res) is NOT covered by `tauri android init` — init
  plants the tauri template's own mipmaps; regenerate them from the
  master with `pnpm gen:app-icon` (= `tauri icon` run from mobile/,
  then git-restore icons/ + drop the CLI's untracked desktop-only
  extras). tauri-cli ≥2.11 writes
  `mipmap-anydpi-v26/ic_launcher.xml` +
  `values/ic_launcher_background.xml` itself and never the ROUND
  adaptive twin — `ic_launcher_round.xml` is hand-kept next to it
  (manifest carries `android:roundIcon`). The template's leftover
  green-grid background / android-robot foreground drawables and
  purple/teal colors were deleted (unreferenced, trap hand-wiring).
  The OHOS half (`gen/ohos` res) is covered by NEITHER `tauri icon`
  NOR any init — DevEco's template icons ship unless replaced:
  `pnpm gen:ohos-icons` (scripts/gen-ohos-icons.mjs, system
  ImageMagick) regenerates the layered pair (foreground = the master
  as-is, background = its average base color) + the 144px startIcon
  into both AppScope and entry, outputs committed (the gen:icons
  doctrine; a dedicated mobile icon design may later add content
  scaling in the script).
- **The soft keyboard is handled NATIVELY, never in CSS/JS**:
  MainActivity's insets listener pads the content view with
  `max(bars.bottom, ime.bottom)` — under targetSdk 35+ edge-to-edge the
  system does NOT resize the window for the IME at all, so without the
  ime() insets the composer sits behind the keyboard. Deliberately NO
  `WindowInsetsAnimationCompat` per-frame sync (live-observed 2026-10-17:
  per-frame padding resizes the WebView per frame, and WebView resizes
  lag their compositor — the surface buffer scales between frames and
  the whole layout flickered between final and mid-animation states);
  the padding applies once when the IME settles — a single clean jump.
  The manifest's `adjustResize` serves
  only pre-35 devices (it kills adjustPan, which would stack a
  whole-window pan on top of our padding); on 35+ it is ignored. The
  page needs zero JS: the composer's column flow is pure CSS and
  useTranscriptScroll's ResizeObserver re-pins the transcript on the
  shrink. Deliberately NO visualViewport/`--lum-kb` web fallback —
  Android-native is authoritative and the only live platform (a web
  fallback would be untested code; revisit when iOS/ohos resumes).
- **The safe-area bands' background is NATIVE and chrome-synced**: the
  edge-to-edge insets listener pads the content view, so the status /
  nav-bar bands are painted by the Android WINDOW background — the
  theme's `windowBackground` = `lumina_window_bg` (values/values-night
  `colors.xml`, #f0f0f0 / #282828 — NOT the raw chrome bases but their
  GLASS-SURFACE EQUIVALENTS: the chrome the bands adjoin renders as the
  glass tint over the base, derived by lib/glass.ts's
  `glassSurfaceEquivalent` from lib/theme.ts's LIGHT_BG #fafafa /
  DARK_BG #1a1a1a — keep the derivation, not just the values, in
  sync), plus the v31 splash override so the launch never flashes a
  foreign color. Because the manifest swallows the uiMode config
  change, `MainActivity.onConfigurationChanged` re-applies the
  background AND the system-bar icon appearance (enableEdgeToEdge sets
  it once; a day→night switch would otherwise leave dark icons on the
  dark bands). ALSO: enableEdgeToEdge leaves the nav-bar CONTRAST
  ENFORCEMENT on for its default auto() style while hardcoding the
  status-bar twin to false (bytecode-verified, activity 1.10.1
  EdgeToEdgeApi29) — the system would paint a semi-transparent scrim
  over the transparent navigation bar, covering the windowBackground
  (live-observed: bottom band reading ~#fefefe next to a correct
  #f0f0f0 top band), so MainActivity onCreate explicitly sets
  `isNavigationBarContrastEnforced = false` (API 29+). The in-app theme
  preference can disagree with the
  system theme (the static resource follows the system, the chrome
  follows the preference), so the resolved base is PUSHED from the
  frontend: MainActivity's `onWebViewCreate` injects
  `window.__luminaNative` (a JS interface — trusted local content only)
  and InnerApp's effect calls `setChromeBackground(glassSurfaceEquivalent(effectiveBg), dark)`
  (deps include systemTheme so a manual override re-wins after every
  system switch); desktop/CEF have no such object and no-op.
- **The system back gesture closes page levels, not the app**:
  MainActivity overrides `handleBackNavigation = true` (TauriActivity
  hard-disables wry's built-in OnBackPressedCallback routing — back
  would finish the activity outright, i.e. exit on ANY back). Re-
  enabled, wry maps back to the WEBVIEW HISTORY (`canGoBack() →
  goBack()`, else the default finish at the root — the Android
  convention), and the frontend's back-level stack
  (lib/backStack.ts + hooks/useBackLevel.ts) keeps one {lumId}
  history entry per open level: modals (the Modal primitive),
  the settings second-level page, the drawer, popover menus (the
  PopoverMenu primitive) and the expanded stats overlay all close on
  back; desktop is untouched (the hook is isMobileApp-gated, Escape
  paths stay). HarmonyOS drives the SAME semantics through its own
  native gate: the @Entry page is LuminaPage (gen/ohos
  .../pages/LuminaPage.ets — a port of the @ohos-rs/ability
  DefaultXComponent assembly, mounted via RustAbility.defaultPage =
  false + EntryAbility.loadContent, the HAR's custom-page extension
  point), whose onBackPress maps `accessBackward() ? backward() :
  false` — accessBackward is ArkWeb's canGoBack (pushState entries
  count), backward() is history back → popstate, and false at the
  root runs the system default (move to background, the HarmonyOS
  convention; no Rust or frontend changes — wry's ohos
  can_go_back/go_back are empty stubs and the Web component's legacy
  onBackPressed event no longer exists in current SDKs). iOS
  edge-swipe is FUTURE work: wry 0.55 has
  `with_back_forward_navigation_gestures` but tauri 2.11 does not
  expose it (would need a vendored patch, plus a macOS build host);
  the history-based frontend half already works for it as-is.
- **HarmonyOS is RUNNING on the `feat/mobile-ohos` branch** (merged back
  into master 2026-11-02): the v2 desktop tree renders natively on
  device (Mate 80 Pro, API 26) — sign-in → frp route → session list
  all live, dev AND embedded loads both verified. The branch-patch
  line: tauri `=2.11.5` + the official `feat/open-harmony`
  `[patch.crates-io]` quartet + vendored openharmony-ability AND
  vendored tao (see mobile/src-tauri/Cargo.toml). Two load-bearing ohos facts: the ohos
  targets are `target_os "linux"` + `target_env "ohos"` (every ohos
  cfg keys on target_env), and the plugin set is SPLIT per target —
  ohos resolves with store+opener ONLY (tauri-plugin-log SIGABRTs on
  ohos init, never re-add; os/dialog/notification are excluded from
  the ohos graph and their capabilities live in capabilities/ohos.json
  under the `openHarmony` platform tag). plugin-os's js platform()
  reads a plugin-injected global SYNCHRONOUSLY — lib/platform.ts
  guards it (absent plugin = not-macos/not-linux; the unguarded read
  white-screened the app at InnerApp's first render). FIVE device
  fixes (2026-11-02, live-diagnosed via the CDP channel below): the
  launcher name read the entry module's template placeholder
  "label" (EntryAbility_label in entry's string.json — the desktop
  shows the ABILITY label, not AppScope's app_name); the icons were
  DevEco template defaults (see gen:ohos-icons above);
  persistence died SILENTLY — the feat/open-harmony tauri resolves
  paths through the DESKTOP (dirs/XDG) resolver on ohos, so
  app_data_dir landed at $HOME/.local/share (read-only on device)
  and every plugin-store save hit EPERM while load "succeeded",
  which the frontend's persistedStore read as a healthy file
  backend (writes failed fire-and-forget, no log plugin to tell).
  The bridge: EntryAbility.onCreate passes this.context.filesDir/
  cacheDir to a `set_sandbox_dirs` napi export (mobile lib.rs) that
  sets XDG_DATA/CONFIG/CACHE_HOME at the sandbox — dirs re-reads
  the vars per call and the store resolves lazily, so no tauri
  patch is needed (keep the bridge after upstream fixes ohos paths;
  it is then a no-op pointing at the same dirs);
  the SHELL WINDOW BACKGROUND was DevEco template white/black —
  start_window_background is now #F0F0F0/#282828 (the same
  glassSurfaceEquivalent pair Android's lumina_window_bg carries),
  and EntryAbility re-applies setWindowBackgroundColor on
  onConfigurationUpdate (AFTER super — RustAbility forwards the
  call into the Rust lifecycle); the __luminaNative
  setChromeBackground JS bridge has NO ohos twin (javaScriptProxy
  must attach to the Web component inside the @ohos-rs/ability
  HAR), so the ohos shell follows the SYSTEM theme only; and the
  WEB FRONTEND never saw system dark mode at all — tao's ohos
  backend hardcodes Window::theme() to Theme::Light and drops
  colorMode from ConfigChanged, while the frontend's useSystemTheme
  reads tauri's window.theme()/onThemeChanged. Fixed by VENDORING
  TAO (mobile/vendor/tao, the openharmony-ability pattern; two
  LUMINA-marked changes — re-apply when bumping the branch):
  theme() reads app.config().color_mode, and ConfigChanged emits
  WindowEvent::ThemeChanged on real dark/light transitions;
  EntryAbility additionally seeds the initial configuration by
  calling this.onConfigurationUpdate(this.context.config) at the
  end of onCreate (the system only delivers it on CHANGES — a cold
  start into an already-dark system would otherwise read NoSet
  forever). The SYSTEM BACK gesture (2026-11-02): the stock @Entry
  page inside the @ohos-rs/ability HAR has no onBackPress, so back
  fell through to the OS default; fixed via the HAR's custom-page
  extension point (RustAbility.defaultPage = false + a
  DefaultXComponent port, pages/LuminaPage.ets, whose createWebview
  pre-creates and remembers each native WebviewController through
  WebviewInitData.controller) — onBackPress maps accessBackward()?
  backward() : false, the handleBackNavigation twin (see the mobile
  back-gesture bullet above). Frontend debugging on device: the ArkWeb DevTools
  channel (hdc fport 9222 + CDP — hilog shows no JS exceptions).
  Full resume record + toolchain pitfalls: mobile/README.md's
  HarmonyOS section.

### lumina-code-server (`server/`) — the self-hosted companion server

A pnpm WORKSPACE MEMBER (`pnpm-workspace.yaml` lists `server/`; the
desktop app stays the root package) — a single Next.js App Router
application = **user system + web management UI + remote-access
credential exchange**, backed by ONE SQLite file (better-sqlite3, no
ORM — the queries are a screenful; DDL lives in
`server/src/db/schema.ts` with additive `MIGRATIONS` applied at
startup). Deployed as two Docker services (docker-compose.yml): the
Next.js app (pulls the CI-published `iewnfod/lumina-code-server:latest`
— see docker-server.yml above; `server/Dockerfile` builds it from a
source checkout) + the frps container (`fatedier/frps`, config
`server/deploy/frps.toml`). TLS/组网 is the user's affair (reverse
proxy — see `server/README.md`, which also carries the REQUIRED nginx
`/t/` location for remote access).

ARCHITECTURE — the FRP DIRECT ROUTE (migrated 2026-10, replacing the
relay/mirror model): the agent NEVER runs on the server and NO session
content crosses it anymore. Desktop Lumina Code keeps its local
opencode + local files; while remote access is enabled its frpc holds
an outbound pipe to frps, and the server's whole data-plane job is the
CREDENTIAL EXCHANGE — the desktop registers (and heartbeats) its
current opencode password + route id (`frp_routes`, one CURRENT row
per user; a fresh route id from a second desktop takes over
wholesale), and mobile clients fetch both via `GET /api/frp/connect`
to connect straight to the desktop. The frps auth token is shared
among all accounts and the opencode password lives on the server —
both accepted for the self-hosted single-operator model, documented in
server/README.md. The legacy mirror/relay tables (sessions/messages/
diffs/relay_prompts) stay in the DDL for downgrade safety but have no
code paths.

```
src/
├── db/            schema.ts (DDL + row types + meta-tracked migrations),
│                  db.ts (createDatabase/getDb singleton on globalThis —
│                  Next HMR re-imports must share one connection; WAL +
│                  foreign_keys pragmas; LUMINA_DATA_DIR, default ./data)
├── lib/           pure-ish core + vitest coverage:
│   ├── auth.ts    argon2id (via @node-rs/argon2, no node-gyp) +
│   │              opaque device tokens (`lum_…`, only sha256 stored;
│   │              returned exactly once). FIRST registered user becomes
│   │              admin. login() verifies against a cached DUMMY hash
│   │              for unknown users so timing never reveals usernames.
│   │              tokenFromRequest accepts Bearer OR the httpOnly
│   │              `lumina_session` cookie — ONE credential mechanism
│   │              for API clients and the web UI alike. login()'s
│   │              optional label (sanitized by sanitizeTokenLabel —
│   │              blank/control-char/capped, vitest-covered) names the
│   │              token in the account page: clients send their device
│   │              label ("desktop (myhost)"/"mobile (Pixel 9)"), the
│   │              web console signs in as "web", default "login".
│   ├── rateLimit.ts  in-memory fixed-window limiter (login endpoint;
│   │                 per-instance by design; heavier protection = the
│   │                 reverse proxy's job)
│   ├── frp.ts     the credential-exchange core: frpServerConfig
│   │              (LUMINA_FRPS_* env → bind port + shared token),
│   │              registerFrpRoute (mint/refresh/takeover over the
│   │              frp_routes table — hex-only route ids that nginx's
│   │              `[A-Za-z0-9_-]+` capture and frp's proxy names both
│   │              accept), getFrpConnect (the mobile's read side)
│   │              + THE TRAEFIK half: traefikDynamicConfig/
│   │              parseVhostUrl (pure, vitest-covered) behind GET
│   │              /api/frp/traefik — a Traefik HTTP-PROVIDER
│   │              endpoint that serves one router + strip/host
│   │              middleware pair per registered route (shared
│   │              frps-vhost service, flushInterval 1ms for SSE).
│   │              WHY a provider: Traefik cannot inject a
│   │              PATH-DERIVED value into the Host header (its
│   │              header rewrites are static), so the nginx-style
│   │              `/t/<routeId>/` capture moves to the one party
│   │              that knows the current ids — Traefik polls (new
│   │              routes appear on the next poll; outages keep the
│   │              last payload). Optional LUMINA_TRAEFIK_TOKEN gates
│   │              the endpoint (Bearer), LUMINA_FRPS_VHOST_URL sets
│   │              the service's upstream URL from Traefik's vantage
│   │              (loopback default, `http://frps:7100` in-compose).
│   ├── settings.ts  the MULTI-CLIENT SETTINGS SYNC core: the per-user
│   │              authoritative KV (synced_settings, PK(user_id,key))
│   │              behind GET/PUT /api/settings. getSyncedSettings +
│   │              putSyncedSettings with a key whitelist (mirrors the
│   │              frontend's SyncedKey — plugin options, model
│   │              visibility, session pins, the daily/dev appMode +
│   │              modeSwitcherVisible pair) and a 64KB value ceiling; the
│   │              server stamps updated_at ITSELF (LWW order + freshness
│   │              — client clocks are never compared). Deliberately NO
│   │              revision/CAS gate: a PUT is an intentional overwrite
│   │              (see the frontend twin's rationale). Values are
│   │              plaintext JSON (the frp-password trust model).
│   │              vitest-covered (settings.test.ts).
│   └── pageAuth.ts    cookie-side guard for protected pages
├── app/
│   ├── actions.ts    no-JS server actions (login/register/logout/
│   │                 changePassword/admin maintenance) — plain <form>
│   │                 posts, errors via ?error= redirects; every action
│   │                 re-checks auth from the cookie
│   ├── login|register/  public auth pages
│   ├── (protected)/     the console shell (layout redirects to /login):
│   │                 / overview — ROLE-SCOPED (a regular user sees ONLY
│   │                 their own desktop's route + state, never other
│   │                 users' route ids or server counts/paths; admin
│   │                 keeps the full counts + frps state + last route
│   │                 heartbeat view; listFrpRoutes' userId filter is
│   │                 the data half), /users admin
│   │                 management (disable/enable + reset password; you
│   │                 cannot disable yourself), /account (password +
│   │                 device-token revocation)
│   └── api/         auth (register/login/me/logout), tokens (list/
│                    revoke; admin may inspect others), admin/users
│                    (GET/PATCH), frp (config / routes / connect), settings
│                    (GET/PUT — the multi-client settings sync)
└── middleware.ts   CORS for /api/* (webview origins fetch cross-origin
                     with a bearer header; blanket origin allowance is
                     safe because no cookies ride the API path) +
                     preflight answering

Desktop half: `src/opencode/serverConnection.ts` (the connection
persistedStore `"lumina-code:server-connection"` + LuminaServerApi —
the OpenCodeBackend pattern applied to the companion server; token lives in
the app's state/state.json (lib/persistedStore.ts over
tauri-plugin-store; migrated from the webview's localStorage), revocable
from the web console; the store
shape is {url, token, username, remoteEnabled, frpRouteId?} with
legacy `tunnelEnabled` migrating into remoteEnabled on read.
deviceLoginLabel — the LOGIN's device label: the client kind plus the
device name (desktop = plugin-os hostname(), mobile = the Android
bridge's Build.MODEL via `__luminaNative.deviceName()`, MainActivity;
meaningless readings like Android's "localhost" filter out), falling
back to the bare kind — feeds LuminaServerApi.login's label param;
needs `os:allow-hostname` in every shell's capabilities, which
`os:default` deliberately withholds) and
`src/hooks/useServerFrp.ts` (the engine, mounted once in AppBody:
fetches /api/frp/config, registers the local opencode password —
derived from the OpenCodeBackend handle's Basic authorization — with a
5-minute heartbeat, supervises the frpc sidecar through the Rust
frp_start/frp_stop commands, and re-runs whenever the local opencode
handle changes [restart = new port + password]; failures log + retry
every 30s — remote access never blocks or degrades the local app).
The engine mirrors every phase into `src/opencode/frpStatus.ts` —
the route's LIVE status as a module store (the sessionStopping
pattern, NOT persisted): off / starting / running / retrying /
unavailable (server has no frps) / exited / error, read by
ServerSettings' connection row; Rust's frp-status "exited" (frpc
process died) also reconnects there on the retry cadence — frpc's
loginFailExit=false only retries the CONNECTION inside a live
process, a dead one needs the engine to restart it (frp_start is
idempotent; its internal stop does not emit, so no self-trigger
loop).
The Rust half is `src-tauri/src/frp.rs` (see the backend map).
LuminaServerApi carries the full surface (auth + frp config/register/
connect) — ONE client for every consumer; its TRANSPORT is the Rust
`lumina_request` command (src-tauri/src/lumina_http.rs — reqwest with
proxies off; the webview fetch path proved unusable on proxy-fronted
networks, see that module's header), so login/settings/frp engine all
bypass the browser network stack; `src/opencode/
mobileConnection.ts` is the MOBILE app's own connection store (login
screen ↔ useOpenCode's remote branch).

Scripts (root): `pnpm server:dev|build|test|typecheck`; CI:
`.github/workflows/ci-server.yml` (vitest + next build). Server tests
are vitest (its own runner — the desktop keeps node:test); they invoke
route-level libs directly with :memory: databases.

---

## 3. Design Principles

### 3.1 Layering — one direction of dependency

```
backend/ (the contract: types, events, `Backend`)  ←  opencode/ + lib/  ←  hooks/  ←  components/  ←  App
        ↑ implemented by backend/opencode/ — the OpenCode adapter, the ONLY code that knows the wire
```

- `lib/`, `opencode/messageStore.ts` and `opencode/pendingCommands.ts` are
  pure: no React, no JSX. Pure
  modules are what `pnpm test` can load (node:test + type stripping, no
  bundler) — keep new logic testable by keeping it there.
- `opencode/` is the only layer that uses the backend, and it does so
  exclusively through the `Backend` contract (`src/backend/backend.ts`).
  OpenCode itself — its endpoints, envelopes and quirks — lives in exactly
  one place, `src/backend/opencode/`; nothing else imports its transport
  (`src/backend/boundary.test.ts` enforces it, §3.6). Components never
  `fetch()` the backend directly — they consume the context split
  (`useConnection` / `useCatalog` / `useSessionData` and friends) or go
  through the `use*` hooks.
- `src/backend/` (outside the adapter) is a LEAF: it imports its own files,
  React and nothing from `opencode/`, `hooks/` or `components/`. A new
  backend capability is a method on `Backend`, implemented in the adapter —
  never an import of the adapter from the domain layer.
- `hooks/` may import `lib/` and `opencode/`, never `components/`.
- `App.tsx` owns the connection and distributes it through the providers
  (Connection → Catalog + SessionData); AppBody below them is a consumer
  like any other.

### 3.2 Single Source of Truth (no duplication)

- **Backend access** → only through the `Backend` contract
  (`src/backend/backend.ts`) or the bus (`subscribe` +
  `messageStore.applyEvent`), typed with `src/backend/types.ts` and
  `events.ts`. Never a second client, and never let a wire shape reach the
  domain layer: OpenCode's endpoints and quirks belong in
  `src/backend/opencode/` alone (`docs/BACKEND_CONTRACT.md` is the
  reference). Components never `fetch()` the backend directly — the handle
  flows from App's useOpenCode through the CONTEXT SPLIT
  (ConnectionProvider in `backend/connectionContext.tsx`; CatalogProvider /
  SessionDataProvider in `opencode/*Context.tsx`), and data arrives via
  their `use*` bindings or the use* hooks underneath.
- **Platform checks** → `lib/platform.ts`. **Glass/backdrop-filter** →
  `lib/glass.ts` only (inline `backdrop-filter` breaks the Linux fallback).
  **Button springs** → `lib/motion.ts` (everything else is CSS, §3.7).
  **Color math** → `lib/color.ts`.
  **Surface colors** → `useColors()` (`hooks/colors.tsx` context; App is
  the only `useSurfaceColors(bg)` derivation — don't hand-mix variants in
  components).
  **File-type icons** → `lib/fileIcons.ts` (never hand-roll per-extension
  icon tables; regenerate assets via `pnpm gen:icons`).
- **Hover hints** → `components/ui/Hint.tsx` when a hover hint is truly
  needed. Native `title` attribute tooltips are BANNED everywhere — the
  OS-drawn box doesn't follow the app's surface language (e.g. the stats
  panel's todo rows carry no tooltip at all; the row text is the content).
- **Chrome buttons** → `components/ui/IconButton.tsx`. **Dropdowns** →
  `PopoverMenu`. **Rounded chrome clipping** → `MaskedSurface`.
- **Maximized / paddingOffset** → computed once in `App`, passed as props.
  Children must not re-derive them.
- **User-visible strings** → `useI18n()` with a TranslationKey. Add the key
  to `i18n/en-us.ts` (and preferably `zh-cn.ts`) in the same change — raw
  strings in JSX are wrong even for "temporary" copy.
- **Cross-restart state** → `lib/persistedStore.ts`'s `createPersistedStore`
  (one factory: own key per preference, read/write/eq callbacks, never
  throws, logging + same-value short-circuit built in; medium =
  tauri-plugin-store's `state/state.json` under the app data dir — see
  the factory's initPersistedState + migration). The session-flow
  ui-state keeps its `lib/persist.ts` (`loadState`/`saveState`) wrapper.
  Don't hand-roll another store implementation or introduce a second
  persistence mechanism.

Rule of thumb: **if you are about to copy-paste >10 lines from another
file, stop and extract.**

### 3.3 App-level flow facts (easy to break by accident)

- **There is no empty-session view.** A session is created server-side only
  on the first send (`useSessionFlow`'s `sendFirst`); before that the
  welcome screen holds the composer with staged
  `pendingModel/pendingAgent/pendingDirectory`,
  seeded from the last run via `lib/persist.ts`. Changing the project
  directory pre-session stages the choice; inside a conversation-less
  session it drops the empty session and returns to the welcome screen.
- **The message store must outlive ChatView.** Switching away from a
  streaming session and back must not lose deltas (the server snapshot
  carries "" for mid-flight parts). Any change to
  `useSessionMessages`/`messageStore` needs this regression in mind — it's
  covered by `messageStore.test.ts`; run it.
- **Optimistic UI has an undo path.** Slash-command submissions stamp the
  compact form (`prepareCommandSubmission`) and fall back to a plain prompt
  if the command is rejected; busy ids end via events must not be
  resurrected by the active-sessions seed. When adding optimistic patches,
  handle the race the same way.
- **The window is created hidden** (`visible: false` in tauri.conf.json)
  and shown after first paint in App — keep heavy work out of the first
  render path.

### 3.4 Naming & style

- 4-space indent; imports carry explicit `.ts`/`.tsx` extensions
  (`allowImportingTsExtensions`, bundler resolution).
- React hooks: file `hooks/useFoo.ts` (or `opencode/useFoo.ts` for the
  server domain), export `useFoo`. Pure modules export named functions.
- Tests are colocated `*.test.ts` next to the module (only pure modules are
  testable this way — see §3.1).

### 3.5 Logging

One logger: Rust `tauri-plugin-log` writes the rotating
`lumina-code` log file and mirrors to the webview; the frontend's
`@tauri-apps/plugin-log` feeds the same file. Rust uses `log::{debug, info,
warn, error}`; the frontend imports from `@tauri-apps/plugin-log`.

- **Never `console.*`** in app code (it doesn't reach the log file; the one
  existing `console.warn` in `streamServerEvents`' retry loop is legacy,
  don't copy it).
- **Every async operation and error path logs its outcome.** `.then()` with
  no `.catch`, silent `let _ =`, and swallowed rejections are forbidden.
  Follow the existing pattern: `.catch((e) => error(\`…: ${e}\`).catch(() => {}))`
  — the inner `.catch` guards the logger itself.
- Levels: `error` unrecoverable, `warn` degraded fallback, `info` lifecycle
  events a user could correlate, `debug` detail. Don't log hot paths
  (per-delta, per-render).

### 3.6 Tests

`pnpm test` runs node:test over `src/**/*.test.ts` and `src/**/*.test.js`
— pure-logic modules only (message reducer, run-footer collection, usage
math, transcript folding, form answers, session grouping, path display,
tool metadata). The `.test.js` glob exists for one resident:
`src/plugins/luminaTools.test.js`, which imports the PLUGIN source's
named exports directly (plain ESM, no top-level imports — node loads it
without a bundler; tsc/vite never touch .js, tsconfig has no allowJs).
The plugin's pure helpers (slug/naming/document composition/stored-zip)
and its fs-touching plan-document writers (against temp dirs) live under
test there. New pure logic
that matters (reducers, collectors, mapping) belongs in a pure module WITH
a colocated test; UI wiring is verified by `pnpm build` + running the app.
Two more guards ride the same runner: `src/backend/boundary.test.ts` (the
import boundary of §3.1 — nothing outside the adapter touches OpenCode's
transport, and only the allowlisted host-specific files import its public
entry) and the OpenCode adapter's own tests
(`src/backend/opencode/openCodeBackend.test.ts`, which script the
transport's `fetch` — no network). A pure helper that needs a few backend
methods takes a `Pick<Backend, …>` slice, so its test fake is
compiler-checked against the contract instead of cast.
The Rust side currently has no test suite — keep it thin enough not to
need one, and extract anything that grows logic into the frontend's pure
layer instead.

---

### 3.7 Motion & layout — CSS first, browser owns the numbers

The app's animation system is the CSS utility classes in main.css; JS
never runs per frame and never measures/pins/synchronizes layout.

- **Entrances/exits are CSS keyframes**: `.lum-enter` (fade + rise),
  `.lum-fade` (tall panes), `.lum-pop`/`.lum-pop-exit` (modals, menus),
  `.lum-row-exit` (list rows: grid-rows height collapse) and its ENTRANCE
  mirror `.lum-row-enter` (grid-rows 0fr→1fr unfurl — a row appended to a
  surviving list reveals top-to-bottom while every content-driven
  container around it grows along; gated by `rowEnteringKeys` so bulk
  history stays instant). RollingTitle's
  drum is the framer exception below. Exit animations that must keep the
  element mounted go through the EXIT ENGINE
  (`components/ui/ExitPresence.tsx` — `ExitPresence` for single
  surfaces, `ExitList` for rows): CSS animates, the engine removes the
  element from the DOM when the exit animation/transition actually ends
  (event-matched; a fallback timer guards canceled animations), under an
  app-wide exit budget (lib/exitGate.ts) so bursts skip the
  choreography instead of dropping frames — fold-body holds are
  budget-EXEMPT (`budget={false}`: the container animates, the held
  children cost nothing). The hold must START DURING RENDER (the
  engine detects the present edge render-time) — starting it in a
  post-commit effect leaves a one-frame hole where the element is
  already gone.
- **Height animations are the `.lum-fold` grid pattern**
  (`grid-template-rows: 0fr ↔ 1fr`, toggled via `data-open`): the
  browser interpolates the real content height. An element that MOUNTS
  already open renders instantly (no post-mount style change ⇒ no
  transition) — history never animates, live toggles always do.
  **Fold bodies mount CONDITIONALLY** — children render only while open,
  held through the collapse transition by `ExitPresence` (~300ms,
  timer-driven: the grid transition's target is the fold container
  above the held content), then unmount. Fold bodies are the app's
  biggest subtrees (whole git-diff views, terminal output); keeping
  them mounted while collapsed once produced 20k+-node DOM trees and
  froze rendering. Never render a fold's children unconditionally.
- **Animations that affect siblings ride real layout**: an in-flow box
  transitioning `width` (`.lum-stats`) reflows its flex siblings frame
  by frame; `position: absolute` floats out of flow instead of being
  pushed. Never compensate with JS measurements.
- **Responsive width logic is container queries**, not JS: App's
  conversation row (`.lum-row`, `container-type: size`) is the query
  context for the column cap/gutters (`.lum-column`) and the stats
  panel's flow-vs-float (`.lum-stats`). No ResizeObserver, no
  surfaceSize props.
- **framer-motion survives ONLY as the button hover/tap spring**
  (`whileHoverTap`/`springSnappy` in lib/motion.ts) — micro-interactions
  on button primitives, nowhere else — **plus ONE sanctioned exception**:
  RollingTitle's drum roll (`titleRoll` + AnimatePresence
  `mode="popLayout"`), because the effect needs the DEPARTING text pinned
  at its measured spot while both spans turn as one cylinder — an
  exiting-element pairing CSS keyframes can't express (a CSS port lost
  the roll-out half and was reverted). Do not reintroduce AnimatePresence,
  layoutId flights, or variant systems anywhere else.
- **Hover washes are one class**: `.lum-wash` reading the provider-seeded
  `--lum-wash` var (App sets it from SurfaceColors); local overrides
  re-declare the var on the element. Never invent another per-site
  `--lum-*-hover` variable.

### 3.8 Visual surfaces & tokens — the unified style system

Every styled surface derives from ONE token set (main.css `@theme` +
`:root`) plus the runtime palette (`useColors()` / SurfaceColors). The
rules below are what "looks like Lumina Code" means; deviations are bugs.

**Surface families** — a surface picks a FAMILY, which fixes its
background, border, shadow and radius tier together:

| Family | Background | Border | Shadow | Radius | Members |
|---|---|---|---|---|---|
| Elevated (floats over everything) | `var(--color-elevated)` | `colors.glassBorder` | `colors.elevationShadow` | `md`/`lg`/`xl` by size | Modal, PopoverMenu, InputSuggestions, stats panel, the HeroUI tooltip (via the `.tooltip` CSS override) |
| Recessed (in-flow cards over content) | `colors.recessedBg` | `colors.glassBorder` | none | `sm` (bodies) / `lg` (cards) | composer, request cards, tool/subagent output bodies, run-footers' edits card, settings fields, BodyBox |
| Accent (identity bubbles) | `colors.accentOverlay` | none (edit ring: `focusRing`) | none | `lg` | the user message bubble |
| Chrome glass | `glassSurface()` (lib/glass.ts) | `windowOutline` | — | `lg` (window) | window frame, title bar, sidebar |

**Radii** — five tiers, semantic mapping (never write pixel radii):
`xs 6` micro affordances · `sm 8` inline controls (buttons, inputs,
chips, menu items, list rows) · `md 12` secondary floats (menus,
suggestion panels, code blocks) · `lg 16` first-class surfaces (cards,
modals, bubbles, composer, window frame) · `xl 22` the largest float
(stats panel). `rounded-full` only for true circles/pills.

**Colors**:
- Status colors are tokens: `--color-success / warning / danger /
  danger-text / command` and `--color-diff-add / diff-del`. Never write
  their hex values inline. The two JS mirrors that may NOT become var()
  (SVG attributes / data URIs can't resolve CSS vars) carry a
  keep-in-sync comment: UsageRing's arc stroke and
  CommandMentionNode's `COMMAND_MENTION_COLOR`.
- Neutral grays in stylesheets come from the `--lum-neutral-*` ladder
  (wash .04 / fill .10 / hairline .15 / divider .35 / text .55) — no
  ad-hoc `rgba(128,128,128,x)`.
- Panel primary text is `colors.textPrimary` (one value, not per-panel
  0.88 hand-rolls).

**Type scale** — five steps: `text-2xs` 11 (micro rows, uppercase
labels) · `text-xs` 12 (default UI) · `text-2sm` 13 (the xs/sm halfway,
e.g. sidebar folder headers) · `text-sm` 14 (prose) ·
`text-base` 16 (rare). No arbitrary `text-[Npx]`.

**Spacing rhythm** — Tailwind's 4px grid only; the recurring beats:
control heights 24/28/32/44 (`h-6/h-7/h-8/h-11`), card padding
`px-4 py-3` / compact `px-3 py-2.5` / row-internal `px-2.5`, gaps
`gap-1/1.5/2`. Genuine geometric exceptions (Switch's 18px track, the
composer's derived min-height, optical offsets) stay literal but carry
a comment saying why.

**Chips** — attachment chips are ONE family wherever they render
(composer staging and message bubbles): `h-7`, `radius-sm`,
`colors.activeOverlay`.

## 4. Rules for AI Contributors

1. **Do not duplicate.** Grep for existing logic (api methods, hooks, UI
   primitives) before writing new. If signatures differ slightly,
   generalize the existing one rather than adding a parallel one.
2. **Respect the layering** (§3.1). A backend capability is a `Backend`
   method, implemented in `src/backend/opencode/`; using the backend stays
   in `opencode/`; pure logic in `lib/` or pure domain modules; JSX in
   `components/`.
3. **Bump the OpenCode pin in both places** (fetch script, Rust constant)
   or none.
4. **Every async operation and error path logs** via the plugin logger —
   never `console.*`, never a bare `.then()` (§3.5).
5. **All user-visible strings go through `useI18n`**, with keys added to
   `en-us.ts` (and `zh-cn.ts`) in the same change.
6. **Props over re-derivation.** Theme/bg/maximize/padding/api flow down
   from App; children don't recompute them.
7. **No dead code.** If you remove the last consumer of a file, delete the
   file.
8. **Behavior-preserving refactors only** unless explicitly asked. Strings
   coupled across the Rust/frontend boundary (`opencode_start`,
   `opencode-status`, `is_wayland`, and the `OpencodeConnection` camelCase
   fields mirrored in `useOpenCode.ts`) must change on both sides or never.
9. **Verify with `pnpm build && pnpm test`** (and `cargo check` for backend
   changes) before claiming done. Strict tsconfig makes unused code a
   build failure.
10. **Don't trust the SDK's shapes.** When a server field behaves
    unexpectedly, verify against the running server and record the quirk in
    the adapter's domain files (`src/backend/opencode/api/`) and in the
    quirk register of `docs/BACKEND_CONTRACT.md` (§8) — together they are
    the collected server-behavior doc for v2.0.x.
11. **Document significant new modules** in §2 (Source Map) so the next
    contributor knows they exist.
12. **Never import `src/backend/opencode/` from contract code.** The app
    depends on `Backend` (`src/backend/`); OpenCode's transport is private
    to the adapter. A genuinely OpenCode-only need narrows the handle with
    `asOpenCode()` and earns an entry — with a reason — in the boundary
    guard's `HOST_SPECIFIC` allowlist; everything else goes onto the
    contract. `pnpm test` fails otherwise. `docs/BACKEND_CONTRACT.md` is
    the reference.

---

## 5. When You're Unsure

- **Where does X belong?** §3.1. "A backend does X" → a `Backend` method
  (`src/backend/backend.ts`, implemented in `src/backend/opencode/`); using
  the backend → `opencode/`; pure logic → `lib/` (or a pure module next to
  its consumer); React-aware → `hooks/`; JSX → `components/`.
- **Is this a duplicate?** Grep. Especially color math, glass, motion,
  buttons, and any `fetch(` outside `src/backend/opencode/`.
- **The backend returned something weird?** Check the quirk register
  (`docs/BACKEND_CONTRACT.md` §8) and the adapter's domain comments first —
  envelope unwrapping, `location[directory]`, limit caps, transient empty
  reads, and SPA-HTML-on-unknown-routes are all documented there. Empty
  list ≠ no data (storage-lock race → retry, §useModelCatalog).
- **Can I rebuild a message list from the server?** No — streamed parts
  exist only on the bus (§3.3). Merge via `messageStore` helpers.
- **Why doesn't the app start?** Most common: sidecar missing (`pnpm
  fetch:opencode`) or a version-pin mismatch (§1).
