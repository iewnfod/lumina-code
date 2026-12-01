//! The system tray — close-to-tray for the desktop shells.
//!
//! While the main window is hidden (closed without quitting), the app
//! process, the webview, the opencode server and the frpc sidecar all stay
//! alive: sessions keep streaming (SSE), the frp heartbeat keeps the
//! remote-access route registered, and mobile clients are unaffected. The
//! tray is the visible handle for that background state:
//!  - left-click the icon / 「显示主界面」 → un-hide + focus the window
//!  - 「退出」 → `app.exit(0)`, which flows through the existing
//!    ExitRequested/Exit shutdown hook in lib.rs that stops the opencode
//!    server and frpc (so "quit" means quit — no zombie children).
//!  - a RUNNING SESSION's entry → un-hide + focus the window AND emit
//!    [`OPEN_SESSION_EVENT`] with the session id, so the frontend also
//!    switches its surface to it (the frontend decides the session's
//!    daily/dev half). The segment at the top of the menu is the
//!    frontend's picture of the busy sessions, pushed through the
//!    `tray_set_sessions` command by src/hooks/useTraySessions.ts — the
//!    frontend owns the names (its own "Untitled" fallback + language),
//!    Rust only renders them.
//!
//! Menu/notification copy picks zh vs en via sys-locale: the tray is a
//! Rust-side native menu and never passes through the frontend i18n stack.
//!
//! Desktop-only, mounted by the webkit shell (lib.rs); the CEF shell does
//! not mount this file yet — tauri v3-alpha + tauri-runtime-cef tray
//! support is unverified there, so that shell keeps close-window=exit
//! (and never registers `tray_set_sessions` — the frontend hook guards
//! on the CEF runtime).

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// Window-restored signal emitted from [`show_main_window`] once the window
/// is visible again. CROSS-RUST/FRONTEND STRING (AGENTS.md rule 8): the
/// frontend twin is the `listen("lumina-window-restored", …)` in
/// src/hooks/useWindowFirstShow.ts, which re-applies the native
/// ext-background-effect-v1 blur — a hide/show cycle destroys and rebuilds
/// the wl_surface, so the effect object goes inert and must be re-pushed.
pub const WINDOW_RESTORED_EVENT: &str = "lumina-window-restored";

/// Open-a-session signal: clicking a running session's entry shows the
/// window (the icon click's behavior) AND emits this with the session id,
/// so the frontend switches its surface to it. CROSS-RUST/FRONTEND STRING
/// (AGENTS.md rule 8): the frontend twin is the
/// `listen("lumina-open-session", …)` in src/hooks/useTraySessions.ts.
pub const OPEN_SESSION_EVENT: &str = "lumina-open-session";

/// Menu id prefix of a running session's entry; the rest of the id is the
/// session id. Private to this file — the frontend never sees menu ids.
const SESSION_ITEM_PREFIX: &str = "session:";

/// Payload of [`OPEN_SESSION_EVENT`].
#[derive(Clone, Serialize)]
pub struct OpenSessionPayload {
    pub id: String,
}

/// One running session as the frontend reports it to `tray_set_sessions`.
#[derive(Deserialize)]
pub struct TraySession {
    pub id: String,
    pub title: String,
}

/// The tray's menu plus the dynamic running-session segment at its top.
/// Managed by [`setup`]; [`tray_set_sessions`] rewrites the segment.
struct TrayMenuState {
    menu: Menu<tauri::Wry>,
    segment: Mutex<SessionSegment>,
}

/// The running-session segment as last synced: a disabled "Running
/// sessions (N)" header, one entry per session and a divider closing the
/// segment off from the static items (show / separator / quit) — inserted
/// ahead of them, so with no running session the menu is exactly the
/// static three. `last` short-circuits an identical re-sync so the live
/// menu is never rebuilt needlessly — a rebuild while the user has the
/// menu open reshuffles it under the cursor.
#[derive(Default)]
struct SessionSegment {
    header: Option<MenuItem<tauri::Wry>>,
    items: Vec<MenuItem<tauri::Wry>>,
    divider: Option<PredefinedMenuItem<tauri::Wry>>,
    last: Vec<(String, String)>,
}

struct TrayTexts {
    show: &'static str,
    quit: &'static str,
    /// The running-session segment's header label (count appended).
    running: &'static str,
    notify_title: &'static str,
    notify_body: &'static str,
}

/// zh copy when the system locale is Chinese*, English otherwise.
fn texts() -> TrayTexts {
    let zh = sys_locale::get_locale()
        .map(|l| l.to_lowercase().starts_with("zh"))
        .unwrap_or(false);
    if zh {
        TrayTexts {
            show: "显示主界面",
            quit: "退出",
            running: "运行中的会话",
            notify_title: "Lumina Code 仍在后台运行",
            notify_body: "会话与远程访问保持活跃；点击系统托盘图标或重新打开应用可恢复窗口。",
        }
    } else {
        TrayTexts {
            show: "Show Lumina Code",
            quit: "Quit",
            running: "Running sessions",
            notify_title: "Lumina Code is still running",
            notify_body: "Sessions and remote access stay active. Click the tray icon or reopen the app to bring the window back.",
        }
    }
}

