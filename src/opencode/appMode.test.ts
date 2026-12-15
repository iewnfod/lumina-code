import test from "node:test";
import type {GitProbeBackend} from "./appMode.ts";
import assert from "node:assert/strict";
import type {AgentSession} from "../backend/types.ts";

/**
 * appMode's persisted read shape (the storage-stub + dynamic-import
 * pattern, sessionRegistry.test.ts) and the sessionMode derivation.
 */
class MemoryStorage {
    private map = new Map<string, string>();
    getItem(key: string): string | null {
        return this.map.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.map.set(key, value);
    }
    removeItem(key: string): void {
        this.map.delete(key);
    }
    dump(): string | null {
        return this.map.get("lumina-code:app-mode") ?? null;
    }
}

const storage = new MemoryStorage();
(globalThis as unknown as {localStorage: MemoryStorage}).localStorage = storage;

const {setAppMode, modeMetadata, sessionMode, pickableAgents} = await import("./appMode.ts");

function session(metadata?: Record<string, unknown>): Pick<AgentSession, "metadata"> {
    return {metadata};
}

test("sessionMode: the daily stamp decides, everything else reads dev", () => {
    assert.equal(sessionMode(session({source: "lumina-code", mode: "daily"})), "daily");
    assert.equal(sessionMode(session({source: "lumina-code", mode: "dev"})), "dev");
    // No stamp at all: older builds, TUI/CLI strangers, imports.
    assert.equal(sessionMode(session({source: "lumina-code"})), "dev");
    assert.equal(sessionMode(session()), "dev");
    assert.equal(sessionMode(session({mode: "weird"})), "dev");
});

test("modeMetadata is the create-time stamp shape", () => {
    assert.deepEqual(modeMetadata("daily"), {mode: "daily"});
});

// --- pickableAgents (the mode picker's scope rule) ---

const CATALOG = [
    {id: "build"},
    {id: "plan"},
    {id: "lumina-daily"},
];

test("pickableAgents: dev hides the daily persona", () => {
    assert.deepEqual(pickableAgents("dev", CATALOG), [{id: "build"}, {id: "plan"}]);
});

test("pickableAgents: daily offers ONLY the daily agent", () => {
    assert.deepEqual(pickableAgents("daily", CATALOG), [{id: "lumina-daily"}]);
});

test("pickableAgents: without lumina-daily (install failed / loading) the list passes through", () => {
    const noDaily = [{id: "build"}, {id: "plan"}];
    // Daily degrades to the plain fallback rather than an empty picker.
    assert.deepEqual(pickableAgents("daily", noDaily), noDaily);
    assert.deepEqual(pickableAgents("dev", noDaily), noDaily);
    assert.deepEqual(pickableAgents("daily", []), []);
});

test("setAppMode persists through the store", () => {
    setAppMode("dev");
    assert.equal(storage.dump(), "dev");
    // The malformed-value degradation ("daily") is persistedStore's
    // own read contract — see persistedStore.test.ts; nothing extra
    // to prove here beyond the wire shape.
});

// --- The git gate (probeGitAvailability) ---
// Each case re-imports the module WITH A QUERY (visionAttachments'
// per-case pattern): a fresh instance = a fresh git store, so one
// case's verdict cannot settle the next case's probe.

type AppModeModule = typeof import("./appMode.ts");

function loadModule(tag: string): Promise<AppModeModule> {
    return import(`./appMode.ts?${tag}`) as Promise<AppModeModule>;
}

function probeApi(exit: number | Error): {api: GitProbeBackend; commands: string[]} {
    const commands: string[] = [];
    const api: GitProbeBackend = {
        getLocation: () => Promise.resolve({directory: "/home/u"}),
        spawnShell: (command: string, cwd: string) => {
            commands.push(`${command} @ ${cwd}`);
            if (exit instanceof Error) return Promise.reject(exit);
            return Promise.resolve({id: "sh1", status: "running", command, cwd, shell: "", file: ""});
        },
        awaitShell: (id: string) => {
            assert.equal(id, "sh1");
            return exit instanceof Error ? Promise.reject(exit) : Promise.resolve({exit, output: ""});
        },
    };
    return {api, commands};
}

test("probeGitAvailability: exit 0 confirms git", async () => {
    const {probeGitAvailability, gitProbed} = await loadModule("git-ok");
    const {api, commands} = probeApi(0);
    await probeGitAvailability(api);
    assert.deepEqual(commands, ["git --version @ /home/u"]);
    assert.equal(gitProbed(), true);
    // Settled true — a re-probe is a no-op (one shell round trip per
    // connection at most) whose short-circuit keeps the flag up.
    await probeGitAvailability(api);
    assert.equal(commands.length, 1);
    assert.equal(gitProbed(), true);
});

test("probeGitAvailability: nonzero exit records a git-less machine", async () => {
    const {probeGitAvailability, gitAvailable} = await loadModule("git-missing");
    await probeGitAvailability(probeApi(127).api);
    assert.equal(gitAvailable(), false);
});

test("probeGitAvailability: a failed probe records NOTHING (unknown, not false)", async () => {
    const {probeGitAvailability, gitAvailable} = await loadModule("git-error");
    await probeGitAvailability(probeApi(new Error("route flaked")).api); // must not throw
    assert.equal(gitAvailable(), null);
});

