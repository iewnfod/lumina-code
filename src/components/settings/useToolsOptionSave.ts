import {useState} from "react";
import {error as logError, info as logInfo, warn as logWarn} from "@tauri-apps/plugin-log";
import {useI18n} from "../../hooks/i18n.tsx";
import type {OpenCodeBackend} from "../../backend/opencode/index.ts";
import type {LuminaToolsOptions} from "../../opencode/toolPluginConfig.ts";
import {ensureLuminaToolsPlugin} from "../../opencode/useLuminaTools.ts";
import type {GlobalConfigTarget} from "./modelConfig.ts";

/**
 * The Tools panes' ONE save path — ToolModelPane's model picks and the web
 * screenshot switch (WebScreenshotPane). Everything goes through the
 * shared installer (ensureLuminaToolsPlugin): it re-reads the config fresh,
 * writes the plugin file when it differs and merges our entry — plan_mode
 * stays always-on either way, and the server hot-reloads both, so the
 * change lands without a restart.
 *
 * The installer's options argument REPLACES the stored options wholesale,
 * so callers build `next` from the read-back current options (a sibling
 * field — vision ↔ judge ↔ the plugin-level systemPrompt ↔ browser — must
 * survive every save). A failure surfaces the error and changes nothing on
 * disk. Returns the in-flight flag (the panes disable their controls with
 * it) and the saver.
 */
export function useToolsOptionSave({
    api,
    target,
    rawConfig,
    onActionError,
    onBusyChange,
    onSaved,
}: {
    api: OpenCodeBackend | null;
    target: GlobalConfigTarget | null;
    rawConfig: string | null;
    onActionError: (message: string | null) => void;
    onBusyChange: (busy: boolean) => void;
    onSaved: () => void;
}) {
    const t = useI18n();
    const [busy, setBusy] = useState(false);

    const save = (next: LuminaToolsOptions, what: string) => {
        if (!api || !target || busy) return;
        if (rawConfig === null) {
            onActionError(t["Failed to load config"]);
            return;
        }
        setBusy(true);
        onBusyChange(true);
        ensureLuminaToolsPlugin(api, next)
            .then((result) => {
                if (result.status === "skipped" && result.reason === "jsonc") {
                    onActionError(t["The config file uses JSONC (comments) and cannot be edited here. Open it to edit manually."]);
                } else if (result.status === "skipped") {
                    onActionError(`${t["Save failed"]}: ${result.reason}`);
                    logWarn(`lumina-tools save skipped: ${result.reason}`).catch(() => {});
                } else {
                    logInfo(`Saved lumina-tools config (${what}) to ${target.file}`).catch(() => {});
                    onActionError(null);
                    onSaved();
                }
            })
            .catch((e) => {
                onActionError(`${t["Save failed"]}: ${e}`);
                logError(`Failed to save custom-tools config: ${e}`).catch(() => {});
            })
            .finally(() => {
                setBusy(false);
                onBusyChange(false);
            });
    };

    return {busy, save};
}
