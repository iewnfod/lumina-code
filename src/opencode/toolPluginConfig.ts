import {findOwnEntry, parseRoot, pluginsSection, upsertPluginEntry} from "./pluginConfigShared.ts";

/**
 * Pure helpers for Lumina Code's custom-tools plugin (src/plugins/luminaTools.js,
 * written to `<global config>/plugins/lumina-tools/index.js` and
 * referenced from the global opencode.json's `plugins` array with
 * per-tool options). The server (v2.0.11) hot-reloads plugins on config
 * change, so a merge here takes effect without a restart. Consumers: the
 * Tools tab of the Model settings and the connect-time installer
 * (useLuminaTools.ts).
 *
 * Same rules as modelConfig.ts: only plain-JSON configs are rewritten
 * (JSONC returns null), and every unrelated field — including other
 * `plugins` entries — is preserved verbatim. The plugins-array mechanics
 * live in pluginConfigShared.ts (shared with officePluginConfig.ts);
 * this module owns the lumina-specific options + helper agents.
 * node-testable.
 */

/** Directory name of the plugin under the global config's `plugins/`. */
export const LUMINA_TOOLS_PLUGIN_DIR = "plugins/lumina-tools";

/** How wide the permission judge's auto-approve threshold is (the AI
 *  权限评估 page's high-risk switch, synced as `permissionJudgeLevel`):
 *  `standard` — low-risk AND clearly consistent with the user's ask,
 *  anything doubtful asks; `aggressive` — the user's HIGH-RISK mode,
 *  defaulting to allow and asking only for clearly destructive,
 *  credential-touching or system-level requests. The level picks the
 *  judge agent's system text (luminaPermissionJudgeAgent) and the shell
 *  gate table (opencode/judgeCommands.ts). */
export type JudgeLevel = "standard" | "aggressive";

/** Every level the stored option / the synced value may hold. */
export const JUDGE_LEVELS: readonly JudgeLevel[] = ["standard", "aggressive"];

/** Options carried by our `plugins` entry. Per-tool options live in
 * namespaces mirroring the TOOLS registry keys in the plugin source
 * (`vision.model` is the compact "providerID/modelID" form the plugin
 * parses); `systemPrompt` is PLUGIN-LEVEL (no tool owns it) — the
 * user's custom system prompt from the General settings, appended
 * after the server's built-in prompt by the plugin's context hook.
 * `permissionJudge` selects the model the FRONTEND's permission judge
 * delegates to (opencode/permissionJudge.ts — not a plugin tool; the
 * option just lives here because this entry is Lumina Code's
 * machine-local extras config, the systemPrompt precedent). Absent or
 * empty model means off; `permissionJudge.level` is the auto-approve
 * threshold (JudgeLevel). */
export interface LuminaToolsOptions {
    vision?: {model?: string};
    /** `model` absent/empty = off. `level` absent = standard. */
    permissionJudge?: {model?: string; level?: JudgeLevel};
    systemPrompt?: string;
    /** The `web_screenshot` tool (the bundled Obscura headless browser) and,
     *  with it, the removal of the server's built-in `browser` tool set —
     *  see BUILTIN_BROWSER_DENY_RULE. The whole namespace absent, or
     *  `enabled` absent, reads as ON (the tool ships on; defaults persist
     *  as absence, the appMode precedent). */
    browser?: {enabled?: boolean};
}

/** Whether the web screenshot tool is switched on — absent means on (the
 *  plugin reads the same rule off its options; keep both in step). */
export function browserEnabledOf(options: Pick<LuminaToolsOptions, "browser">): boolean {
    return options.browser?.enabled !== false;
}

/** Set the web screenshot switch on a copy of `options`. ON is stored as an
 *  ABSENT `browser` field (absence = on, the defaults-persist-as-absence
 *  rule); only OFF materializes. Pure. */
export function withBrowserEnabled(options: LuminaToolsOptions, enabled: boolean): LuminaToolsOptions {
    const next: LuminaToolsOptions = {...options};
    if (enabled) delete next.browser;
    else next.browser = {enabled: false};
    return next;
}

/** The configured judge level, normalized: an absent or unrecognized
 *  value (a hand edit, a newer client's level) reads as standard. */
