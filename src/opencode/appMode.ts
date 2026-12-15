import {useEffect, useSyncExternalStore} from "react";
import {warn} from "@tauri-apps/plugin-log";
import {createPersistedStore} from "../lib/persistedStore.ts";
import {createModuleStore} from "../lib/moduleStore.ts";
import type {Backend} from "../backend/backend.ts";
import type {AgentSession} from "../backend/types.ts";
import {LUMINA_DAILY_AGENT_ID} from "./toolPluginConfig.ts";
import {
    markSettingsSyncDirty,
    parseSyncedValue,
    serializeSyncedValue,
    SYNCED_DEFAULTS,
    type SyncedKeyIo,
} from "./settingsSync.ts";

/**
 * The app's DAILY/DEV mode split — which half of the sidebar's session
 * list is showing and which creation rules the composer follows
 * (daily: the fixed LuminaWorkspace directory, no directory/branch
 * pickers; dev: an explicit project directory, no "default directory"
 * escape hatch). A pure UI preference over lib/persistedStore.ts (the
 * useThemePreference.ts pattern): remembered across restarts, default
 * "daily" (the product's non-developer-first stance; a fresh install
 * lands in the work view, developers switch once and stay).
 *
 * Which half a SESSION belongs to is stamped at creation —
 * `metadata.mode` beside the CLIENT_SOURCE marker (useSessions.create)
 * — and derived back by {@link sessionMode}. Sessions without the
 * stamp (pre-mode builds, TUI/CLI strangers, imported sessions) read
 * as "dev": they predate the split and virtually all live in code
 * directories.
 *
 * THE GIT GATE: dev mode's features assume a git-equipped machine
 * (branch pickers, worktrees, per-turn diffs…) — a machine WITHOUT git
 * gets a DISABLED dev tab (SessionBar renders the switcher with the
 * dev half non-enterable and an install-git hover hint) rather than a
 * crippled dev mode, and {@link useAppMode} forces "daily" so the
 * session list stays on the single daily page. Availability is probed
 * once per server connection (`git --version` through the server's
 * shell API — the worktreeSync/mcpLogs precedent; the command is legal
 * in every login-shell dialect incl. PowerShell). While unknown
 * (null, probing or a failed probe) the mode SWITCHER stays hidden —
 * dev must be a confirmed capability, never a guess — and a confirmed
 * git-less machine keeps it visible-but-disabled instead. An unknown
 * state must not yank a restored dev session back to the welcome
 * screen mid-boot (the mode-switch effect reacts to effective mode
 * changes), so {@link useAppMode} only forces "daily" on a CONFIRMED
 * absence. A confirmed absence mid-run (git uninstalled since last
 * boot) does exactly that through the same path. The BOOT GATE
 * (BootScreen) also waits on the attempt's SETTLEMENT (the probed
 * flag) — the reveal's first frame must carry the final mode state,
 * not a switcher that pops in after.
 *
 * THE SWITCHER VISIBILITY preference (the settings page's "Show mode
 * switcher" switch, default on) hides only the sidebar's switcher ROW
 * — the keyboard shortcut, the settings page and the two-page slider
 * keep working, so a hidden switcher never strands the user in one
 * half.
 *
 * BOTH the mode preference and the switcher visibility are MULTI-CLIENT
 * SYNCED settings (opencode/settingsSync.ts — the "appMode" and
 * "modeSwitcherVisible" keys, the sessionPins pattern for pure
 * client-local state): a user change marks its key dirty (the sync
 * engine uploads), and the engine lands other devices' values through
 * the SILENT applies below. The synced "appMode" value is the stored
 * PREFERENCE, never the effective mode — a git-less machine forces
 * "daily" at read time and must not upload that forced value over
 * another device's "dev".
 */

export type AppMode = "daily" | "dev";

const store = createPersistedStore<AppMode>({
    key: "lumina-code:app-mode",
    label: "app mode",
    read: (raw) => (raw === "dev" ? "dev" : "daily"),
    write: (mode) => mode,
});

/** null = not yet probed (or the probe itself failed). */
const gitStore = createModuleStore<boolean | null>(null);

/** Whether a probe attempt has SETTLED this app run (verdict or probe
 *  failure — see probeGitAvailability). The BOOT GATE's condition
 *  (components/BootScreen.tsx): the reveal's first frame must carry the
 *  FINAL mode state (switcher visible or not, a restored dev session in
 *  its half), so it waits for the attempt, not for `true` — a failed
 *  probe's unknown is a STABLE conservative state (no switcher, no
 *  forced mode) and settles the gate just the same. */
