import {useEffect} from "react";
import {error as logError, info, warn as logWarn} from "@tauri-apps/plugin-log";
// The plugin host shipped with the app — written verbatim under the
// global config's `plugins/` (the plan_mode tool ships always-on, so the
// app ensures the install instead of waiting for a settings save).
import luminaToolsPluginSource from "../plugins/luminaTools.js?raw";
import {asOpenCode, type OpenCodeBackend} from "../backend/opencode/index.ts";
import {globalConfigTarget} from "./configFiles.ts";
import {useConnection} from "../backend/connectionContext.tsx";
import {
    builtinBrowserRuleCurrent,
    freshConfigWithToolsPlugin,
    luminaDailyAgentMissing,
    LUMINA_TOOLS_PLUGIN_DIR,
    luminaJudgeAgentCurrent,
    luminaJudgeAgentMissing,
    luminaToolsEntryPresent,
    luminaToolsPluginPath,
    mergeLuminaToolsPlugin,
    managedCommandsCurrent,
    readLuminaToolsOptions,
    type LuminaToolsOptions,
} from "./toolPluginConfig.ts";
import {serializeConfigWrite} from "./pluginConfigShared.ts";

/**
 * Lumina Code's custom-tools plugin (src/plugins/luminaTools.js), kept
 * installed on the server: the plugin file under the global config's
 * `plugins/` plus our entry in its `plugins` array. Both writes are
 * diff-gated — the server hot-reloads on every config write, so an
 * unconditional rewrite per connection would needlessly churn it.
 *
 * The single writer for this concern (the Tools tab's saves go through
 * here too): passing `options` REPLACES the stored per-tool options;
 * omitting them keeps whatever is configured — the connect-time
 * installer's mode, which only guarantees the entry + file exist (an
 * outdated plugin file from before plan_mode is the normal upgrade
 * path). The server (v2.0.11) hot-reloads both, so the tools appear
 * without a restart.
 */
export async function ensureLuminaToolsPlugin(
    api: OpenCodeBackend,
    options?: LuminaToolsOptions,
): Promise<LuminaToolsEnsureResult> {
    // The whole read→merge→write rides the config WRITE LOCK — the
    // office-tools installer (and any settings save) does the same dance
    // on this file, and interleaved batches would clobber each other's
    // plugin entries.
    return serializeConfigWrite(() => ensureLuminaToolsPluginLocked(api, options));
}

