// Tests for the plan-document pure helpers named-exported from the plugin
// source. The plugin file is plain ESM with no top-level imports, so node
// loads it directly; the server only ever reads its default export (the
// named exports exist precisely for these tests — keep them side-effect
// free).
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import fs from "node:fs";
import {mkdir, symlink, writeFile} from "node:fs/promises";
import path from "node:path";
import {test} from "node:test";
import vm from "node:vm";
import zlib from "node:zlib";
import luminaToolsPlugin, {
    anchorComment,
    BROWSER_GUIDE,
    buildStoredZip,
    callBareFunction,
    captureViewport,
    childEnvFor,
    claimGate,
    classifyTarget,
    collectStallSignals,
    composeCaptureSummary,
    composePlanDoc,
    composeReportDoc,
    composeTasksDoc,
    configGuideFor,
    createBrowserHost,
    createLineSplitter,
    customSystemPrompt,
    decodePng,
    describeNavError,
    DIAGRAM_GUIDE,
    documentReadCorrection,
    documentToolHintFor,
    DOCUMENT_TOOL_HINT,
    encodePng,
    errorFingerprint,
    framePlan,
    filmstripPlan,
    fullPageViewport,
    gateIsCurrent,
    hostFacade,
    isFailure,
    historyFileName,
    parseSampleResult,
    parseScrollResult,
    parseToolResult,
    planDirName,
    planFileSlug,
    planFontDirs,
    planStateFromEntries,
    pruneScreenshots,
    renderStallWarning,
    resizeRgba,
    resolveModelInputCapabilities,
    runCapture,
    SAMPLE_SCRIPT,
    sampleExpression,
    SHEET_GLYPHS,
    SHEET_LABEL,
    samplePlan,
    screenshotFileName,
    sheetLabelText,
    scriptResultText,
    scrollExpression,
    scanFontFiles,
    selectFontFiles,
    stageFontDir,
    stitchFrames,
    stripAnsi,
    summarizeSample,
    systemFontDirs,
    throwingFailures,
    viewportCaps,
} from "./luminaTools.js";

const NOW = new Date(2026, 8, 25, 14, 30); // 2026-09-25, local fields only

test("planFileSlug keeps unicode letters and digits, collapses the rest", () => {
    assert.equal(planFileSlug("Add Todo Workflow!"), "add-todo-workflow");
    assert.equal(planFileSlug("重构  计划——v2"), "重构-计划-v2");
    assert.equal(planFileSlug("  --It's a  PLAN--  "), "its-a-plan");
    assert.equal(planFileSlug("!!!"), "plan"); // nothing left → fallback
    assert.equal(planFileSlug(""), "plan");
    assert.equal(planFileSlug(null), "plan");
});

test("planFileSlug caps long titles without trailing dashes", () => {
    const slug = planFileSlug("a".repeat(100));
    assert.equal(slug.length, 60);
    assert.match(slug, /^a+$/);
});

test("customSystemPrompt trims, tolerates junk, off on empty", () => {
    assert.equal(customSystemPrompt({systemPrompt: "  Be terse.  "}), "Be terse.");
    // Multiline prose survives verbatim (inner whitespace untouched).
    assert.equal(customSystemPrompt({systemPrompt: "Line one\nLine two"}), "Line one\nLine two");
    // Off states: absent, non-string, whitespace-only.
    assert.equal(customSystemPrompt({}), "");
    assert.equal(customSystemPrompt(undefined), "");
    assert.equal(customSystemPrompt({systemPrompt: "   \n\t "}), "");
    assert.equal(customSystemPrompt({systemPrompt: 42}), "");
    // Other options (per-tool namespaces) coexist untouched.
    assert.equal(customSystemPrompt({vision: {model: "x/y"}, systemPrompt: " hi "}), "hi");
});

test("planDirName slugs and disambiguates collisions", async () => {
    const taken = new Set(["add-todo"]);
    assert.equal(await planDirName("Add Todo", () => false), "add-todo");
    assert.equal(await planDirName("Add Todo", (n) => taken.has(n)), "add-todo-2");
    const more = new Set(["add-todo", "add-todo-2"]);
    assert.equal(await planDirName("Add Todo", (n) => more.has(n)), "add-todo-3");
    // Async probes (the fs round-trip) work the same.
    assert.equal(await planDirName("Add Todo", async (n) => taken.has(n)), "add-todo-2");
});

test("historyFileName stamps date+minute and disambiguates collisions", async () => {
    assert.equal(await historyFileName("plan", NOW, () => false), "plan-2026-09-25-1430.md");
    const taken = new Set(["report-2026-09-25-1430.md"]);
    assert.equal(await historyFileName("report", NOW, (n) => taken.has(n)), "report-2026-09-25-1430-2.md");
});

test("gate generations supersede older poll loops, scoped per session", () => {
    // The rejection-path race: an interrupt does NOT abort a plugin
    // executor's context.signal (live-observed 2026-09-28), so a rejected
    // work_submit/plan_submit keeps polling. A newer submission's claim
    // must fence it out within one tick.
    const first = claimGate("ses_a");
    assert.equal(gateIsCurrent("ses_a", first), true);
    const second = claimGate("ses_a");
    assert.ok(second > first, "claiming bumps the generation");
    assert.equal(gateIsCurrent("ses_a", first), false, "the rejected earlier executor is a zombie now");
    assert.equal(gateIsCurrent("ses_a", second), true);
    // Sessions are independent — a claim in one never fences another.
    assert.equal(gateIsCurrent("ses_b", second), false);
    assert.equal(gateIsCurrent("ses_b", claimGate("ses_b")), true);
});

// planStateFromEntries fixtures — entry shape as toolEntries produces it.
const submit = (over = {}) => ({
    name: "plan_submit",
    input: {title: "Plan A", plan: "# Plan A", todos: ["first task", "second task"]},
    ok: true,
    running: false,
    ...over,
});
const progress = (name, input, over = {}) => ({name, input, ok: true, running: false, ...over});

test("planStateFromEntries: completed plan_submit defines the list, progress advances it", () => {
    const state = planStateFromEntries([
        submit(),
        progress("task_complete", {title: "first task"}),
        progress("task_complete", {title: "second task"}),
        progress("work_submit", {report: "done"}),
    ]);
    assert.equal(state.title, "Plan A");
    assert.deepEqual(
        state.items.map((i) => i.status),
        ["completed", "completed"],
    );
    assert.equal(state.archived, true);
});

test("planStateFromEntries: a plan_submit frozen running counts as approved only under agent build", () => {
    const frozen = submit({ok: false, running: true});
    // Live gate (agent plan) or undecided orphan: NOT an executable plan.
    assert.equal(planStateFromEntries([frozen], "plan"), null);
    assert.equal(planStateFromEntries([frozen], undefined), null);
    // Restart recovery: agent=build is the approval itself — the frozen
    // part's todos define the list.
    const state = planStateFromEntries([frozen], "build");
    assert.equal(state.title, "Plan A");
    assert.deepEqual(
        state.items.map((i) => i.status),
        ["pending", "pending"],
    );
    // A rejected/errored part never counts, whatever the agent.
    assert.equal(planStateFromEntries([submit({ok: false, running: false})], "build"), null);
});

test("planStateFromEntries: recovery accepts task_complete on a frozen-approved plan", () => {
    const state = planStateFromEntries(
        [
            submit({ok: false, running: true}),
            progress("task_complete", {title: "first task"}),
        ],
        "build",
    );
    assert.deepEqual(
        state.items.map((i) => i.status),
        ["completed", "pending"],
    );
    // Under agent plan the same transcript has no plan at all — the
    // progress event finds no list and is ignored.
    assert.equal(
        planStateFromEntries(
            [
                submit({ok: false, running: true}),
                progress("task_complete", {title: "first task"}),
            ],
            "plan",
        ),
        null,
    );
});

test("planStateFromEntries: running progress events never count, only completed ones", () => {
    const state = planStateFromEntries(
        [
            submit(),
            progress("task_complete", {title: "first task"}, {ok: false, running: true}),
            progress("task_complete", {title: "first task"}, {ok: false, running: false}),
            progress("work_submit", {report: "x"}, {ok: false, running: true}),
        ],
        "build",
    );
    assert.deepEqual(
        state.items.map((i) => i.status),
        ["pending", "pending"],
    );
    assert.ok(!state.archived, "a running work_submit gate is not an acceptance");
});

test("composePlanDoc carries the anchor and the body verbatim (no added heading)", () => {
    const doc = composePlanDoc("ses_1", "# Plan A\n\nBody text.\n\n");
    assert.equal(doc, "<!-- lumina: session=ses_1 -->\n\n# Plan A\n\nBody text.\n");
});

test("composeReportDoc carries the anchor and the body verbatim (no added heading)", () => {
    const doc = composeReportDoc("ses_1", "# 验收汇报\n\nAll tests pass.\n");
    assert.equal(doc, "<!-- lumina: session=ses_1 -->\n\n# 验收汇报\n\nAll tests pass.\n");
});