/// Un-hide, un-minimize and focus the main window; then emit
/// [`WINDOW_RESTORED_EVENT`] so the frontend can re-push the native blur.
/// Shared by the tray menu/icon events and the single-instance callback.
pub fn show_main_window(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(win) => {
            if let Err(e) = win.show() {
                log::error!("Failed to show main window: {e}");
            } else {
                let _ = win.unminimize();
                if let Err(e) = win.set_focus() {
                    log::warn!("Failed to focus main window: {e}");
                }
                if let Err(e) = app.emit(WINDOW_RESTORED_EVENT, ()) {
                    log::warn!("Failed to emit {WINDOW_RESTORED_EVENT}: {e}");
                }
            }
        }
        None => log::warn!("show_main_window: no \"main\" window found"),
    }
}

/// A running session's entry was clicked: the window is already on its way
/// back (the caller ran [`show_main_window`]); tell the frontend which
/// session to open.
fn open_session(app: &AppHandle, id: &str) {
    if let Err(e) = app.emit(
        OPEN_SESSION_EVENT,
        OpenSessionPayload { id: id.to_string() },
    ) {
        log::warn!("Failed to emit {OPEN_SESSION_EVENT}: {e}");
    }
}

/// A session title as a native menu label. muda treats a single `&` as the
/// mnemonic marker on every platform (GTK `use_underline`, Win32's own
/// rule, macOS's `strip_mnemonic`) and `&&` as a literal ampersand — a
/// title like "R&D" would otherwise lose its `&`. Underscores need no
/// help (GTK escapes them itself).
fn menu_label(title: &str) -> String {
    title.replace('&', "&&")
}

/// Frontend → tray: the running sessions in sidebar order (empty = just
/// the static items). Invoked by src/hooks/useTraySessions.ts whenever the
/// busy set or a title moves.
#[tauri::command]
pub fn tray_set_sessions(app: AppHandle, sessions: Vec<TraySession>) -> Result<(), String> {
    let Some(state) = app.try_state::<TrayMenuState>() else {
        return Err("tray menu not set up".to_string());
    };
    sync_session_items(&app, &state, sessions)
}

/// Rewrite the running-session segment to `sessions`. A whole-segment
/// rebuild — a handful of entries moving a few times per run, so diffing
/// single entries would buy nothing; an identical list is a no-op. Every
/// menu failure logs and continues: the bookkeeping tracks exactly the
/// entries we created, so a half-applied rebuild self-heals on the next
/// one (removing an entry that never reached the menu is a logged no-op).
fn sync_session_items(
    app: &AppHandle,
    state: &TrayMenuState,
    sessions: Vec<TraySession>,
) -> Result<(), String> {
    let mut segment = state
        .segment
        .lock()
        .map_err(|_| "tray menu segment lock poisoned".to_string())?;
    let next: Vec<(String, String)> = sessions
        .iter()
        .map(|s| (s.id.clone(), s.title.clone()))
        .collect();
    if segment.last == next {
        return Ok(());
    }
    segment.last = next;
    if let Some(header) = segment.header.take() {
        if let Err(e) = state.menu.remove(&header) {
            log::warn!("Failed to remove the tray menu header: {e}");
        }
    }
    for item in segment.items.drain(..) {
        if let Err(e) = state.menu.remove(&item) {
            log::warn!("Failed to remove a tray session entry: {e}");
        }
    }
    if let Some(divider) = segment.divider.take() {
        if let Err(e) = state.menu.remove(&divider) {
            log::warn!("Failed to remove the tray session divider: {e}");
        }
    }
    let mut items = Vec::with_capacity(sessions.len());
    if !sessions.is_empty() {
        let t = texts();
        let header = match MenuItem::with_id(
            app,
            "running-header",
            format!("{} ({})", t.running, sessions.len()),
            false,
            None::<&str>,
        ) {
            Ok(header) => header,
            Err(e) => {
                log::error!("Failed to create the tray menu header: {e}");
                return Ok(());
            }
        };
        // Header at 0, entries behind it, divider closing the segment:
        // the static items (show / separator / quit) keep their slots.
        match state.menu.insert(&header, 0) {
            Ok(()) => segment.header = Some(header),
            Err(e) => log::error!("Failed to insert the tray menu header: {e}"),
        }
        for (index, session) in sessions.iter().enumerate() {
            let item = match MenuItem::with_id(
                app,
                format!("{SESSION_ITEM_PREFIX}{}", session.id),
                menu_label(&session.title),
                true,
                None::<&str>,
            ) {
                Ok(item) => item,
                Err(e) => {
                    log::error!("Failed to create a tray session entry: {e}");
                    continue;
                }
            };
            if let Err(e) = state.menu.insert(&item, index + 1) {
                log::error!("Failed to insert a tray session entry: {e}");
            }
            items.push(item);
        }
        match PredefinedMenuItem::separator(app) {
            Ok(divider) => {
                if let Err(e) = state.menu.insert(&divider, sessions.len() + 1) {
                    log::error!("Failed to insert the tray session divider: {e}");
                }
                segment.divider = Some(divider);
            }
            Err(e) => log::error!("Failed to create the tray session divider: {e}"),
        }
    }
    segment.items = items;
    log::debug!(
        "Tray menu: {} running session(s) listed",
        sessions.len()
    );
    Ok(())
}

