import assert from "node:assert/strict";
import {test} from "node:test";
import {cycleSessionId, flatSessionOrder, groupByDirectory, orderSessions, projectDirOf, relativeAge, traySessionRows, type SessionInfo} from "./sessionGrouping.ts";
import type {WorktreeDirs} from "../opencode/worktreeSessions.ts";

function session(id: string, directory?: string, updatedAt?: number): SessionInfo {
    return {id, name: id, directory, updatedAt, mode: "dev"};
}

test("relativeAge buckets minute/hour/day", () => {
    const now = 1_000_000_000_000;
    assert.equal(relativeAge(now - 30_000, now), "now");
    assert.equal(relativeAge(now - 5 * 60_000, now), "5m");
    assert.equal(relativeAge(now - 3 * 3_600_000, now), "3h");
    assert.equal(relativeAge(now - 2 * 86_400_000, now), "2d");
});

test("relativeAge clamps future timestamps to now", () => {
    assert.equal(relativeAge(1_000_000_100_000, 1_000_000_000_000), "now");
});

test("orderSessions keeps the original order with no pins", () => {
    const rows = [session("a", "/p1"), session("b", "/p1"), session("c", "/p1")];
    assert.deepEqual(orderSessions(rows, new Set()).map((s) => s.id), ["a", "b", "c"]);
    // Ids absent from the list are inert.
    assert.deepEqual(orderSessions(rows, new Set(["ghost"])).map((s) => s.id), ["a", "b", "c"]);
});

test("orderSessions floats pinned rows to the top, stable within each half", () => {
    const rows = [
        session("a", "/p1"),
        session("b", "/p1"),
        session("c", "/p1"),
        session("d", "/p1"),
    ];
    // Pin two mid-list rows: they rise in their original relative order,
    // the rest keeps the server's recency order.
    const ordered = orderSessions(rows, new Set(["c", "b"]));
    assert.deepEqual(ordered.map((s) => s.id), ["b", "c", "a", "d"]);
});

test("groupByDirectory buckets by directory and keeps first-seen order", () => {
    const groups = groupByDirectory([
        session("a", "/p1"),
        session("b", "/p2"),
        session("c", "/p1"),
        session("d"),
    ], {});
    assert.deepEqual(groups.map(([dir]) => dir), ["/p1", "/p2", ""]);
    assert.deepEqual(groups[0][1].map((s) => s.id), ["a", "c"]);
    assert.deepEqual(groups[2][1].map((s) => s.id), ["d"]);
});

test("groupByDirectory merges branch-worktree sessions into the main repo's group", () => {
    const bindings: WorktreeDirs = {
        "/home/u/.local/share/opencode/worktree/abc123/lucky-lagoon": {
            branch: "cef",
            mainDir: "/home/u/lumina-code",
        },
    };
    // Same project, two directories (main checkout + branch worktree):
    // ONE group keyed by the main repo, sessions in first-seen order.
    const groups = groupByDirectory([
        session("main-1", "/home/u/lumina-code"),
        session("branch-1", "/home/u/.local/share/opencode/worktree/abc123/lucky-lagoon"),
        session("main-2", "/home/u/lumina-code"),
    ], bindings);
    assert.deepEqual(groups.map(([dir]) => dir), ["/home/u/lumina-code"]);
    assert.deepEqual(groups[0][1].map((s) => s.id), ["main-1", "branch-1", "main-2"]);

    // A worktree-only project still groups under the MAIN repo (never
    // the codename segment), even before any main-checkout session exists.
    const solo = groupByDirectory([
        session("branch-1", "/home/u/.local/share/opencode/worktree/abc123/lucky-lagoon"),
    ], bindings);
    assert.deepEqual(solo.map(([dir]) => dir), ["/home/u/lumina-code"]);

    // An unbound worktree directory (record missing) falls back to
    // grouping under itself — never guessed into another project.
    const orphan = groupByDirectory([
        session("x", "/home/u/.local/share/opencode/worktree/deadbeef/ghost-cove"),
    ], bindings);
    assert.deepEqual(orphan.map(([dir]) => dir), ["/home/u/.local/share/opencode/worktree/deadbeef/ghost-cove"]);
});