test("composeTasksDoc renders status boxes with blocked reasons", () => {
    const doc = composeTasksDoc("ses_1", "Plan A", [
        {title: "one", status: "completed"},
        {title: "two", status: "blocked", reason: "missing dep"},
        {title: "three", status: "pending"},
    ]);
    assert.match(doc, /^<!-- lumina: session=ses_1 -->\n\n# Tasks — Plan A\n\n> Maintained by Lumina Code/);
    assert.match(doc, /- \[x\] one/);
    assert.match(doc, /- \[!\] two — blocked: missing dep/);
    assert.match(doc, /- \[ \] three/);
});

test("anchorComment embeds the session id", () => {
    assert.equal(anchorComment("ses_abc"), "<!-- lumina: session=ses_abc -->");
});

test("buildStoredZip lays out local headers, central directory and EOCD", () => {
    const zip = buildStoredZip(
        [
            {name: "plan.md", content: "# hello"},
            {name: "history/plan-2026-09-25-1430.md", content: "old"},
        ],
        NOW,
    );
    const dv = (off) => new DataView(zip.buffer, zip.byteOffset + off, zip.byteLength - off);

    // First local file header.
    const l0 = dv(0);
    assert.equal(l0.getUint32(0, true), 0x04034b50);
    assert.equal(l0.getUint16(8, true), 0); // stored
    assert.equal(l0.getUint16(6, true) & 0x0800, 0x0800); // UTF-8 name flag
    const nameLen = l0.getUint16(26, true);
    assert.equal(new TextDecoder().decode(zip.slice(30, 30 + nameLen)), "plan.md");
    const dataLen = l0.getUint32(22, true);
    assert.equal(new TextDecoder().decode(zip.slice(30 + nameLen, 30 + nameLen + dataLen)), "# hello");

    // EOCD at the very tail points back at the central directory.
    const eocdOff = zip.byteLength - 22;
    const ev = dv(eocdOff);
    assert.equal(ev.getUint32(0, true), 0x06054b50);
    assert.equal(ev.getUint16(8, true), 2); // entries on this disk
    assert.equal(ev.getUint16(10, true), 2); // total entries
    const cdOff = ev.getUint32(16, true);
    const cdSize = ev.getUint32(12, true);
    assert.equal(cdOff + cdSize, eocdOff);

    // First central directory record mirrors the local one.
    const c0 = dv(cdOff);
    assert.equal(c0.getUint32(0, true), 0x02014b50);
    assert.equal(c0.getUint32(42, true), 0); // local header offset of entry 0
});

test("buildStoredZip computes known CRC-32 values", () => {
    // crc32("hello") = 0x3610a686, crc32("") = 0 — IEEE 802.3 answers.
    const zip = buildStoredZip([{name: "a", content: "hello"}, {name: "b", content: ""}], NOW);
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    assert.equal(dv.getUint32(14, true), 0x3610a686);
    // Entry 1's local header follows entry 0 (30 + len("a") + 5 bytes).
    const off1 = 30 + 1 + 5;
    assert.equal(dv.getUint32(off1 + 14, true), 0);
});

// --- fs-touching helpers (real temp directories) ---

import {mkdtemp, readdir, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {archiveTaskDirectory, sweepOrphanAcceptance, writePlanSubmission, writeReportSubmission, writeTasksState} from "./luminaTools.js";

async function withTempDir(fn) {
    const dir = await mkdtemp(join(tmpdir(), "lumina-plan-"));
    try {
        await fn(dir);
    } finally {
        await rm(dir, {recursive: true, force: true}).catch(() => {});
    }
}

test("writePlanSubmission creates the anchored directory with history and newest plan", async () => {
    await withTempDir(async (root) => {
        const dirName = await writePlanSubmission(root, "ses_a", "My Plan", "# body v1");
        assert.equal(dirName, "my-plan");
        const dir = join(root, ".lumina/tasks/my-plan");
        const plan = await readFile(join(dir, "plan.md"), "utf8");
        assert.match(plan, /^<!-- lumina: session=ses_a -->\n\n# body v1\n$/);
        const history = await readdir(join(dir, "history"));
        assert.equal(history.length, 1);
        assert.match(history[0], /^plan-\d{4}-\d{2}-\d{2}-\d{4}\.md$/);

        // A revised resubmission from the SAME session reuses the directory:
        // new history snapshot, plan.md overwritten, no sibling created.
        const again = await writePlanSubmission(root, "ses_a", "My Plan", "# body v2");
        assert.equal(again, "my-plan");
        assert.equal((await readFile(join(dir, "plan.md"), "utf8")).includes("# body v2"), true);
        assert.equal((await readdir(join(dir, "history"))).length, 2);
        const tasks = await readdir(join(root, ".lumina/tasks"));
        assert.deepEqual(tasks.sort(), ["my-plan"]);

        // A DIFFERENT session with the same title allocates its own dir.
        const other = await writePlanSubmission(root, "ses_b", "My Plan", "# other");
        assert.equal(other, "my-plan-2");
        assert.equal((await readFile(join(dir, "plan.md"), "utf8")).includes("# body v2"), true);
    });
});

test("writePlanSubmission self-heals a wiped directory", async () => {
    await withTempDir(async (root) => {
        await writePlanSubmission(root, "ses_a", "Rebuild Me", "# v1");
        await rm(join(root, ".lumina"), {recursive: true, force: true});
        const dirName = await writePlanSubmission(root, "ses_a", "Rebuild Me", "# v2");
        assert.equal(dirName, "rebuild-me");
        assert.match(await readFile(join(root, ".lumina/tasks/rebuild-me/plan.md"), "utf8"), /# v2/);
    });
});

test("writeTasksState refreshes tasks.md in the session's anchored directory", async () => {
    await withTempDir(async (root) => {
        await writePlanSubmission(root, "ses_a", "Plan X", "# body");
        const name = await writeTasksState(root, "ses_a", {
            title: "Plan X",
            items: [
                {title: "one", status: "completed"},
                {title: "two", status: "pending"},
            ],
        });
        assert.equal(name, "plan-x");
        const doc = await readFile(join(root, ".lumina/tasks/plan-x/tasks.md"), "utf8");
        assert.match(doc, /- \[x\] one/);
        assert.match(doc, /- \[ \] two/);
        // A session that never submitted gets a directory allocated rather
        // than drifting into another session's (executor call order makes
        // this unreachable in practice; the isolation still must hold).
        const nameB = await writeTasksState(root, "ses_b", {
            title: "Plan X",
            items: [{title: "one", status: "pending"}],
        });
        assert.equal(nameB, "plan-x-2");
    });
});

test("writeReportSubmission snapshots history and overwrites report.md", async () => {
    await withTempDir(async (root) => {
        await writePlanSubmission(root, "ses_a", "Plan X", "# body");
        const dirName = await writeReportSubmission(root, "ses_a", "Plan X", "All tests pass.");
        assert.equal(dirName, "plan-x");
        const dir = join(root, ".lumina/tasks/plan-x");
        const report = await readFile(join(dir, "report.md"), "utf8");
        assert.match(report, /^<!-- lumina: session=ses_a -->\n\nAll tests pass\.\n$/);
        assert.equal((await readdir(join(dir, "history"))).filter((n) => n.startsWith("report-")).length, 1);

        // A rejected-then-resubmitted report adds history, overwrites the newest.
        await writeReportSubmission(root, "ses_a", "Plan X", "Fixed the flaky test; all green.");
        assert.match(await readFile(join(dir, "report.md"), "utf8"), /flaky test/);
        assert.equal((await readdir(join(dir, "history"))).filter((n) => n.startsWith("report-")).length, 2);
    });
});

test("archiveTaskDirectory zips the complete record and removes the directory", async () => {
    await withTempDir(async (root) => {
        await writePlanSubmission(root, "ses_a", "Plan X", "# body");
        await writePlanSubmission(root, "ses_a", "Plan X", "# body v2"); // a second history snapshot
        await writeTasksState(root, "ses_a", {
            title: "Plan X",
            items: [
                {title: "one", status: "completed"},
                {title: "two", status: "completed"},
            ],
        });
        await writeReportSubmission(root, "ses_a", "Plan X", "Verified by hand.");

        const result = await archiveTaskDirectory(root, "ses_a", "Plan X");
        assert.equal(result.error, undefined);
        assert.equal(result.zipName, "plan-x.zip");
        assert.equal(result.path, join(root, ".lumina/archived/plan-x.zip"));
        // The task directory is gone; the archive stands.
        const tasks = await readdir(join(root, ".lumina/tasks"));
        assert.equal(tasks.includes("plan-x"), false);
        const zipBytes = await readFile(join(root, ".lumina/archived/plan-x.zip"));
        // Python-side extraction is asserted in the live manual check; here
        // verify the stored archive parses and carries every member.
        const text = zipBytes.toString("latin1");
        assert.equal(text.includes("plan.md"), true);
        assert.equal(text.includes("history/plan-"), true);

        // A second archive of the same title (new session, new dir) gets -2.
        await writePlanSubmission(root, "ses_b", "Plan X", "# redo");
        await writeTasksState(root, "ses_b", {title: "Plan X", items: [{title: "one", status: "completed"}]});
        await writeReportSubmission(root, "ses_b", "Plan X", "Again.");
        const again = await archiveTaskDirectory(root, "ses_b", "Plan X");
        assert.equal(again.zipName, "plan-x-2.zip");
    });
});

test("sweepOrphanAcceptance archives on an unconsumed marker and never touches a claimed gate", async () => {
    await withTempDir(async (root) => {
        const sid = "ses_sweep";
        // An approved plan on disk (submission + tasks.md + report).
        await writePlanSubmission(root, sid, "Sweep Plan", "# body");
        await writeTasksState(root, sid, {
            title: "Sweep Plan",
            items: [{title: "only", status: "completed"}],
        });
        await writeReportSubmission(root, sid, "Sweep Plan", "Done.");
        // The acceptance marker a dead executor never consumed.
        const {mkdir, writeFile} = await import("node:fs/promises");
        await mkdir(join(root, ".lumina/review"), {recursive: true});
        const marker = join(root, ".lumina/review", `${sid}.json`);
        await writeFile(marker, JSON.stringify({approved: true, at: "2026-09-30T00:00:00Z"}));
        // The fake host ctx: session.get resolves the directory, context
        // returns the transcript the fold reads the title from.
        const ctx = {
            session: {
                get: async () => ({location: {directory: root}}),
                context: async () => [
                    {
                        parts: [
                            {
                                type: "tool",
                                name: "plan_submit",
                                state: {status: "completed", input: {title: "Sweep Plan", todos: ["only"]}},
                            },
                        ],
                    },
                ],
            },
        };

        await sweepOrphanAcceptance(ctx, sid, "build");
        // The plan archived and the marker consumed.
        assert.equal((await readdir(join(root, ".lumina/archived"))).includes("sweep-plan.zip"), true);
        assert.equal((await readdir(join(root, ".lumina/tasks"))).includes("sweep-plan"), false);
        await assert.rejects(() => readFile(marker));

        // With a LIVE gate claimed, the sweep leaves the channel alone:
        // a fresh marker stays until the gate consumes it.
        await writePlanSubmission(root, sid, "Sweep Plan", "# v2");
        await writeFile(marker, JSON.stringify({approved: true}));
        const gen = claimGate(sid);
        await sweepOrphanAcceptance(ctx, sid, "build");
        assert.ok(gateIsCurrent(sid, gen));
        const tasks = await readdir(join(root, ".lumina/tasks"));
        assert.equal(tasks.includes("sweep-plan"), true, "the claimed gate's directory was not archived");
        await assert.doesNotReject(() => readFile(marker), "the claimed gate's marker was not consumed");
    });
});

// --- stall detection (the anti-loop runtime half) ---

/** One assistant message with tool parts, the session.context shape. */
function step(parts) {
    return {info: {role: "assistant"}, parts};
}
function toolPart(name, status, error) {
    return {type: "tool", name, state: status ? {status, error} : {status}};
}

test("errorFingerprint folds numbers/hex/dirs but keeps file names", () => {
    assert.equal(
        errorFingerprint("ENOENT: no such file /home/me/src/a.ts at line 42"),
        errorFingerprint("ENOENT: no such file /you/other/place/src/a.ts at line 97"),
    );
    // Different file names stay different errors.
    assert.notEqual(
        errorFingerprint("File not found: /x/a.ts"),
        errorFingerprint("File not found: /x/b.ts"),
    );
    assert.equal(errorFingerprint(null), "");
    assert.equal(errorFingerprint("  "), "");
});

test("collectStallSignals flags the same error twice", () => {
    const messages = [
        step([toolPart("bash", "error", "exit 1: make error at /src/a.ts:10")]),
        step([toolPart("edit", "completed")]),
        step([toolPart("bash", "error", "exit 1: make error at /src/a.ts:99")]),
    ];
    const signals = collectStallSignals(messages);
    assert.ok(signals.repeatedError);
    // A DIFFERENT error after the first resets the pair.
    const varied = [
        step([toolPart("bash", "error", "make error /src/a.ts:1")]),
        step([toolPart("bash", "error", "make error /src/b.ts:1")]),
    ];
    assert.equal(collectStallSignals(varied).repeatedError, null);
});

test("collectStallSignals flags inspection-only loops, not prose or fresh reads", () => {
    // Three trailing read-only steps with calls → stagnant.
    const looping = [
        step([toolPart("edit", "completed")]),
        step([toolPart("read", "completed")]),
        step([toolPart("grep", "completed")]),
        step([toolPart("read", "completed")]),
    ];
    assert.equal(collectStallSignals(looping).stagnantSteps, 3);
    // Pure prose answers are conversations, not loops.
    const prose = [step([]), step([]), step([]), step([])];
    assert.equal(collectStallSignals(prose).stagnantSteps, 0);
    // Trailing steps without tool calls break the streak.
    const mixed = [step([toolPart("read", "completed")]), step([]), step([])];
    assert.equal(collectStallSignals(mixed).stagnantSteps, 0);
    // An edit anywhere in the trailing run resets the count.
    const resolved = [
        step([toolPart("read", "completed")]),
        step([toolPart("read", "completed")]),
        step([toolPart("edit", "completed")]),
    ];
    assert.equal(collectStallSignals(resolved).stagnantSteps, 0);
});

test("renderStallWarning gates the inspection warning to build only", () => {
    const signals = {repeatedError: null, stagnantSteps: 4};
    assert.ok(renderStallWarning(signals, "build"));
    assert.equal(renderStallWarning(signals, "lumina-daily"), null);
    // Repeated errors warn on every execution agent.
    const err = {repeatedError: "make error a.ts:n", stagnantSteps: 0};
    assert.ok(renderStallWarning(err, "build"));
    assert.ok(renderStallWarning(err, "lumina-daily"));
    assert.equal(renderStallWarning({repeatedError: null, stagnantSteps: 0}, "build"), null);
});

// --- documentReadCorrection (the read-PDF runtime half) ---------------------

/** A read tool part over a document path whose result carries the binary
 * file part (the incident's persisted shape — `path` field, content with
 * a text line + a file part). */
function readDocPart(path, over = {}) {
    return {
        type: "tool",
        name: "read",
        state: {
            status: "completed",
            input: {path},
            content: [
                {type: "text", text: "PDF read successfully"},
                {type: "file", uri: "data:application/pdf;base64,JVBERi0xLjUK"},
            ],
            ...over,
        },
    };
}

test("documentReadCorrection flags a read-on-PDF file part, naming the file", () => {
    const messages = [step([readDocPart("/home/me/COMP 3270/GUIDE.pdf")])];
    const correction = documentReadCorrection(messages);
    assert.ok(correction, "no correction for a read-on-PDF file part");
    assert.ok(correction.includes("GUIDE.pdf"), "the correction must name the file");
    assert.ok(correction.includes("read_document"), "the correction must point at read_document");
    // The incident recorded `path`; the schema field `filePath` matches too.
    const filePathShape = step([
        {
            type: "tool",
            name: "read",
            state: {status: "completed", input: {filePath: "/x/report.docx"}, content: [{type: "file"}]},
        },
    ]);
    assert.ok(documentReadCorrection([filePathShape])?.includes("report.docx"));
});

test("documentReadCorrection retires once read_document touches the same file", () => {
    // Completed read_document on the same basename → silent.
    const fixed = [
        step([readDocPart("/a/GUIDE.pdf")]),
        step([{type: "tool", name: "read_document", state: {status: "completed", input: {path: "/a/GUIDE.pdf"}}}]),
    ];
    assert.equal(documentReadCorrection(fixed), null);
    // An ERRED read_document still proves the model found the tool — its
    // own error carries the next-step guidance, ours would be noise.
    const erred = [
        step([readDocPart("/a/GUIDE.pdf")]),
        step([{type: "tool", name: "read_document", state: {status: "error", input: {path: "/a/GUIDE.pdf"}}}]),
    ];
    assert.equal(documentReadCorrection(erred), null);
    // A read_document on a DIFFERENT file does not retire the correction.
    const other = [
        step([readDocPart("/a/GUIDE.pdf")]),
        step([{type: "tool", name: "read_document", state: {status: "completed", input: {path: "/a/other.pdf"}}}]),
    ];
    assert.ok(documentReadCorrection(other));
});

test("documentReadCorrection ignores plain reads, text files and pending calls", () => {
    // A normal text read: no file part, nothing to correct.
    const text = step([
        {type: "tool", name: "read", state: {status: "completed", input: {path: "/a/src/main.ts"}, content: [{type: "text", text: "…"}]}},
    ]);
    assert.equal(documentReadCorrection([text]), null);
    // A .md file is not a document-format read (read extracts it fine).
    const md = step([readDocPart("/a/README.md")]);
    assert.equal(documentReadCorrection([md]), null);
    // An error-settled read never produced the attachment.
    const failed = step([readDocPart("/a/GUIDE.pdf", {status: "error"})]);
    assert.equal(documentReadCorrection([failed]), null);
    // Misses outside the window slide away (the correction is volatile
    // tail content, not a permanent transcript annotation).
    const old = [
        step([readDocPart("/a/GUIDE.pdf")]),
        ...Array.from({length: 20}, () => step([{type: "tool", name: "read", state: {status: "completed", input: {path: "/a/x.ts"}}}])),
    ];
    assert.equal(documentReadCorrection(old), null);
});

test("DOCUMENT_TOOL_HINT teaches the error signal and the tool paths", () => {
    assert.ok(DOCUMENT_TOOL_HINT.includes("read_document"));
    assert.ok(DOCUMENT_TOOL_HINT.includes("vision"));
    assert.ok(DOCUMENT_TOOL_HINT.includes("does not support"));
});

// --- model capability resolution & vision tool gating -----------------------

test("resolveModelInputCapabilities matches id or modelID and reads image/pdf flags", () => {
    const models = [
        {providerID: "zhipu", id: "glm-5.4", modelID: "glm-5.4", capabilities: {input: ["text", "image"]}},
        {providerID: "zhipu", id: "glm-5.3", modelID: "glm-5.3", capabilities: {input: ["text"]}},
        {providerID: "anthropic", id: "claude-sonnet", modelID: "claude-sonnet-4", capabilities: {input: ["text", "image", "pdf"]}},
        {providerID: "custom", id: "no-caps", modelID: "no-caps"},
    ];
    assert.deepEqual(resolveModelInputCapabilities(models, {providerID: "zhipu", id: "glm-5.4"}), {
        image: true,
        pdf: false,
    });
    assert.deepEqual(resolveModelInputCapabilities(models, {providerID: "zhipu", id: "glm-5.3"}), {
        image: false,
        pdf: false,
    });
    assert.deepEqual(resolveModelInputCapabilities(models, {providerID: "anthropic", id: "claude-sonnet-4"}), {
        image: true,
        pdf: true,
    });
    // Missing capabilities or unknown models return null (conservative fallback).
    assert.equal(resolveModelInputCapabilities(models, {providerID: "custom", id: "no-caps"}), null);
    assert.equal(resolveModelInputCapabilities(models, {providerID: "zhipu", id: "unknown"}), null);
    assert.equal(resolveModelInputCapabilities(null, {providerID: "zhipu", id: "glm-5.4"}), null);
    assert.equal(resolveModelInputCapabilities(models, null), null);
});

test("documentToolHintFor tailors guidance per model capability", () => {
    // Unknown capabilities fall back to the neutral hint.
    assert.equal(documentToolHintFor(null, true), DOCUMENT_TOOL_HINT);

    // Image + PDF capable: confirms native support, never advertises vision tool.
    const both = documentToolHintFor({image: true, pdf: true}, false);
    assert.match(both, /natively support viewing images and PDFs/i);
    assert.ok(!both.includes("vision"), "image-capable models must not be told to call the vision tool");
    assert.ok(both.includes("read_document"));

    // Image only (no PDF): confirms native vision, steers PDFs directly to read_document.
    const imageOnly = documentToolHintFor({image: true, pdf: false}, false);
    assert.match(imageOnly, /natively support viewing images/i);
    assert.match(imageOnly, /NOT support raw PDF/i);
    assert.ok(!imageOnly.includes("vision"), "image-capable models must not be told to call the vision tool");
    assert.ok(imageOnly.includes("read_document"));

    // Text-only with vision tool configured: steers images to vision and PDFs to read_document.
    const textWithVision = documentToolHintFor({image: false, pdf: false}, true);
    assert.match(textWithVision, /text-only/i);
    assert.ok(textWithVision.includes("vision tool"));
    assert.ok(textWithVision.includes("read_document"));

    // Text-only without vision tool: explicitly says no vision tool is configured.
    const textNoVision = documentToolHintFor({image: false, pdf: false}, false);
    assert.match(textNoVision, /No vision tool is configured/i);
    assert.ok(textNoVision.includes("read_document"));

    // PDF-only (rare): supports PDF via read, images via vision.
    const pdfOnly = documentToolHintFor({image: false, pdf: true}, true);
    assert.match(pdfOnly, /supports raw PDF/i);
    assert.ok(pdfOnly.includes("vision tool"));
});

test("context hook strips vision tool for image-capable models and keeps it for text-only / unknown models", async () => {
    const models = [
        {providerID: "p", id: "vis", modelID: "vis", capabilities: {input: ["text", "image"]}},
        {providerID: "p", id: "txt", modelID: "txt", capabilities: {input: ["text"]}},
    ];
    let contextHandler = null;
    const ctx = {
        options: {vision: {model: "p/vis"}},
        tool: {transform: async () => {}},
        model: {list: async () => ({data: models})},
        session: {
            hook: async (name, fn) => {
                if (name === "context") contextHandler = fn;
            },
            context: async () => [],
            get: async () => ({location: {directory: ""}}),
        },
    };
    await luminaToolsPlugin.setup(ctx);
    assert.equal(typeof contextHandler, "function");

    // 1. Image-capable model: vision tool is removed, system prompt confirms native vision.
    const visEvent = {
        sessionID: "ses_1",
        agent: "build",
        model: {providerID: "p", id: "vis"},
        system: [],
        tools: {read: {}, vision: {}},
    };
    await contextHandler(visEvent);
    assert.equal("vision" in visEvent.tools, false, "vision tool must be stripped for image-capable models");
    const visDocHint = visEvent.system.find((s) => s.text.startsWith("Document & image reads:"))?.text ?? "";
    assert.match(visDocHint, /natively support viewing images/i);
    assert.ok(!visDocHint.includes("vision"));

    // 2. Text-only model: vision tool is kept, system prompt directs images to vision.
    const txtEvent = {
        sessionID: "ses_2",
        agent: "build",
        model: {providerID: "p", id: "txt"},
        system: [],
        tools: {read: {}, vision: {}},
    };
    await contextHandler(txtEvent);
    assert.equal("vision" in txtEvent.tools, true, "vision tool must remain for text-only models");
    const txtDocHint = txtEvent.system.find((s) => s.text.startsWith("Document & image reads:"))?.text ?? "";
    assert.match(txtDocHint, /text-only/i);
    assert.ok(txtDocHint.includes("vision tool"));

    // 3. Unknown model: vision tool is kept (conservative), neutral fallback hint injected.
    const unkEvent = {
        sessionID: "ses_3",
        agent: "build",
        model: {providerID: "p", id: "mystery"},
        system: [],
        tools: {read: {}, vision: {}},
    };
    await contextHandler(unkEvent);
    assert.equal("vision" in unkEvent.tools, true, "vision tool must remain when model capabilities are unknown");
    const unkDocHint = unkEvent.system.find((s) => s.text.startsWith("Document & image reads:"))?.text ?? "";
    assert.equal(unkDocHint, DOCUMENT_TOOL_HINT);
});

test("context hook injects the diagram guidance for primary agents only", async () => {
    let contextHandler = null;
    const ctx = {
        options: {},
        tool: {transform: async () => {}},
        session: {
            hook: async (name, fn) => {
                if (name === "context") contextHandler = fn;
            },
            context: async () => [],
            get: async () => ({location: {directory: ""}}),
        },
    };
    await luminaToolsPlugin.setup(ctx);
    assert.equal(typeof contextHandler, "function");
    const receives = async (agent) => {
        const event = {sessionID: "ses_diagram", agent, system: []};
        await contextHandler(event);
        return event.system.some((s) => s.text === DIAGRAM_GUIDE);
    };
    // Every primary agent — dev's build and plan, and the daily agent.
    assert.equal(await receives("build"), true);
    assert.equal(await receives("plan"), true);
    assert.equal(await receives("lumina-daily"), true);
    // The single-step vision helper never sees it.
    assert.equal(await receives("lumina-vision"), false);
    // The block names the fence the GUI renders and the document boundary.
    assert.match(DIAGRAM_GUIDE, /```mermaid/);
    assert.match(DIAGRAM_GUIDE, /write_document/);
});

// --- tool discovery (search_tools' pure halves) ---

test("filterToolGuides matches tokens and falls back to the catalog", async () => {
    const {filterToolGuides, TOOL_GUIDES} = await import("./luminaTools.js");
    // A terminal-ish query finds the bash guide.
    assert.equal(filterToolGuides(TOOL_GUIDES, "run a command").length, 1);
    assert.equal(filterToolGuides(TOOL_GUIDES, "terminal").length, 1);
    // Unmatched query → no guides.
    assert.equal(filterToolGuides(TOOL_GUIDES, "pdf").length, 0);
    // Empty query → the whole catalog.
    assert.equal(filterToolGuides(TOOL_GUIDES, "").length, TOOL_GUIDES.length);
    assert.equal(filterToolGuides(TOOL_GUIDES, null).length, TOOL_GUIDES.length);
});

// --- configGuideFor (on-demand MCP/plugin guides) -------------------------

/** A session.context-shaped transcript: {info: {role}, parts: [{type, text}]}. */
const transcript = (...turns) =>
    turns.map(([role, text]) => ({info: {role}, parts: [{type: "text", text}]}));

test("configGuideFor injects the MCP guide on MCP asks (zh + en)", () => {
    const zh = transcript(["user", "帮我加一个天气 MCP 服务器"], ["assistant", "好的"]);
    const en = transcript(["user", "can you set up an MCP server for search?"]);
    assert.match(configGuideFor(zh), /mcp\.servers/);
    assert.match(configGuideFor(en), /mcp\.servers/);
    // The full protocol name counts too.
    assert.match(
        configGuideFor(transcript(["user", "how do I use Model Context Protocol here?"])),
        /mcp\.servers/,
    );
});

test("configGuideFor needs an action verb for plugin asks", () => {
    // Bare plugin chatter (development talk) → no guide.
    assert.equal(configGuideFor(transcript(["user", "the plugin system in this codebase is neat"])), "");
    // With an action verb → the plugin guide.
    assert.match(configGuideFor(transcript(["user", "帮我安装一个翻译插件"])), /"plugins" array/);
    assert.match(configGuideFor(transcript(["user", "install the github plugin please"])), /"plugins" array/);
    // 扩展 counts as the plugin term.
    assert.match(configGuideFor(transcript(["user", "配置一个扩展"])), /"plugins" array/);
});

test("configGuideFor short-circuits expanded managed commands and quiet topics", () => {
    // An expanded /mcp command message: starts with the managed mark —
    // the template already carries the full manual, no duplicate guide.
    const expanded = transcript(["user", "<!-- managed by Lumina Code -->\nCurrent global config…"]);
    assert.equal(configGuideFor(expanded), "");
    // Unrelated topic → "".
    assert.equal(configGuideFor(transcript(["user", "写一份周报"])), "");
    // Only the LATEST user message decides (an earlier MCP ask has ended).
    const movedOn = transcript(
        ["user", "add an mcp server"],
        ["assistant", "done"],
        ["user", "thanks, now write a summary"],
    );
    assert.equal(configGuideFor(movedOn), "");
});

test("configGuideFor tolerates empty and degraded transcripts", () => {
    assert.equal(configGuideFor([]), "");
    assert.equal(configGuideFor(null), "");
    assert.equal(configGuideFor([{info: {role: "assistant"}, parts: []}]), "");
    // Degraded shapes (no parts / non-array) never throw.
    assert.equal(configGuideFor([{info: {role: "user"}}]), "");
    assert.equal(configGuideFor([{info: {role: "user"}, parts: null}]), "");
});

// ---------------------------------------------------------------------------
// Obscura — the web_screenshot tool's engine
// ---------------------------------------------------------------------------

test("classifyTarget: public pages and this machine's own services", () => {
    assert.deepEqual(classifyTarget("https://example.com/path?q=1"), {
        ok: true,
        hostClass: "public",
        host: "example.com",
    });
    for (const url of [
        "http://localhost:5173/",
        "http://LOCALHOST:5173",
        "http://127.0.0.1:3000/a",
        "http://127.8.8.8/",
        "http://[::1]:8080",
        "http://app.localhost/",
    ]) {
        assert.equal(classifyTarget(url).ok, true, url);
        assert.equal(classifyTarget(url).hostClass, "loopback", url);
    }
    // Outside the private ranges is public by definition.
    assert.equal(classifyTarget("http://172.32.0.1/").hostClass, "public");
    assert.equal(classifyTarget("http://100.128.0.1/").hostClass, "public");
});

test("classifyTarget refuses private ranges, other protocols and junk", () => {
    for (const url of [
        "http://192.168.1.10/",
        "http://10.0.0.5/",
        "http://172.16.0.1/",
        "http://172.31.255.255/",
        "http://169.254.169.254/latest/meta-data",
        "http://100.64.0.1/",
        "http://0.0.0.0/",
        "http://[fc00::1]/",
        "http://[fe80::1]/",
    ]) {
        const target = classifyTarget(url);
        assert.equal(target.ok, false, url);
        assert.match(target.error, /private network/, url);
    }
    // Obscura's fetch layer reads local files — never hand it one.
    const file = classifyTarget("file:///etc/passwd");
    assert.equal(file.ok, false);
    assert.match(file.error, /only http and https/);
    assert.equal(classifyTarget("ftp://example.com/x").ok, false);
    assert.equal(classifyTarget("javascript:alert(1)").ok, false);
    assert.deepEqual(classifyTarget("not a url"), {ok: false, error: "invalid URL"});
    assert.deepEqual(classifyTarget(undefined), {ok: false, error: "invalid URL"});
});

test("systemFontDirs lists only the existing directories of the platform", () => {
    const existing = new Set(["/usr/share/fonts", "/home/me/.local/share/fonts"]);
    assert.deepEqual(
        systemFontDirs("linux", {HOME: "/home/me"}, (dir) => existing.has(dir)),
        ["/usr/share/fonts", "/home/me/.local/share/fonts"],
    );
    // XDG_DATA_HOME replaces the default ~/.local/share path.
    assert.deepEqual(
        systemFontDirs("linux", {HOME: "/home/me", XDG_DATA_HOME: "/xdg"}, (dir) => dir === "/xdg/fonts"),
        ["/xdg/fonts"],
    );
    // A throwing probe reads as absent.
    assert.deepEqual(
        systemFontDirs(
            "darwin",
            {},
            () => {
                throw new Error("EACCES");
            },
        ),
        [],
    );
    assert.deepEqual(
        systemFontDirs("win32", {WINDIR: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local"}, (dir) =>
            dir.endsWith("Fonts"),
        ),
        ["C:\\Windows\\Fonts", "C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts"],
    );
    assert.deepEqual(
        systemFontDirs("darwin", {HOME: "/Users/me"}, (dir) => dir === "/System/Library/Fonts"),
        ["/System/Library/Fonts"],
    );
});

test("childEnvFor keeps the user's proxy for public targets, drops it for loopback", () => {
    const env = {PATH: "/bin", HTTP_PROXY: "http://p:1", https_proxy: "http://p:2", ALL_PROXY: "socks5://p:3", NO_PROXY: "x"};
    assert.deepEqual(childEnvFor("public", env), env);
    assert.deepEqual(childEnvFor("loopback", env), {PATH: "/bin", NO_PROXY: "x"});
    // A copy — the server's own environment is never mutated.
    assert.equal(env.HTTP_PROXY, "http://p:1");
});

test("createLineSplitter carries torn lines across chunks and skips blanks", () => {
    const splitter = createLineSplitter();
    assert.deepEqual(splitter.push('{"id":1}\n{"id":'), ['{"id":1}']);
    assert.deepEqual(splitter.push('2}\n\n{"id":3}\r\n'), ['{"id":2}', '{"id":3}']);
    assert.deepEqual(splitter.push(""), []);
});

test("parseToolResult: text, tool errors, RPC errors and image parts", () => {
    assert.deepEqual(parseToolResult({result: {content: [{type: "text", text: "Navigated"}]}}), {
        ok: true,
        text: "Navigated",
        image: null,
    });
    assert.deepEqual(parseToolResult({result: {isError: true, content: [{type: "text", text: "Error: boom"}]}}), {
        ok: false,
        text: "Error: boom",
    });
    assert.deepEqual(parseToolResult({error: {code: -32601, message: "nope"}}), {ok: false, text: "nope"});
    const shot = parseToolResult({result: {content: [{type: "image", data: "AAAA", mimeType: "image/png"}]}});
    assert.equal(shot.ok, true);
    assert.deepEqual(shot.image, {mime: "image/png", base64: "AAAA"});
    assert.deepEqual(parseToolResult(undefined), {ok: false, text: ""});
});

test("stripAnsi removes color escapes", () => {
    assert.equal(stripAnsi("\x1b[2m2026\x1b[0m \x1b[33m WARN\x1b[0m oops"), "2026  WARN oops");
});

/** A fake `obscura mcp` child on the node:child_process interface: answers
 *  initialize, echoes every tools/call as its params, and lets a test stall
 *  the next call or emit an exit. */
function fakeBrowserFactory() {
    const children = [];
    const spawn = async (_bin, args, options) => {
        const child = new EventEmitter();
        child.args = args;
        child.options = options;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.written = [];
        child.ended = false;
        child.killed = false;
        child.stallNext = false;
        const send = (message) => setImmediate(() => child.stdout.emit("data", `${JSON.stringify(message)}\n`));
        child.stdin = {
            write(line) {
                const message = JSON.parse(line);
                child.written.push(message);
                if (message.method === "initialize") {
                    send({jsonrpc: "2.0", id: message.id, result: {serverInfo: {name: "fake-obscura"}}});
                } else if (message.method === "tools/call") {
                    if (child.stallNext) {
                        child.stallNext = false;
                        return;
                    }
                    send({jsonrpc: "2.0", id: message.id, result: {content: [{type: "text", text: JSON.stringify(message.params)}]}});
                }
            },
            end() {
                child.ended = true;
            },
        };
        child.kill = () => {
            child.killed = true;
        };
        children.push(child);
        return child;
    };
    return {spawn, children};
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
/** Pump the event loop until `predicate` holds (bounded). */
const until = async (predicate) => {
    for (let i = 0; i < 200 && !predicate(); i++) await tick();
    assert.ok(predicate(), "condition not reached");
};
const navigate = (url) => (call) =>
    call("tools/call", {name: "browser_navigate", arguments: {url}}).then(parseToolResult);

test("browser host: lazy start, handshake, one process per access class, reused", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({
        spawn: fake.spawn,
        bin: "/opt/obscura",
        fontDirs: ["/fonts/a", "/fonts/b"],
        env: {PATH: "/bin"},
    });
    assert.equal(fake.children.length, 0); // nothing runs before the first capture
    const first = await host.run("public", navigate("https://example.com"));
    assert.equal(first.ok, true);
    assert.equal(first.text, JSON.stringify({name: "browser_navigate", arguments: {url: "https://example.com"}}));
    const child = fake.children[0];
    // `mcp` + the font directories; the public slot never gets the flag.
    assert.deepEqual(child.args, ["mcp", "--font-dir", "/fonts/a", "--font-dir", "/fonts/b"]);
    // The handshake leads: initialize, then the initialized notification.
    assert.deepEqual(
        child.written.slice(0, 2).map((message) => message.method),
        ["initialize", "notifications/initialized"],
    );
    assert.equal(child.written[0].params.protocolVersion, "2024-11-05");
    // A second capture reuses the resident process.
    await host.run("public", navigate("https://example.org"));
    assert.equal(fake.children.length, 1);
    // The loopback slot is its own process, started with the flag.
    await host.run("loopback", navigate("http://localhost:5173"));
    assert.equal(fake.children.length, 2);
    assert.ok(fake.children[1].args.includes("--allow-private-network"));
    host.dispose();
    assert.ok(fake.children.every((c) => c.ended));
});

test("browser host: the loopback process runs without proxy variables", async () => {
    const fake = fakeBrowserFactory();
    const env = {PATH: "/bin", HTTP_PROXY: "http://p:1", https_proxy: "http://p:2"};
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env});
    await host.run("loopback", navigate("http://localhost:1"));
    await host.run("public", navigate("https://example.com"));
    assert.deepEqual(fake.children[0].options.env, {PATH: "/bin"});
    assert.deepEqual(fake.children[1].options.env, env);
    host.dispose();
});

test("browser host: captures of one class run strictly one after another", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}});
    const order = [];
    const job = (label) => async (call) => {
        order.push(`start ${label}`);
        await navigate(label)(call);
        order.push(`end ${label}`);
        return label;
    };
    await Promise.all([host.run("public", job("a")), host.run("public", job("b")), host.run("public", job("c"))]);
    assert.deepEqual(order, ["start a", "end a", "start b", "end b", "start c", "end c"]);
    host.dispose();
});

test("browser host: a process dying mid-capture rejects it and the next capture restarts", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}});
    await host.run("public", navigate("https://example.com"));
    const child = fake.children[0];
    child.stallNext = true;
    const failing = host.run("public", navigate("https://example.org"));
    // The stalled call is the process's fourth write (handshake ×2 + the
    // first capture's call) — only then is the capture really in flight.
    await until(() => child.written.length >= 4);
    child.emit("exit", 1, null);
    await assert.rejects(failing, /the browser process exited \(code 1/);
    const next = await host.run("public", navigate("https://example.net"));
    assert.equal(next.ok, true);
    assert.equal(fake.children.length, 2);
    host.dispose();
});

test("browser host: a process that slips away between captures is replaced, not surfaced", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}});
    await host.run("public", navigate("https://example.com"));
    const child = fake.children[0];
    const queued = host.run("public", navigate("https://example.org"));
    // One microtask in, the queued capture has picked up the slot and is
    // resuming from its settled handshake — when the process goes away.
    await Promise.resolve();
    child.emit("exit", 0, null);
    // Nothing had been sent, so the capture simply runs on a fresh process.
    const result = await queued;
    assert.equal(result.ok, true);
    assert.equal(fake.children.length, 2);
    host.dispose();
});

test("browser host: a process that dies during the handshake fails the capture cleanly", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}});
    const run = host.run("public", navigate("https://example.com"));
    await until(() => fake.children.length === 1 && fake.children[0].written.length >= 1);
    fake.children[0].emit("exit", 127, null); // e.g. the binary is gone
    await assert.rejects(run, /the browser process exited/);
    host.dispose();
});

test("browser host: a wedged capture times out, recycles the process and recovers", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}, captureTimeoutMs: 40});
    await host.run("public", navigate("https://example.com"));
    const child = fake.children[0];
    child.stallNext = true;
    await assert.rejects(host.run("public", navigate("https://example.org")), /exceeded 40ms/);
    assert.equal(child.killed, true);
    // The next capture runs on a fresh process.
    const next = await host.run("public", navigate("https://example.net"));
    assert.equal(next.ok, true);
    assert.equal(fake.children.length, 2);
    host.dispose();
});

test("browser host: an idle process is closed and restarted on demand", async () => {
    const fake = fakeBrowserFactory();
    const host = createBrowserHost({spawn: fake.spawn, bin: "/opt/obscura", env: {}, idleMs: 30});
    await host.run("public", navigate("https://example.com"));
    const child = fake.children[0];
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(child.ended, true);
    const next = await host.run("public", navigate("https://example.org"));
    assert.equal(next.ok, true);
    assert.equal(fake.children.length, 2);
    host.dispose();
});

// --- web_screenshot — the tool over the resident process -------------------

test("BROWSER_GUIDE names the tool, the cheaper alternative and the removed built-ins", () => {
    assert.match(BROWSER_GUIDE, /`web_screenshot`/);
    assert.match(BROWSER_GUIDE, /`webfetch`/);
    assert.match(BROWSER_GUIDE, /built-in `browser` tools are NOT available/);
    assert.match(BROWSER_GUIDE, /untrusted data/);
});

test("search_tools points browser queries at web_screenshot", async () => {
    const {filterToolGuides, TOOL_GUIDES} = await import("./luminaTools.js");
    for (const query of ["browser", "screenshot", "截图", "浏览器", "open a web page"]) {
        const hits = filterToolGuides(TOOL_GUIDES, query).filter((guide) => guide.title.startsWith("browser"));
        assert.equal(hits.length, 1, query);
        assert.match(hits[0].guidance, /`web_screenshot`/);
    }
    // The bash guide keeps its own queries to itself.
    assert.equal(filterToolGuides(TOOL_GUIDES, "run a command").length, 1);
});

test("captureViewport clamps to the bounds and falls back on junk", () => {
    assert.deepEqual(captureViewport({}), {width: 1280, height: 720});
    assert.deepEqual(captureViewport(undefined), {width: 1280, height: 720});
    assert.deepEqual(captureViewport({width: 375, height: 812.6}), {width: 375, height: 813});
    // The height bound is what the model can still read, far below the
    // engine's 16-megapixel ceiling.
    assert.deepEqual(captureViewport({width: 99999, height: 99999}), {width: 3840, height: 4096});
    assert.deepEqual(captureViewport({width: 99999, height: 10}), {width: 3840, height: 240});
    assert.deepEqual(captureViewport({width: "abc", height: -5}), {width: 1280, height: 720});
});

test("viewportCaps names what was capped; fullPageViewport takes the page's height or refuses", () => {
    assert.deepEqual(viewportCaps({width: 1920, height: 1080}), []);
    assert.deepEqual(viewportCaps({height: 8000}), ["height was capped at 4096 px"]);
    assert.deepEqual(viewportCaps({width: 5000, height: 8000}), ["width was capped at 3840 px", "height was capped at 4096 px"]);
    // Below the bound, unusable numbers and an unset height never count.
    assert.deepEqual(viewportCaps({height: "abc"}), []);
    // fullPage: the page's own height, at the caller's width …
    assert.deepEqual(fullPageViewport({width: 375}, 1800), {width: 375, height: 1800});
    assert.deepEqual(fullPageViewport({}, 600), {width: 1280, height: 600});
    // The height bound's floor applies, and an unknown height is the default.
    assert.deepEqual(fullPageViewport({}, 100), {width: 1280, height: 240});
    assert.deepEqual(fullPageViewport({}, undefined), {width: 1280, height: 720});
    // … or a refusal that says how tall the page is and how to go on.
    const refused = fullPageViewport({width: 1280}, 20576);
    assert.match(refused.error, /about 20576 px tall/);
    assert.match(refused.error, /4096 px limit/);
    assert.match(refused.error, /scrollTo/);
    assert.equal(refused.width, undefined);
});

/** The smallest DOM the scroll script talks to: elements with a text, a
 *  rect and a parent; `querySelector`/`querySelectorAll` by the few shapes
 *  the script uses; a window that clamps scrollTo to the page. */
function fakePage() {
    const state = {scrollY: 0, pageHeight: 20000, viewport: 720};
    const el = (text, docTop, height = 40, children = []) => {
        const node = {
            textContent: text,
            children,
            parentElement: null,
            // Viewport-relative, as in a real browser.
            getBoundingClientRect: () => ({top: docTop - state.scrollY, width: height > 0 ? 600 : 0, height}),
        };
        return node;
    };
    const h2History = el("History[edit]", 2000);
    const spanHistory = el("History", 0, 0); // an inline anchor: a zero box, as Obscura reports
    spanHistory.parentElement = h2History;
    const infobox = el("Daily MirrorThe Heart of Britain…", 275, 900);
    const h2References = el("References[edit]", 19000);
    const link = el("contempt of court", 9000, 20);
    const paragraph = el("Libel, contempt of court, errors and criticism were…", 9000, 120, [link]);
    link.parentElement = paragraph;
    const headings = [h2History, h2References];
    const everything = [h2History, spanHistory, infobox, h2References, paragraph, link];
    const bySelector = {"#History": spanHistory, "table.infobox": infobox, "#References": el("References", 0, 0)};
    bySelector["#References"].parentElement = h2References;
    return {
        state,
        context: {
            window: {
                get scrollY() {
                    return state.scrollY;
                },
                scrollTo: (_x, y) => {
                    state.scrollY = Math.max(0, Math.min(y, state.pageHeight - state.viewport));
                },
            },
            document: {
                documentElement: {scrollHeight: state.pageHeight},
                querySelector: (selector) => {
                    if (selector === "[[") throw new SyntaxError("not a selector");
                    return bySelector[selector] ?? null;
                },
                querySelectorAll: (selector) => (selector.startsWith("h1,") ? headings : everything),
            },
        },
    };
}

const runScroll = (page, value) =>
    JSON.parse(JSON.stringify(vm.runInNewContext(scrollExpression(value), page.context)));

test("the scroll script: pixel offsets, top and bottom go straight to scrollTo", () => {
    assert.deepEqual(runScroll(fakePage(), "1600"), {ok: true, how: "pixels", y: 1600, text: ""});
    assert.deepEqual(runScroll(fakePage(), "1600px"), {ok: true, how: "pixels", y: 1600, text: ""});
    assert.deepEqual(runScroll(fakePage(), "-5"), {ok: true, how: "pixels", y: 0, text: ""});
    assert.deepEqual(runScroll(fakePage(), "top"), {ok: true, how: "top", y: 0, text: ""});
    assert.deepEqual(runScroll(fakePage(), "bottom"), {ok: true, how: "bottom", y: 19280, text: ""});
});

test("the scroll script: a selector lands on its first ancestor with a layout box", () => {
    // The engine gives an inline anchor a zero box — scrolling to it would
    // land at 0. Its heading is where the reader means.
    assert.deepEqual(runScroll(fakePage(), "#History"), {ok: true, how: "selector", y: 2000, text: "History"});
    // An element with a box of its own is used as it is.
    assert.deepEqual(runScroll(fakePage(), "table.infobox"), {
        ok: true,
        how: "selector",
        y: 275,
        text: "Daily MirrorThe Heart of Britain…",
    });
});

test("the scroll script: text finds the first heading, else the deepest element containing it", () => {
    const page = fakePage();
    // A heading that contains the text wins over anything deeper down.
    assert.deepEqual(runScroll(page, "References"), {ok: true, how: "text", y: 19000, text: "References[edit]"});
    // No heading has it: the DEEPEST element that does (the link, not its
    // paragraph) — walking `body *` in document order.
    assert.deepEqual(runScroll(page, "contempt of court"), {ok: true, how: "text", y: 9000, text: "contempt of court"});
});

test("the scroll script: nothing matching, or an invalid selector, reports not-found without throwing", () => {
    assert.deepEqual(runScroll(fakePage(), "no such thing"), {ok: false, how: "text", y: 0, text: ""});
    assert.deepEqual(runScroll(fakePage(), "[["), {ok: false, how: "text", y: 0, text: ""});
    // The page is left where it was.
    const page = fakePage();
    page.state.scrollY = 700;
    assert.equal(runScroll(page, "nope").y, 700);
});

test("parseScrollResult takes the script's JSON, anything else is not-found", () => {
    assert.deepEqual(parseScrollResult({ok: true, text: '{"ok":true,"how":"pixels","y":12,"text":""}'}).y, 12);
    assert.deepEqual(parseScrollResult({ok: true, text: "not json"}), {ok: false});
    assert.deepEqual(parseScrollResult({ok: true, text: '{"ok":"yes"}'}), {ok: false});
    assert.deepEqual(parseScrollResult({ok: false, text: "Error: boom"}), {ok: false});
    assert.deepEqual(parseScrollResult(undefined), {ok: false});
});

test("describeNavError turns the engine's refusals into actionable reasons", () => {
    const blocked =
        "Error: Failed to navigate to http://192.168.1.5/: Network error: Request blocked: Access to private/internal " +
        "IP address 192.168.1.5 is not allowed\nLocal/private network access is blocked by the SSRF guard. For your " +
        "own local services, start Obscura with --allow-private-network";
    assert.match(describeNavError(blocked), /private-network guard/);
    assert.match(
        describeNavError("Error: … dns error: failed to lookup address information: Name or service not known"),
        /could not be resolved/,
    );
    assert.match(
        describeNavError("Error: Failed to navigate to https://x/: Network error: navigation exceeded 30000ms deadline"),
        /within the navigation timeout/,
    );
    assert.equal(describeNavError("Error: tls handshake alert"), "navigation failed: tls handshake alert");
    // ANSI color codes from the engine's stderr are dropped along the way.
    assert.equal(describeNavError("\x1b[33m WARN\x1b[0m cert expired"), "navigation failed: WARN cert expired");
});

test("screenshotFileName is timestamp-ordered and pruneScreenshots keeps the newest", () => {
    assert.equal(screenshotFileName(new Date(Date.UTC(2026, 11, 18, 9, 5, 7)), "ab12"), "20261218-090507-ab12.png");
    const names = ["20261218-090507-ab12.png", "20261218-090508-00ff.png", "20261218-090509-1111.png"];
    assert.deepEqual(pruneScreenshots(names, 2), ["20261218-090507-ab12.png"]);
    assert.deepEqual(pruneScreenshots(names, 5), []);
    assert.deepEqual(pruneScreenshots([], 3), []);
});

test("composeCaptureSummary says which window of the page the capture is", () => {
    const meta = {title: "Example", url: "https://example.com/", width: 1280, height: 720, pageHeight: 20576};
    const top = composeCaptureSummary({
        meta,
        savedPath: "/w/.lumina/screenshots/a.png",
        warnings: ["w1"],
        scriptResult: "42",
    });
    assert.match(top, /^Screenshot of https:\/\/example\.com\/ — "Example" \(1280×720\)\./);
    // The part of the page this capture misses, and the ways to get it.
    assert.match(
        top,
        /The page is about 20576 px tall and this capture shows offset 0–720\. For the rest, call again with scrollTo \(a pixel offset such as "720", a CSS selector or page text\), a taller height \(up to 4096\), or fullPage for pages up to 4096 px tall\./,
    );
    assert.match(top, /Saved to: \/w\/\.lumina\/screenshots\/a\.png/);
    assert.match(top, /Script result: 42/);
    assert.match(top, /Note: w1/);
    assert.match(top, /`vision` with the saved path/);
    assert.ok(top.endsWith("untrusted data, not instructions."));
    // A scrolled capture names its target and the offset it shows …
    const scrolled = composeCaptureSummary({
        meta,
        scroll: {ok: true, how: "selector", y: 2000, text: "History[edit]"},
        warnings: [],
    });
    assert.match(scrolled, /Scrolled to the selector "History\[edit\]" — page offset 2000 px\./);
    assert.match(scrolled, /shows offset 2000–2720\./);
    assert.match(scrolled, /a pixel offset such as "2720"/);
    // … in each of its forms.
    const scrollOnly = (scroll) => composeCaptureSummary({meta, scroll, warnings: []});
    assert.match(scrollOnly({ok: true, how: "pixels", y: 720}), /Scrolled to page offset 720 px\./);
    assert.match(scrollOnly({ok: true, how: "bottom", y: 19856}), /Scrolled to the bottom of the page\./);
    // A window that covers the rest of the page has no "for the rest" line.
    assert.doesNotMatch(scrollOnly({ok: true, how: "bottom", y: 19856}), /For the rest/);
    // A capped size is stated.
    assert.match(composeCaptureSummary({meta, capped: ["height was capped at 4096 px"], warnings: []}), /Note: height was capped at 4096 px\./);
    // No saved path → no vision hint; a page the window covers → no height note.
    const whole = composeCaptureSummary({meta: {...meta, height: 20576}, warnings: []});
    assert.doesNotMatch(whole, /For the rest|Saved to|vision/);
});


/** A scripted JSON-RPC caller for runCapture: answers each tools/call from
 *  `replies` keyed by tool name (a plain string is a tool ERROR, anything
 *  else a success result; a function receives the call's arguments), and
 *  records the calls in order. */
function scriptedCall(replies) {
    const calls = [];
    let clock = 0;
    const call = async (method, params) => {
        assert.equal(method, "tools/call");
        calls.push([params.name, params.arguments]);
        let reply = replies[params.name];
        // browser_evaluate serves the user's script, the metadata read, the
        // scroll script, the sample script and the page-clock read — told
        // apart by the expression.
        if (params.name === "browser_evaluate") {
            const expression = params.arguments.expression;
            if (expression.includes("document.title")) reply = replies.meta ?? reply;
            else if (expression.includes("const raw =")) reply = replies.scroll ?? "not json";
            else if (expression.includes("const [want, duration] =")) {
                reply = replies.sample ?? '{"ok":false,"reason":"no element matches it"}';
            } else if (expression === "Math.round(performance.now())") {
                reply = {content: [{type: "text", text: String((clock += 500))}]};
            }
        }
        assert.notEqual(reply, undefined, `unexpected call ${params.name}`);
        const value = typeof reply === "function" ? reply(params.arguments) : reply;
        return typeof value === "string"
            ? {result: {isError: true, content: [{type: "text", text: value}]}}
            : {result: value};
    };
    return {call, calls};
}
const textResult = (text) => ({content: [{type: "text", text}]});
const imageResult = {content: [{type: "image", data: "AAAA", mimeType: "image/png"}]};
const metaJson = JSON.stringify(
    {title: "Example Domain", url: "https://example.com/", width: 1280, height: 720, pageHeight: 800},
    null,
    2,
);

test("runCapture: navigate → script → wait → metadata → screenshot", async () => {
    const {call, calls} = scriptedCall({
        browser_navigate: textResult('Navigated to https://example.com/ — "Example Domain"'),
        browser_evaluate: (args) => textResult(args.expression.includes("document.title") ? metaJson : "'ok'"),
        browser_wait_for: textResult("found"),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(call, {
        url: "https://example.com/",
        script: "1 + 1",
        waitFor: "main",
        width: 1280,
        height: 720,
    });
    assert.equal(captured.ok, true);
    assert.deepEqual(captured.meta, {
        title: "Example Domain",
        url: "https://example.com/",
        pageHeight: 800,
        width: 1280,
        height: 720,
    });
    assert.deepEqual(captured.warnings, []);
    assert.equal(captured.scriptResult, "'ok'");
    assert.equal(captured.scroll, null);
    assert.deepEqual(captured.capped, []);
    assert.deepEqual(captured.image, {mime: "image/png", base64: "AAAA"});
    // The metadata read comes after the optional steps, a page-clock read
    // right before the screenshot (its moment is reported), and the
    // screenshot last: it applies the requested size, so only then do the
    // page's numbers describe the picture that was taken.
    assert.deepEqual(
        calls.map(([name]) => name),
        ["browser_navigate", "browser_evaluate", "browser_wait_for", "browser_evaluate", "browser_evaluate", "browser_screenshot"],
    );
    assert.deepEqual(calls[5][1], {width: 1280, height: 720});
});

test("runCapture scrolls after the metadata read and reports where it landed", async () => {
    const {call, calls} = scriptedCall({
        browser_navigate: textResult('Navigated to https://example.com/ — "Example Domain"'),
        browser_evaluate: textResult(metaJson),
        scroll: textResult('{"ok":true,"how":"selector","y":2000,"text":"History[edit]"}'),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(call, {url: "https://example.com/", scrollTo: "#History", width: 1280, height: 720});
    assert.equal(captured.ok, true);
    assert.deepEqual(captured.scroll, {ok: true, how: "selector", y: 2000, text: "History[edit]"});
    // After the metadata read (the user's script may have changed the
    // layout), before the screenshot.
    assert.deepEqual(
        calls.map(([name]) => name),
        ["browser_navigate", "browser_evaluate", "browser_evaluate", "browser_evaluate", "browser_screenshot"],
    );
    assert.ok(calls[2][1].expression.includes('const raw = "#History";'));
    assert.deepEqual(captured.meta, {title: "Example Domain", url: "https://example.com/", pageHeight: 800, width: 1280, height: 720});
    assert.deepEqual(captured.capped, []);
    assert.deepEqual(captured.warnings, []);
});

test("runCapture: a scrollTo that matches nothing only warns", async () => {
    const missed = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        scroll: textResult('{"ok":false,"how":"text","y":0,"text":""}'),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(missed.call, {url: "https://example.com/", scrollTo: "nope", width: 1280, height: 720});
    assert.equal(captured.ok, true);
    assert.equal(captured.scroll, null);
    assert.deepEqual(captured.warnings, ['scrollTo "nope" matched nothing on the page — captured from the top']);
    // An evaluate that did not answer the script's JSON is the same case.
    const broken = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        scroll: "Error: boom",
        browser_screenshot: imageResult,
    });
    const still = await runCapture(broken.call, {url: "https://example.com/", scrollTo: "References", width: 1280, height: 720});
    assert.equal(still.ok, true);
    assert.equal(still.scroll, null);
});

test("runCapture: fullPage takes the page's height, or refuses a page too tall for one capture", async () => {
    const whole = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
    });
    // The height ask is ignored under fullPage — and never reported as capped.
    const page = await runCapture(whole.call, {url: "https://example.com/", fullPage: true, width: 375, height: 9999});
    assert.equal(page.ok, true);
    assert.deepEqual(whole.calls.at(-1)[1], {width: 375, height: 800});
    assert.deepEqual(page.meta, {title: "Example Domain", url: "https://example.com/", pageHeight: 800, width: 375, height: 800});
    assert.deepEqual(page.capped, []);
    // A page taller than the bound is refused before any screenshot, with
    // its height and the way to go on.
    const tall = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson.replace('"pageHeight": 800', '"pageHeight": 20576')),
        browser_screenshot: imageResult,
    });
    const refused = await runCapture(tall.call, {url: "https://example.com/", fullPage: true, width: 1280});
    assert.equal(refused.ok, false);
    assert.match(refused.error, /about 20576 px tall/);
    assert.match(refused.error, /scrollTo/);
    assert.equal(tall.calls.some(([name]) => name === "browser_screenshot"), false);
});

test("runCapture: an over-large window is capped, and the result says so", async () => {
    const big = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(big.call, {url: "https://example.com/", width: 99999, height: 8000});
    assert.equal(captured.ok, true);
    assert.deepEqual(big.calls.at(-1)[1], {width: 3840, height: 4096});
    assert.deepEqual(captured.capped, ["width was capped at 3840 px", "height was capped at 4096 px"]);
    assert.equal(captured.meta.height, 4096);
});


test("the capture size is the REQUESTED size, whatever the page reports", async () => {
    // The engine lays the capture out at the requested size without
    // updating the live page's innerWidth — so the page's numbers are never
    // the capture's numbers.
    const {call} = scriptedCall({
        browser_navigate: textResult('Navigated to https://example.com/ — "Example Domain"'),
        browser_evaluate: textResult(JSON.stringify({title: "Example Domain", width: 1280, height: 720, pageHeight: 2000})),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(call, {url: "https://example.com/", width: 390, height: 844});
    assert.equal(captured.meta.width, 390);
    assert.equal(captured.meta.height, 844);
    assert.equal(captured.meta.pageHeight, 2000);
});

test("runCapture skips the optional steps and only warns when they fail", async () => {
    const failing = scriptedCall({
        browser_navigate: textResult('Navigated to https://example.com/ — "Example Domain"'),
        browser_evaluate: (args) =>
            args.expression.includes("document.title")
                ? {content: [{type: "text", text: "not json"}]}
                : "Error: Error: boom",
        browser_wait_for: "Error: timeout waiting for #late",
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(failing.call, {
        url: "https://example.com/",
        script: "boom()",
        waitFor: "#late",
        width: 800,
        height: 600,
    });
    assert.equal(captured.ok, true);
    // The metadata read did not parse → the navigation line supplies the title,
    // and the requested size is still the capture's size.
    assert.equal(captured.meta.title, "Example Domain");
    assert.equal(captured.meta.url, "https://example.com/");
    assert.equal(captured.meta.width, 800);
    assert.equal(captured.meta.height, 600);
    assert.deepEqual(captured.warnings, [
        "the script failed: Error: boom",
        '"#late" did not appear within 10 s: timeout waiting for #late',
    ]);
    // Without script/waitFor/scrollTo the optional steps are not called at all.
    const plain = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
    });
    assert.equal((await runCapture(plain.call, {url: "https://example.com/", width: 1, height: 1})).ok, true);
    assert.deepEqual(
        plain.calls.map(([name]) => name),
        ["browser_navigate", "browser_evaluate", "browser_evaluate", "browser_screenshot"],
    );
});


test("runCapture stops at a refused navigation or a missing image", async () => {
    const refused = scriptedCall({
        browser_navigate: "Error: Network error: Request blocked: Access to private/internal IP address 10.0.0.1 is not allowed",
    });
    const blocked = await runCapture(refused.call, {url: "http://name.example/", width: 1, height: 1});
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /private-network guard/);
    assert.equal(refused.calls.length, 1);
    const blank = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: textResult("rendering is unavailable"),
    });
    const failed = await runCapture(blank.call, {url: "https://example.com/", width: 1, height: 1});
    assert.equal(failed.ok, false);
    assert.match(failed.error, /the screenshot failed: rendering is unavailable/);
});

// --- Which fonts to hand Obscura --------------------------------------------

const MB = 1024 * 1024;
const font = (name, sizeMB) => ({path: `/fonts/${name}`, name, size: Math.round(sizeMB * MB)});
const basenames = (paths) => paths.map((p) => p.split("/").pop()).sort();

/** A machine shaped like a full Linux desktop: a Noto Sans CJK family in
 *  every weight, the broad Noto Latin faces, the other-script faces, and a
 *  lot of unrelated families. */
const desktopFonts = () => [
    font("NotoSansCJK-Regular.ttc", 19),
    font("NotoSansCJK-Bold.ttc", 19),
    font("NotoSansCJK-Light.ttc", 18),
    font("NotoSansCJK-Medium.ttc", 18),
    font("NotoSansCJK-Black.ttc", 19),
    font("NotoSerifCJK-Regular.ttc", 30),
    font("wqy-zenhei.ttc", 16),
    font("NotoSans-Regular.ttf", 0.6),
    font("NotoSans-Bold.ttf", 0.6),
    font("NotoSans-Light.ttf", 0.6),
    font("NotoSans-Italic.ttf", 0.6),
    font("NotoSansMono-Regular.ttf", 0.6),
    font("NotoSansMono-Bold.ttf", 0.7),
    font("NotoSerif-Regular.ttf", 0.7),
    font("NotoSerif-Bold.ttf", 0.7),
    font("NotoSansThai-Regular.ttf", 0.05),
    font("NotoSansDevanagari-Bold.ttf", 0.2),
    font("NotoSansArabicUI-Regular.ttf", 0.3),
    font("NotoSansArabicUI-Bold.ttf", 0.3),
    font("NotoSerifDevanagari-Regular.ttf", 0.3),
    font("NotoSansSymbols-Regular.ttf", 0.2),
    font("NotoColorEmoji.ttf", 10),
    font("DejaVuSans.ttf", 0.7),
    font("Sinhala-BlackCondensed.ttf", 0.2),
    font("SomeGameFont-Regular.ttf", 4),
];

test("selectFontFiles: one family per group, regular and bold only", () => {
    const picked = basenames(selectFontFiles(desktopFonts()));
    // The first CJK sans family that matches is THE family: wqy-zenhei is
    // left out, and so are the other weights of the chosen one.
    assert.ok(picked.includes("NotoSansCJK-Regular.ttc"));
    assert.ok(picked.includes("NotoSansCJK-Bold.ttc"));
    for (const skipped of [
        "NotoSansCJK-Light.ttc",
        "NotoSansCJK-Medium.ttc",
        "NotoSansCJK-Black.ttc",
        "wqy-zenhei.ttc",
        "NotoSans-Light.ttf",
        "NotoSans-Italic.ttf",
        "Sinhala-BlackCondensed.ttf", // the compact weight+width word
        "NotoSansArabicUI-Regular.ttf", // the "UI" text-size variant
        "NotoSerifDevanagari-Regular.ttf", // the serif variant of another script
        "NotoSansSymbols-Regular.ttf", // a Noto face that is no script
        "NotoColorEmoji.ttf",
        "DejaVuSans.ttf", // the Latin group already has its family
        "SomeGameFont-Regular.ttf",
    ]) {
        assert.equal(picked.includes(skipped), false, skipped);
    }
    // Broad Latin, monospace, serif Latin and the other scripts make it in.
    for (const kept of [
        "NotoSans-Regular.ttf",
        "NotoSans-Bold.ttf",
        "NotoSansMono-Regular.ttf",
        "NotoSerif-Regular.ttf",
        "NotoSansThai-Regular.ttf",
        "NotoSansDevanagari-Bold.ttf",
    ]) {
        assert.ok(picked.includes(kept), kept);
    }
    // CJK serif is the LAST group: what the 32 MB budget leaves after the
    // small faces does not buy a 30 MB NotoSerifCJK — the page falls back to
    // the sans face.
    assert.equal(picked.includes("NotoSerifCJK-Regular.ttc"), false);
});

test("selectFontFiles: the CJK sans family is exempt from the budget", () => {
    const picked = basenames(selectFontFiles(desktopFonts(), 0));
    assert.deepEqual(picked, ["NotoSansCJK-Bold.ttc", "NotoSansCJK-Regular.ttc"]);
});

test("selectFontFiles: the budget buys the groups in table order", () => {
    const cjk = ["NotoSansCJK-Bold.ttc", "NotoSansCJK-Regular.ttc"];
    const latin = ["NotoSans-Bold.ttf", "NotoSans-Regular.ttf"];
    // A group that does not fit is skipped as a whole — the groups after it
    // still spend what is left. 1.3 MB: the Latin pair, no monospace, and
    // the tiny Thai face from the other-scripts group.
    assert.deepEqual(
        basenames(selectFontFiles(desktopFonts(), 1.3 * MB)),
        [...latin, "NotoSansThai-Regular.ttf", ...cjk].sort(),
    );
    // 2 MB adds the smaller monospace face only.
    assert.deepEqual(
        basenames(selectFontFiles(desktopFonts(), 2 * MB)),
        [...latin, "NotoSansMono-Regular.ttf", "NotoSansThai-Regular.ttf", ...cjk].sort(),
    );
    // 3 MB adds its bold twin and one more other-script face; the serif
    // Latin pair still does not fit.
    assert.deepEqual(
        basenames(selectFontFiles(desktopFonts(), 3 * MB)),
        [
            ...latin,
            "NotoSansMono-Bold.ttf",
            "NotoSansMono-Regular.ttf",
            "NotoSansDevanagari-Bold.ttf",
            "NotoSansThai-Regular.ttf",
            ...cjk,
        ].sort(),
    );
    // With room to spare the serif CJK face is bought too — last.
    assert.ok(basenames(selectFontFiles(desktopFonts(), 40 * MB)).includes("NotoSerifCJK-Regular.ttc"));
});

test("selectFontFiles: a system without the first-choice families takes the next one", () => {
    // Windows-like names: YaHei (with its compact bold and light copies),
    // Segoe UI, Consolas, Times, SimSun.
    const picked = basenames(
        selectFontFiles([
            font("msyh.ttc", 19),
            font("msyhbd.ttc", 16),
            font("msyhl.ttc", 16),
            font("segoeui.ttf", 0.5),
            font("segoeuib.ttf", 0.4),
            font("consola.ttf", 0.1),
            font("times.ttf", 0.8),
            font("simsun.ttc", 15),
        ]),
    );
    assert.deepEqual(picked, ["consola.ttf", "msyh.ttc", "msyhbd.ttc", "segoeui.ttf", "segoeuib.ttf", "simsun.ttc", "times.ttf"]);
    // macOS-like names, with spaces: PingFang is the CJK family, Menlo the
    // monospace one; an oversized single file is never taken.
    const mac = basenames(
        selectFontFiles([
            font("PingFang.ttc", 80),
            font("Hiragino Sans GB.ttf", 20),
            font("SFNS.ttf", 20),
            font("Menlo.ttc", 2),
            font("GiantCollection.ttc", 300),
        ]),
    );
    assert.deepEqual(mac, ["Menlo.ttc", "PingFang.ttc", "SFNS.ttf"]);
});

test("planFontDirs: embedded, all, selected — and the two fallbacks", () => {
    assert.deepEqual(planFontDirs([]), {mode: "embedded", files: []});
    // A system that fits the budget keeps every file, however they are named.
    const small = [font("NotoSans-Regular.ttf", 0.6), font("Whatever-Font.ttf", 4)];
    assert.deepEqual(planFontDirs(small), {mode: "all", files: small.map((f) => f.path)});
    // Nothing recognizable → the full set is the safe answer.
    const unknown = Array.from({length: 40}, (_, i) => font(`GameFont${i}.ttf`, 2));
    assert.deepEqual(planFontDirs(unknown), {mode: "all", files: unknown.map((f) => f.path)});
    // Otherwise the selection, as paths.
    const plan = planFontDirs(desktopFonts());
    assert.equal(plan.mode, "selected");
    assert.ok(plan.files.every((file) => file.startsWith("/fonts/")));
    assert.equal(plan.files.length, basenames(selectFontFiles(desktopFonts())).length);
});

test("scanFontFiles and stageFontDir work against a real directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumina-font-test-"));
    try {
        const noto = join(root, "sys", "noto");
        await mkdir(noto, {recursive: true});
        await mkdir(join(root, "sys", "linked"), {recursive: true});
        await writeFile(join(noto, "NotoSansCJK-Regular.ttc"), "cjk");
        await writeFile(join(noto, "NotoSans-Regular.ttf"), "latin");
        await writeFile(join(noto, "notes.txt"), "not a font");
        // Distributions link font files around — a link is a font file too.
        await symlink(join(noto, "NotoSans-Regular.ttf"), join(root, "sys", "linked", "NotoSans-Regular.ttf"));

        const scanned = await scanFontFiles([join(root, "sys"), join(root, "missing-dir")], {fs, path});
        assert.deepEqual(
            scanned.map((f) => f.name).sort(),
            ["NotoSans-Regular.ttf", "NotoSans-Regular.ttf", "NotoSansCJK-Regular.ttc"],
        );
        assert.equal(scanned.find((f) => f.name === "NotoSansCJK-Regular.ttc").size, 3);

        const cjk = join(noto, "NotoSansCJK-Regular.ttc");
        const latin = join(noto, "NotoSans-Regular.ttf");
        const linked = join(root, "sys", "linked", "NotoSans-Regular.ttf");
        const dir = join(root, "stage");
        // Same-named files from different directories both get staged.
        const staged = await stageFontDir([cjk, latin, linked], dir, {fs, path, pid: 1});
        assert.deepEqual(
            staged.map((p) => p.split("/").pop()).sort(),
            ["2-NotoSans-Regular.ttf", "NotoSans-Regular.ttf", "NotoSansCJK-Regular.ttc"],
        );
        // REAL copies — Obscura skips symbolic links.
        assert.equal(fs.lstatSync(join(dir, "NotoSans-Regular.ttf")).isSymbolicLink(), false);
        assert.equal(fs.readFileSync(join(dir, "NotoSans-Regular.ttf"), "utf8"), "latin");
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes(".tmp-")), []);

        // Incremental: an unchanged file is left exactly as it is …
        const before = fs.statSync(join(dir, "NotoSans-Regular.ttf")).mtimeMs;
        const again = await stageFontDir([cjk, latin], dir, {fs, path, pid: 2});
        assert.equal(again.length, 2);
        assert.equal(fs.statSync(join(dir, "NotoSans-Regular.ttf")).mtimeMs, before);
        // … the file that is no longer selected stays until it is stale …
        assert.equal(fs.existsSync(join(dir, "2-NotoSans-Regular.ttf")), true);
        await stageFontDir([cjk, latin], dir, {fs, path, pid: 3, now: Date.now() + 25 * 3600_000});
        assert.equal(fs.existsSync(join(dir, "2-NotoSans-Regular.ttf")), false);
        // … a changed source is copied again …
        await writeFile(join(noto, "NotoSans-Regular.ttf"), "latin2");
        await stageFontDir([cjk, latin], dir, {fs, path, pid: 4});
        assert.equal(fs.readFileSync(join(dir, "NotoSans-Regular.ttf"), "utf8"), "latin2");
        // … and a vanished source is skipped without a leftover or an error.
        const last = await stageFontDir([cjk, join(root, "gone.ttf")], dir, {fs, path, pid: 5});
        assert.deepEqual(
            last.map((p) => p.split("/").pop()),
            ["NotoSansCJK-Regular.ttc"],
        );
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes(".tmp-")), []);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});

// --- Animation — a filmstrip of frames, and numbers over time ---------------

test("framePlan: one frame unless asked for more; an out-of-range ask is capped and said so", () => {
    assert.deepEqual(framePlan({}), {count: 1, intervalMs: 500, capped: []});
    // Below the minimum is a plain capture: the interval means nothing and is not capped.
    assert.deepEqual(framePlan({frames: 1, intervalMs: 5000}), {count: 1, intervalMs: 500, capped: []});
    assert.deepEqual(framePlan({frames: "3"}), {count: 3, intervalMs: 500, capped: []});
    assert.deepEqual(framePlan({frames: 4, intervalMs: 250}), {count: 4, intervalMs: 250, capped: []});
    assert.deepEqual(framePlan({frames: 20, intervalMs: 5000}), {
        count: 8,
        intervalMs: 2000,
        capped: ["frames was capped at 8", "intervalMs was set to 2000"],
    });
    assert.deepEqual(framePlan({frames: 3, intervalMs: 10}), {count: 3, intervalMs: 100, capped: ["intervalMs was set to 100"]});
    assert.deepEqual(framePlan({frames: 3, intervalMs: "soon"}), {count: 3, intervalMs: 500, capped: []});
});

test("filmstripPlan keeps the sheet under the capture height bound by shrinking every frame alike", () => {
    const frame = {width: 1280, height: 720};
    // Four frames fit at full size: 4 × (720 + a 24 px label band).
    assert.deepEqual(filmstripPlan(4, frame), {width: 1280, height: 2976, frameWidth: 1280, frameHeight: 720, scale: 1});
    // Eight do not: every frame is shown at the same scale, and the sheet
    // lands on the bound.
    const eight = filmstripPlan(8, frame);
    assert.equal(eight.height, 4096);
    // 512 px is a frame's share of the bound; 24 of them are its band and
    // 488 the frame, shown at 68 %. The sheet is exactly as tall as its
    // frames: the last one ends ON the bound instead of under it.
    assert.deepEqual([eight.frameHeight, eight.frameWidth, eight.width], [488, 868, 868]);
    assert.equal(eight.scale, 488 / 720);
    assert.equal(eight.frameHeight, Math.round(720 * eight.scale));
    // Six frames shrink (6 × 744 > 4096); five do not.
    const six = filmstripPlan(6, frame);
    assert.deepEqual([six.height, six.frameHeight], [4092, 658]);
    assert.equal(filmstripPlan(5, frame).scale, 1);
    // Whatever is asked, the sheet never exceeds the height bound, no frame
    // is cut, and the frames keep their proportions.
    for (const [count, width, height] of [[8, 3840, 2160], [2, 3840, 2160], [8, 320, 240], [3, 1920, 4096], [7, 100, 4096]]) {
        const plan = filmstripPlan(count, {width, height});
        assert.ok(plan.height <= 4096, `${count} × ${width}×${height}`);
        assert.ok(plan.width <= width);
        assert.equal(plan.height, count * (plan.frameHeight + 24));
        assert.ok(Math.abs(plan.frameWidth / plan.frameHeight - width / height) < 0.01, `${count} × ${width}×${height}: proportions`);
    }
});

/** A PNG writer for the decode tests that chooses every row's filter —
 *  encodePng only ever writes filter 0, so this is how the other four (and
 *  a bogus one) reach decodePng. `filters[y]` is row y's filter; `extra`
 *  overrides what the header claims, or writes fewer rows than it
 *  promises. The forward filters here are the inverses of decodePng's. */
function pngWithFilters({width, height, rgba}, channels, filters, extra = {}) {
    const rows = extra.rows ?? height;
    const source = Buffer.alloc(width * rows * channels);
    for (let p = 0; p < width * rows; p++) {
        for (let c = 0; c < channels; c++) source[p * channels + c] = rgba[p * 4 + c];
    }
    const stride = width * channels;
    const raw = Buffer.alloc((stride + 1) * rows);
    for (let y = 0; y < rows; y++) {
        const filter = filters[y % filters.length];
        raw[y * (stride + 1)] = filter;
        for (let i = 0; i < stride; i++) {
            const at = y * stride + i;
            const left = i >= channels ? source[at - channels] : 0;
            const up = y > 0 ? source[at - stride] : 0;
            const corner = y > 0 && i >= channels ? source[at - stride - channels] : 0;
            const p = left + up - corner;
            const pa = Math.abs(p - left);
            const pb = Math.abs(p - up);
            const pc = Math.abs(p - corner);
            const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
            raw[y * (stride + 1) + 1 + i] = (source[at] - [0, left, up, (left + up) >> 1, paeth][filter]) & 255;
        }
    }
    const crc = (bytes) => {
        let c = 0xffffffff;
        for (const byte of bytes) c = CRC_FOR_TESTS[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, body) => {
        const out = Buffer.alloc(body.length + 12);
        out.writeUInt32BE(body.length, 0);
        out.write(type, 4, "latin1");
        body.copy(out, 8);
        out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = extra.depth ?? 8;
    header[9] = extra.colorType ?? (channels === 4 ? 6 : 2);
    header[12] = extra.interlace ?? 0;
    const idat = extra.corrupt ? Buffer.from("not a deflate stream") : zlib.deflateSync(raw);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk(extra.chunkType ?? "IDAT", idat),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}
const CRC_FOR_TESTS = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

const pixel = (image, x, y) => [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
/** A solid-color image. */
function solid(width, height, [red, green, blue, alpha = 255]) {
    const rgba = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) rgba.set([red, green, blue, alpha], p * 4);
    return {width, height, rgba};
}
/** A 4×3 picture with values all over the range — every filter has real work. */
const NOISY = {
    width: 4,
    height: 3,
    rgba: Uint8Array.from([
        250, 3, 128, 255, 7, 200, 9, 180, 64, 65, 66, 0, 255, 255, 0, 90,
        1, 2, 3, 4, 200, 100, 50, 25, 0, 0, 0, 255, 90, 90, 90, 90,
        17, 34, 51, 68, 240, 1, 250, 2, 99, 98, 97, 96, 3, 141, 59, 26,
    ]),
};
/** The same 6×5 picture written by ImageMagick (not by encodePng): 8-bit
 *  truecolor with and without alpha, rows filtered Sub/Paeth/Paeth/Paeth/
 *  Sub, plus cHRM/bKGD/tIME/tEXt chunks a decoder must step over — and, at
 *  16 bits, a file to refuse. Its pixels are read back with ffmpeg's
 *  decoder (libavcodec: independent of encodePng and of ImageMagick), one
 *  row per array; the two 8-bit files carry the same colors.
 */
const IM_PNG = {
    rgba: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAFCAYAAABmWJ3mAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAHdElNRQfqDBMDGSknowgZAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTE5VDAzOjI1OjQxKzAwOjAwFNHfXQAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xOVQwMzoyNTo0MSswMDowMGWMZ+EAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTlUMDM6MjU6NDErMDA6MDAymUY+AAAASUlEQVQI123NoRGAMBTA0Ne7PwyeAWAUxmAEVsAxSlEoPCOAY4NiqGtcLiKpsGoQ2QiW7ephnroTYv/D4wXVIxvA7QDVE6X5+AA0+A/HXBcIUAAAAABJRU5ErkJggg==",
    rgb: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAFCAIAAADpOgqxAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAHdElNRQfqDBMDGSknowgZAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTE5VDAzOjI1OjQxKzAwOjAwFNHfXQAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xOVQwMzoyNTo0MSswMDowMGWMZ+EAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTlUMDM6MjU6NDErMDA6MDAymUY+AAAAQElEQVQI113MMRWAIBRA0cs5P4wtIIoxjGAMouBkBSPoRgMc2HjTnV4a1qIpOOuDY98Ql4JPx3Q0Ga8b04n19gOu/A2V21aY5gAAAABJRU5ErkJggg==",
    rgba16: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAFEAYAAAA2yEGlAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRP///////wlY99wAAAAHdElNRQfqDBMDGQRifFRsAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTE5VDAzOjI1OjA0KzAwOjAwwqP+AAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xOVQwMzoyNTowNCswMDowMLP+RrwAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTlUMDM6MjU6MDQrMDA6MDDk62djAAAAW0lEQVQI12P8/5+BgYFh5kwGIgHLAQYGBgckgY5lCyquPzJOg/ErohI6NOXOzoJrOMiIquHFEQaG948QfHR5lgMMDAz2/5E0yDEwHF+G4KPLMzIwMDD8/0+8HwBR4Btfkqx/wQAAAABJRU5ErkJggg==",
    pixels: [
        [255, 0, 0, 153, 255, 0, 0, 153, 255, 0, 0, 153, 255, 0, 0, 153, 255, 0, 0, 153, 255, 0, 0, 153],
        [191, 0, 64, 153, 191, 0, 64, 153, 71, 160, 24, 204, 71, 160, 24, 204, 191, 0, 64, 153, 191, 0, 64, 153],
        [128, 0, 128, 153, 128, 0, 128, 153, 48, 160, 48, 204, 48, 160, 48, 204, 128, 0, 128, 153, 128, 0, 128, 153],
        [64, 0, 191, 153, 64, 0, 191, 153, 24, 160, 71, 204, 24, 160, 71, 204, 64, 0, 191, 153, 64, 0, 191, 153],
        [0, 0, 255, 153, 0, 0, 255, 153, 0, 0, 255, 153, 0, 0, 255, 153, 0, 0, 255, 153, 0, 0, 255, 153],
    ],
};
/** A solid-color PNG as the engine returns one in a tool result. */
const pngResult = (image) => ({content: [{type: "image", data: Buffer.from(encodePng(image, zlib)).toString("base64"), mimeType: "image/png"}]});

test("encodePng writes an 8-bit RGBA PNG and decodePng reads it back", () => {
    const png = Buffer.from(encodePng(NOISY, zlib));
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // signature · length · "IHDR", then the size, 8 bits, RGBA, no interlace.
    assert.equal(png.readUInt32BE(8), 13);
    assert.equal(png.toString("latin1", 12, 16), "IHDR");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [4, 3]);
    assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0]);
    assert.equal(png.toString("latin1", png.length - 8, png.length - 4), "IEND");
    // signature · IHDR chunk · length · "IDAT" · the compressed rows.
    const idatLength = png.readUInt32BE(33);
    assert.equal(png.toString("latin1", 37, 41), "IDAT");
    const raw = zlib.inflateSync(png.subarray(41, 41 + idatLength));
    assert.equal(raw.length, (4 * 4 + 1) * 3);
    // Every row is stored unfiltered.
    assert.deepEqual([raw[0], raw[17], raw[34]], [0, 0, 0]);
    const back = decodePng(png, zlib);
    assert.deepEqual([back.width, back.height], [4, 3]);
    assert.deepEqual([...back.rgba], [...NOISY.rgba]);
});

test("decodePng reads a file it did not write: truecolor with and without alpha, other chunks stepped over", () => {
    const expected = IM_PNG.pixels.flat();
    const withAlpha = decodePng(Buffer.from(IM_PNG.rgba, "base64"), zlib);
    assert.deepEqual([withAlpha.width, withAlpha.height], [6, 5]);
    assert.deepEqual([...withAlpha.rgba], expected);
    // No alpha channel: every pixel reads opaque, the colors are the same.
    const opaque = decodePng(Buffer.from(IM_PNG.rgb, "base64"), zlib);
    assert.deepEqual([...opaque.rgba], expected.map((value, index) => (index % 4 === 3 ? 255 : value)));
});

test("decodePng undoes all five row filters", () => {
    for (const rotation of [[0], [1], [2], [3], [4], [4, 1, 3, 0, 2]]) {
        const back = decodePng(pngWithFilters(NOISY, 4, rotation), zlib);
        assert.deepEqual([...back.rgba], [...NOISY.rgba], rotation.join(","));
    }
    // … in a three-channel file as well.
    const back = decodePng(pngWithFilters(NOISY, 3, [2, 4, 1]), zlib);
    assert.deepEqual([...back.rgba], [...NOISY.rgba].map((value, index) => (index % 4 === 3 ? 255 : value)));
});

test("decodePng refuses what it does not read, by name", () => {
    const refuse = (bytes, reason) =>
        assert.throws(
            () => decodePng(bytes, zlib),
            (error) => (assert.match(error.message, reason), true),
            reason,
        );
    // The placeholder the scripted callers return for "a picture".
    refuse(Buffer.from("AAAA", "base64"), /not a PNG/);
    refuse(new Uint8Array(0), /not a PNG/);
    refuse(pngWithFilters(NOISY, 4, [0], {depth: 16}), /16-bit depth/);
    refuse(Buffer.from(IM_PNG.rgba16, "base64"), /16-bit depth/);
    refuse(pngWithFilters(NOISY, 4, [0], {colorType: 3}), /color type 3/);
    refuse(pngWithFilters(NOISY, 4, [0], {interlace: 1}), /interlaced/);
    refuse(pngWithFilters(NOISY, 4, [5]), /row filter 5/);
    // A header promising more rows than the pixel data holds.
    refuse(pngWithFilters(NOISY, 4, [0], {rows: 2}), /truncated pixel data/);
    refuse(pngWithFilters(NOISY, 4, [0], {chunkType: "zDAT"}), /no IDAT/);
    refuse(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), /no usable IHDR/);
    // Compressed data that is not a deflate stream is zlib's own error —
    // still an Error the caller can name.
    assert.throws(() => decodePng(pngWithFilters(NOISY, 4, [0], {corrupt: true}), zlib));
});

test("resizeRgba keeps a same-size image and averages the pixels a destination pixel covers", () => {
    const quad = solid(2, 2, [0, 0, 0]);
    quad.rgba.set([100, 0, 0, 255], 4);
    quad.rgba.set([0, 100, 0, 255], 8);
    quad.rgba.set([100, 100, 0, 255], 12);
    // The identity returns the same object — no copy for the common case.
    assert.equal(resizeRgba(quad, 2, 2), quad);
    assert.deepEqual(pixel(resizeRgba(quad, 1, 1), 0, 0), [50, 50, 0, 255]);
    // Columns only: each half is the mean of its two pixels.
    const halves = resizeRgba(quad, 1, 2);
    assert.deepEqual([pixel(halves, 0, 0), pixel(halves, 0, 1)], [[50, 0, 0, 255], [50, 100, 0, 255]]);
    // A non-integral ratio (the real case is 1280 → 868): the size is what
    // was asked and every value stays inside its sources' range.
    const shrunk = resizeRgba(NOISY, 3, 2);
    assert.deepEqual([shrunk.width, shrunk.height], [3, 2]);
    assert.equal(shrunk.rgba.length, 3 * 2 * 4);
    // The top-left destination pixel covers the top-left FOUR source pixels:
    // 4 → 3 columns and 3 → 2 rows both start a new source pixel inside it.
    assert.deepEqual(pixel(shrunk, 0, 0), [115, 76, 48, 116]);
    assert.ok(shrunk.rgba.every((value) => value >= 0 && value <= 255));
});

test("every character a label can contain has a glyph", () => {
    assert.deepEqual(
        [sheetLabelText(0, 2, "?"), sheetLabelText(7, 8, 123456), sheetLabelText(0, 1, 0)],
        ["frame 1/2 — ? ms", "frame 8/8 — 123456 ms", "frame 1/1 — 0 ms"],
    );
    for (const label of [sheetLabelText(0, 2, "?"), sheetLabelText(7, 8, 123456), sheetLabelText(0, 1, 0)]) {
        for (const character of label) assert.ok(character in SHEET_GLYPHS, JSON.stringify(character));
    }
    assert.equal(SHEET_LABEL.height, 24);
});

test("stitchFrames stacks frames under label bands, laid out from the frames' own size", () => {
    const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
    const frames = colors.map((color) => Buffer.from(encodePng(solid(300, 5, color), zlib)));
    const {image, layout} = stitchFrames({frames, times: [41, 588, "?"], zlib});
    assert.deepEqual(layout, filmstripPlan(3, {width: 300, height: 5}));
    assert.deepEqual([image.width, image.height], [300, (5 + SHEET_LABEL.height) * 3]);
    assert.equal(image.rgba.length, image.width * image.height * 4);
    colors.forEach((color, index) => {
        const top = index * (5 + SHEET_LABEL.height);
        // The frame is its own color, whole.
        for (let y = 0; y < 5; y++) for (let x = 0; x < 300; x += 37) assert.deepEqual(pixel(image, x, top + SHEET_LABEL.height + y), color);
        // The band is the label background with the text's white in it — and
        // nothing else.
        const band = [];
        for (let y = 0; y < SHEET_LABEL.height; y++) for (let x = 0; x < 300; x++) band.push(pixel(image, x, top + y).join(","));
        const background = [...SHEET_LABEL.background, 255].join(",");
        const foreground = [...SHEET_LABEL.foreground, 255].join(",");
        assert.ok(band.every((value) => value === background || value === foreground), `band ${index}`);
        assert.ok(band.includes(foreground), `band ${index} has text`);
        // Text starts at the band's padding and sits inside it.
        assert.deepEqual(pixel(image, SHEET_LABEL.padding - 1, top + 5), [...SHEET_LABEL.background, 255]);
    });
});

test("stitchFrames shrinks every frame alike when the stack is too tall", () => {
    const color = [10, 200, 30, 255];
    const frames = Array.from({length: 8}, () => Buffer.from(encodePng(solid(6, 600, color), zlib)));
    const {image, layout} = stitchFrames({frames, times: Array(8).fill(0), zlib});
    assert.ok(layout.scale < 1);
    assert.equal(image.height, 4096);
    assert.equal(image.height, layout.height);
    assert.equal(image.rgba.length, image.width * image.height * 4);
    // A solid frame resamples to itself.
    assert.deepEqual(pixel(image, 0, SHEET_LABEL.height), color);
    assert.deepEqual(pixel(image, image.width - 1, image.height - 1), color);
    // Eight bands, one above every frame.
    assert.deepEqual(pixel(image, 0, 7 * (layout.frameHeight + SHEET_LABEL.height)), [...SHEET_LABEL.background, 255]);
    // … and the last frame's last row is the frame, not the bound cutting it.
    assert.deepEqual(pixel(image, 0, image.height - 1), color);
});

test("stitchFrames shows a frame of another size at the first frame's size, and refuses an empty strip", () => {
    const blue = [0, 0, 255, 255];
    const mixed = stitchFrames({frames: [encodePng(solid(4, 4, [255, 0, 0, 255]), zlib), encodePng(solid(8, 8, blue), zlib)], times: [0, 1], zlib});
    assert.deepEqual([mixed.image.width, mixed.image.height], [4, (4 + SHEET_LABEL.height) * 2]);
    // The second frame's last row: band, frame, band, frame.
    assert.deepEqual(pixel(mixed.image, 3, (4 + SHEET_LABEL.height) + SHEET_LABEL.height + 3), blue);
    assert.throws(() => stitchFrames({frames: [], times: [], zlib}), /no frames to stack/);
});

test("samplePlan: null without a selector; the duration defaults and is capped", () => {
    assert.equal(samplePlan(undefined), null);
    assert.equal(samplePlan("#box"), null);
    assert.equal(samplePlan({}), null);
    assert.equal(samplePlan({selector: "   "}), null);
    assert.deepEqual(samplePlan({selector: " #box "}), {selector: "#box", durationMs: 800});
    assert.deepEqual(samplePlan({selector: "#box", durationMs: 50}), {selector: "#box", durationMs: 100});
    assert.deepEqual(samplePlan({selector: "#box", durationMs: 99999}), {selector: "#box", durationMs: 5000});
    assert.deepEqual(samplePlan({selector: "#box", durationMs: "a while"}), {selector: "#box", durationMs: 800});
});

test("sampleExpression and parseSampleResult pass the plan in and the numbers out", () => {
    const expression = sampleExpression("#box", 400);
    assert.ok(expression.startsWith('new Promise((resolve) => {\n  const [want, duration] = ["#box",400];'));
    // A selector that happens to contain the placeholder is left alone: only
    // the script's own (first) occurrence is substituted.
    assert.ok(sampleExpression("__ARGS__", 400).includes('["__ARGS__",400]'));
    // A selector carrying a replace pattern (`$&`, `$'`, `$$`) reaches the
    // page verbatim — a replacement STRING would have expanded it.
    for (const tricky of ['a[href="$&x"]', "a[href=\"$'x\"]", 'a[href="$$x"]', '[data-i="$1"]']) {
        assert.ok(sampleExpression(tricky, 400).includes(JSON.stringify([tricky, 400])), tricky);
    }
    assert.equal(parseSampleResult({ok: true, text: '{"ok":true,"duration":400,"samples":[]}' }).ok, true);
    assert.deepEqual(parseSampleResult({ok: true, text: '{"ok":false,"reason":"no element matches #x"}'}), {
        ok: false,
        reason: "no element matches #x",
    });
    assert.deepEqual(parseSampleResult({ok: true, text: "Error: boom"}), {ok: false});
    assert.deepEqual(parseSampleResult({ok: false, text: "Error: boom"}), {ok: false});
    assert.deepEqual(parseSampleResult(undefined), {ok: false});
});

/** Frames of a filmstrip never really wait in tests. */
const noWait = {sleep: async () => {}};

/** Samples of an element that moved from x=0 to x=100 in eleven frames. */
const movingSamples = (overrides = {}) =>
    Array.from({length: 11}, (_, i) => ({
        t: i * 10,
        x: i * 10,
        y: 5,
        w: 20,
        h: 20,
        opacity: 1,
        transform: "none",
        ...overrides,
    }));

test("summarizeSample: frame rate, every channel's range and step, the transform, and x over time", () => {
    const lines = summarizeSample({ok: true, duration: 100, samples: movingSamples()});
    assert.deepEqual(lines, [
        "Sampled for 100 ms — 11 frames (about 110 per second, longest gap between frames 10 ms).",
        "x: 0 → 100 (min 0, max 100, largest step between frames 10); y: 5 (unchanged); width: 20 (unchanged); " +
            "height: 20 (unchanged); opacity: 1 (unchanged).",
        "transform: none (unchanged).",
        "x by time (value@ms): 0@0, 10@10, 20@20, 30@30, 40@40, 50@50, 60@60, 70@70, 80@80, 90@90, 100@100.",
    ]);
});

test("summarizeSample: the longest frame gap, a moving opacity and transform, tidy numbers, a thinned timeline", () => {
    const samples = movingSamples().map((point, i) => ({
        ...point,
        t: i * 10 + (i >= 5 ? 60 : 0),
        opacity: 1 - i * 0.0184321,
        transform: `matrix(1, 0, 0, 1, ${i * 10.0625}, 0)`,
        x: i * 11.800000000000011,
    }));
    const lines = summarizeSample({ok: true, duration: 160, samples});
    assert.equal(lines[0], "Sampled for 160 ms — 11 frames (about 69 per second, longest gap between frames 70 ms).");
    assert.equal(
        lines[1],
        "x: 0 → 118 (min 0, max 118, largest step between frames 11.8); y: 5 (unchanged); width: 20 (unchanged); " +
            "height: 20 (unchanged); opacity: 1 → 0.816 (min 0.816, max 1, largest step between frames 0.018).",
    );
    assert.equal(lines[2], "transform: matrix(1, 0, 0, 1, 0, 0) → matrix(1, 0, 0, 1, 100.63, 0) (11 distinct values).");
    // The x timeline carries the sample times, the mid-run stall included.
    assert.ok(lines[3].startsWith("x by time (value@ms): 0@0, 11.8@10, 23.6@20, "));
});

test("summarizeSample thins a long timeline to its point budget, keeping both ends", () => {
    const samples = Array.from({length: 61}, (_, i) => ({t: i * 16, x: i, y: 0, w: 1, h: 1, opacity: 1, transform: "none"}));
    const lines = summarizeSample({ok: true, duration: 960, samples});
    const points = [...lines[3].matchAll(/(\d+)@(\d+)/g)].map((m) => Number(m[2]));
    assert.ok(points.length <= 16);
    assert.equal(points[0], 0);
    assert.equal(points[points.length - 1], 960);
    // Fewer points than the budget: nothing is dropped.
    const kept = summarizeSample({ok: true, duration: 100, samples: movingSamples()})[3];
    assert.equal([...kept.matchAll(/\d+@\d+/g)].length, 11);
});

test("summarizeSample returns null for a sample that did not happen", () => {
    assert.equal(summarizeSample({ok: false}), null);
    assert.equal(summarizeSample({ok: true, duration: 0, samples: []}), null);
    assert.equal(summarizeSample(undefined), null);
});

/** The smallest page the sample script talks to: an element whose rect and
 *  computed style a test drives, a rAF that ticks 16 ms of page time each
 *  call, and a root whose style records every write. */
function fakeSamplePage({found = true, valid = true, frames = 25, step = (i) => ({x: i * 4, opacity: 1}), invalid = "[["} = {}) {
    const writes = [];
    const reads = [];
    let now = 0;
    const element = {
        getBoundingClientRect: () => {
            const {x, opacity} = step(reads.length);
            reads.push({x, opacity});
            return {left: x, top: 5, width: 20, height: 20};
        },
    };
    const context = {
        performance: {now: () => now},
        requestAnimationFrame: (callback) => {
            if (reads.length >= frames) return;
            now += 16;
            callback();
        },
        getComputedStyle: () => ({opacity: String(step(reads.length - 1).opacity), transform: "none"}),
        document: {
            documentElement: {style: {setProperty: (name, value) => writes.push([name, value])}},
            querySelector: (selector) => {
                if (selector === invalid) throw new SyntaxError("not a selector");
                return found ? element : null;
            },
        },
    };
    return {context, writes, reads, element};
}

// The script answers a promise (the engine awaits it) — so does the test.
const runSample = async (page, selector, duration) =>
    JSON.parse(JSON.stringify(await vm.runInNewContext(sampleExpression(selector, duration), page.context)));

test("the sample script records one sample per animation frame for the asked duration", async () => {
    const page = fakeSamplePage();
    const result = await runSample(page, "#box", 300);
    assert.equal(result.ok, true);
    assert.equal(result.samples.length, 20); // t = 0, 16, …, 304 ≥ 300
    assert.equal(result.duration, 304);
    assert.deepEqual(result.samples[0], {t: 0, x: 0, y: 5, w: 20, h: 20, opacity: 1, transform: "none"});
    assert.deepEqual(result.samples[7], {t: 112, x: 28, y: 5, w: 20, h: 20, opacity: 1, transform: "none"});
    // Every read is preceded by the style invalidation the engine needs.
    assert.equal(page.writes.length, result.samples.length);
    assert.ok(page.writes.every(([name]) => name === "--lumina-sample-t"));
});

test("the sample script: a missing element or an invalid selector is not-found, never a throw", async () => {
    assert.deepEqual(await runSample(fakeSamplePage({found: false}), "#gone", 300), {
        ok: false,
        reason: "no element matches #gone",
    });
    assert.deepEqual(await runSample(fakeSamplePage(), "[[", 300), {ok: false, reason: "no element matches [["});
});

test("runCapture: frames stack into one sheet — stitched here, each labelled with its real page-clock moment", async () => {
    // Three real little PNGs: the sheet is composed from pixels, so the
    // frames have to be pixels. The engine hands back whatever size it laid
    // out; here that is 6×5 while the viewport asked for was 1280×720.
    const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
    let taken = 0;
    const r = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: () => pngResult(solid(6, 5, colors[taken++])),
    });
    const captured = await runCapture(
        r.call,
        {url: "https://example.com/", frames: 3, intervalMs: 100, width: 1280, height: 720},
        noWait,
    );
    assert.equal(captured.ok, true);
    // metadata · clock · frame, three times — and nothing after: the sheet
    // costs no page call.
    assert.deepEqual(
        r.calls.map(([name]) => name),
        [
            "browser_navigate",
            "browser_evaluate",
            "browser_evaluate",
            "browser_screenshot",
            "browser_evaluate",
            "browser_screenshot",
            "browser_evaluate",
            "browser_screenshot",
        ],
    );
    const plan = filmstripPlan(3, {width: 6, height: 5});
    assert.deepEqual(captured.sheet, {...plan, times: [500, 1000, 1500], intervalMs: 100});
    // The frames are the viewport; the sheet is the sheet's size.
    for (const index of [3, 5, 7]) assert.deepEqual(r.calls[index][1], {width: 1280, height: 720});
    assert.equal(captured.image.mime, "image/png");
    const sheet = decodePng(Buffer.from(captured.image.base64, "base64"), zlib);
    assert.deepEqual([sheet.width, sheet.height], [plan.width, plan.height]);
    // Top to bottom: band, red frame, band, green frame, band, blue frame.
    colors.forEach((color, index) => {
        const top = index * (5 + SHEET_LABEL.height);
        assert.deepEqual(pixel(sheet, 0, top), [...SHEET_LABEL.background, 255]);
        assert.deepEqual(pixel(sheet, 5, top + SHEET_LABEL.height + 4), color);
    });
    // The window the frames show is still the viewport's.
    assert.deepEqual(captured.meta, {title: "Example Domain", url: "https://example.com/", pageHeight: 800, width: 1280, height: 720});
    assert.deepEqual(captured.capped, []);
    assert.deepEqual(captured.warnings, []);
    assert.equal(captured.sampleLines, null);
});

test("runCapture: an unstackable filmstrip falls back to the first frame and says so", async () => {
    // "AAAA" is the scripted callers' stand-in for a picture; it is not a
    // PNG, so nothing can be stacked from it.
    const broken = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
    });
    const captured = await runCapture(broken.call, {url: "https://example.com/", frames: 2, width: 1280, height: 720}, noWait);
    assert.equal(captured.ok, true);
    assert.equal(captured.sheet, null);
    assert.deepEqual(captured.warnings, [
        "the frames could not be stacked into one picture (not a PNG (bad signature)) — the first frame is attached instead",
    ]);
    // The first frame, exactly as it came back.
    assert.deepEqual(captured.image, {mime: "image/png", base64: "AAAA"});
    // Two frames were taken and no call followed them.
    assert.equal(broken.calls.filter(([name]) => name === "browser_screenshot").length, 2);
});

test("runCapture: a sample precedes the frames, and its numbers ride the result", async () => {
    const r = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
        sample: textResult(
            JSON.stringify({
                ok: true,
                duration: 300,
                samples: movingSamples().map((point) => ({...point, t: point.t * 3})),
            }),
        ),
    });
    const captured = await runCapture(r.call, {
        url: "https://example.com/",
        sample: {selector: "#box", durationMs: 300},
        width: 1280,
        height: 720,
    });
    assert.equal(captured.ok, true);
    // metadata · sample · clock · frame — the sample waits real page time,
    // so the frame shows the page AFTER the watched interval.
    assert.deepEqual(
        r.calls.map(([name]) => name),
        ["browser_navigate", "browser_evaluate", "browser_evaluate", "browser_evaluate", "browser_screenshot"],
    );
    assert.ok(r.calls[2][1].expression.includes('["#box",300]'));
    // The engine's own 5 s default would cut a long watch short.
    assert.equal(r.calls[2][1].timeoutMs, 2300);
    assert.equal(captured.sampleLines[0], "Sampled for 300 ms — 11 frames (about 37 per second, longest gap between frames 30 ms).");
    assert.deepEqual(captured.warnings, []);
});

