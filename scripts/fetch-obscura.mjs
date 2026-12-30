#!/usr/bin/env node
// Fetches the pinned Obscura binary (the Rust headless browser engine behind
// lumina-tools' web_screenshot tool) into src-tauri/binaries/ under a stable
// per-platform name (`obscura` / `obscura.exe`), referenced by the
// `resources` maps in tauri.linux/macos/windows.conf.json — the same
// resource-sidecar doctrine as fetch-opencode.mjs and fetch-frp.mjs (private
// dir, never on the user's PATH).
//
// The plugin runs it as `obscura mcp` (stdio); the sibling `obscura-worker`
// in the archive serves only the parallel `scrape` command and is NOT
// installed. Only the no-suffix archives are used: they carry the rendering
// engine (screenshots need it). The -stealth / -no-render / -webgl-preview
// variants are deliberately not shipped.
//
// Usage (mirrors fetch-frp.mjs):
//   pnpm fetch:obscura            # host platform only
//   pnpm fetch:obscura --all      # every target (CI release matrix)
//   pnpm fetch:obscura <triple>…  # explicit Rust target triples
//
//   OBSCURA_MIRROR=https://ghfast.top/ pnpm fetch:obscura
//
// INTEGRITY: every pinned archive's sha256 is recorded below (read off the
// v0.2.9 release's SHA256SUMS and cross-checked against the GitHub API's
// asset digests). A bump MUST refresh both the version and the five digests.
// With a pinned digest the release's checksums file is not consulted — a
// mirror can substitute an archive and a matching checksums file, but not a
// digest stored in this repository. Nothing else checks the five values
// until a release build fetches each target: v0.11.1's two arm64 jobs failed
// on a ONE-DIGIT transcription error here (digest char 44), while the other
// four verified — so after recording digests, run `pnpm fetch:obscura --all`
// once and compare every line against SHA256SUMS by script, never by eye.
import {binariesDir, fetchSidecar, parseTriples, warnSharedStableName} from "./sidecar-fetch-lib.mjs";

const OBSCURA_VERSION = "0.2.9";

// Rust target triple → Obscura release archive os/arch segment.
const TRIPLE_TO_TARGET = {
    "x86_64-unknown-linux-gnu": "x86_64-linux",
    "aarch64-unknown-linux-gnu": "aarch64-linux",
    "x86_64-apple-darwin": "x86_64-macos",
    "aarch64-apple-darwin": "aarch64-macos",
    "x86_64-pc-windows-msvc": "x86_64-windows",
};

const PINNED_SHA256 = {
    "obscura-x86_64-linux.tar.gz": "c96b3997f6a9993b113d3f680d4c0799583dace51bc6329803b34d9ec9c71b25",
    "obscura-aarch64-linux.tar.gz": "ef709abd0ebe8f1c777c8bf6b143420a9469a4982e3426f3eb626adcf029a527",
    "obscura-x86_64-macos.tar.gz": "0d5a69b6a6cdecb3632df354962fe539f51640b8e0b8f79476a9134ceab817ef",
    "obscura-aarch64-macos.tar.gz": "4b3dbc9326c935954c6e7f7f119d5e0919b7e9c8647e713f415b87bd036813ca",
    "obscura-x86_64-windows.zip": "3f0b770e5eee4aa2f3de8c0fff871cab47f5ec3c315312f7659b420acc9554e9",
};

const RELEASE_BASE = `https://github.com/h4ckf0r0day/obscura/releases/download/v${OBSCURA_VERSION}`;

const triples = parseTriples(process.argv.slice(2), Object.keys(TRIPLE_TO_TARGET));
warnSharedStableName(triples);
for (const triple of triples) {
    const target = TRIPLE_TO_TARGET[triple];
    const isWindows = triple.endsWith("pc-windows-msvc");
    const archive = `obscura-${target}.${isWindows ? "zip" : "tar.gz"}`;
    console.log(`→ obscura v${OBSCURA_VERSION} ${target} (${triple})`);
    await fetchSidecar({
        triple,
        archive,
        releaseBase: RELEASE_BASE,
        checksumsPath: "SHA256SUMS",
        pinnedSha256: PINNED_SHA256[archive],
        mirrorEnv: "OBSCURA_MIRROR",
        stableName: "obscura",
        dest: binariesDir(),
        // The archive is flat: `obscura` and `obscura-worker` at its root.
        exeRelativePaths: (exeName) => [exeName],
        tmpPrefix: "obscura-sidecar",
    });
}
