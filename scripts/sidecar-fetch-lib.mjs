// Shared, dependency-free plumbing for the pinned GitHub-release sidecars:
// frpc (scripts/fetch-frp.mjs, remote access) and obscura (scripts/
// fetch-obscura.mjs, the headless browser behind the web_screenshot tool).
// Both end up under src-tauri/binaries/ under a stable per-platform name,
// referenced by the `resources` maps in tauri.linux/macos/windows.conf.json
// — the resource-sidecar doctrine of fetch-opencode.mjs (private dir, never
// on the user's PATH). Plain `node` runs the scripts with no pnpm install
// (CI does exactly that), so this module must stay free of npm imports.
//
// Downloads come from GitHub releases. GitHub direct downloads stall on some
// networks (observed during the frp migration spike), so each URL is tried
// direct first and then through known prefix mirrors; a per-sidecar mirror
// env var pins one explicitly.
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The Rust target triple of the running host, or null on an unsupported
 *  platform/arch (the caller then demands explicit triples). */
export function hostTriple() {
    const platform = {linux: "unknown-linux-gnu", darwin: "apple-darwin", win32: "pc-windows-msvc"}[process.platform];
    const arch = {x64: "x86_64", arm64: "aarch64"}[process.arch];
    return platform && arch ? `${arch}-${platform}` : null;
}

/** The triples a script run should fetch: `--all` (every known target, for
 *  the CI release matrix), explicit triples, or else the host's. Exits on an
 *  unknown argument or an unsupported host. */
export function parseTriples(argv, knownTriples) {
    const triples = [];
    let all = false;
    for (const arg of argv) {
        if (arg === "--all") all = true;
        else if (!knownTriples.includes(arg)) {
            console.error(`unknown target triple ${arg} (known: ${knownTriples.join(", ")})`);
            process.exit(1);
        } else triples.push(arg);
    }
    if (all) return [...knownTriples];
    if (triples.length > 0) return triples;
    const host = hostTriple();
    if (!host) {
        console.error(`unsupported host platform ${process.platform}/${process.arch}; pass explicit triples`);
        process.exit(1);
    }
    return [host];
}

/** Where the sidecar's stable name is written: src-tauri/binaries/, unless
 *  LUMINA_BINARIES_DIR redirects it (the CEF shell's own binaries/ — its
 *  conf resolves resources relative to the crate). */
export function binariesDir() {
    return process.env.LUMINA_BINARIES_DIR
        ? join(REPO_ROOT, process.env.LUMINA_BINARIES_DIR)
        : join(REPO_ROOT, "src-tauri", "binaries");
}

/** Prefix mirrors tried in order: "" is GitHub itself, the rest are
 *  PREPENDED to the full GitHub URL (pass-through proxies). `<ENV>` (if set)
 *  replaces the whole chain with one prefix; an empty value forces direct. */
export const DEFAULT_MIRRORS = ["", "https://ghfast.top/", "https://gh-proxy.com/"];

function mirrorChain(mirrorEnv, mirrors) {
    if (process.env[mirrorEnv] !== undefined) {
        return process.env[mirrorEnv] === "" ? [""] : [process.env[mirrorEnv]];
    }
    return mirrors;
}

/** fetch with a STALL timeout that covers the response BODY too: a route
 *  that answers with headers and then sends no bytes (live-observed on a
 *  proxied network — a mirror returning 206 with an empty stream) must fall
 *  through to the next mirror instead of hanging the script forever. The
 *  stall timer is re-armed on every chunk, so a slow-but-moving download is
 *  not cut by it; `totalMs` is the backstop for the route that trickles
 *  forever without ever going silent. */
const FETCH_TOTAL_MS = 10 * 60_000;