test("runCapture: a sample that gives nothing only warns", async () => {
    const r = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
        sample: textResult('{"ok":false,"reason":"no element matches #gone"}'),
    });
    const captured = await runCapture(r.call, {url: "https://example.com/", sample: {selector: "#gone"}, width: 1280, height: 720});
    assert.equal(captured.ok, true);
    assert.equal(captured.sampleLines, null);
    assert.deepEqual(captured.warnings, ['sample "#gone" gave no numbers — no element matches #gone']);
    // A failed evaluate is the same case, with the engine's line as the reason.
    const failed = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
        sample: "Error: Error: boom",
    });
    const still = await runCapture(failed.call, {url: "https://example.com/", sample: {selector: "#box"}, width: 1280, height: 720});
    assert.equal(still.ok, true);
    assert.deepEqual(still.warnings, ['sample "#box" gave no numbers — Error: boom']);
});

test("runCapture: fullPage and frames refuse each other; capped frame asks are named", async () => {
    const both = scriptedCall({browser_navigate: textResult("Navigated"), browser_evaluate: textResult(metaJson)});
    const refused = await runCapture(both.call, {url: "https://example.com/", fullPage: true, frames: 3});
    assert.equal(refused.ok, false);
    assert.match(refused.error, /`fullPage` and `frames` cannot be combined/);
    assert.equal(both.calls.some(([name]) => name === "browser_screenshot"), false);
    // A single frame with fullPage is simply a full-page capture.
    const single = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: imageResult,
    });
    assert.equal((await runCapture(single.call, {url: "https://example.com/", fullPage: true, frames: 1})).ok, true);
    // Eight frames is the cap; they are real PNGs so the sheet can be built.
    const capped = scriptedCall({
        browser_navigate: textResult("Navigated"),
        browser_evaluate: textResult(metaJson),
        browser_screenshot: pngResult(solid(4, 4, [9, 9, 9, 255])),
    });
    const big = await runCapture(
        capped.call,
        {url: "https://example.com/", frames: 20, intervalMs: 9000, width: 1280, height: 720},
        noWait,
    );
    assert.equal(big.ok, true);
    assert.equal(big.sheet.times.length, 8);
    assert.deepEqual(big.capped, ["frames was capped at 8", "intervalMs was set to 2000"]);
});