// --- The probed flag (the boot gate's condition) ---

test("gitProbed: false until a probe settles", async () => {
    const {gitProbed} = await loadModule("probed-fresh");
    assert.equal(gitProbed(), false);
});

test("gitProbed: a successful probe settles it", async () => {
    const {probeGitAvailability, gitProbed} = await loadModule("probed-ok");
    await probeGitAvailability(probeApi(0).api);
    assert.equal(gitProbed(), true);
});

test("gitProbed: a FAILED probe settles it too (unknown is a stable state)", async () => {
    const {probeGitAvailability, gitProbed} = await loadModule("probed-error");
    await probeGitAvailability(probeApi(new Error("route flaked")).api);
    // The boot gate waits for the ATTEMPT, not the verdict — a failed
    // probe's unknown UI (no switcher, no forced mode) is final until a
    // reconnection re-probes, so the gate must reveal on it.
    assert.equal(gitProbed(), true);
});

// --- The switcher visibility preference + the settings-sync IO ---
// (the loadModule pattern above: a fresh instance = a fresh store, so
// each case's persisted value is its own.)

const SWITCHER_KEY = "lumina-code:mode-switcher-visible";

test("switcher visibility defaults to shown and persists only the non-default", async () => {
    storage.removeItem(SWITCHER_KEY);
    const mod = await loadModule("switcher-default");
    assert.equal(await mod.modeSwitcherVisibleIo().readLocal(), "true");
    // Hidden persists as the bare word "false".
    await mod.setModeSwitcherVisible(false);
    assert.equal(storage.getItem(SWITCHER_KEY), "false");
    assert.equal(await mod.modeSwitcherVisibleIo().readLocal(), "false");
    // Back to the default removes the key (defaults persist as absence).
    await mod.setModeSwitcherVisible(true);
    assert.equal(storage.getItem(SWITCHER_KEY), null);
    // A malformed wire value (a quoted string, not a boolean) never lands.
    assert.equal(await mod.modeSwitcherVisibleIo().applyLocal('"false"'), false);
    assert.equal(await mod.modeSwitcherVisibleIo().readLocal(), "true");
    storage.removeItem(SWITCHER_KEY);
});

test("switcher visibility: a malformed persisted value reads as the default", async () => {
    storage.setItem(SWITCHER_KEY, "garbage");
    try {
        const mod = await loadModule("switcher-garbage");
        assert.equal(await mod.modeSwitcherVisibleIo().readLocal(), "true");
    } finally {
        storage.removeItem(SWITCHER_KEY);
    }
});

test("appModeIo reads the stored PREFERENCE and lands a synced mode", async () => {
    storage.setItem("lumina-code:app-mode", "daily");
    const mod = await loadModule("appmode-io");
    // The persisted value is a bare word; the wire form is its JSON string.
    assert.equal(await mod.appModeIo().readLocal(), JSON.stringify("daily"));
    assert.equal(await mod.appModeIo().applyLocal(JSON.stringify("dev")), true);
    assert.equal(storage.dump(), "dev");
    assert.equal(await mod.appModeIo().readLocal(), JSON.stringify("dev"));
    // Malformed wire values never land: a bare word, an unknown mode.
    assert.equal(await mod.appModeIo().applyLocal("daily"), false);
    assert.equal(await mod.appModeIo().applyLocal(JSON.stringify("build")), false);
    assert.equal(storage.dump(), "dev");
});

test("a user switch marks its key dirty; a synced landing stays silent", async () => {
    const sync = await import("./settingsSync.ts");
    const mod = await loadModule("mode-dirty");
    // A clean slate for the two keys, and a known starting mode.
    sync.settingsSyncUploaded(["appMode", "modeSwitcherVisible"]);
    mod.applySyncedAppMode("daily");
    mod.applySyncedModeSwitcherVisible(true);
    let flags = sync.peekSettingsSyncFlags();
    assert.equal(flags.dirty.has("appMode"), false);
    assert.equal(flags.dirty.has("modeSwitcherVisible"), false);

    mod.setAppMode("dev");
    assert.equal(sync.peekSettingsSyncFlags().dirty.has("appMode"), true);
    // An unchanged value is not an edit.
    sync.settingsSyncUploaded(["appMode"]);
    mod.setAppMode("dev");
    assert.equal(sync.peekSettingsSyncFlags().dirty.has("appMode"), false);

    // The landing half never marks dirty — it would bounce straight back.
    mod.applySyncedAppMode("daily");
    assert.equal(storage.dump(), "daily");
    assert.equal(sync.peekSettingsSyncFlags().dirty.has("appMode"), false);

    mod.setModeSwitcherVisible(false);
    assert.equal(sync.peekSettingsSyncFlags().dirty.has("modeSwitcherVisible"), true);
    sync.settingsSyncUploaded(["modeSwitcherVisible"]);
    mod.applySyncedModeSwitcherVisible(true);
    assert.equal(sync.peekSettingsSyncFlags().dirty.has("modeSwitcherVisible"), false);
    storage.removeItem(SWITCHER_KEY);
});