async function fetchBytes(url, stallMs = 45_000, totalMs = FETCH_TOTAL_MS) {
    const started = Date.now();
    const controller = new AbortController();
    let stallReject;
    const stalled = new Promise((_, reject) => {
        stallReject = reject;
    });
    let timer;
    const rearm = () => {
        clearTimeout(timer);
        const totalLeft = totalMs - (Date.now() - started);
        const wait = Math.max(0, Math.min(stallMs, totalLeft));
        timer = setTimeout(() => {
            const over = Date.now() - started >= totalMs;
            stallReject(new Error(over ? `exceeded ${totalMs}ms total` : `stalled for ${stallMs}ms`));
            controller.abort();
        }, wait);
    };
    const transfer = (async () => {
        rearm();
        const res = await fetch(url, {signal: controller.signal});
        if (!res.ok) return {status: res.status};
        const chunks = [];
        for await (const chunk of res.body) {
            chunks.push(Buffer.from(chunk));
            rearm();
        }
        return {body: Buffer.concat(chunks)};
    })();
    // Whichever side loses the race has its rejection reported through the
    // race (the winner's) or is irrelevant (the loser's) — swallow the latter
    // so an aborted transfer never surfaces as an unhandled rejection.
    transfer.catch(() => {});
    try {
        return await Promise.race([transfer, stalled]);
    } finally {
        clearTimeout(timer);
    }
}

/** Downloads `path` through the mirror chain and returns the FIRST body
 *  that is acceptable. Without `expectedSha256` any 200 body is; with it the
 *  digest is checked PER ROUTE — a 200 whose bytes fail the digest counts as
 *  a failed route and the next one is tried, exactly like a non-200 or a
 *  stalled transfer (a mirror can serve a substituted or stale file under a
 *  200; checking only after the loop let the first route's bad 200 end the
 *  script with the remaining routes untried). Every route's outcome lands in
 *  the final error; a mismatch names the digest actually received and its
 *  byte count — the v0.11.1 release failed on a one-digit error in a pinned
 *  digest, and a bare "sha256 mismatch" gave the log nothing to compare. */
async function fetchThroughMirrors(releaseBase, path, mirrorEnv, mirrors, timeouts, expectedSha256) {
    const errors = [];
    for (const prefix of mirrorChain(mirrorEnv, mirrors)) {
        const url = `${prefix}${releaseBase}/${path}`;
        try {
            const got = await fetchBytes(url, timeouts?.stallMs, timeouts?.totalMs);
            if (!got.body) {
                errors.push(`${got.status} ${url}`);
                continue;
            }
            if (expectedSha256) {
                const actual = sha256(got.body);
                if (actual !== expectedSha256) {
                    errors.push(`sha256 mismatch (got ${actual}, ${got.body.length} bytes) ${url}`);
                    continue;
                }
            }
            // The bytes are digest-verified either way; the line only records
            // that a third party served them.
            if (prefix) console.log(`  via mirror ${new URL(prefix).host}`);
            return got.body;
        } catch (e) {
            errors.push(`${e} ${url}`);
        }
    }
    throw new Error(`all download routes failed for ${path}:\n  ${errors.join("\n  ")}`);
}

export function sha256(buf) {
    return createHash("sha256").update(buf).digest("hex");
}

function extract(file, dir, isZip) {
    if (!isZip) {
        execFileSync("tar", ["-xzf", file, "-C", dir], {stdio: "ignore"});
        return;
    }
    // Windows runners carry bsdtar as tar.exe (reads zip natively; no
    // unzip.exe there). Elsewhere unzip handles the zip — GNU tar (Linux)
    // cannot, and the documented `--all` run fetches it there.
    if (process.platform === "win32") {
        execFileSync("tar", ["-xf", file, "-C", dir], {stdio: "ignore"});
    } else {
        execFileSync("unzip", ["-o", file, "-d", dir], {stdio: "ignore"});
    }
}

/** First existing path among `relativePaths` under `root`, else a bounded
 *  recursive search by file name — an archive whose inner layout changed
 *  upstream still installs instead of failing the build. */