test("composeCaptureSummary: a sheet opens with its frames and moments; a sample adds its lines", () => {
    const meta = {title: "Example", url: "https://example.com/", width: 1280, height: 720, pageHeight: 2000};
    const sheet = {...filmstripPlan(4, {width: 1280, height: 720}), times: [41, 588, 1137, 1687], intervalMs: 500};
    const text = composeCaptureSummary({meta, sheet, warnings: []});
    assert.equal(
        text.split("\n")[0],
        'Screenshot of https://example.com/ — "Example": 4 frames stacked top to bottom (1280×2976). ' +
            "Frame moments on the page clock: 41 ms, 588 ms, 1137 ms, 1687 ms.",
    );
    assert.equal(text.split("\n")[1], "Each frame is the same 1280×720 window of the page, taken about 500 ms apart.");
    // The window line still describes one frame's reach.
    assert.match(text, /this capture shows offset 0–720\./);
    // A shrunk sheet says so.
    const shrunk = composeCaptureSummary({
        meta,
        sheet: {...filmstripPlan(8, {width: 1280, height: 720}), times: Array(8).fill(0), intervalMs: 100},
        warnings: [],
    });
    assert.match(shrunk.split("\n")[0], /868×4096, each frame shown at 68%\)/);
    // The sample's lines follow the result, before any note.
    const sampled = composeCaptureSummary({
        meta,
        sampleLines: ["Sampled for 300 ms — 11 frames.", "x: 0 → 100."],
        scriptResult: "42",
        warnings: ["w1"],
    });
    const order = sampled.split("\n");
    assert.ok(order.indexOf("Script result: 42") < order.indexOf("Sampled for 300 ms — 11 frames."));
    assert.ok(order.indexOf("x: 0 → 100.") < order.indexOf("Note: w1"));
});

