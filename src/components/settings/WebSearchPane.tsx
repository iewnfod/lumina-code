import {useEffect, useRef, useState} from "react";
import {Globe} from "lucide-react";
import {error as logError, info as logInfo} from "@tauri-apps/plugin-log";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import type {
    IntegrationInfo,
    OpenCodeBackend,
    WebSearchProviderInfo,
} from "../../backend/opencode/index.ts";
import {updateGlobalConfig} from "../../opencode/configFiles.ts";
import {
    readWebSearch,
    WEBSEARCH_RANDOM,
    writeWebSearch,
    type GlobalConfigTarget,
    type WebSearchChoice,
} from "./modelConfig.ts";
import {ModelBadge, ToolPaneHeader, ToolPaneRow, ToolPaneUnavailable} from "./modelSettingsChrome.tsx";

/**
 * The「网页搜索」tool pane — the provider nav rail's third Tools entry
 * (beside ToolModelPane's 识图模型 / AI 权限评估), the same shape: a
 * header with the feature's switch, and a list to pick from. What it
 * edits differs from its two siblings: web search is the SERVER'S
 * built-in tool (not a lumina-tools plugin tool), so its setting is the
 * top-level `websearch` field of the global opencode.json — written
 * through the shared locked read→merge→write (updateGlobalConfig), not
 * through the plugin installer.
 *
 * THE THREE STATES the field has on server v2.0.11 (readWebSearch /
 * writeWebSearch, modelConfig.ts), each one row of the list:
 *  -「未设置」— the field is absent (most installs): the server keeps the
 *     tool available and, on the AI's first search, asks the USER to pick
 *     a provider through an in-chat form (the choice is then remembered
 *     by the server, outside the config file). This row exists so the
 *     pane never shows "off" for a tool that is actually on.
 *  - off — `websearch: false`: the server drops the tool from model
 *     requests. Switching back on restores the last pick made in this
 *     pane, else「未设置」.
 *  - a provider — `{provider: <id>}`: that provider answers every search
 *     (a chosen provider never fails over), or `"random"` (「自动」): an
 *     available provider, switching on a rate limit.
 *
 * The provider rows come from the SERVER's registry
 * (listWebSearchProviders) — never a list baked into the app — so a
 * newer server's providers appear without an update, and an id the
 * server does not know is never offered. A configured id missing from
 * the registry still gets a row (the raw id): the user's hand-written
 * value is shown as it is, never rewritten behind their back.
 *
 * Credentials are NOT this pane's business: every built-in provider
 * answers without a key on v2.0.11, and a provider's key is connected
 * on its own ProviderDetail page. Rows only REPORT the state — a
 * 「已连接」badge, or the environment variable that would connect it.
 *
 * Read scope: the GLOBAL document. A project config's own `websearch`
 * outranks it (the footer says so) — the same scope every other server
 * config editor in this pane has.
 */

/** Same warmup race as BranchPicker's branch list (useSessionActivity's
 *  vcs diff): the first /api/websearch/provider answer per server is
 *  empty while the registry lazily initializes (~250ms on v2.0.11);
 *  re-checked once. */
const PROVIDER_WARMUP_RETRY_MS = 400;

