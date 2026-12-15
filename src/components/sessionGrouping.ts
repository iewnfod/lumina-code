/**
 * Sidebar grouping logic (pure) — mapping the flat session list into the
 * folder buckets the sidebar renders. Extracted from SessionBar.tsx so
 * the reduction is node-testable.
 */

import {type WorktreeDirs} from "../opencode/worktreeSessions.ts";
import type {AppMode} from "../opencode/appMode.ts";

export interface SessionInfo {
    id: string;
    name: string;
    /** Working directory the session lives in — it groups under its
     * PROJECT directory (a branch worktree merges into its main repo). */
    directory?: string;
    /** Last update time (epoch ms) — rendered as a relative age. */
    updatedAt?: number;
    /** Which sidebar half the session belongs to (appMode.ts): the
     *  creation-time metadata stamp, derived by the App mapping. */
    mode: AppMode;
}

/** Compact relative age: "now", "5m", "3h", "2d" — locale-neutral units. */
export function relativeAge(updatedAt: number, now: number): string {
    const diff = Math.max(0, now - updatedAt);
    const minutes = Math.floor(diff / 60_000);
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return `${Math.floor(hours / 24)}d`;
}

/** The PROJECT directory a working directory belongs to: a MANAGED
 * branch worktree maps to its main repo — the sidebar distinguishes by
 * PROJECT, never by branch, so the worktree's own codename path
 * (".../worktree/abc123/lucky-lagoon") must not fork a second block;
 * anything else is itself, and no directory is "". */
export function projectDirOf(
    directory: string | null | undefined,
    bindings: WorktreeDirs,
): string {
    if (!directory) return "";
    return bindings[directory]?.mainDir ?? directory;
}

/** PINNED-FIRST ordering within one folder: pinned sessions rise to
 * the top (stable among themselves and among the rest — the server's
 * recency order is preserved within each half). Pinned rows also
 * bypass the folder's default reveal cap (the sidebar derives its
 * visible count from pinnedCount + cap). */
export function orderSessions(
    sessions: readonly SessionInfo[],
    pinned: ReadonlySet<string>,
): SessionInfo[] {
    const pinnedRows: SessionInfo[] = [];
    const rest: SessionInfo[] = [];
    for (const session of sessions) {
        (pinned.has(session.id) ? pinnedRows : rest).push(session);
    }
    return pinnedRows.length === 0 ? [...sessions] : [...pinnedRows, ...rest];
}

/** Sessions bucketed by PROJECT directory (branch-worktree sessions
 * merge into their main repo's group), folders in order of each
 * folder's most recently updated session (the server's list order). */
export function groupByDirectory(
    sessions: SessionInfo[],
    bindings: WorktreeDirs,
): [string, SessionInfo[]][] {
    const groups = new Map<string, SessionInfo[]>();
    for (const session of sessions) {
        const key = projectDirOf(session.directory, bindings);
        const bucket = groups.get(key);
        if (bucket) bucket.push(session);
        else groups.set(key, [session]);
    }
    return Array.from(groups.entries());
}

/** One bucket of the DAILY half's TIMELINE grouping — local CALENDAR
 *  days, never a rolling 24h window ("今天" is the user's wall clock).
 *  Fixed render order, newest first. */
export type TimeBucketId = "today" | "yesterday" | "week" | "month" | "earlier";

const TIME_BUCKET_ORDER: readonly TimeBucketId[] = ["today", "yesterday", "week", "month", "earlier"];

/** The 0:00 boundary of the calendar day `daysBack` before `now`'s
 *  (0 = today, 1 = yesterday). The Date constructor normalizes
 *  out-of-range day numbers, so month/year rollovers are correct. */
function startOfDay(now: number, daysBack: number): number {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack, 0, 0, 0, 0).getTime();
}

/** Which timeline bucket an updatedAt falls into. Buckets count
 *  calendar days INCLUDING today: today, yesterday, then days 3–7
 *  ("week") and 8–30 ("month") counted back from today. A missing
 *  timestamp (imported/legacy rows) reads as the OLDEST bucket; a
 *  future timestamp (clock skew) reads as today. */
export function timeBucketOf(updatedAt: number | undefined, now: number): TimeBucketId {
    if (updatedAt == null) return "earlier";
    if (updatedAt >= startOfDay(now, 0)) return "today";
    if (updatedAt >= startOfDay(now, 1)) return "yesterday";
    if (updatedAt >= startOfDay(now, 6)) return "week";
    if (updatedAt >= startOfDay(now, 29)) return "month";
    return "earlier";
}

/** The DAILY half's timeline grouping: sessions bucketed by
 *  timeBucketOf in FIXED order (today → earlier), EMPTY buckets
 *  skipped, in-bucket order preserved (the server's recency order —
 *  the buckets are a contiguous partition of it, which is what keeps
 *  flatSessionOrder's plain branch (pinned-first + list order) equal
 *  to the on-screen row order). Pinned sessions are NOT handled here:
 *  SessionBar lifts them into the headerless top region before
 *  grouping (see its renderGroups). */