const probedStore = createModuleStore(false);

/** The current mode ("daily" when nothing valid was stored). A
 *  CONFIRMED git-less machine forces "daily" whatever the stored
 *  preference says. */
export function useAppMode(): AppMode {
    const pref = useSyncExternalStore(store.subscribe, store.get);
    const git = useSyncExternalStore(gitStore.subscribe, gitStore.get);
    return git === false ? "daily" : pref;
}

/** Switch modes and persist; never throws. The dev half is only
 *  ENTERABLE while git is confirmed available (see the gate above).
 *  A changed value marks the "appMode" sync key dirty. */
export function setAppMode(mode: AppMode): void {
    if (store.set(mode)) markSettingsSyncDirty("appMode");
}

// --- The switcher visibility preference (settings page switch) ---

const switcherStore = createPersistedStore<boolean>({
    key: "lumina-code:mode-switcher-visible",
    label: "mode switcher visibility",
    // Absence and any malformed value read as the default (shown).
    read: (raw) => raw !== "false",
    // The default persists as absence.
    write: (visible) => (visible ? null : "false"),
});

/** Whether the sidebar's mode switcher row renders; default true. */
export function useModeSwitcherVisible(): boolean {
    return useSyncExternalStore(switcherStore.subscribe, switcherStore.get);
}

/** Show/hide the sidebar's mode switcher row. Never throws. A changed
 *  value marks the "modeSwitcherVisible" sync key dirty. */
export function setModeSwitcherVisible(visible: boolean): void {
    if (switcherStore.set(visible)) markSettingsSyncDirty("modeSwitcherVisible");
}

// --- Git availability (the dev-mode gate) ---

/** The probe's result; `true` is the only state that may ENTER the dev
 *  half (the switcher's dev tab, and dev's composer pickers) — `false`
 *  renders the same tab disabled with the install-git hint. */
export function useGitAvailable(): boolean | null {
    return useSyncExternalStore(gitStore.subscribe, gitStore.get);
}

/** Non-hook twin of {@link useGitAvailable} (the serverWhitelistIds
 *  precedent) — synchronous snapshot for non-React readers and tests. */
export function gitAvailable(): boolean | null {
    return gitStore.get();
}

/** The boot gate's hook binding: has a probe attempt settled (verdict
 *  OR failure)? See {@link gitProbed} for the semantics. */
export function useGitProbed(): boolean {
    return useSyncExternalStore(probedStore.subscribe, probedStore.get);
}

/** Non-hook twin of {@link useGitProbed} — false until the first
 *  probeGitAvailability attempt settles, true from then on (whatever
 *  the outcome; a settled verdict short-circuits later calls without
 *  touching this flag — it is already true). */
export function gitProbed(): boolean {
    return probedStore.get();
}

// One in-flight promise (the useBlurMyShell probe-dedupe pattern):
/** The backend slice the git probe needs — narrowed so the node-test fake
 *  provides exactly what the probe calls (a full `Backend` satisfies it). */
export type GitProbeBackend = Pick<Backend, "getLocation" | "spawnShell" | "awaitShell">;

// StrictMode double-mounts and every api consumer probing at once must
// share one shell round trip.
let probeInFlight: Promise<void> | null = null;

/** Probe `git --version` through the server's shell API and record the
 *  verdict. A failed probe records NOTHING (stays unknown — see the
 *  gate note); the next connection re-probes. Either way the attempt
 *  settles the probed flag (the boot gate's condition). */
export async function probeGitAvailability(api: GitProbeBackend): Promise<void> {
    if (gitStore.get() === true || gitStore.get() === false) {
        probedStore.set(true); // settled by an earlier attempt this run
        return;
    }
    if (probeInFlight) return probeInFlight;
    probeInFlight = (async () => {
        try {
            const location = await api.getLocation();
            const shell = await api.spawnShell("git --version", location?.directory ?? ".");
            const {exit} = await api.awaitShell(shell.id);
            gitStore.set(exit === 0);
        } catch (e) {
            await warn(`git availability probe failed (dev mode stays hidden): ${e}`)
                .catch(() => {});
            // Deliberately NOT set(false): a broken shell API is not
            // evidence of a git-less machine. Unknown keeps dev hidden
            // (the conservative direction) without recording a wrong
            // verdict; a reconnection re-probes.
        } finally {
            probeInFlight = null;
            probedStore.set(true);
        }
    })();
    return probeInFlight;
}