async function locate(root, relativePaths) {
    for (const rel of relativePaths) {
        const p = join(root, rel);
        if (await stat(p).then((s) => s.isFile(), () => false)) return p;
    }
    const name = relativePaths[relativePaths.length - 1].split("/").pop();
    const walk = async (dir, depth) => {
        if (depth < 0) return null;
        for (const entry of await readdir(dir, {withFileTypes: true})) {
            const p = join(dir, entry.name);
            if (entry.isFile()) {
                if (entry.name === name) return p;
            } else if (entry.isDirectory()) {
                const hit = await walk(p, depth - 1);
                if (hit) return hit;
            }
        }
        return null;
    };
    return walk(root, 4);
}

/** A run fetching several targets overwrites one stable file name — only
 *  the LAST target survives. CI passes exactly one triple per job. */
export function warnSharedStableName(triples) {
    if (triples.length > 1) {
        console.warn(
            `warning: ${triples.length} targets requested; they share one stable sidecar filename, so the LAST target wins (CI passes exactly one triple per job)`
        );
    }
}

/** Fetch ONE target's sidecar: download, verify, extract, install under the
 *  stable name. The caller prints the per-target banner line.
 *
 *  - `pinnedSha256`: the digest recorded in the fetch script when the
 *    version was pinned. When present it is the ONLY verification (the
 *    release's checksums file is not downloaded) — a third-party mirror can
 *    serve a substituted archive AND a matching checksums file, but not a
 *    digest baked into this repository.
 *  - `checksumsPath`: the release's checksums file, the fallback source.
 *  Either way the digest gates EVERY download route's body (a route whose
 *  200 fails it is skipped for the next), and the "verified" line prints only
 *  once an accepted body exists. */
export async function fetchSidecar({
    triple,
    archive,
    releaseBase,
    checksumsPath,
    pinnedSha256,
    mirrorEnv,
    mirrors = DEFAULT_MIRRORS,
    stableName,
    dest,
    exeRelativePaths,
    tmpPrefix,
    // Optional timeouts for the two downloads ({stallMs, totalMs} — see
    // fetchBytes); the defaults are what CI and local runs use.
    timeouts,
}) {
    const isWindows = triple.endsWith("pc-windows-msvc");
    const exeName = `${stableName}${isWindows ? ".exe" : ""}`;
    let expected = pinnedSha256;
    if (!expected) {
        const checksums = (await fetchThroughMirrors(releaseBase, checksumsPath, mirrorEnv, mirrors, timeouts)).toString("utf8");
        expected = checksums
            .split("\n")
            .find((line) => line.trim().endsWith(`  ${archive}`))
            ?.trim()
            .split(/\s+/)[0];
        if (!expected) throw new Error(`${archive} missing from ${checksumsPath}`);
    }

    // `expected` rides into the route loop: every route's body is verified
    // before it is accepted (see fetchThroughMirrors).
    const body = await fetchThroughMirrors(releaseBase, archive, mirrorEnv, mirrors, timeouts, expected);
    console.log(`  verified sha256, ${(body.length / 1e6).toFixed(1)} MB`);

    const tmp = await mkdtemp(join(tmpdir(), `${tmpPrefix}-`));
    try {
        const file = join(tmp, isWindows ? "archive.zip" : "archive.tar.gz");
        await writeFile(file, body);
        extract(file, tmp, isWindows);
        const extracted = await locate(tmp, exeRelativePaths(exeName));
        if (!extracted) throw new Error(`archive ${archive} has no ${exeName}`);

        await mkdir(dest, {recursive: true});
        const target = join(dest, exeName);
        await rm(target, {force: true});
        await copyFile(extracted, target);
        if (!isWindows) await chmod(target, 0o755);
        console.log(`  → ${target}`);
    } finally {
        await rm(tmp, {recursive: true, force: true});
    }
}
