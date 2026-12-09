import {useEffect, useRef, useSyncExternalStore} from "react";
import {info as logInfo, warn as logWarn} from "@tauri-apps/plugin-log";
import type {AgentSession} from "../backend/types.ts";
import type {Backend} from "../backend/backend.ts";
import {asOpenCode} from "../backend/opencode/index.ts";
import {useConnection} from "../backend/connectionContext.tsx";
import {readGlobalConfig} from "../opencode/configFiles.ts";
import {
    judgeLevelOf,
    luminaToolsPluginPath,
    readLuminaToolsOptions,
} from "../opencode/toolPluginConfig.ts";
import {peekSessionMessages} from "../opencode/useSessionMessages.ts";
import {findSessionParent} from "../opencode/useSessionRequests.ts";
import {
    parseModelRef,
    peekAudit,
    subscribeAudit,
    type JudgeAuditEntry,
} from "../opencode/permissionJudge.ts";
import {createJudgeRunner, type JudgeRunnerConfig} from "../opencode/permissionJudgeRunner.ts";

/**
 * The permission judge's React WIRING — the decisions live in
 * opencode/permissionJudge.ts (pure) and the orchestration in
 * opencode/permissionJudgeRunner.ts (dependency-injected, node-tested
 * end to end: the synchronous hold, the queue, the release paths, the
 * subagent fallback). Mounted ONCE beside useSessionRequests in the
 * SessionDataProvider, this hook only connects that runner to the app:
 *
 * - the judge's CONFIGURATION (model + level) out of the lumina-tools
 *   plugin entry in the global opencode.json, re-read on connect and on
 *   every config.updated (a backend that is not OpenCode has no such
 *   document — the judge stays off);
 * - the bus: permission.asked / permission.replied reach the runner,
 *   config.updated also drops its directory → mode cache;
 * - the lookups the runner cannot own: the sidebar's session list, the
 *   tracked transcripts, the subagent child → parent map.
 *
 * Everything is read through refs AT CALL TIME — the handle changes
 * across reconnects, the config on every save, the list on every
 * reorder — so the runner is created once for the app's lifetime
 * alongside the app-lifetime bus. See the runner's module doc for the
 * silent-hold contract and the helper-session isolation notes.
 */

/** The permission judge's audit trail, as a React binding (the held-ask
 *  set has NO binding of its own on purpose — useSessionRequests mirrors
 *  it as state in the same lane as the request list; see useHeldIds). */
export function useJudgeAudit(): readonly JudgeAuditEntry[] {
    return useSyncExternalStore(subscribeAudit, peekAudit, peekAudit);
}

export function usePermissionJudge(sessions: readonly AgentSession[]): void {
    const {api, subscribe} = useConnection();
    const apiRef = useRef<Backend | null>(null);
    apiRef.current = api;
    const subscribeRef = useRef(subscribe);
    subscribeRef.current = subscribe;
    const sessionsRef = useRef<readonly AgentSession[]>(sessions);
    sessionsRef.current = sessions;
    /** The judge's configuration — model + level; null = off. */
    const configRef = useRef<JudgeRunnerConfig | null>(null);

    // The judge options — loaded from the global config, refreshed
    // whenever ANY config write lands (ours saves the plugin entry; a
    // hand edit works too — the server hot-reloads either way).
    useEffect(() => {
        // The judge model is a Lumina setting stored in OpenCode's own
        // config document (the lumina-tools plugin entry) — a backend that is
        // not OpenCode has nowhere to read it from, so the judge stays off.
        const oc = asOpenCode(api);
        if (!oc) return;
        let cancelled = false;
        const load = () => {
            readGlobalConfig(oc).then((cfg) => {
                if (cancelled) return;
                if (!cfg) {
                    configRef.current = null;
                    return;
                }
                const options = readLuminaToolsOptions(cfg.text ?? "", luminaToolsPluginPath(cfg.target.directory));
                const parsed = options?.permissionJudge?.model ? parseModelRef(options.permissionJudge.model) : null;
                configRef.current = parsed && options ? {model: parsed, level: judgeLevelOf(options)} : null;
            }).catch((e) => {
                logWarn(`Permission judge: failed to read its options: ${e}`).catch(() => {});
            });
        };
        load();
        const off = subscribeRef.current((event) => {
            if (event.type === "config.updated") load();
        });
        return () => {
            cancelled = true;
            off();
        };
    }, [api]);

    // The runner + the bus. Created once: its dependencies are the refs
    // above, read at call time.
    useEffect(() => {
        const runner = createJudgeRunner({
            api: () => apiRef.current,
            subscribe: (handler) => subscribeRef.current(handler),
            config: () => configRef.current,
            sessions: () => sessionsRef.current,
            messagesOf: (sessionId) => peekSessionMessages(sessionId),
            parentOf: (childId) => findSessionParent(childId),
            log: {
                info: (message) => {
                    logInfo(message).catch(() => {});
                },
                warn: (message) => {
                    logWarn(message).catch(() => {});
                },
            },
        });
        return subscribeRef.current((event) => {
            switch (event.type) {
                case "permission.asked": {
                    runner.onAsked(event.data);
                    break;
                }
                case "permission.replied": {
                    runner.onReplied(event.data.requestID);
                    break;
                }
                case "config.updated": {
                    // A config write may have switched a directory's
                    // permission ladder — the next ask re-reads the mode.
                    runner.invalidateModes();
                    break;
                }
            }
        });
    }, []);
}
