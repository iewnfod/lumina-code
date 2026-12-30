import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {join, posix, sep} from "node:path";
import {fileURLToPath} from "node:url";

/**
 * THE BOUNDARY GUARD — the test that keeps the frontend decoupled from
 * OpenCode (docs/BACKEND_CONTRACT.md §10).
 *
 * `src/backend/` is the contract the whole app depends on; `src/backend/
 * opencode/` is the one directory that knows OpenCode's wire. This file
 * scans the source tree and fails the run on any import that lets the two
 * bleed into each other again:
 *
 *  R1  transport privacy  — outside the adapter, only its PUBLIC entry is
 *                           importable (`backend/opencode/index.ts`); the
 *                           composition root (App.tsx) may additionally
 *                           import the connection hook.
 *  R2  host allowlist     — importing that entry is for HOST-SPECIFIC code
 *                           only: the files listed in HOST_SPECIFIC below,
 *                           each with the reason it needs OpenCode itself.
 *  R3  no stale entries   — every allowlisted file must still import the
 *                           adapter, so the list cannot outlive a decoupled
 *                           file: the length of HOST_SPECIFIC is the
 *                           remaining coupling, and it only ever shrinks.
 *  R4  contract is a leaf — nothing directly under `src/backend/` imports
 *                           the domain layer or a Tauri API.
 *  R5  process seam       — the Rust commands that spawn the server are
 *                           named only inside the adapter.
 *  R6  no SDK             — nothing imports `@opencode-ai/sdk`.
 *
 * `src/plugins/` is NOT scanned: it is server-side extension code that runs
 * inside the OpenCode process, not part of the frontend contract
 * (BACKEND_CONTRACT.md §7 lists what it provides).
 *
 * HOW TO ADD A FILE: think first. If the need is really "a backend does X",
 * put X on `Backend` (src/backend/backend.ts) and implement it in the
 * adapter. Only a genuinely OpenCode-only mechanism earns an entry here —
 * with a reason a reader can check.
 */

/** src/, resolved from this file's location (src/backend/ → ..). */
const SRC = fileURLToPath(new URL("../", import.meta.url)).replace(/[/\\]+$/, "");

/** This file's own path under src/. The guard necessarily NAMES what it
 *  forbids — sample import strings, the Rust command literals — so it scans
 *  everything but itself. */
const GUARD_SELF = fileURLToPath(import.meta.url).slice(SRC.length + 1).split(sep).join("/");

/** The adapter directory and its public modules, as posix paths under src/. */
const ADAPTER_DIR = "backend/opencode/";
const ADAPTER_ENTRY = "backend/opencode/index.ts";
const ADAPTER_HOOK = "backend/opencode/useOpenCode.ts";
const COMPOSITION_ROOT = "App.tsx";

/** Files outside the adapter that may import its public entry, and why. */
const HOST_SPECIFIC: Record<string, string> = {
    // --- settings: provider authentication + the OpenCode config document
    "components/settings/AddProviderModal.tsx": "offers the integrations catalog (wire type)",
    "components/settings/ExtensionsSettings.tsx": "renders the OpenCode plugin / MCP lists (useExtensions)",
    "components/settings/modelConfig.ts": "pure merge logic over the integrations catalog and config documents",
    "components/settings/modelConfig.test.ts": "tests modelConfig.ts against the wire shapes",
    "components/settings/ModelSettings.tsx": "the host hub: integrations, credentials, the config document",
    "components/settings/ProviderDetail.tsx": "provider credentials (the integrations API)",
    "components/settings/ProviderNavRail.tsx": "types its rows with the integrations catalog",
    "components/settings/SystemPromptSection.tsx": "saves the system prompt into the lumina-tools plugin options",
    "components/settings/ToolModelPane.tsx": "saves the vision / judge model into the plugin options",
    "components/settings/WebScreenshotPane.tsx": "saves the web screenshot switch into the plugin options",
    "components/settings/WebSearchPane.tsx": "reads the search-provider registry, saves the web-search setting into the config document",
    "components/settings/useToolsOptionSave.ts": "the Tools panes' shared save path through the plugin installer (the OpenCode backend handle)",
    // --- hooks
    "hooks/useIntegrationOAuth.ts": "browser OAuth for providers",
    "hooks/usePermissionJudge.ts": "reads the judge model from the OpenCode config document",
    "hooks/useServerFrp.ts": "registers the backend's HTTP port + password for remote access",
    "hooks/useSettingsSync.ts": "syncs the settings stored in the OpenCode config",
    // --- domain layer
    "opencode/configFiles.ts": "global config target discovery + the shared locked config write",
    "opencode/configFiles.test.ts": "tests the locked config write against a real adapter instance",
    "opencode/pluginsMcp.ts": "pure merge logic over opencode.json plugin / MCP toggles",
    "opencode/pluginsMcp.test.ts": "tests pluginsMcp.ts against config-document shapes",
    "opencode/sessionWhitelistSync.ts": "the shared whitelist file lives in the OpenCode config directory",
    "opencode/sessionWhitelistSync.test.ts": "tests it against a real adapter instance",
    "opencode/useExtensions.ts": "plugin / MCP lists and toggles; MCP sign-in through the integration OAuth",
    "opencode/useLuminaTools.ts": "installs the lumina-tools plugin + its config entry",
    "opencode/useOfficeTools.ts": "installs the office-tools plugin + its config entry",
    "opencode/visionAttachments.ts": "the divert target is the OpenCode config directory",
    "opencode/visionAttachments.test.ts": "tests it against a real adapter instance",
};