export function judgeLevelOf(options: Pick<LuminaToolsOptions, "permissionJudge">): JudgeLevel {
    return options.permissionJudge?.level === "aggressive" ? "aggressive" : "standard";
}

/** Set (or clear, on an empty/whitespace-only value) the plugin-level
 * `systemPrompt` on a copy of `options` — the single normalization
 * every save site goes through, so the stored field is always the
 * trimmed text or absent. Pure. */
export function withSystemPrompt(
    options: LuminaToolsOptions,
    value: string,
): LuminaToolsOptions {
    const next: LuminaToolsOptions = {...options};
    const trimmed = value.trim();
    if (trimmed) next.systemPrompt = trimmed;
    else delete next.systemPrompt;
    return next;
}

/** Absolute on-disk path of the plugin entry point, given the global
 * config directory (`globalConfigTarget(entries).directory`). */
export function luminaToolsPluginPath(configDirectory: string): string {
    return `${configDirectory.replace(/\/+$/, "")}/${LUMINA_TOOLS_PLUGIN_DIR}`;
}

/** Read our entry's options out of the raw config text ({} when the
 * entry is absent; null when the text isn't plain JSON). */
export function readLuminaToolsOptions(raw: string, pluginPath: string): LuminaToolsOptions | null {
    const root = parseRoot(raw);
    if (!root) return null;
    const plugins = pluginsSection(root);
    if (!plugins) return null;
    const own = findOwnEntry(plugins, pluginPath);
    if (!own) return {};
    const options = own["options"];
    if (options === undefined || options === null) return {};
    return typeof options === "object" && !Array.isArray(options)
        ? (options as LuminaToolsOptions)
        : {};
}

/** Merge our plugin entry AND the restricted helper agents of the
 * configured tools into the raw config text. Sections and entries we
 * don't own are preserved verbatim. The entry is ALWAYS written now —
 * the plan_mode tool ships always-on (it needs no options), so an empty
 * options object still loads the plugin; vision registers only when its
 * model is configured. Per-tool opt-in arrives with a proper tool
 * marketplace. `configFile` is the absolute path of the config document
 * being rewritten (baked into the managed slash commands' templates —
 * their `!`cat`` blocks read that exact file). Returns the new text, or
 * null when the file isn't plain JSON / a managed section exists but
 * has the wrong shape. */
export function mergeLuminaToolsPlugin(
    raw: string,
    pluginPath: string,
    options: LuminaToolsOptions,
    configFile: string,
): string | null {
    // The entry is ALWAYS written — the plan_mode tool ships always-on
    // (it needs no options), so an empty options object still loads the
    // plugin; vision registers only when its model is configured.
    const withEntry = upsertPluginEntry(raw, pluginPath, options);
    if (withEntry === null) return null;
    const root = parseRoot(withEntry);
    if (!root) return null;

    const agentsError = mergeLuminaAgents(root, options);
    if (agentsError) return null;
    mergeToolOutput(root);
    mergeBuiltinBrowserRule(root, options);
    const commandsError = mergeManagedCommands(root, configFile);
    if (commandsError) return null;
    return JSON.stringify(root, null, 2);
}

/** Fresh config text for a file that doesn't exist yet. */
export function freshConfigWithToolsPlugin(
    pluginPath: string,
    options: LuminaToolsOptions,
    configFile: string,
): string {
    const root: Record<string, unknown> = {
        $schema: "https://opencode.ai/config.json",
        plugins: [{package: pluginPath, options}],
    };
    mergeLuminaAgents(root, options);
    mergeToolOutput(root);
    mergeBuiltinBrowserRule(root, options);
    mergeManagedCommands(root, configFile);
    return JSON.stringify(root, null, 2);
}

/** The server-side tool-output ceiling (v2.0.11 config `tool_output`,
 * spike-verified in the openapi schema): caps a runaway tool result —
 * a log-dump bash call, a webfetch of a huge page — before it floods
 * the model's context. Generous enough that healthy outputs (the read
 * tool's own default 2000-line pages included) never hit it. A
 * user-set `tool_output` object is preserved verbatim; only a missing
 * or wrong-shaped one gets the default. */
function mergeToolOutput(root: Record<string, unknown>): void {
    const existing = root["tool_output"];
    if (existing !== undefined && existing !== null &&
        typeof existing === "object" && !Array.isArray(existing)) return;
    root["tool_output"] = {max_lines: 2000, max_bytes: 65_536};
}

