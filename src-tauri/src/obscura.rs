//! The Obscura sidecar — the Rust headless browser engine behind the
//! lumina-tools plugin's `web_screenshot` tool (the AI's way to SEE how a
//! web page renders; the server's own `browser` tool set needs a desktop
//! browser attachment this app does not provide).
//!
//! Rust's part is deliberately small — the same split as frpc, but with no
//! process to supervise: the PLUGIN (running inside the opencode server
//! process) owns the `obscura mcp` child and its lifecycle. This module
//! only (1) locates the sidecar and hands its path to the server as an
//! environment variable at spawn time (`opencode_start` — the
//! `OPENCODE_SERVER_PASSWORD` pattern; the plugin reads it at setup and
//! registers the tool only while it is set), and (2) probes the binary for
//! the settings pane's status row.
//!
//! The sidecar ships as a Tauri RESOURCE (`resources` maps in
//! tauri.*.conf.json, fetched per platform by scripts/fetch-obscura.mjs) in
//! the app's private dir — never on PATH, like the opencode and frpc
//! sidecars.

use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;

use crate::opencode::resolve::resolve_resource_sidecar;

/// A dev run's explicit override of the bundled sidecar (the `$FRPC_BIN` /
/// `$OPENCODE_BIN` pattern).
const OVERRIDE_ENV: &str = "OBSCURA_BIN";

/// The environment variable the opencode server is spawned with, carrying
/// the resolved sidecar path. MIRRORED in src/plugins/luminaTools.js (the
/// plugin's `OBSCURA_BIN_ENV` constant) — change both or neither.
pub const BIN_ENV: &str = "LUMINA_OBSCURA_BIN";

/// The sidecar's name inside the resource dir / the fetch script's stable
/// output name (see scripts/fetch-obscura.mjs).
fn sidecar_name() -> &'static str {
    if cfg!(windows) {
        "obscura.exe"
    } else {
        "obscura"
    }
}

pub(crate) fn resolve_obscura(app: &AppHandle) -> Option<PathBuf> {
    resolve_resource_sidecar(app, OVERRIDE_ENV, sidecar_name())
}

/// The settings pane's view of the sidecar (`obscura_status`). `error` is a
/// short machine-ish reason, shown as-is next to the path: a missing binary
/// ("not found") or a failed `--version` probe.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObscuraStatus {
    pub path: Option<String>,
    /// The first line of `obscura --version`, e.g. "obscura 0.2.9".
    pub version: Option<String>,
    pub error: Option<String>,
}

/// Probe the bundled Obscura sidecar for the 网页截图 settings pane.
///
/// SYNCHRONOUS on purpose, like the other commands here: wry runs sync
/// handlers on the GTK main thread, so the `--version` child runs on a
/// dedicated thread and this thread only waits on a bounded channel — a
/// wedged binary delays the answer by the timeout, never the UI thread
/// indefinitely.
#[tauri::command]
pub fn obscura_status(app: AppHandle) -> ObscuraStatus {
    let Some(bin) = resolve_obscura(&app) else {
        return ObscuraStatus {
            path: None,
            version: None,
            error: Some("not found".to_string()),
        };
    };
    match version_of(&bin) {
        Ok(version) => ObscuraStatus {
            path: Some(bin.display().to_string()),
            version: Some(version),
            error: None,
        },
        Err(e) => {
            log::warn!("Obscura sidecar probe failed for {}: {e}", bin.display());
            ObscuraStatus {
                path: Some(bin.display().to_string()),
                version: None,
                error: Some(e),
            }
        }
    }
}

/// `<bin> --version`, bounded to {@link VERSION_TIMEOUT}. The probe thread
/// is left to finish on its own when it loses the race — `--version` is a
/// trivial run, and a leaked waiter costs nothing worth a kill protocol.
fn version_of(bin: &PathBuf) -> Result<String, String> {
    const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
    let (tx, rx) = mpsc::channel();
    let bin = bin.clone();
    std::thread::spawn(move || {
        let _ = tx.send(Command::new(&bin).arg("--version").output());
    });
    match rx.recv_timeout(VERSION_TIMEOUT) {
        Ok(Ok(out)) if out.status.success() => Ok(String::from_utf8_lossy(&out.stdout).trim().to_string()),
        Ok(Ok(out)) => Err(format!("exit status {}", out.status)),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err(format!("no answer within {VERSION_TIMEOUT:?}")),
    }
}
