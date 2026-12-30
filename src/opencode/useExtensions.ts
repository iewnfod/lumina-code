import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {error as logError, warn as logWarn} from "@tauri-apps/plugin-log";
import type {Backend} from "../backend/backend.ts";
import {globalConfigTarget} from "./configFiles.ts";
import {serializeConfigWrite} from "./pluginConfigShared.ts";
import {useConnection} from "../backend/connectionContext.tsx";
import {useIntegrationOAuth, type OAuthFlow} from "../hooks/useIntegrationOAuth.ts";
import {
    disabledPluginIds,
    mergeMcpDisabled,
    mergePluginDirective,
    mcpDirectiveDocument,
    mcpServerTypes,
    pluginDirectiveDocument,
} from "./pluginsMcp.ts";
import {
    asOpenCode,
    type IntegrationOAuthMethod,
    type McpServerInfo,
    type OpencodeConfigEntry,
    type OpencodePluginInfo,
} from "../backend/opencode/index.ts";

/**
 * The Plugins & MCP management surface's stateful half (the pure
 * read/merge logic lives in pluginsMcp.ts; the UI in
 * settings/ExtensionsSettings.tsx). Mounted inside the settings pane —
 * it loads on mount, refreshes on the three bus signals (plugin.updated,
 * mcp.status.changed, config.updated — a toggle's write hot-reloads the
 * server, which fires these back) and performs the toggles.
 *
 * Every toggle is a config-document rewrite (read raw → merge → fs
 * write), the same diff-discipline as the lumina-tools installer: the
 * merge preserves every unrelated field, and a document we cannot
 * machine-rewrite (JSONC) or a failed read REFUSES the write instead of
 * guessing. The local rows update optimistically and are corrected by
 * the event-driven refresh.
 *
 * MCP SIGN-IN: a remote MCP server in `needs_auth` has NO dedicated auth
 * endpoint on the server (binary- + curl-verified v2.0.11; the v2.7.0
 * OpenAPI is the same). Each `type: "remote"` server with OAuth enabled
 * registers an integration for itself at runtime (`integrationID` =
 * `mcp_<hash>`, one `oauth` method), and signing in IS an OAuth attempt
 * against that integration — the TUI's `/mcps` does the same. This hook
 * resolves the method and hands the flow to the SHARED browser-OAuth
 * machine (hooks/useIntegrationOAuth: opens the URL, polls, cancels);
 * the server reconnects the MCP server on completion and the
 * `mcp.status.changed` this hook already subscribes to reloads the rows.
 * `POST /api/experimental/mcp/{server}/connect` only reconnects — it
 * answers `needs_auth` again without starting an authorization.
 */

/** One manageable plugin row: either a loaded one (id present, maybe
 * failed), a directive-disabled one (absent from /api/plugin, id from
 * the remove directive), or an unloadable module (failed before
 * exporting an id — display-only, no toggle). */
export interface ManagedPluginRow {
    /** null when the module failed before exporting an id. */
    id: string | null;
    /** Disabled via a remove directive (not in /api/plugin). */
    disabled: boolean;
    source?: OpencodePluginInfo["source"];
    state?: OpencodePluginInfo["state"];
}

/** Why a document rewrite was refused — drives the UI's inline notice. */
export type ToggleError =
    | "no-document"
    | "jsonc"
    | "read-failed"
    | "merge-refused"
    | "write-failed";

/** The sign-in flow of ONE MCP server row — the shared OAuth machine's
 *  state (hooks/useIntegrationOAuth) projected onto the server whose
 *  `integrationID` the running attempt targets. */
export interface McpSignInFlow {
    server: string;
    status: OAuthFlow["status"];
    /** The authorization page — "Open in browser" re-raises it. */
    url: string;
    /** The server's own wording for the wait (shown while pending). */
    instructions: string;
}