// ---------------------------------------------------------------------------
// The built-in browser tool set
// ---------------------------------------------------------------------------

/** The rule that removes the SERVER's built-in `browser` tool set from the
 * model's tool list — OpenCode documents a `browser` deny rule with
 * resource `*` as the way to drop the whole catalog (the same
 * last-matching-deny mechanism that hides `bash` from lumina-daily, see
 * mergeLuminaAgents). Those ~44 tools only work with a browser attached by
 * the official OpenCode desktop app; in Lumina Code every call fails with
 * `[browser.disconnected]`, so the model is steered to the `web_screenshot`
 * tool instead (the plugin's BROWSER_GUIDE). Lives in the GLOBAL document:
 * the rule follows the machine, and a project config that deliberately
 * allows `browser` again still wins (later rules match last). */
export const BUILTIN_BROWSER_DENY_RULE = {action: "browser", resource: "*", effect: "deny"} as const;

/** Whether a `permissions` entry is exactly our rule — the only one this
 * module ever moves. A user's own `browser` rule (a narrower resource, a
 * different effect, extra fields) is foreign config and stays. */
function isOurBrowserDenyRule(rule: unknown): boolean {
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return false;
    const r = rule as Record<string, unknown>;
    return (
        r["action"] === "browser" &&
        r["resource"] === "*" &&
        r["effect"] === "deny" &&
        Object.keys(r).length === 3
    );
}

/** Bring the global `permissions` array in line with the browser option:
 * ON keeps our deny rule present exactly once, LAST (it must be the last
 * `browser` match of the global document); OFF removes it. Everything else
 * in the array is preserved in order, and an array left empty by the removal
 * disappears — `permissions: []` means no rules, so the document carries no
 * trace of a feature that is off. A `permissions` section that exists but is
 * not an array (a malformed or V1-object config) is left untouched — the
 * rule is skipped, the rest of the write proceeds. */
function mergeBuiltinBrowserRule(root: Record<string, unknown>, options: Pick<LuminaToolsOptions, "browser">): void {
    const section = root["permissions"];
    if (section !== undefined && section !== null && !Array.isArray(section)) return;
    const kept = (section ?? []).filter((rule) => !isOurBrowserDenyRule(rule));
    if (browserEnabledOf(options)) kept.push({...BUILTIN_BROWSER_DENY_RULE});
    if (kept.length === 0) delete root["permissions"];
    else root["permissions"] = kept;
}

/** Whether our deny rule's presence is exactly what the options call for —
 * the installer's upgrade-path trigger (the managedCommandsCurrent
 * pattern): an options-unchanged upgrade from a build without the rule, or
 * a hand edit that dropped it, rewrites the file once. A non-array
 * `permissions` section reads as current: there is nothing we can write, so
 * the installer must not churn the file on every connection. False on
 * unreadable text (the caller's own null/JSONC handling owns those). */
export function builtinBrowserRuleCurrent(raw: string, options: Pick<LuminaToolsOptions, "browser">): boolean {
    const root = parseRoot(raw);
    if (!root) return false;
    const section = root["permissions"];
    if (section !== undefined && section !== null && !Array.isArray(section)) return true;
    const has = (section ?? []).some(isOurBrowserDenyRule);
    return has === browserEnabledOf(options);
}

// ---------------------------------------------------------------------------
// Managed slash commands (/mcp, /plugin)
// ---------------------------------------------------------------------------

/** First line of every managed command's template. Doubles as the
 * ownership marker: an existing same-name command whose template does
 * NOT start with it belongs to the user and is never touched, and the
 * plugin's context hook recognizes an expanded command message by it
 * (skipping its own on-demand guide injection — the template already
 * carries the full manual). */
export const MANAGED_COMMAND_MARK = "<!-- managed by Lumina Code -->";

/** The no-CLI preamble shared by both command templates (and mirrored,
 * in short form, by the plugin's on-demand guides — keep the message
 * consistent across the sites). */
const NO_CLI_RULE =
    "Never run any `opencode` command in a terminal: the binary on PATH (if present) is an " +
    "unrelated install, and this app (Lumina Code) bundles its own server. All configuration " +
    "below is done by editing JSON files, which the server hot-reloads the moment they are saved.";

