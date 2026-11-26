import {platform} from "@tauri-apps/plugin-os";

/**
 * The plugin's js side reads a global the RUST plugin's init script
 * plants (window.__TAURI_OS_PLUGIN_INTERNALS__) — SYNCHRONOUSLY, so on
 * a shell that resolves WITHOUT the os plugin (HarmonyOS: the ohos
 * target-scoped dependency table excludes it, see
 * mobile/src-tauri/Cargo.toml) the global is undefined and platform()
 * THROWS. Reading it defensively is the difference between "glass off"
 * and React tearing the whole tree out at InnerApp's first render
 * (live-observed as the post-login white screen on ohos, 2026-11-02).
 * `undefined` reads as "not macos / not linux" — correct for ohos:
 * ArkWeb is Chromium (backdrop-filter works, glass stays on) and none
 * of the linux-gated chrome (Blur my Shell, window outline, CEF
 * detection) applies there.
 */
function osPlatform(): string | undefined {
    try {
        return platform();
    } catch {
        return undefined;
    }
}

export function isMacOS() {
    return osPlatform() === "macos";
}

export function isLinux() {
    return osPlatform() === "linux";
}

/**
 * Whether the webview is the CEF (Chromium) runtime — cef 分支.
 *
 * Linux-only by construction: the Linux system webview (WebKitGTK) never
 * carries the Chrome UA token, and Windows' WebView2 does (so the isLinux
 * guard keeps that platform on the self-drawn-corner design). Under CEF the
 * window is opaque and the WM rounds its outer corners natively, so only
 * WINDOW-level corner chrome must stay off (the windowOutline inset arc —
 * its 16px radius can't match the WM's) — see App.tsx. The IN-PAGE content
 * chrome (MaskedSurface corner clipping + the chrome-glass layer beneath
 * the content) is deliberately NOT gated: those corner cutaways expose an
 * in-page layer, not the desktop, so they render identically on an opaque
 * window.
 */
export function isCefRuntime() {
    return isLinux() && / Chrome\/\d+/.test(navigator.userAgent);
}

/**
 * Extra CORS origins the local opencode server must allow beyond the
 * desktop webview's own: the REMOTE clients that reach it through the
 * frp route. These are the fixed webview origins of a Tauri v2 mobile
 * app (verified constants — Android serves assets from
 * http://tauri.localhost, Windows-flavored builds use https, iOS uses
 * the custom scheme) plus the mobile dev server. All of them are
 * still gated by opencode's basic auth — CORS only lets the preflight
 * through. Passed to the repeatable `--cors` flag at spawn
 * (opencode_start's `origins`).
 */
export function remoteCorsOrigins(): string[] {
    return [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
        "http://localhost:1421",
    ];
}

declare global {
    interface Window {
        /** Set by the MOBILE entry (src/mobile/kv.ts) before the app
         * bundle imports — the one flag distinguishing the mobile app
         * (desktop UI tree over a remote route) from the desktop. */
        __LUMINA_MOBILE__?: boolean;
    }
}

/**
 * Whether this is the MOBILE app (the second vite entry): the desktop
 * UI tree running against a REMOTE opencode via the server's frp
 * direct route — see backend/opencode/useOpenCode.ts's remote branch. Decided
 * by a window flag the mobile entry plants before any module evaluates
 * (kv.ts loads before the app bundle by construction).
 */
export function isMobileApp() {
    return typeof window !== "undefined" && window.__LUMINA_MOBILE__ === true;
}
