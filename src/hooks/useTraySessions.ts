import {useEffect, useRef} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {warn} from "@tauri-apps/plugin-log";
import {isCefRuntime, isMobileApp} from "../lib/platform.ts";

/**
 * The system tray's RUNNING-SESSION segment (src-tauri/src/tray.rs) — its
 * frontend half, both directions:
 *
 *  UP: Rust owns the native menu but knows nothing about sessions, so
 *  whenever the busy set or a running session's title moves, the list is
 *  pushed through the `tray_set_sessions` command and Rust rebuilds the
 *  segment ahead of its static items (an identical list is dropped on
 *  both sides — a rebuild while the menu is open reshuffles it under the
 *  cursor).
 *
 *  DOWN: clicking an entry shows the window Rust-side, then
 *  `lumina-open-session` {id} arrives here and `onOpen(id)` switches the
 *  surface to that session — the caller owns the daily/dev half.
 *
 *  CROSS-BOUNDARY STRINGS (AGENTS.md rule 8): `tray_set_sessions`,
 *  `lumina-open-session` (tray.rs's OPEN_SESSION_EVENT) and the
 *  `{sessions: [{id, title}]}` payload shape mirror
 *  tray.rs — change both or neither.
 *
 *  Mobile (its own Rust shell) and the CEF runtime (no tray module) never
 *  register the command; the hook is inert there — zero IPC, zero logs.
 */

/** One running session as the tray lists it — `tray_set_sessions`' payload
 *  element (tray.rs's TraySession). The structural twin of
 *  sessionGrouping.ts's TraySessionRow, which produces it: hooks never
 *  import components, and the shape is two plain strings. */
interface TraySession {
    id: string;
    title: string;
}

/** The list last pushed, as its JSON — the caller rebuilds `running` as a
 *  fresh array every render, so identity says nothing; the VALUE is what
 *  the tray cares about. Module-level on purpose — StrictMode's remount
 *  must not push the same list twice. Starts UNSET so the first effect
 *  always pushes (an empty list included): Rust drops an identical list
 *  as a no-op, and a webview reload that lost a running session meanwhile
 *  still converges the menu instead of leaving a stale entry behind. */
let lastPushed = "";

/** Latched after a failed push: a shell without the command, or a tray
 *  that failed to set up, is a permanent condition for this run and must
 *  not log on every busy flip. */
let pushBroken = false;

export function useTraySessions(
    running: readonly TraySession[],
    onOpen: (id: string) => void,
): void {
    // --- Up: the menu mirrors the busy set ---
    useEffect(() => {
        if (pushBroken || isMobileApp() || isCefRuntime()) return;
        const key = JSON.stringify(running);
        if (key === lastPushed) return;
        lastPushed = key;
        invoke("tray_set_sessions", {sessions: running}).catch((e) => {
            pushBroken = true;
            warn(`Tray running-session menu unavailable, giving up for this run: ${e}`).catch(() => {});
        });
    }, [running]);

    // --- Down: a tray entry click opens the session ---
    // The listener registers once; the callback is read through a ref so
    // it always sees the live session list and mode.
    const onOpenRef = useRef(onOpen);
    onOpenRef.current = onOpen;
    useEffect(() => {
        if (isMobileApp()) return;
        const unlisten = listen<{id: string}>("lumina-open-session", (e) => {
            onOpenRef.current(e.payload.id);
        }).catch((e) => {
            warn(`Failed to listen lumina-open-session: ${e}`).catch(() => {});
        });
        return () => {
            void unlisten.then((fn) => {
                if (fn) fn();
            });
        };
    }, []);
}