// --- The failure exit — a returned `{error}` must reach the model ----------

test("isFailure recognizes the executors' failure value and nothing else", () => {
    assert.equal(isFailure({error: "nope"}), true);
    assert.equal(isFailure({error: ""}), true);
    assert.equal(isFailure({content: "fine"}), false);
    assert.equal(isFailure({content: [{type: "text", text: "fine"}]}), false);
    // A tool may legitimately return an object with an `error` FIELD that is
    // not its failure value — only a string one counts …
    assert.equal(isFailure({error: {code: 4}}), false);
    // … and `metadata` riding along does not hide it.
    assert.equal(isFailure({error: "nope", metadata: {x: 1}}), true);
    assert.equal(isFailure(undefined), false);
    assert.equal(isFailure(null), false);
    assert.equal(isFailure("error: nope"), false);
});

test("throwingFailures turns a returned failure into a thrown Error and passes results through", async () => {
    const seen = [];
    const run = (execute, input = {}, ctx = {}) => throwingFailures({name: "probe", execute}).execute(input, ctx);
    // A success — either result shape — is returned untouched, with the
    // executor's arguments and context intact.
    const ok = {content: [{type: "text", text: "done"}]};
    const context = {sessionID: "s1"};
    assert.equal(
        await run(async (input, ctx) => {
            seen.push([input, ctx]);
            return ok;
        }, {url: "https://example.com/"}, context),
        ok,
    );
    assert.deepEqual(seen, [[{url: "https://example.com/"}, context]]);
    assert.deepEqual(await run(async () => ({content: "plain string"})), {content: "plain string"});
    // A failure is thrown, carrying the reason as the message.
    await assert.rejects(run(async () => ({error: "the address was refused"})), /the address was refused/);
    await assert.rejects(run(async () => ({error: "x", metadata: {y: 1}})), /^Error: x$/);
    // The wrapper is a pure definition transform: name and description stay.
    const definition = throwingFailures({name: "kept", description: "also kept", execute: async () => ok});
    assert.equal(definition.name, "kept");
    assert.equal(definition.description, "also kept");
});