test("projectDirOf maps worktrees to their main repo", () => {
    const bindings: WorktreeDirs = {
        "/home/u/.local/share/opencode/worktree/abc123/lucky-lagoon": {
            branch: "cef",
            mainDir: "/home/u/lumina-code",
        },
    };
    assert.equal(projectDirOf("/home/u/.local/share/opencode/worktree/abc123/lucky-lagoon", bindings), "/home/u/lumina-code");
    // Unknown directories pass through untouched.
    assert.equal(projectDirOf("/home/u/lumina-code", bindings), "/home/u/lumina-code");
    assert.equal(projectDirOf("/a/b", {}), "/a/b");
    // No directory is the "" bucket.
    assert.equal(projectDirOf(null, bindings), "");
    assert.equal(projectDirOf(undefined, bindings), "");
});

// --- flatSessionOrder / cycleSessionId (the shortcut cycle) ---

test("flatSessionOrder plain runs straight; grouped concatenates buckets pinned-first", () => {
    const rows = [
        session("a", "/p1"),
        session("b", "/p2"),
        session("c", "/p1"),
    ];
    const pinned = new Set(["c"]);
    // Plain (daily): pins float over the WHOLE list.
    assert.deepEqual(flatSessionOrder(rows, {}, pinned, true).map((s) => s.id), ["c", "a", "b"]);
    // Grouped (dev): pins float only within their folder; buckets keep
    // first-seen order — the exact order SessionFolder rows render.
    assert.deepEqual(flatSessionOrder(rows, {}, pinned, false).map((s) => s.id), ["c", "a", "b"]);
    // A pin in the SECOND folder does not jump the first folder's rows —
    // grouped order is buckets-first (p1=[a,c], p2=[b]).
    assert.deepEqual(flatSessionOrder(rows, {}, new Set(["b"]), false).map((s) => s.id), ["a", "c", "b"]);
});

test("cycleSessionId wraps and enters from the welcome screen", () => {
    const order = [{id: "a"}, {id: "b"}, {id: "c"}];
    assert.equal(cycleSessionId(order, "a", 1), "b");
    assert.equal(cycleSessionId(order, "c", 1), "a"); // wraps
    assert.equal(cycleSessionId(order, "a", -1), "c"); // wraps back
    assert.equal(cycleSessionId(order, null, 1), "a"); // welcome → first
    assert.equal(cycleSessionId(order, null, -1), "c"); // welcome → last
    assert.equal(cycleSessionId(order, "ghost", 1), "a"); // unknown id → first
    assert.equal(cycleSessionId([], null, 1), null); // nothing to switch to
});

// --- traySessionRows (the tray menu's running-session segment) ---

test("traySessionRows lists the busy rows in list order, the sidebar's name as is", () => {
    const rows = [
        {...session("a", "/p1"), name: "Fix login"},
        {...session("b", "/p1"), name: "无标题"},
        session("c", "/p1"),
    ];
    // b is idle → absent; ids the list does not hold are inert; the
    // "Untitled" fallback rides SessionInfo.name untouched.
    assert.deepEqual(traySessionRows(rows, new Set(["c", "a", "ghost"])), [
        {id: "a", title: "Fix login"},
        {id: "c", title: "c"},
    ]);
    assert.deepEqual(traySessionRows(rows, new Set()), []);
});

test("traySessionRows caps a long title per code point", () => {
    const long = "字".repeat(59) + "😀" + "tail";
    const [row] = traySessionRows([{...session("a"), name: long}], new Set(["a"]));
    // 59 CJK + the emoji = exactly 60 code points kept (the emoji is ONE
    // code point, not two UTF-16 units), the tail elided.
    assert.equal(row.title, "字".repeat(59) + "😀…");
    // Within the cap: untouched.
    const [exact] = traySessionRows([{...session("b"), name: "字".repeat(59) + "😀"}], new Set(["b"]));
    assert.equal(exact.title, "字".repeat(59) + "😀");
});