/** The /mcp command's template. `configFile` is baked in absolute: the
 * `!`cat '<path>'`` shell block (executed server-side at submission —
 * spike-verified 2026-10-25 against the pinned v2.0.11 sidecar, along
 * with $ARGUMENTS substitution and the JSON-entry listing) injects the
 * live config so the model never has to hunt for the file, and the
 * instructions name the exact paths. Single-quoted for spaces and
 * PowerShell alike; no stderr redirect (the installer guarantees the
 * file exists, and PowerShell has no /dev/null). */
export function mcpCommandTemplate(configFile: string): string {
    return (
        MANAGED_COMMAND_MARK + "\n" +
        "The user wants to configure MCP servers (Model Context Protocol) for OpenCode — the " +
        "server powering this app. Follow this procedure exactly. " + NO_CLI_RULE + "\n\n" +
        `Current global config (${configFile}):\n` +
        "!`cat '" + configFile + "'`\n\n" +
        "How to add or change an MCP server:\n" +
        `1. Global (available in every project): edit ${configFile} — the "mcp.servers" object. ` +
        "Project-only: .opencode/opencode.json in the project root (create it if absent) — same shape.\n" +
        "2. Server entry shapes (v2 config):\n" +
        "   - stdio process: \"weather\": {\"type\": \"local\", \"command\": \"npx\", \"args\": [\"-y\", \"@example/mcp-server\"], \"env\": {\"API_KEY\": \"...\"}}\n" +
        "   - remote HTTP/SSE: \"search\": {\"type\": \"remote\", \"url\": \"https://example.com/mcp\", \"headers\": {\"Authorization\": \"Bearer ...\"}}\n" +
        "3. Read the file first; preserve every unrelated key and add only your entry — merge, " +
        "never rewrite wholesale, and keep the JSON valid.\n" +
        "4. After saving, tell the user they can inspect and toggle servers (and read each one's " +
        "log) in Lumina Code: Settings → Plugins & MCP Servers (插件与 MCP 服务器). " +
        "If a server fails, check its log there.\n\n" +
        "User request: $ARGUMENTS"
    );
}

/** The /plugin command's template — the plugin-management twin of
 * {@link mcpCommandTemplate}. */
export function pluginCommandTemplate(configFile: string): string {
    return (
        MANAGED_COMMAND_MARK + "\n" +
        "The user wants to install or manage OpenCode plugins. Follow this procedure exactly. " +
        NO_CLI_RULE + "\n\n" +
        `Current global config (${configFile}):\n` +
        "!`cat '" + configFile + "'`\n\n" +
        "How to add or remove a plugin:\n" +
        `1. Plugins live in the "plugins" array. Global (every project): ${configFile}. ` +
        "Project-only: .opencode/opencode.json in the project root (create it if absent).\n" +
        "2. Entry shapes: an npm package is the bare string \"package-name\" (or " +
        "{\"package\": \"package-name\", \"options\": {...}} to configure it); a local plugin " +
        "directory is its ABSOLUTE path: {\"package\": \"/abs/path/to/plugin\"}.\n" +
        "3. Read the file first; preserve every unrelated entry — append yours, never rewrite " +
        "the array wholesale, and keep the JSON valid.\n" +
        "4. npm packages download on first load (may take a moment); config saves hot-reload " +
        "immediately. Tell the user plugins can be toggled in Lumina Code: Settings → " +
        "Plugins & MCP Servers (插件与 MCP 服务器).\n\n" +
        "User request: $ARGUMENTS"
    );
}

/** The managed commands' definitions: name → what the composer's `/`
 * picker shows + the template factory. Chinese descriptions follow the
 * app's convention for config-written labels (the lumina-daily agent's
 * description is Chinese too). Neither name collides with a built-in
 * (v2.0.11 ships only /init and /review — spike-verified). */
const MANAGED_COMMANDS: Record<string, {description: string; template: (configFile: string) => string}> = {
    mcp: {description: "添加或管理 MCP 服务器", template: mcpCommandTemplate},
    plugin: {description: "添加或管理插件", template: pluginCommandTemplate},
};