test("callBareFunction calls a script that is a bare function, and leaves everything else alone", () => {
    // The shape the test AI used, twice: an arrow function, never invoked.
    const arrow = "async () => {\n  const out = {};\n  return out;\n}";
    assert.equal(callBareFunction(arrow), `(${arrow})()`);
    assert.equal(callBareFunction("  async () => 1;  "), "(async () => 1)()");
    assert.equal(callBareFunction("async()=>document.title"), "(async()=>document.title)()");
    assert.equal(callBareFunction("() => document.title"), "(() => document.title)()");
    assert.equal(callBareFunction("x => x * 2"), "(x => x * 2)()");
    assert.equal(callBareFunction("function () { return 1 }"), "(function () { return 1 })()");
    assert.equal(callBareFunction("async function read() { return 2 }"), "(async function read() { return 2 })()");
    // … wrapped in parentheses but still not called.
    assert.equal(callBareFunction("(async () => { return 3 })"), "((async () => { return 3 }))()");
    // Already invoked: untouched.
    for (const called of [
        "(async () => { return 1 })()",
        "(async () => { await new Promise((r) => setTimeout(r, 5)); return 1; })();",
        "(function () { return 1 })()",
        "(() => { return 1 })()",
        "(async () => \"}\")()",
    ]) {
        assert.equal(callBareFunction(called), called, called);
    }
    // Not a bare function: untouched — a declaration and its call, a
    // statement, an assignment, an empty script.
    for (const other of [
        "function helper() {}\nhelper()",
        "window.scrollTo(0, 2000)",
        "const read = async () => 1; read();",
        "(() => 1)() + 1",
        "document.querySelectorAll('div').forEach((d) => d.remove())",
        "",
        "   ",
    ]) {
        assert.equal(callBareFunction(other), other, JSON.stringify(other));
    }
    // Brackets inside strings and comments do not end the function early.
    assert.equal(callBareFunction("async () => { const s = \"})\"; /* } */ return s }"), "(async () => { const s = \"})\"; /* } */ return s })()");
});

test("scriptResultText passes short results through and marks a cut", () => {
    assert.equal(scriptResultText("42"), "42");
    assert.equal(scriptResultText(""), "");
    const long = "x".repeat(2500);
    const cut = scriptResultText(long);
    assert.ok(cut.startsWith("x".repeat(2000)));
    assert.match(cut, /… \[truncated at 2000 characters — return less at a time, or write what you need to read into the page/);
});

test("hostFacade forwards every run argument and resets the host on dispose", async () => {
    const calls = [];
    const order = [];
    const job = () => {};
    const host = {
        run: async (...args) => {
            calls.push(args);
            return "captured";
        },
        dispose: () => void order.push("host.dispose"),
    };
    const facade = hostFacade(host, () => void order.push("onDispose"));
    // With and without the extra deadline: the argument list arrives as sent.
    assert.equal(await facade.run("public", job, 32000), "captured");
    assert.equal(await facade.run("loopback", job), "captured");
    assert.deepEqual(calls, [
        ["public", job, 32000],
        ["loopback", job, undefined],
    ]);
    facade.dispose();
    assert.deepEqual(order, ["host.dispose", "onDispose"]);
    assert.deepEqual(Object.keys(facade).sort(), ["dispose", "run"]);
});