/** Packages a contract file may import: React for the context binding, the
 *  node builtins for this guard itself. */
const CONTRACT_PACKAGES = new Set(["react"]);

interface SourceFile {
    /** Posix path relative to src/. */
    path: string;
    /** The file's text with comments stripped. */
    text: string;
}

/** Conservative comment stripper: block comments, then line comments. A
 *  `//` inside a string (a URL) truncates that LINE's tail — harmless here,
 *  an import statement never follows a URL on the same line — and stripping
 *  is what keeps a path merely MENTIONED in a comment from counting. */
function stripComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/** Import specifiers of a text: static imports, re-exports and dynamic
 *  `import("…")`, deduplicated. */
function importSpecifiers(text: string): string[] {
    const found = new Set<string>();
    for (const m of text.matchAll(/\bfrom\s*\(?\s*["']([^"']+)["']/g)) found.add(m[1]);
    for (const m of text.matchAll(/\bimport\s*\(?\s*["']([^"']+)["']/g)) found.add(m[1]);
    return [...found];
}

/** Every .ts/.tsx under src/ except the server-side extensions. */
function listSources(): SourceFile[] {
    const out: SourceFile[] = [];
    const walk = (absolute: string, relativeToSrc: string): void => {
        for (const entry of readdirSync(absolute, {withFileTypes: true})) {
            const rel = relativeToSrc ? `${relativeToSrc}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (rel === "plugins") continue; // server-side extension code
                walk(join(absolute, entry.name), rel);
            } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
                if (rel === GUARD_SELF) continue; // the guard itself (see GUARD_SELF)
                out.push({path: rel, text: stripComments(readFileSync(join(absolute, entry.name), "utf8"))});
            }
        }
    };
    walk(SRC, "");
    return out;
}

/** A relative specifier resolved against its file's directory, as a posix
 *  path under src/; undefined for a bare package specifier. */
function resolveRelative(file: SourceFile, specifier: string): string | undefined {
    if (!specifier.startsWith(".")) return undefined;
    return posix.normalize(posix.join(posix.dirname(file.path), specifier));
}

/** `path → resolved relative import targets` of one file. */
function relativeTargets(file: SourceFile): string[] {
    return importSpecifiers(file.text)
        .map((spec) => resolveRelative(file, spec))
        .filter((target): target is string => target !== undefined);
}

const isAdapter = (path: string): boolean => path.startsWith(ADAPTER_DIR);
/** Directly under src/backend/ — the contract itself, the adapter excluded. */
const isContractFile = (path: string): boolean => posix.dirname(path) === "backend";

test("the guard reads the tree it was written for", () => {
    // The guard is only meaningful if its landmarks exist — a moved
    // directory would otherwise turn every rule into a vacuous pass.
    const sources = listSources();
    const paths = new Set(sources.map((s) => s.path));
    for (const landmark of [ADAPTER_ENTRY, ADAPTER_HOOK, COMPOSITION_ROOT, "backend/backend.ts", "backend/types.ts"]) {
        assert.ok(paths.has(landmark), `landmark missing from the scan: ${landmark}`);
    }
    assert.ok([...paths].some((p) => p.startsWith("opencode/")), "the domain layer is not where the guard expects it");
    assert.ok(![...paths].some((p) => p.startsWith("plugins/")), "server-side extensions must stay outside the scan");
    assert.ok(Object.keys(HOST_SPECIFIC).every((p) => paths.has(p)), "every allowlisted file must exist");
    assert.ok(!paths.has(GUARD_SELF), "the guard scans everything but itself");
});

test("the scanner sees imports and nothing else", () => {
    const sample = stripComments(
        [
            '// see backend/opencode/index.ts — a comment, not an import',
            'import type {Backend} from "./backend.ts"; /* from "./wire.ts" */',
            'const url = "https://example.test/x"; // from "https://ignored.test"',
            'const lazy = () => import("./events.ts");',
            "export {x} from './types.ts';",
            'import "some-package";',
        ].join("\n"),
    );
    assert.deepEqual(importSpecifiers(sample).sort(), ["./backend.ts", "./events.ts", "./types.ts", "some-package"]);
    // Resolution is relative to the FILE: from hooks/, "./x.ts" lands in hooks/.
    const file: SourceFile = {path: "hooks/demo.ts", text: sample};
    assert.deepEqual(relativeTargets(file).sort(), ["hooks/backend.ts", "hooks/events.ts", "hooks/types.ts"]);
    const root: SourceFile = {path: COMPOSITION_ROOT, text: 'import {x} from "./backend/opencode/useOpenCode.ts";'};
    assert.deepEqual(relativeTargets(root), [ADAPTER_HOOK]);
});

test("R1 transport privacy: the adapter's transport is private to the adapter", () => {
    const violations: string[] = [];
    for (const file of listSources()) {
        if (isAdapter(file.path)) continue;
        for (const target of relativeTargets(file)) {
            if (!target.startsWith(ADAPTER_DIR)) continue;
            const public_ = target === ADAPTER_ENTRY || (file.path === COMPOSITION_ROOT && target === ADAPTER_HOOK);
            if (!public_) {
                violations.push(
                    `${file.path} → ${target}: only ${ADAPTER_ENTRY} is public (docs/BACKEND_CONTRACT.md §10, R1)`,
                );
            }
        }
    }
    assert.deepEqual(violations.sort(), []);
});

test("R2 + R3 host allowlist: only listed files import the adapter, and every listed file still does", () => {
    const violations: string[] = [];
    const importers = new Set<string>();
    for (const file of listSources()) {
        if (isAdapter(file.path)) continue;
        if (!relativeTargets(file).includes(ADAPTER_ENTRY)) continue;
        importers.add(file.path);
        if (!(file.path in HOST_SPECIFIC)) {
            violations.push(
                `${file.path} imports ${ADAPTER_ENTRY} without being host-specific — put the need on \`Backend\`, ` +
                    "or add the file to HOST_SPECIFIC in src/backend/boundary.test.ts with a reason (R2)",
            );
        }
    }
    assert.deepEqual(violations.sort(), []);
    // R3, on the same scan: an allowlisted file that no longer imports the
    // adapter is a stale entry — prune it; the count is the coupling meter.
    const stale = Object.keys(HOST_SPECIFIC)
        .filter((path) => !importers.has(path))
        .sort();
    assert.deepEqual(stale, [], `allowlisted but no longer importing the adapter — remove from HOST_SPECIFIC (R3)`);
});