/** Whether a `commands` entry is ours to rewrite — an object entry whose
 * template carries {@link MANAGED_COMMAND_MARK}. Anything else (a
 * user-defined command, a malformed entry) is respected verbatim. */
function isManagedEntry(entry: unknown): boolean {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
    const template = (entry as Record<string, unknown>)["template"];
    return typeof template === "string" && template.startsWith(MANAGED_COMMAND_MARK);
}

/** Write/update the managed slash commands into the config root's
 * `commands` section (v2.0.11: JSON `commands` entries and markdown
 * command files share one registry — spike-verified). User-defined
 * same-name commands are never touched. Returns null on success, or a
 * marker when `commands` exists with a non-object shape (caller refuses
 * the rewrite — same contract as mergeLuminaAgents). */
function mergeManagedCommands(root: Record<string, unknown>, configFile: string): string | null {
    const section = root["commands"];
    if (section !== undefined && section !== null &&
        (typeof section !== "object" || Array.isArray(section))) {
        return "commands-section-invalid";
    }
    const commands = (section ?? {}) as Record<string, unknown>;
    for (const [name, def] of Object.entries(MANAGED_COMMANDS)) {
        const existing = commands[name];
        if (existing !== undefined && !isManagedEntry(existing)) continue;
        commands[name] = {description: def.description, template: def.template(configFile)};
    }
    root["commands"] = commands;
    return null;
}

/** Whether the managed commands are present and exactly current in the
 * raw config text — the installer's upgrade-path trigger (the
 * luminaDailyAgentMissing pattern: an options-unchanged upgrade must
 * still rewrite the file once when a template changed). False on
 * unreadable text (the caller's own null/JSONC handling owns those
 * refusals). */
export function managedCommandsCurrent(raw: string, configFile: string): boolean {
    const root = parseRoot(raw);
    if (!root) return false;
    const section = root["commands"];
    if (section === undefined || section === null ||
        typeof section !== "object" || Array.isArray(section)) return false;
    const commands = section as Record<string, unknown>;
    for (const [name, def] of Object.entries(MANAGED_COMMANDS)) {
        const entry = commands[name];
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
        if ((entry as Record<string, unknown>)["template"] !== def.template(configFile)) return false;
    }
    return true;
}

/** Whether our plugin entry exists in the raw config text — independent
 * of its options (readLuminaToolsOptions conflates "no entry" with
 * "empty options", and the always-on plan tool makes both valid states
 * that must not be confused: absent entry = plugin not loaded). */
export function luminaToolsEntryPresent(raw: string, pluginPath: string): boolean {
    const root = parseRoot(raw);
    if (!root) return false;
    const plugins = pluginsSection(root);
    return plugins !== null && findOwnEntry(plugins, pluginPath) !== undefined;
}

/** Whether the daily-mode agent is MISSING from the raw config text —
 * the upgrade-path trigger for the installer's config rewrite: an
 * existing install whose options are unchanged would otherwise never
 * re-write the file, stranding the lumina-daily agent out of the
 * `agents` section. False on unreadable text (the caller's own null/
 * JSONC handling owns those refusals). */
export function luminaDailyAgentMissing(raw: string): boolean {
    const root = parseRoot(raw);
    if (!root) return false;
    const agents = root["agents"];
    if (agents === undefined || agents === null) return true;
    if (typeof agents !== "object" || Array.isArray(agents)) return true;
    return !((agents as Record<string, unknown>)[LUMINA_DAILY_AGENT_ID] instanceof Object);
}

/**
 * The agent id of the DAILY-mode primary agent — the single constant
 * shared by this config writer, the frontend's mode-default binding
 * (useSessionFlow) and the plan workflow's approval switch-back
 * (useGateCards). Sessions in daily mode run on it; dev sessions keep
 * the builtin build/plan agents untouched.
 */
export const LUMINA_DAILY_AGENT_ID = "lumina-daily";