/** Probe once per server connection — mounted at the CONNECTION level
 *  (AppBody, beside the connect-time installers): the phone layout's
 *  SessionBar is lazily mounted (the drawer), so a sidebar mount point
 *  would leave the probe unstarted through the whole boot. */
export function useGitProbe(api: GitProbeBackend | null): void {
    useEffect(() => {
        if (api) void probeGitAvailability(api);
    }, [api]);
}

// --- The settings-sync landing half (the sessionPins pattern) -----------

/** Replace the stored mode PREFERENCE from a synced value — SILENT
 *  (landing never marks dirty, or the value would bounce straight back).
 *  Subscribers re-render exactly as on a user switch: useSessionFlow's
 *  mode-switch effect runs and moves the view to the new half. */
export function applySyncedAppMode(mode: AppMode): void {
    store.set(mode);
}

/** Replace the switcher visibility from a synced value — SILENT. */
export function applySyncedModeSwitcherVisible(visible: boolean): void {
    switcherStore.set(visible);
}

/** The "appMode" sync key's IO adapter — see opencode/settingsSync.ts.
 *  Reads the stored preference (the persisted value is a bare word, the
 *  wire form is its JSON string). */
export function appModeIo(): SyncedKeyIo {
    return {
        readLocal() {
            const wire = serializeSyncedValue("appMode", store.get());
            return Promise.resolve(wire ?? SYNCED_DEFAULTS.appMode);
        },
        async applyLocal(raw: string) {
            const value = parseSyncedValue("appMode", raw);
            if (value === "daily" || value === "dev") {
                applySyncedAppMode(value);
                return true;
            }
            return false;
        },
    };
}

/** The "modeSwitcherVisible" sync key's IO adapter. */
export function modeSwitcherVisibleIo(): SyncedKeyIo {
    return {
        readLocal() {
            const wire = serializeSyncedValue("modeSwitcherVisible", switcherStore.get());
            return Promise.resolve(wire ?? SYNCED_DEFAULTS.modeSwitcherVisible);
        },
        async applyLocal(raw: string) {
            const value = parseSyncedValue("modeSwitcherVisible", raw);
            if (typeof value !== "boolean") return false;
            applySyncedModeSwitcherVisible(value);
            return true;
        },
    };
}

// --- Session-side derivation ---

/** The creation-time stamp create() writes beside CLIENT_SOURCE. */
export function modeMetadata(mode: AppMode): {mode: AppMode} {
    return {mode};
}

/** Which half of the sidebar a session belongs to. Unstamped sessions
 *  (older builds, TUI/CLI, imports) are "dev". */
export function sessionMode(session: Pick<AgentSession, "metadata">): AppMode {
    return session.metadata?.["mode"] === "daily" ? "daily" : "dev";
}

/**
 * Which catalog agents the composer's mode picker may offer in this app
 * mode: lumina-daily is the DAILY half's dedicated primary agent (its
 * config system prompt + tool gating ARE the daily persona — see
 * toolPluginConfig), so dev never lists it; and a daily user picks
 * agents, not developer personas, so daily lists ONLY it — build/plan
 * stay out (the plan agent is still reachable: the model switches
 * itself into it through the plan workflow's plan_mode tool, and the
 * picker stays the escape hatch back). Degrades to the unfiltered list
 * when lumina-daily is absent from the catalog (plugin install failed /
 * still loading): a daily session then runs on the plain fallback and
 * the picker must not go empty. Pure; shared by the picker
 * (ComposerToolbar) and the staged-pick validation (useSessionFlow) so
 * the two can never disagree.
 */
export function pickableAgents<T extends {id: string}>(mode: AppMode, agents: T[]): T[] {
    const hasDaily = agents.some((a) => a.id === LUMINA_DAILY_AGENT_ID);
    if (mode === "daily") {
        return hasDaily ? agents.filter((a) => a.id === LUMINA_DAILY_AGENT_ID) : agents;
    }
    return hasDaily ? agents.filter((a) => a.id !== LUMINA_DAILY_AGENT_ID) : agents;
}