test("R4 the contract is a leaf: it imports its siblings, react and node builtins only", () => {
    const violations: string[] = [];
    for (const file of listSources()) {
        if (!isContractFile(file.path)) continue;
        for (const spec of importSpecifiers(file.text)) {
            const target = resolveRelative(file, spec);
            if (target === undefined) {
                if (spec.startsWith("node:") || CONTRACT_PACKAGES.has(spec)) continue;
                violations.push(`${file.path} imports the package "${spec}" (R4)`);
            } else if (!isContractFile(target)) {
                violations.push(`${file.path} → ${target}: a contract file imports its siblings only, never the adapter or the domain layer (R4)`);
            }
        }
    }
    assert.deepEqual(violations.sort(), []);
});

test("R5 process seam: the Rust commands that spawn the server are named only in the adapter", () => {
    const violations: string[] = [];
    for (const file of listSources()) {
        if (isAdapter(file.path)) continue;
        for (const command of ['"opencode_start"', '"opencode-status"']) {
            if (file.text.includes(command)) violations.push(`${file.path} names ${command} (R5)`);
        }
    }
    assert.deepEqual(violations.sort(), []);
});

test("R6 no SDK: nothing imports @opencode-ai/sdk", () => {
    const violations: string[] = [];
    for (const file of listSources()) {
        for (const spec of importSpecifiers(file.text)) {
            if (spec === "@opencode-ai/sdk" || spec.startsWith("@opencode-ai/sdk/")) {
                violations.push(`${file.path} imports ${spec} — the SDK's shapes drifted; the contract is hand-defined (R6)`);
            }
        }
    }
    assert.deepEqual(violations.sort(), []);
});