export interface ExtensionsState {
    loading: boolean;
    plugins: ManagedPluginRow[];
    mcpServers: McpServerInfo[];
    /** Connection type per MCP server name (display label — the status
     *  endpoint carries no type; derived from the config documents). */
    mcpTypes: ReadonlyMap<string, "local" | "remote">;
    /** The global config directory (an always-existing cwd for shell
     *  probes — the log reader needs one), or null before the first
     *  load / when there is no config location. */
    configDirectory: string | null;
    /** Toggle requests in flight (id or server name) — disables the row. */
    pending: ReadonlySet<string>;
    /** The last toggle failure, keyed by row (id / server name). */
    errors: ReadonlyMap<string, ToggleError>;
    /** The MCP sign-in flow bound to a row, or null while none has run.
     *  ONE flow at a time (the shared OAuth machine's constraint). */
    mcpSignIn: McpSignInFlow | null;
    /** Why a sign-in could not START, per server name (the raw message).
     *  An attempt that fails or expires reports through `mcpSignIn.status`
     *  instead. */
    authErrors: ReadonlyMap<string, string>;
    reload: () => void;
    togglePlugin: (pluginId: string, disabled: boolean) => void;
    toggleMcp: (name: string, disabled: boolean) => void;
    /** Start the browser sign-in of a `needs_auth` MCP server (needs its
     *  `integrationID` — a server without one has no flow to start). */
    signInMcp: (name: string) => void;
    cancelMcpSignIn: () => void;
}

/** Split a document path into its directory + file name (the
 * readTextFile signature — location-confined reads address the
 * containing directory). */
function splitPath(file: string): {directory: string; name: string} {
    const parts = file.split("/");
    const name = parts.pop() ?? "opencode.json";
    return {directory: parts.join("/") || "/", name};
}

/** Merge the runtime plugin list with the directive-derived disabled
 * rows (pure — the modal derives once per load). */
function pluginRows(plugins: OpencodePluginInfo[], disabled: Set<string>): ManagedPluginRow[] {
    const rows: ManagedPluginRow[] = [];
    const seen = new Set<string>();
    for (const plugin of plugins) {
        if (plugin.source.type === "builtin") continue;
        if (plugin.id != null) seen.add(plugin.id);
        rows.push({
            id: plugin.id ?? null,
            disabled: plugin.id != null ? disabled.has(plugin.id) : false,
            source: plugin.source,
            state: plugin.state,
        });
    }
    // Directive-disabled plugins are invisible to /api/plugin — add the
    // rows the runtime list missed.
    for (const id of disabled) {
        if (!seen.has(id)) rows.push({id, disabled: true});
    }
    return rows;
}