export function groupByTime(sessions: SessionInfo[], now: number): [TimeBucketId, SessionInfo[]][] {
    const buckets = new Map<TimeBucketId, SessionInfo[]>();
    for (const session of sessions) {
        const key = timeBucketOf(session.updatedAt, now);
        const bucket = buckets.get(key);
        if (bucket) bucket.push(session);
        else buckets.set(key, [session]);
    }
    const groups: [TimeBucketId, SessionInfo[]][] = [];
    for (const id of TIME_BUCKET_ORDER) {
        const bucket = buckets.get(id);
        if (bucket) groups.push([id, bucket]);
    }
    return groups;
}

/** The sidebar's VISIBLE row order flattened to one list — exactly what
 *  SessionBar renders (renderGroups): the daily half's plain list runs
 *  straight through orderSessions; the dev half concatenates its
 *  groupByDirectory buckets, each pinned-first ordered inside. The
 *  next/prev session keyboard shortcut cycles THIS order so the jumps
 *  match what is on screen. */
export function flatSessionOrder(
    sessions: SessionInfo[],
    bindings: WorktreeDirs,
    pinned: ReadonlySet<string>,
    plain: boolean,
): SessionInfo[] {
    if (plain) return orderSessions(sessions, pinned);
    const flat: SessionInfo[] = [];
    for (const [, bucket] of groupByDirectory(sessions, bindings)) {
        flat.push(...orderSessions(bucket, pinned));
    }
    return flat;
}

/** The next (or previous) session id in a flat order, WRAPPING around
 *  the ends. A null active id lands on the first (direction 1) / last
 *  (direction -1) entry — the welcome screen's entry point. Empty
 *  order → null (nothing to switch to). */
export function cycleSessionId(
    order: readonly Pick<SessionInfo, "id">[],
    activeId: string | null,
    direction: 1 | -1,
): string | null {
    if (order.length === 0) return null;
    if (activeId === null) return order[direction === 1 ? 0 : order.length - 1].id;
    const index = order.findIndex((s) => s.id === activeId);
    if (index === -1) return order[direction === 1 ? 0 : order.length - 1].id;
    const next = (index + direction + order.length) % order.length;
    return order[next].id;
}

/** One entry of the system tray's RUNNING-SESSION segment — the payload
 *  shape of the Rust `tray_set_sessions` command (src-tauri/src/tray.rs;
 *  CROSS-BOUNDARY SHAPE, keep the two in step). */
export interface TraySessionRow {
    id: string;
    title: string;
}

/** A native menu entry never wraps, so a long (renamed) title would
 *  stretch the tray menu across the panel. */
const TRAY_TITLE_MAX = 60;

/** The tray menu's running-session rows: the BUSY sessions of a list, in
 *  the list's own order, titled by `SessionInfo.name` (the sidebar's
 *  "Untitled" fallback already applied) and capped per CODE POINT — never
 *  per UTF-16 unit, which could split a surrogate pair (emoji, CJK
 *  extensions). Fed from the same `sessionInfos` the sidebar maps, so the
 *  tray lists exactly the rows that are visibly pulsing. */
export function traySessionRows(
    sessions: readonly SessionInfo[],
    busyIds: ReadonlySet<string>,
): TraySessionRow[] {
    const rows: TraySessionRow[] = [];
    for (const s of sessions) {
        if (!busyIds.has(s.id)) continue;
        const chars = Array.from(s.name);
        rows.push({
            id: s.id,
            title: chars.length > TRAY_TITLE_MAX ? chars.slice(0, TRAY_TITLE_MAX).join("") + "…" : s.name,
        });
    }
    return rows;
}

/** Aggregate activity for one sidebar half (daily or dev) — drives the
 *  mode switcher's indicators on the inactive tab. */
export interface ModeActivitySummary {
    /** At least one session in this mode has an execution in flight. */
    busy: boolean;
    /** Total pending user-attention items across all sessions in this mode. */
    pending: number;
}

/** Roll up busy + pending state across a mode's sessions. Entries in
 *  `busyIds` / `pendingCounts` that do not belong to `sessions` (other
 *  mode, subagent child rows, unimported sessions) are ignored. */
export function summarizeModeActivity(
    sessions: readonly Pick<SessionInfo, "id">[],
    busyIds?: ReadonlySet<string>,
    pendingCounts?: ReadonlyMap<string, number>,
): ModeActivitySummary {
    let busy = false;
    let pending = 0;
    for (const s of sessions) {
        if (!busy && busyIds?.has(s.id)) busy = true;
        const count = pendingCounts?.get(s.id);
        if (count != null && count > 0) pending += count;
    }
    return {busy, pending};
}
