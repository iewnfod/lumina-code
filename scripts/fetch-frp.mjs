#!/usr/bin/env node
// Fetches the pinned frpc binary (frp client) into src-tauri/binaries/ under
// a stable per-platform name (`frpc` / `frpc.exe`), referenced by the
// `resources` maps in tauri.linux/macos/windows.conf.json — the same
// resource-sidecar doctrine as fetch-opencode.mjs (private dir, never on the
// user's PATH). frps is NOT shipped: it runs on the lumina-code-server host as a
// container (server/deploy/frps.toml + docker-compose.yml), pinned there by
// the compose image tag.
//
// Downloads come from GitHub releases, verified against the release's
// frp_sha256_checksums.txt. GitHub direct downloads stall on some networks
// (observed during the migration spike), so the URL is tried direct first,
// then through known prefix mirrors; FRP_MIRROR pins one explicitly:
//
//   FRP_MIRROR=https://ghfast.top/ pnpm fetch:frp
//
// Usage (mirrors fetch-opencode.mjs):
//   pnpm fetch:frp            # host platform only
//   pnpm fetch:frp --all      # every target (CI release matrix)
//   pnpm fetch:frp <triple>…  # explicit Rust target triples
//
// The download/verify/extract plumbing lives in sidecar-fetch-lib.mjs,
// shared with fetch-obscura.mjs.
//
// FRP_VERSION must stay in sync with the frps image tag in
// docker-compose.yml (the frpc↔frps pair should never drift across
// minor versions).
const FRP_VERSION = "0.71.1";

import {binariesDir, DEFAULT_MIRRORS, fetchSidecar, parseTriples, warnSharedStableName} from "./sidecar-fetch-lib.mjs";

// Rust target triple → frp release archive os/arch segment.
const TRIPLE_TO_TARGET = {
    "x86_64-unknown-linux-gnu": "linux_amd64",
    "aarch64-unknown-linux-gnu": "linux_arm64",
    "x86_64-apple-darwin": "darwin_amd64",
    "aarch64-apple-darwin": "darwin_arm64",
    "x86_64-pc-windows-msvc": "windows_amd64",
};

const RELEASE_BASE = `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}`;

const triples = parseTriples(process.argv.slice(2), Object.keys(TRIPLE_TO_TARGET));
warnSharedStableName(triples);
for (const triple of triples) {
    const target = TRIPLE_TO_TARGET[triple];
    const isWindows = triple.endsWith("pc-windows-msvc");
    // frp ships Windows archives as .zip (verified against the release's
    // checksums file), everything else as .tar.gz.
    const archive = `frp_${FRP_VERSION}_${target}.${isWindows ? "zip" : "tar.gz"}`;
    console.log(`→ frp v${FRP_VERSION} ${target} (${triple})`);
    await fetchSidecar({
        triple,
        archive,
        releaseBase: RELEASE_BASE,
        checksumsPath: "frp_sha256_checksums.txt",
        mirrorEnv: "FRP_MIRROR",
        mirrors: DEFAULT_MIRRORS,
        stableName: "frpc",
        dest: binariesDir(),
        // The archive wraps its binaries in a version-and-target directory.
        exeRelativePaths: (exeName) => [`frp_${FRP_VERSION}_${target}/${exeName}`],
        tmpPrefix: "frp-sidecar",
    });
}