/// The one-time "still running in the background" notice when the window is
/// hidden — ONCE EVER, not once per run: a marker file in the app data dir
/// remembers that the user has already seen it, so restarts stay quiet.
/// Linux only — off-Linux the plugin notification path lives in the
/// frontend, and the tray alone is a clear enough signal there. Rides
/// notify.rs's persistent D-Bus connection (the per-send connection of the
/// alternative gets GNOME 46+ banners killed).
#[cfg(target_os = "linux")]
pub fn notify_hidden_once(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    // Same-run dedupe only (CloseRequested is serialized on the main
    // thread, this is defense in depth); the marker file below is the
    // cross-restart half.
    static NOTIFIED: AtomicBool = AtomicBool::new(false);
    if NOTIFIED.swap(true, Ordering::Relaxed) {
        return;
    }
    let marker = app
        .path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("tray-notice-shown"));
    match &marker {
        Some(p) if p.exists() => return,
        // No data dir (path resolution failure): degrade to the old
        // once-per-run behavior rather than never notifying at all.
        None => log::warn!("app_data_dir unavailable — tray notice cannot be persisted"),
        _ => {}
    }
    let t = texts();
    tauri::async_runtime::spawn(async move {
        // The stub/Err path just logs at debug — a missing notice must never
        // disturb the close-to-tray flow itself. A FAILED send also skips
        // writing the marker, so the user gets another chance on a later run.
        if let Err(e) =
            crate::notify::desktop_notify(t.notify_title.to_string(), t.notify_body.to_string())
                .await
        {
            log::debug!("hidden-to-tray notice failed: {e}");
            return;
        }
        if let Some(p) = marker {
            if let Some(dir) = p.parent() {
                if let Err(e) = std::fs::create_dir_all(dir) {
                    log::warn!("Failed to create app data dir for tray-notice marker: {e}");
                    return;
                }
            }
            if let Err(e) = std::fs::write(&p, b"shown") {
                log::warn!("Failed to write tray-notice marker {:?}: {e}", p);
            }
        }
    });
}

/// Create the tray icon + menu. Failure is logged and non-fatal — the app
/// keeps running without a tray (on tray-less desktops the icon never shows
/// anyway; the single-instance launcher click is the recovery path there).
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let t = texts();
    let show_item = MenuItem::with_id(app, "show", t.show, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", t.quit, true, None::<&str>)?;
    // Built empty-then-appended (not `Menu::with_items`) so the running-
    // session segment can keep inserting AHEAD of these three. The order
    // is the original menu verbatim: with no running session the tray
    // looks exactly as before this segment existed.
    let menu = Menu::new(app)?;
    menu.append(&show_item)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&quit_item)?;
    app.manage(TrayMenuState {
        menu: menu.clone(),
        segment: Mutex::new(SessionSegment::default()),
    });

    let builder = TrayIconBuilder::with_id("main")
        .tooltip("Lumina Code")
        .menu(&menu)
        // Left-click activates the window (see on_tray_icon_event below);
        // the menu opens on right-click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                log::info!(
                    "Tray quit requested — exiting (opencode server + frpc will be stopped)"
                );
                app.exit(0);
            }
            // A running session's entry: show the window, then hand the
            // frontend the session to open.
            id if id.starts_with(SESSION_ITEM_PREFIX) => {
                show_main_window(app);
                open_session(app, &id[SESSION_ITEM_PREFIX.len()..]);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main_window(tray.app_handle());
            }
        });
    // The CO mark (two overlapping circles, white + soft shadow) as the
    // tray's identity: src/assets/CO-Shadow@4x.png (the designer's export
    // — the shadow only exists in the PNG, the SVG source carries no
    // filter) rendered into a 512² transparent PNG (icons/tray.png,
    // magick trim + Lanczos resize + extent — a square canvas keeps
    // libappindicator from squashing the banner). Compile-time embedded
    // via include_bytes! and decoded with the image-png feature. Note the
    // mark is pure white: invisible on light-themed panels by design.
    // Fallback to the app icon keeps the tray from ever being blank —
    // tauri's builder does NOT pick up tauri.conf.json's app.trayIcon by
    // itself (verified against tauri 2.11.6's TrayIconBuilder build path).
    let icon = match tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")) {
        Ok(img) => Some(img),
        Err(e) => {
            log::error!("Embedded tray icon failed to decode: {e}");
            None
        }
    };
    let builder = match icon {
        Some(img) => builder.icon(img),
        None => match app.default_window_icon() {
            Some(fallback) => builder.icon(fallback.clone()),
            None => builder,
        },
    };
    builder.build(app)?;
    log::info!("System tray ready (close-to-tray active)");
    Ok(())
}