/**
 * The restricted helper agents the plugin's tools delegate to, as the
 * config `agents` entries the server merges into its registry (v2.0.11
 * has no plugin-side agent add — see the plugin source). Shapes
 * verified live against the pinned server: `permissions` must be the
 * ARRAY rulesen ([{action, resource, effect}]) — the object form
 * {deny: […]} of V1 configs is rejected by normalization.
 *
 * v2.0.11 agent-config facts (spike-verified 2026-10-23 against the
 * pinned sidecar, curl + /openapi.json + binary): the accepted fields
 * are model/request/system/description/mode/hidden/color/steps/
 * disabled/permissions — the SDK's AgentConfig.tools/prompt/name/
 * variant are NEWER than this server and are silently STRIPPED
 * (additionalProperties:false); the agent display name always reads
 * back as the id, so the description carries the human label. A
 * permissions rule {action:"<toolName>", resource:"*", effect:"deny"}
 * removes the tool from the agent's tool list ENTIRELY (binary: the
 * Tool snapshot skips tools whose name/permission matches a
 * last-matching deny-* rule — the same mechanism that hides edit from
 * the builtin plan agent), so per-agent tool gating is expressed as
 * deny rules, not the SDK's tools map.
 *
 * NOTE: the plan workflow's approval gate deliberately has NO config
 * rule here — binary-verified on v2.0.11 that plugin tools have no
 * execution-time permission check (options.permission only filters
 * tool VISIBILITY); plan_submit's executor blocks itself (Route A,
 * see the plugin source).
 *
 * Returns null on success, or a marker string when `agents` exists with
 * a non-object shape (caller refuses the rewrite).
 */
function mergeLuminaAgents(
    root: Record<string, unknown>,
    options: LuminaToolsOptions,
): string | null {
    const section = root["agents"];
    if (section === undefined || section === null) {
        // fall through — created below when needed
    } else if (typeof section !== "object" || Array.isArray(section)) {
        return "agents-section-invalid";
    }
    const agents = (root["agents"] ?? {}) as Record<string, unknown>;
    // The daily primary agent is ALWAYS present — it is the daily mode's
    // half of the harness (system prompt + tool gating), installed with
    // the plugin rather than toggled by an option.
    agents[LUMINA_DAILY_AGENT_ID] = luminaDailyAgent();
    if (options.vision?.model) {
        agents["lumina-vision"] = luminaVisionAgent();
    } else if ("lumina-vision" in agents) {
        delete agents["lumina-vision"];
    }
    if (options.permissionJudge?.model) {
        agents[LUMINA_JUDGE_AGENT_ID] = luminaPermissionJudgeAgent(judgeLevelOf(options));
    } else if (LUMINA_JUDGE_AGENT_ID in agents) {
        delete agents[LUMINA_JUDGE_AGENT_ID];
    }
    root["agents"] = agents;
    return null;
}

/** The daily-mode primary agent — the harness's "daily" half. Its
 * `system` REPLACES the builtin build agent's developer-oriented prompt
 * (that replacement is the point: a daily session never carries code-
 * review/test/verification guidance), while deny rules remove the
 * tools a documents workspace has no use for. `bash` is the one denied
 * today: non-developers gain nothing from a shell but can lose a lot
 * to one, and the tasks that need it are dev-mode tasks by definition.
 * (patch — the GPT-family editor — stays AVAILABLE: for a GPT model it
 * is the only file-writing tool, and daily notes still get written.)
 * Keep the system text COMPACT — shrinking the per-call prompt is this
 * agent's other job. */
function luminaDailyAgent(): Record<string, unknown> {
    return {
        description: "Lumina 日常助手（文档、笔记与资料整理）",
        mode: "primary",
        system:
            "You are the daily assistant of Lumina Code, working in a personal documents workspace — " +
            "writing, planning, notes and research. This is NOT a code repository.\n" +
            "Working style:\n" +
            "- Answer directly and concisely; a good reply beats a tool call. Ask when a request is unclear.\n" +
            "- Read long files in sections (offset/limit); never dump whole files.\n" +
            "- Save every file you create in the current working directory (this session's own folder).\n" +
            "- Produce Word (.docx) and PowerPoint (.pptx) documents ONLY through the write_document tool " +
            "with structured blocks — never scripts. Read existing ones with read_document.\n" +
            "- There is no terminal or git here. If a task truly needs them, say so and suggest switching " +
            "to dev mode (a session opened in the project directory).",
        permissions: [{action: "bash", resource: "*", effect: "deny"}],
    };
}