export default function WebSearchPane({
    api,
    target,
    rawConfig,
    configError,
    integrations,
    onActionError,
    onBusyChange,
    onSaved,
}: {
    api: OpenCodeBackend | null;
    target: GlobalConfigTarget | null;
    rawConfig: string | null;
    configError: boolean;
    /** The integrations catalog (null while loading) — each provider
     *  row's connection state and environment variable name. */
    integrations: IntegrationInfo[] | null;
    onActionError: (message: string | null) => void;
    onBusyChange: (busy: boolean) => void;
    onSaved: () => void;
}) {
    const t = useI18n();
    const colors = useColors();
    const [busy, setBusy] = useState(false);

    // --- the server's provider registry ---
    const [providers, setProviders] = useState<WebSearchProviderInfo[] | null>(null);
    const [providersFailed, setProvidersFailed] = useState(false);

    useEffect(() => {
        if (!api) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const attempt = (allowRetry: boolean) => {
            api.listWebSearchProviders()
                .then((list) => {
                    if (cancelled) return;
                    // v2.0.11 warmup race: the registry answers [] while it
                    // lazily initializes — re-check once before believing it.
                    if (list.length === 0 && allowRetry) {
                        timer = setTimeout(() => attempt(false), PROVIDER_WARMUP_RETRY_MS);
                        return;
                    }
                    setProviders(list);
                    setProvidersFailed(false);
                })
                .catch((e) => {
                    if (cancelled) return;
                    setProvidersFailed(true);
                    logError(`Failed to list web search providers: ${e}`).catch(() => {});
                });
        };
        attempt(true);
        return () => {
            cancelled = true;
            if (timer !== null) clearTimeout(timer);
        };
    }, [api]);

    /** The last provider pick seen in this pane — what switching the
     *  feature back on restores. Memory only (a mount's lifetime): `false`
     *  replaces the stored object, so nothing on disk remembers it. */
    const lastChoice = useRef<WebSearchChoice | null>(null);

    if (target?.jsonc || rawConfig === null) {
        return <ToolPaneUnavailable jsonc={target?.jsonc === true} configError={configError}/>;
    }

    // A document that is neither JSONC-named nor parseable reads as an
    // unrecognized value: shown with the notice below, and the next save
    // still refuses it (writeWebSearch returns null for non-JSON).
    const setting = readWebSearch(rawConfig) ?? {state: "invalid" as const};
    if (setting.state === "provider") lastChoice.current = setting;

    const enabled = setting.state !== "disabled";
    // No row is "the enabled one" while the feature is off — the list
    // greys out with nothing selected.
    const selectedId = enabled && setting.state === "provider" ? setting.id : undefined;

    /** Write a choice through the shared locked config write. A refusal
     *  surfaces the error and changes nothing on disk. */
    const save = (next: WebSearchChoice, what: string) => {
        if (!api || busy) return;
        setBusy(true);
        onBusyChange(true);
        updateGlobalConfig(api, (fresh) => writeWebSearch(fresh, next), "web search")
            .then((err) => {
                if (err === "jsonc") {
                    onActionError(t["The config file uses JSONC (comments) and cannot be edited here. Open it to edit manually."]);
                } else if (err !== null) {
                    onActionError(`${t["Save failed"]}: ${err}`);
                } else {
                    logInfo(`Saved web search setting (${what})`).catch(() => {});
                    onActionError(null);
                    onSaved();
                }
            })
            .catch((e) => {
                onActionError(`${t["Save failed"]}: ${e}`);
                logError(`Failed to save the web search setting: ${e}`).catch(() => {});
            })
            .finally(() => {
                setBusy(false);
                onBusyChange(false);
            });
    };

    const toggle = (on: boolean) => {
        save(on ? (lastChoice.current ?? {state: "unset"}) : {state: "disabled"}, on ? "on" : "off");
    };

    const integrationOf = (id: string) => integrations?.find((i) => i.id === id);
    const isConnected = (id: string) => (integrationOf(id)?.connections.length ?? 0) > 0;
    /** The environment variable that would connect a provider — the hint
     *  for a row with no stored credential. */
    const envNames = (id: string): string | undefined => {
        const method = integrationOf(id)?.methods.find((m) => m.type === "env");
        return method?.type === "env" && method.names.length > 0 ? method.names.join(", ") : undefined;
    };
    // A configured id no other row can carry: not "random", not in the
    // registry (or the registry is unavailable to confirm it).
    const unknownId =
        selectedId !== undefined && selectedId !== WEBSEARCH_RANDOM && !providers?.some((p) => p.id === selectedId)
            ? selectedId
            : undefined;

    const hint = (text: string) => (
        <p className="text-xs py-1" style={{color: colors.inactiveText}}>
            {text}
        </p>
    );

    return (
        <div className="flex flex-col gap-2">
            <section className="flex flex-col gap-1.5">
                <ToolPaneHeader
                    icon={<Globe size={14} className="shrink-0 opacity-60"/>}
                    title={t["Web search"]}
                    description={t["Lets the AI search the web for up-to-date information"]}
                    enabled={enabled}
                    onToggle={toggle}
                />
                {setting.state === "invalid" && hint(t["Unrecognized value — treated as not set"])}
                {providers === null && !providersFailed && hint(t["Loading..."])}
                {providersFailed && hint(t["Failed to load search providers"])}
                {providers !== null && providers.length === 0 && hint(t["No search providers found"])}
                <div className="flex flex-col">
                    <ToolPaneRow
                        label={t["Not set"]}
                        sub={t["The AI asks you to pick a provider on its first search"]}
                        selected={enabled && selectedId === undefined}
                        inactive={!enabled}
                        disabled={busy || !enabled}
                        onClick={() => {
                            save({state: "unset"}, "unset");
                        }}
                    />
                    <ToolPaneRow
                        label={t["Automatic"]}
                        sub={t["Picks an available provider and switches when one is rate-limited"]}
                        selected={selectedId === WEBSEARCH_RANDOM}
                        inactive={!enabled}
                        disabled={busy || !enabled}
                        onClick={() => {
                            save({state: "provider", id: WEBSEARCH_RANDOM}, "random");
                        }}
                    />
                    {providers?.map((p) => (
                        <ToolPaneRow
                            key={p.id}
                            label={p.name}
                            sub={isConnected(p.id) ? undefined : envNames(p.id)}
                            selected={selectedId === p.id}
                            inactive={!enabled}
                            disabled={busy || !enabled}
                            onClick={() => {
                                save({state: "provider", id: p.id}, p.id);
                            }}
                            trailing={isConnected(p.id) ? <ModelBadge label={t["Connected"]}/> : undefined}
                        />
                    ))}
                    {unknownId !== undefined && (
                        <ToolPaneRow
                            key={unknownId}
                            label={unknownId}
                            selected
                            inactive={!enabled}
                            disabled={busy || !enabled}
                            onClick={() => {
                                save({state: "provider", id: unknownId}, unknownId);
                            }}
                        />
                    )}
                </div>
            </section>
            <p className="text-2xs pt-1" style={{color: colors.inactiveText}}>
                {t["Stored in the global OpenCode config; a project config's own setting takes precedence"]}
            </p>
        </div>
    );
}
