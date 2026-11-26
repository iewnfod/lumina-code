import {useCallback, useEffect, useRef, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {error, info, warn} from "@tauri-apps/plugin-log";
import type {BackendStatus} from "../backend.ts";
import type {BackendEvent, BackendEventHandler} from "../events.ts";
import {isMobileApp, remoteCorsOrigins} from "../../lib/platform.ts";
import {peekMobileConnection} from "../../opencode/mobileConnection.ts";
import {LuminaServerApi} from "../../opencode/serverConnection.ts";
import {reseedAllSessions} from "../../opencode/sessionMessageStore.ts";
import {OpenCodeBackend} from "./api/index.ts";
import {toBackendEvent} from "./events.ts";
import {streamServerEvents, type OpencodeEvent} from "./eventStream.ts";

/**
 * The OpenCode backend's CONNECTION lifecycle — the hook that brings the
 * `Backend` handle into existence, and (with the handle itself) the
 * composition root's only import from this directory (App.tsx).
 *
 * DESKTOP: the Rust shell owns the server process (spawn `opencode serve`
 * on a free loopback port with a password we set, wait for readiness, kill
 * on app exit — src-tauri/src/opencode). This hook starts it, builds the
 * REST client from the returned connection, and opens the event stream
 * (fetch-based SSE: the server requires an Authorization header).
 *
 * MOBILE: no local server exists — the whole desktop tree talks to the
 * DESKTOP's OpenCode through lumina-code-server's frp route (credentials
 * from the server's exchange, a liveness-first connect and a credential
 * watch — the remote branch below).
 *
 * THE EVENT BOUNDARY lives here too: every wire frame goes through
 * toBackendEvent() before it reaches a handler, so subscribers only ever
 * see the contract's `BackendEvent` — frames the frontend does not consume
 * are dropped at the door.
 */

/** Mirrors src-tauri/src/opencode/mod.rs `OpencodeConnection`. */
interface OpencodeConnection {
    baseUrl: string;
    port: number;
    pid: number;
    version: string;
    password: string;
}

/** Mirrors src-tauri/src/opencode/mod.rs `OpencodeStatus`. */
interface OpencodeStatusPayload {
    state: "starting" | "running" | "exited" | "error";
    message: string;
}

export function useOpenCode(): {
    status: BackendStatus;
    api: OpenCodeBackend | null;
    /** Register a backend-event handler; returns its unsubscribe fn. The
     *  handler set is app-lifetime — it outlives connection instances, so a
     *  handler registered once keeps receiving across reconnects and
     *  credential rotations (the stores re-seed through the CURRENT handle). */
    subscribe: (handler: BackendEventHandler) => () => void;
} {
    const [status, setStatus] = useState<BackendStatus>({state: "connecting"});
    const [api, setApi] = useState<OpenCodeBackend | null>(null);
    const handlersRef = useRef(new Set<BackendEventHandler>());

    const subscribe = useCallback((handler: BackendEventHandler) => {
        handlersRef.current.add(handler);
        return () => {
            handlersRef.current.delete(handler);
        };
    }, []);

    // THE EVENT BOUNDARY: one wire frame → one contract event (or nothing),
    // fanned out to every registered handler.
    const dispatch = (frame: OpencodeEvent): void => {
        const event: BackendEvent | null = toBackendEvent(frame);
        if (!event) return;
        for (const handler of handlersRef.current) handler(event);
    };

    useEffect(() => {
        let cancelled = false;
        let abortStream: AbortController | null = null;
        let unlistenStatus: (() => void) | undefined;

        // The About pane's version read: the handshake value is the SPAWN
        // side's parse (and null on the frp path — no local binary), so
        // once connected we ask the server ITSELF via GET /api/info and
        // refine the status in place. Cosmetic on the local shell (same
        // number), the honest source on remote.
        const settleServerVersion = (client: OpenCodeBackend) => {
            client.info().then((info) => {
                if (cancelled) return;
                setStatus((prev) => (prev.state === "connected" ? {...prev, version: info.version} : prev));
            }).catch((e) => {
                warn(`Server info query failed (version stays handshake-reported): ${e}`).catch(() => {});
            });
        };

        (async () => {
            try {
                if (isMobileApp()) {
                    // REMOTE MODE (mobile v2): no local server is spawned
                    // — the full desktop tree talks DIRECTLY to the
                    // desktop's opencode through the server's frp route
                    // (`<server>/t/<routeId>/` — nginx strips the prefix,
                    // frps routes by Host, the desktop's frpc pipes to
                    // 127.0.0.1). The credential comes from the server's
                    // credential exchange: GET /api/frp/connect returns
                    // the account's current route id + the desktop's
                    // opencode password (registered by the desktop's
                    // remote-access engine, hooks/useServerFrp.ts).
                    const conn = peekMobileConnection();
                    if (!conn) {
                        setStatus({state: "error", message: "Not signed in"});
                        return;
                    }
                    const server = new LuminaServerApi(conn.url, conn.token);

                    // Credential acquisition loop: a 404 (the desktop
                    // never registered) or 503 (server without frps)
                    // renders an honest error but keeps retrying — the
                    // desktop may come online at any moment.
                    const fetchConnect = async (): Promise<{routeId: string; password: string}> => {
                        for (;;) {
                            if (cancelled) throw new Error("cancelled");
                            try {
                                return await server.frpConnect();
                            } catch (e) {
                                const status = (e as {status?: number}).status;
                                if (!cancelled) {
                                    setStatus(
                                        status === 404
                                            ? {
                                                state: "error",
                                                reason: "no-desktop",
                                                message: "No desktop registered for this account (enable remote access in the desktop's Server settings)",
                                            }
                                            : {state: "error", message: String(e)},
                                    );
                                }
                                await new Promise((r) => setTimeout(r, 5000));
                            }
                        }
                    };
                    const first = await fetchConnect();

                    const build = (connect: {routeId: string; password: string}) => {
                        const baseUrl = `${conn.url}/t/${connect.routeId}`;
                        const authorization = `Basic ${btoa(`opencode:${connect.password}`)}`;
                        return new OpenCodeBackend(baseUrl, authorization);
                    };
                    const openStream = (client: OpenCodeBackend) => {
                        abortStream?.abort();
                        abortStream = new AbortController();
                        streamServerEvents(
                            client.baseUrl,
                            client.authorization,
                            dispatch,
                            abortStream.signal,
                            () => {
                                // Reconnect heal: bus frames eaten by the
                                // disconnect are gone for good — re-seed every
                                // tracked session from the settled truth.
                                reseedAllSessions(client);
                            },
                        ).catch((e) => {
                            if (!cancelled) error(`Remote event stream ended: ${e}`).catch(() => {});
                        });
                    };

                    // LIVENESS-FIRST connect: the credential exchange
                    // above succeeds even while the desktop is offline
                    // (frps holds the route, the desktop's frpc is down
                    // — the credentials alone would happily "connect"
                    // to nothing), so the DATA PATH is probed BEFORE
                    // the app flips to connected: entering the welcome
                    // surface with the desktop unreachable would strand
                    // the user in a broken app with no explanation. A
                    // 401 here means the desktop restarted and rotated
                    // its opencode password — re-fetch the credentials
                    // and rebuild (retrying the stale ones would loop
                    // forever); any other failure renders an honest
                    // error state (once — the retry loop stays quiet)
                    // until the desktop answers.
                    let current = first;
                    let client = build(current);
                    let reportedOffline = false;
                    for (;;) {
                        if (cancelled) return;
                        try {
                            // Liveness probe only — the body is ignored
                            // (the full list is ~300KB over the frp route).
                            await client.ping();
                            break;
                        } catch (e) {
                            if (cancelled) return;
                            if ((e as {status?: number}).status === 401) {
                                info("Remote credentials rotated before connect — re-fetching frp connect info").catch(() => {});
                                current = await fetchConnect();
                                client = build(current);
                                continue;
                            }
                            if (!reportedOffline) {
                                reportedOffline = true;
                                error(`Remote route not reachable (desktop offline?); will retry until it answers: ${e}`).catch(() => {});
                                setStatus({state: "error", reason: "desktop-offline", message: String(e)});
                            }
                            await new Promise((r) => setTimeout(r, 5000));
                        }
                    }

                    openStream(client);
                    setApi(client);
                    setStatus({state: "connected", baseUrl: client.baseUrl, version: null});
                    settleServerVersion(client);
                    info(`Connected via frp route ${current.routeId} at ${conn.url}`).catch(() => {});

                    // CREDENTIAL WATCH (slow, 30s). The fast-poll phase
                    // that used to live here is gone — the probe above
                    // already gated the connected flip, so the one-shot
                    // seeds that fire on the api flip run against a
                    // confirmed-live data path. A 401 means the desktop
                    // restarted and rotated its opencode password —
                    // re-fetch the connect info, rebuild the handle +
                    // stream, reseed, and KEEP WATCHING: the watch used
                    // to exit after one heal, leaving a SECOND rotation
                    // (another desktop restart) with an SSE loop retrying
                    // stale credentials forever. Non-401 blips stay
                    // connected (the stream's own heal covers them).
                    const gate = async () => {
                        for (;;) {
                            await new Promise((r) => setTimeout(r, 30_000));
                            if (cancelled) return;
                            try {
                                // Liveness/401 watch — body ignored, keep
                                // the probe cheap (frp route, every 30s).
                                await client.ping();
                            } catch (e) {
                                if (cancelled) return;
                                if ((e as {status?: number}).status !== 401) continue;
                                info("Remote credentials rotated — re-fetching frp connect info").catch(() => {});
                                try {
                                    client = build(await server.frpConnect());
                                    openStream(client);
                                    setApi(client);
                                    reseedAllSessions(client);
                                    setStatus({state: "connected", baseUrl: client.baseUrl, version: null});
                                    settleServerVersion(client);
                                    // No return — the loop keeps guarding
                                    // against every LATER rotation too.
                                } catch (re) {
                                    error(`frp connect re-fetch failed: ${re}`).catch(() => {});
                                }
                            }
                        }
                    };
                    void gate();
                    return;
                }

                // The webview origins are forwarded to the repeatable
                // `--cors` flag: our own origin plus the REMOTE mobile
                // origins that reach this server through the frp route.
                const conn = await invoke<OpencodeConnection>("opencode_start", {
                    origins: [window.location.origin, ...remoteCorsOrigins()],
                });
                if (cancelled) return;

                const authorization = `Basic ${btoa(`opencode:${conn.password}`)}`;
                const client = new OpenCodeBackend(conn.baseUrl, authorization);

                // Event bus: dispatch every frame to the registered handlers.
                abortStream = new AbortController();
                streamServerEvents(
                    conn.baseUrl,
                    authorization,
                    dispatch,
                    abortStream.signal,
                ).catch((e) => {
                    if (!cancelled) error(`Event stream ended: ${e}`).catch(() => {});
                });

                setApi(client);
                setStatus({state: "connected", baseUrl: conn.baseUrl, version: conn.version});
                settleServerVersion(client);
                info(`Connected to OpenCode v${conn.version} at ${conn.baseUrl}`).catch(() => {});

                // One read to validate the API path; the chat view consumes
                // the rest later.
                client.listSessions().then(({sessions}) => {
                    info(`OpenCode reports ${sessions.length} existing session(s)`).catch(() => {});
                }).catch((e) => {
                    error(`Failed to list OpenCode sessions: ${e}`).catch(() => {});
                });
            } catch (e) {
                if (!cancelled) {
                    setStatus({state: "error", message: String(e)});
                    error(`OpenCode connection failed: ${e}`).catch(() => {});
                }
            }
        })();

        // Async server exits (crash, unexpected termination) surface here.
        listen<OpencodeStatusPayload>("opencode-status", (e) => {
            if (e.payload.state === "exited" || e.payload.state === "error") {
                setStatus({state: "error", message: e.payload.message});
                setApi(null);
            }
        }).then((un) => {
            if (cancelled) un();
            else unlistenStatus = un;
        }).catch((e) => {
            error(`Failed to listen for opencode-status: ${e}`).catch(() => {});
        });

        return () => {
            cancelled = true;
            abortStream?.abort();
            unlistenStatus?.();
            // Note: the server itself is NOT stopped here — its lifecycle is
            // owned by Rust (killed on app exit), so React StrictMode's
            // mount/unmount/mount cycle cannot tear it down mid-flight.
        };
    }, []);

    return {status, api, subscribe};
}