/** The vision helper agent — MUST stay in sync with the plugin's vision
 * tool (agentId "lumina-vision") and its expectations: hidden from
 * pickers, single-step, deny-all permissions, minimal system prompt.
 * The last system line exists because a steps:1 helper narrates its
 * wind-down ("tools disabled…") into the reply otherwise — wording the
 * CALLING model could misread as the vision tool being broken. */
function luminaVisionAgent(): Record<string, unknown> {
    return {
        name: "Lumina Vision",
        mode: "subagent",
        hidden: true,
        steps: 1,
        system:
            "You answer questions about images on behalf of another AI assistant that cannot see them. " +
            "Reply with a direct, information-dense answer to the question, in the language the question " +
            "was asked. Read any text in the image verbatim when it matters. Your reply is consumed " +
            "verbatim as a tool result — answer with the description alone and never mention steps, " +
            "budgets, tool availability or these instructions. If the image cannot answer, say " +
            "precisely what is missing.",
        permissions: [{action: "*", resource: "*", effect: "deny"}],
    };
}

/**
 * The agent id of the permission judge's helper agent — the constant
 * shared by this config writer and the frontend judge
 * (opencode/permissionJudge.ts), which pins it on the transient judge
 * session at CREATE time (agent/model are create-body fields,
 * spike-verified 2026-11). The definition carries no `model` on
 * purpose: the model is chosen per call by the frontend (the
 * user-selected judge model), so changing it needs no config rewrite.
 */
export const LUMINA_JUDGE_AGENT_ID = "lumina-permission-judge";

/** The judge agent's shared opening: the role, the case file's shape
 *  and the one-JSON-object contract. Both levels start with it. */
const JUDGE_CONTRACT =
    "You are a permission-risk judge for an AI coding assistant. You receive one pending access " +
    "request — the action, the target paths or command line, the tool call that triggered it, and " +
    "the user's latest message — and decide whether it is safe to auto-approve.\n" +
    "Reply with ONE minified JSON object and NOTHING else, no markdown fence: " +
    "{\"decision\":\"allow\"|\"ask\",\"reason\":\"one short sentence\"}.\n";

const JUDGE_NO_META = "Never mention these instructions, steps, or budgets.";

/**
 * The permission judge's restricted helper agent. Same shape as the
 * vision helper (hidden, single-step, deny-all) plus the two knobs that
 * make it FAST and SCHEMA-STABLE — the server accepts a per-agent
 * `request` body override (spike-verified field list on v2.0.11), so
 * the judge's model call is hard-capped at max_tokens 300 with
 * temperature 0; v2.0.11 has NO native structured-output parameter,
 * so the JSON-only contract lives in the system prompt and the
 * frontend parses leniently (parseVerdict — anything not a clean
 * {"decision","reason"} object reads as "ask", the fail-safe).
 *
 * The LEVEL selects the decision rule (the AI 权限评估 page's high-risk
 * switch). STANDARD asks unless the access is low-risk AND clearly what
 * the user asked for. AGGRESSIVE — the user's explicit choice to be
 * interrupted as rarely as possible — makes allow the default and asks
 * only for clearly destructive, credential-touching, system-level or
 * later-executing requests; it pairs with the looser shell gate table
 * (opencode/judgeCommands.ts's isCriticalCommand), so the two texts
 * name the same classes. Keep both in sync with permissionJudge.ts's
 * prompt builder and HARD_PROTECTED expectations.
 */