async function ensureLuminaToolsPluginLocked(
    api: OpenCodeBackend,
    options?: LuminaToolsOptions,
): Promise<LuminaToolsEnsureResult> {
    const entries = await api.listConfigEntries();
    const target = globalConfigTarget(entries ?? []);
    if (!target) return {status: "skipped", reason: "no-config-target"};
    if (target.jsonc) return {status: "skipped", reason: "jsonc"};
    const name = target.file.split("/").pop() ?? "opencode.json";
    let raw: string;
    try {
        // null (absent, 404) and "" (empty file) both mean "create fresh";
        // a thrown read means the state is unknowable — never write then.
        raw = (await api.readTextFile(target.directory, name)) ?? "";
    } catch {
        return {status: "skipped", reason: "read-failed"};
    }
    const pluginPath = luminaToolsPluginPath(target.directory);
    const current = raw === "" ? {} : readLuminaToolsOptions(raw, pluginPath);
    if (current === null) return {status: "skipped", reason: "invalid-config"};
    const desired = options ?? current;
    const entryMissing = raw === "" || !luminaToolsEntryPresent(raw, pluginPath);
    const optionsChanged = JSON.stringify(current) !== JSON.stringify(desired);
    // The daily-mode agent lives in the `agents` section, not the plugin
    // options — an options-unchanged upgrade (the common case: an
    // existing install meeting a newer app) must still rewrite the
    // config once to plant it (luminaDailyAgentMissing). The managed
    // slash commands (/mcp, /plugin) are the same story: their templates
    // evolve with the app, so a stale pair rewrites the file too. The
    // permission-judge agent is conditionally the same story — present
    // only while its model is configured (desired, not current: a save
    // must plant it in the same write).
    const agentMissing = luminaDailyAgentMissing(raw);
    // Stale counts as missing: the judge agent's system text evolves
    // (the shell guidance landed after the first release) AND follows
    // the configured level, so while the model is configured an
    // existing-but-old entry — or one written for the other level —
    // must refresh: the luminaDailyAgentMissing pattern, content-
    // compared against the DESIRED options (a level switch must plant
    // the matching agent in the same write as the option).
    const judgeAgentStale =
        luminaJudgeAgentMissing(raw, desired) ||
        (Boolean(desired.permissionJudge?.model) && !luminaJudgeAgentCurrent(raw, desired));
    const commandsStale = raw === "" || !managedCommandsCurrent(raw, target.file);
    // The built-in browser tool set's deny rule rides the same upgrade
    // path: an install written by a build without it (or a hand edit that
    // dropped the rule) must gain it once even though the options are
    // unchanged.
    const browserRuleStale = raw === "" || !builtinBrowserRuleCurrent(raw, desired);

    const pluginDir = `${target.directory.replace(/\/+$/, "")}/${LUMINA_TOOLS_PLUGIN_DIR}`;
    // v2.0.11 quirk: fs/read on a directory that doesn't exist yet
    // (first-ever install) returns 500, not 404 — treat ANY read failure
    // as "not there" and let the authoritative write below run.
    const existing = await api.readTextFile(pluginDir, "index.js").catch(() => null);
    let wrote = false;
    // Plugin file first: the config entry references the directory, and
    // the server reloads the config the moment it is written.
    if (existing !== luminaToolsPluginSource) {
        await api.writeTextFile(`${pluginDir}/index.js`, luminaToolsPluginSource);
        wrote = true;
    }
    if (entryMissing || optionsChanged || agentMissing || judgeAgentStale || commandsStale || browserRuleStale) {
        const text = raw === ""
            ? freshConfigWithToolsPlugin(pluginPath, desired, target.file)
            : mergeLuminaToolsPlugin(raw, pluginPath, desired, target.file);
        if (text === null) return {status: "skipped", reason: "invalid-config"};
        await api.writeTextFile(target.file, text);
        wrote = true;
    }
    return {status: wrote ? "installed" : "current"};
}

export type LuminaToolsEnsureResult =
    | {status: "installed"}
    | {status: "current"}
    | {status: "skipped"; reason: "no-config-target" | "jsonc" | "read-failed" | "invalid-config"};

/**
 * Mounted once per connection (AppBody): makes sure the custom-tools
 * plugin is installed and current, so its always-on plan_mode tool (the
 * model's way to switch the session into Plan Mode) exists from the
 * first prompt on. Failures degrade silently to "tool absent" — logged,
 * never surfaced as connection trouble — and the next reconnect
 * retries.
 */
export function useLuminaToolsInstall(): void {
    const {api} = useConnection();
    useEffect(() => {
        // Installing an OpenCode PLUGIN is meaningful only on the OpenCode
        // backend — anything else has no plugin system to install into.
        const oc = asOpenCode(api);
        if (!oc) return;
        let cancelled = false;
        ensureLuminaToolsPlugin(oc).then((result) => {
            if (cancelled) return;
            if (result.status === "installed") {
                info("Installed/updated the lumina-tools plugin (plan_mode tool now available)").catch(() => {});
            } else if (result.status === "skipped") {
                logWarn(`lumina-tools plugin not ensured (${result.reason}) — custom tools stay unavailable`).catch(() => {});
            }
        }).catch((e) => {
            logError(`Failed to ensure the lumina-tools plugin: ${e}`).catch(() => {});
        });
        return () => {
            cancelled = true;
        };
    }, [api]);
}