export function useExtensions(open: boolean): ExtensionsState {
    const {api, subscribe} = useConnection();
    const [loading, setLoading] = useState(false);
    const [plugins, setPlugins] = useState<ManagedPluginRow[]>([]);
    const [mcpServers, setMcpServers] = useState<McpServerInfo[]>([]);
    const [mcpTypes, setMcpTypes] = useState<ReadonlyMap<string, "local" | "remote">>(new Map());
    const [entries, setEntries] = useState<OpencodeConfigEntry[]>([]);
    const [configDirectory, setConfigDirectory] = useState<string | null>(null);
    const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
    const [errors, setErrors] = useState<ReadonlyMap<string, ToggleError>>(new Map());
    // Reload debouncer — config.updated / plugin.updated arrive in one
    // burst after every write; collapse them into a single re-pull.
    const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // In-flight toggle keys (the re-entry fence — mirrors the `pending`
    // state but readable synchronously inside runToggle).
    const inFlightRef = useRef<Set<string>>(new Set());
    const apiRef = useRef<Backend | null>(null);
    apiRef.current = api;
    const seqRef = useRef(0);

    const reload = useCallback(() => {
        // Plugins, MCP servers and config documents are OpenCode's own
        // machinery (the host-specific surface) — any other backend leaves
        // the pane empty.
        const current = asOpenCode(apiRef.current);
        if (!current) return;
        const seq = ++seqRef.current;
        setLoading(true);
        Promise.all([current.listPlugins(), current.listMcpServers(), current.listConfigEntries()])
            .then(([pluginList, mcpList, entryList]) => {
                if (seq !== seqRef.current) return;
                setEntries(entryList);
                setPlugins(pluginRows(pluginList, disabledPluginIds(entryList)));
                setMcpServers(mcpList);
                setMcpTypes(mcpServerTypes(entryList));
                setConfigDirectory(globalConfigTarget(entryList)?.directory ?? null);
            })
            .catch((e) => {
                logWarn(`Failed to load plugins/MCP state: ${e}`).catch(() => {});
            })
            .finally(() => {
                if (seq === seqRef.current) setLoading(false);
            });
    }, []);

    useEffect(() => {
        if (!open || !api) return;
        reload();
        return subscribe((event) => {
            if (event.type !== "plugin.updated" && event.type !== "mcp.status.changed" && event.type !== "config.updated") {
                return;
            }
            if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
            reloadTimerRef.current = setTimeout(reload, 300);
        });
    }, [open, api, subscribe, reload]);

    useEffect(() => () => {
        if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    }, []);

    // --- MCP sign-in (see the header): the shared OAuth machine owns the
    // attempt; this block resolves the target row and files start errors.
    const [authErrors, setAuthErrors] = useState<ReadonlyMap<string, string>>(new Map());
    // The row a running START belongs to — the OAuth machine reports its
    // errors without a target, so the ref holds it from signInMcp until
    // the machine reports it is no longer busy.
    const authTargetRef = useRef<string | null>(null);
    const setAuthError = useCallback((server: string, message: string | null) => {
        setAuthErrors((prev) => {
            if ((prev.get(server) ?? null) === message) return prev;
            const next = new Map(prev);
            if (message === null) next.delete(server);
            else next.set(server, message);
            return next;
        });
    }, []);
    const {oauth, startOAuth, cancelOAuth} = useIntegrationOAuth(
        asOpenCode(api),
        (message) => {
            const server = authTargetRef.current;
            if (server !== null) setAuthError(server, message);
        },
        // Only the busy edge retires the target: a settled start (either
        // outcome) stops attributing later messages to its row.
        (busy) => {
            if (!busy) authTargetRef.current = null;
        },
        reload,
    );

    const signInMcp = useCallback(
        (name: string) => {
            const integrationID = mcpServers.find((server) => server.name === name)?.integrationID;
            const current = asOpenCode(apiRef.current);
            if (!current || !integrationID) {
                logWarn(`MCP sign-in unavailable for ${name}: no OAuth integration`).catch(() => {});
                authTargetRef.current = null;
                setAuthError(name, "no OAuth integration for this server");
                return;
            }
            authTargetRef.current = name;
            setAuthError(name, null);
            current
                .getIntegration(integrationID)
                .then((info) => {
                    const method = info.methods.find(
                        (candidate): candidate is IntegrationOAuthMethod => candidate.type === "oauth",
                    );
                    if (!method) throw new Error(`integration ${integrationID} declares no OAuth method`);
                    startOAuth(integrationID, method);
                })
                .catch((e) => {
                    logError(`MCP sign-in failed to start for ${name}: ${e}`).catch(() => {});
                    authTargetRef.current = null;
                    setAuthError(name, String(e));
                });
        },
        [mcpServers, setAuthError, startOAuth],
    );

    /** The running flow filed onto the row whose integration it targets. */
    const mcpSignIn = useMemo<McpSignInFlow | null>(() => {
        if (!oauth) return null;
        const server = mcpServers.find((candidate) => candidate.integrationID === oauth.integrationId);
        if (!server) return null;
        return {
            server: server.name,
            status: oauth.status,
            url: oauth.attempt.url,
            instructions: oauth.attempt.instructions,
        };
    }, [oauth, mcpServers]);

    /** Read a config document's raw text (null = absent). Throws mean
     * "state unknowable" — the caller refuses the write. */
    const readDocument = useCallback(async (file: string): Promise<string> => {
        const current = apiRef.current;
        if (!current) throw "no-api";
        const {directory, name} = splitPath(file);
        try {
            return (await current.readTextFile(directory, name)) ?? "";
        } catch {
            throw "read-failed";
        }
    }, []);

    /** The shared toggle pipeline: pick the document, read, merge,
     * write — logging and surfacing every refusal. A row's in-flight
     * request (keyed by id/name) fences re-entry — a double click must
     * not race two config writes. */
    const runToggle = useCallback(
        (key: string, pickFile: () => string | null, merge: (raw: string) => string | null, apply: () => void) => {
            const current = apiRef.current;
            if (!current) return;
            if (inFlightRef.current.has(key)) return;
            const file = pickFile();
            if (!file) {
                setErrors((prev) => new Map(prev).set(key, "no-document"));
                return;
            }
            if (!file.endsWith(".json")) {
                // JSONC documents must not be machine-rewritten.
                setErrors((prev) => new Map(prev).set(key, "jsonc"));
                return;
            }
            setPending((prev) => new Set(prev).add(key));
            inFlightRef.current.add(key);
            setErrors((prev) => {
                const next = new Map(prev);
                next.delete(key);
                return next;
            });
            apply();
            // The whole read→merge→write batch rides the SHARED config
            // write lock (pluginConfigShared): the lumina-tools and
            // office-tools connect-time installers run their own
            // batches against the same documents, and an unlocked batch
            // interleaving between one of their reads and writes would
            // clobber entries.
            serializeConfigWrite(async () => {
                const raw = await readDocument(file);
                const text = merge(raw);
                if (text === null) throw "merge-refused";
                await current.writeTextFile(file, text);
            }).catch((e) => {
                const reason: ToggleError = e === "read-failed" || e === "merge-refused" ? e : "write-failed";
                logWarn(`Plugin/MCP toggle on ${file} refused (${reason})`).catch(() => {});
                setErrors((prev) => new Map(prev).set(key, reason));
                reload();
            }).finally(() => {
                inFlightRef.current.delete(key);
                setPending((prev) => {
                    const next = new Set(prev);
                    next.delete(key);
                    return next;
                });
            });
        },
        [readDocument, reload],
    );

    const togglePlugin = useCallback(
        (pluginId: string, disabled: boolean) => {
            runToggle(
                pluginId,
                () => pluginDirectiveDocument(entries, pluginId)?.file ?? null,
                (raw) => mergePluginDirective(raw, pluginId, disabled),
                // Optimistic row flip; the event-driven reload corrects.
                () =>
                    setPlugins((prev) =>
                        prev.map((row) => (row.id === pluginId ? {...row, disabled} : row)),
                    ),
            );
        },
        [entries, runToggle],
    );

    const toggleMcp = useCallback(
        (name: string, disabled: boolean) => {
            runToggle(
                name,
                () => mcpDirectiveDocument(entries, name)?.file ?? null,
                (raw) => mergeMcpDisabled(raw, name, disabled),
                () =>
                    setMcpServers((prev) =>
                        prev.map((server) =>
                            server.name === name
                                ? {...server, status: {...server.status, status: disabled ? "disabled" : "pending"}}
                                : server,
                        ),
                    ),
            );
        },
        [entries, runToggle],
    );

    return {
        loading,
        plugins,
        mcpServers,
        mcpTypes,
        configDirectory,
        pending,
        errors,
        mcpSignIn,
        authErrors,
        reload,
        togglePlugin,
        toggleMcp,
        signInMcp,
        cancelMcpSignIn: cancelOAuth,
    };
}