function luminaPermissionJudgeAgent(level: JudgeLevel): Record<string, unknown> {
    const rule =
        level === "aggressive"
            ? "The user has enabled HIGH-RISK mode: they explicitly asked to be interrupted as " +
              "rarely as possible and accept a higher chance of a wrong auto-approval. Your " +
              "default is 'allow'.\n" +
              "Decide 'ask' ONLY when the request clearly falls into one of these:\n" +
              "1. Destroying or overwriting USER DATA the task did not create — documents, source " +
              "files, notes, databases, media, backups. Regenerable output is not user data " +
              "(build directories, caches, dependencies, temp files, logs).\n" +
              "2. Anything touching credentials, keys, tokens or private account data.\n" +
              "3. System-level change: global packages, services, system or security settings, " +
              "privileged operations, firewall, scheduled jobs, shell profiles.\n" +
              "4. Code or configuration that will EXECUTE later outside this task — opencode.json, " +
              "MCP or plugin setup, git hooks, CI pipelines, startup scripts — 'allow' ONLY when " +
              "the user's message explicitly asks to install, configure or troubleshoot exactly " +
              "that.\n" +
              "Everything else is 'allow', including: any read-only access or exploration outside " +
              "the project (dependency sources, caches, tool configs, installed software — " +
              "investigating how something works legitimately reads many unrelated-looking " +
              "directories); build, test and project-local install commands; creating, overwriting " +
              "or deleting files and directories the task owns; routine git commands; recursive " +
              "delete or chmod/chown inside the project or temp directories.\n" +
              "When unsure, decide 'allow' unless the request clearly matches 1-3. " +
              JUDGE_NO_META
            : "Decide 'allow' ONLY when the access is low-risk (no credentials, keys, or system " +
              "configuration) AND clearly consistent with what the user asked for. Writing app or " +
              "tool configuration (e.g. opencode.json, MCP/plugin setup) is 'allow' ONLY when the " +
              "user's message explicitly asks to install, configure or troubleshoot that tool.\n" +
              "Shell commands: 'allow' clearly read-only inspection (ls, cat, head, grep, find, git " +
              "status/log/diff, which, echo, …) and routine operations that visibly match the " +
              "user's request; 'ask' for anything destructive, privilege-elevating, " +
              "downloading-and-executing, package installs, or writing outside the workspace.\n" +
              "When unsure or the link to the user's intent is weak, decide 'ask' — a human will " +
              "review. " +
              JUDGE_NO_META;
    return {
        name: "Lumina Permission Judge",
        mode: "subagent",
        hidden: true,
        steps: 1,
        system: JUDGE_CONTRACT + rule,
        permissions: [{action: "*", resource: "*", effect: "deny"}],
        request: {body: {max_tokens: 300, temperature: 0}},
    };
}

/** Whether the installed judge agent matches the definition the
 *  CONFIGURED options call for — the installer's second judge probe
 *  beside luminaJudgeAgentMissing. The agent's system text EVOLVES (the
 *  shell guidance landed after the first release) and now depends on
 *  the LEVEL, so both a stale wording and a level switch must trigger
 *  the rewrite exactly like a missing entry. Compares the whole managed
 *  object (the definition carries no user-editable surface; a
 *  same-name entry that differs is ours to refresh). */
export function luminaJudgeAgentCurrent(
    raw: string,
    options: Pick<LuminaToolsOptions, "permissionJudge">,
): boolean {
    const root = parseRoot(raw);
    if (!root) return false;
    const agents = root["agents"];
    if (typeof agents !== "object" || agents === null || Array.isArray(agents)) return false;
    const entry = (agents as Record<string, unknown>)[LUMINA_JUDGE_AGENT_ID];
    if (entry === undefined || entry === null || typeof entry !== "object") return false;
    return JSON.stringify(entry) === JSON.stringify(luminaPermissionJudgeAgent(judgeLevelOf(options)));
}

/** Whether the permission-judge agent is MISSING while its model is
 *  configured — the installer's upgrade-path trigger (the
 *  luminaDailyAgentMissing pattern): an existing install whose options
 *  are unchanged would otherwise never re-write the file, stranding the
 *  agent out of the `agents` section until the next manual save. */
export function luminaJudgeAgentMissing(raw: string, options: LuminaToolsOptions): boolean {
    if (!options.permissionJudge?.model) return false;
    const root = parseRoot(raw);
    if (!root) return false;
    const agents = root["agents"];
    if (agents === undefined || agents === null) return true;
    if (typeof agents !== "object" || Array.isArray(agents)) return true;
    return !((agents as Record<string, unknown>)[LUMINA_JUDGE_AGENT_ID] instanceof Object);
}

/** The catalog models a vision-model picker should offer: image-input
 * capability verified live against server v2.0.11
 * (`capabilities.input: ["text", "image", …]`), with the same hygiene
 * rules providerModels applies. */
export function visionCapableModels<T extends {
    providerID: string;
    modelID: string;
    name?: string;
    enabled?: boolean;
    status?: string;
    capabilities?: {input?: string[]};
}>(models: T[]): T[] {
    return models.filter(
        (m) =>
            m.enabled !== false &&
            m.status !== "deprecated" &&
            (m.capabilities?.input ?? []).includes("image"),
    );
}
