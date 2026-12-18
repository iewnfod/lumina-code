import {invoke} from "@tauri-apps/api/core";

/**
 * The Obscura sidecar's status as the Rust host reports it — the 网页截图
 * settings pane's status row. The sidecar itself (the headless browser
 * behind the lumina-tools plugin's web_screenshot tool) is run by the
 * PLUGIN inside the opencode server process, not by this frontend; Rust
 * only locates it (src-tauri/src/obscura.rs: the resource/dev/PATH ladder it
 * shares with frpc) and answers this probe. This module is the frontend's
 * one naming of that command (the desktop_notify / frp_status pattern —
 * cross-boundary strings change on both sides or never).
 */
export interface ObscuraStatus {
    /** The resolved sidecar path; null when no binary was found. */
    path: string | null;
    /** The first line of `obscura --version`, e.g. "obscura 0.2.9". */
    version: string | null;
    /** A short reason when the probe failed: "not found", a non-zero exit,
     *  or the 5 s timeout. */
    error: string | null;
}

/** Ask the Rust host where the bundled Obscura sidecar is and whether it
 *  answers. Rejects outside the Tauri shells (plain-browser dev). */
export function fetchObscuraStatus(): Promise<ObscuraStatus> {
    return invoke<ObscuraStatus>("obscura_status");
}
