import {useEffect, useMemo, useState} from "react";
import {Camera} from "lucide-react";
import {warn as logWarn} from "@tauri-apps/plugin-log";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import type {OpenCodeBackend} from "../../backend/opencode/index.ts";
import {fetchObscuraStatus, type ObscuraStatus} from "../../opencode/obscuraSidecar.ts";
import {
    browserEnabledOf,
    luminaToolsPluginPath,
    readLuminaToolsOptions,
    withBrowserEnabled,
} from "../../opencode/toolPluginConfig.ts";
import Hint from "../ui/Hint.tsx";
import type {GlobalConfigTarget} from "./modelConfig.ts";
import {ToolPaneHeader, ToolPaneUnavailable} from "./modelSettingsChrome.tsx";
import {useToolsOptionSave} from "./useToolsOptionSave.ts";

/**
 * The「网页截图」tool pane — the provider nav rail's fourth Tools entry
 * (beside 识图模型 / AI 权限评估 / 网页搜索), the same shape as its
 * siblings: a header with the feature's switch, plus one status row.
 *
 * WHAT THE SWITCH OWNS: the lumina-tools plugin's `web_screenshot` tool (the
 * AI's way to SEE how a page renders — the bundled Obscura headless
 * browser, a sidecar this app ships like opencode and frpc) AND, with it,
 * the removal of the server's built-in `browser` tool set. Both ride the
 * plugin entry's `browser` option through the shared installer: ON is the
 * absent option (the tool ships on), OFF is `{"enabled": false}`; the
 * installer writes or removes the built-ins' deny rule to match
 * (toolPluginConfig.ts's mergeBuiltinBrowserRule), so one switch never
 * leaves the model with neither tool or with both.
 *
 * The status row is diagnostic, not a control: it asks the Rust host where
 * the sidecar is and whether it answers (obscuraSidecar.ts). A missing
 * binary means the tool stayed unregistered in every session — the reason
 * is shown here instead of being discovered as a silent "the AI cannot see
 * pages".
 *
 * This is a MACHINE-LOCAL setting on purpose: it is not part of the
 * multi-client settings sync (a second desktop has its own sidecar and its
 * own global config document).
 */
export default function WebScreenshotPane({
    api,
    target,
    rawConfig,
    configError,
    onActionError,
    onBusyChange,
    onSaved,
}: {
    api: OpenCodeBackend | null;
    target: GlobalConfigTarget | null;
    rawConfig: string | null;
    configError: boolean;
    onActionError: (message: string | null) => void;
    onBusyChange: (busy: boolean) => void;
    onSaved: () => void;
}) {
    const t = useI18n();
    const colors = useColors();
    const [status, setStatus] = useState<ObscuraStatus | null>(null);

    // One probe per mount. Outside the Tauri shells (plain-browser dev) the
    // command rejects — that reads as an unavailable engine, logged.
    useEffect(() => {
        let cancelled = false;
        fetchObscuraStatus()
            .then((result) => {
                if (!cancelled) setStatus(result);
            })
            .catch((e) => {
                if (cancelled) return;
                logWarn(`Obscura status probe unavailable: ${e}`).catch(() => {});
                setStatus({path: null, version: null, error: "unavailable"});
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const pluginPath = target ? luminaToolsPluginPath(target.directory) : "";
    const currentOptions = useMemo(
        () => readLuminaToolsOptions(rawConfig ?? "", pluginPath) ?? {},
        [rawConfig, pluginPath],
    );
    // The in-flight flag stays inside the saver (it ignores a second save
    // while one runs); the pane-level `onBusyChange` still follows it.
    const {save} = useToolsOptionSave({api, target, rawConfig, onActionError, onBusyChange, onSaved});

    if (target?.jsonc || rawConfig === null) {
        return <ToolPaneUnavailable jsonc={target?.jsonc === true} configError={configError}/>;
    }

    const enabled = browserEnabledOf(currentOptions);
    const toggle = (on: boolean) => {
        save(withBrowserEnabled(currentOptions, on), `web screenshot: ${on ? "on" : "off"}`);
    };

    const hint = (text: string) => (
        <p className="text-xs py-1" style={{color: colors.inactiveText}}>
            {text}
        </p>
    );

    /** The sidecar's state line: its version (the path on hover), the
     *  not-found reason, or a failed probe in the danger text color. */
    const statusLine = () => {
        if (status === null) return hint(t["Loading..."]);
        if (status.path === null) {
            return (
                <>
                    {hint(t["Headless browser engine not found"])}
                    {hint(t["Reinstall Lumina Code, or run pnpm fetch:obscura in a development build"])}
                </>
            );
        }
        return (
            <Hint label={status.path} className="self-start">
                <span
                    className="block text-xs py-1 cursor-default"
                    style={{color: status.error ? "var(--color-danger-text)" : colors.inactiveText}}
                >
                    {status.error ?? status.version}
                </span>
            </Hint>
        );
    };

    return (
        <div className="flex flex-col gap-2">
            <section className="flex flex-col gap-1.5">
                <ToolPaneHeader
                    icon={<Camera size={14} className="shrink-0 opacity-60"/>}
                    title={t["Web screenshot"]}
                    description={t["Lets the AI load web pages in a bundled headless browser and look at a screenshot"]}
                    experimental
                    enabled={enabled}
                    onToggle={toggle}
                />
                {statusLine()}
            </section>
            <p className="text-2xs pt-1 leading-relaxed" style={{color: colors.inactiveText}}>
                {t["Public sites and this machine's localhost only; other private addresses are refused"]}
            </p>
            <p className="text-2xs leading-relaxed" style={{color: colors.inactiveText}}>
                {t[
                    "Turning this off also restores the server's built-in browser tools, which cannot connect to a browser in Lumina Code"
                ]}
            </p>
        </div>
    );
}
