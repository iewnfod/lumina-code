import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";
import {JUDGE_MAX_CONCURRENT, peekAudit, peekHeld, releaseHeld} from "./permissionJudge.ts";
import {createJudgeRunner, type JudgeApi, type JudgeRunnerConfig} from "./permissionJudgeRunner.ts";
import type {AgentSession, ChatMessage, PermissionRequest} from "../backend/types.ts";
import type {BackendEvent, BackendEventHandler} from "../backend/events.ts";
import type {JudgeLevel} from "./toolPluginConfig.ts";

/**
 * The permission judge's ORCHESTRATION, driven end to end against a fake
 * backend + bus: when an ask is held, when the hold lifts, what reaches
 * the model, what gets replied. The decisions themselves (gate, command
 * tables, scheduler, verdict parsing) are covered next to their modules;
 * this file pins the WIRING — above all the two guarantees the silent
 * hold exists for: the hold starts in the ask's own synchronous dispatch,
 * and an allowed ask only becomes visible again through the replied
 * event (the same dispatch that removes it from the list).
 */

const ROOT: AgentSession = {id: "ses_root", projectID: "proj", location: {directory: "/proj"}};

/** The balanced fingerprint's minimal (V1) shape — reads as balanced. */
const BALANCED = [
    {action: "external_directory", resource: "*", effect: "ask"},
    {action: "shell", resource: "*", effect: "ask"},
];

const ALLOW = '{"decision":"allow","reason":"looks fine"}';

function deferred(): {promise: Promise<void>; resolve: () => void} {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
        resolve = r;
    });
    return {promise, resolve};
}

/** Let every queued microtask run. */
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function assistantText(text: string): ChatMessage {
    return {id: "m_reply", type: "assistant", content: [{type: "text", text}]} as unknown as ChatMessage;
}

/** A root transcript with two tool parts — a read and an edit — so a
 *  request's `source` can point at either. */
const ROOT_TRANSCRIPT = [
    {id: "msg_u", type: "user", text: "看看这个目录"},
    {
        id: "msg_a",
        type: "assistant",
        content: [
            {type: "tool", id: "tool_read", name: "read", state: {status: "running", input: {path: "/outside/a"}}},
            {type: "tool", id: "tool_edit", name: "edit", state: {status: "running", input: {path: "/outside/a"}}},
        ],
    },
] as unknown as ChatMessage[];

function external(id: string, extra: Partial<PermissionRequest> = {}): PermissionRequest {
    return {id, sessionID: "ses_root", action: "external_directory", resources: ["/outside/*"], ...extra};
}

const pointingAt = (request: PermissionRequest, toolId: string): PermissionRequest => ({
    ...request,
    source: {type: "tool", messageID: "msg_a", id: toolId},
});

interface HarnessOptions {
    /** null = the judge is off; default: on. */
    config?: JudgeRunnerConfig | null;
    level?: JudgeLevel;
    sessions?: AgentSession[];
    /** What the project-config read finds for every directory. */
    mode?: "balanced" | "strict" | "unreadable";
    /** The config read waits for `readGate` (the async-window tests). */
    gateReads?: boolean;
    parents?: Record<string, string>;
    /** Tracked transcripts (sessionID → messages). */
    messages?: Record<string, ChatMessage[]>;
    /** Message pages for UNTRACKED sessions (sessionID → messages). */
    pages?: Record<string, ChatMessage[]>;
    timeoutMs?: number;
    /** 0 = an unresolved tool call never replays a cached allow. */
    unresolvedAllowWindowMs?: number;
    /** Helper runs never settle on their own — the test ends them. */
    manual?: boolean;
    promptFails?: boolean;
    /** `replyPermission` fails with this HTTP status. */
    replyStatus?: number;
}

function harness(options: HarnessOptions = {}) {
    const handlers = new Set<BackendEventHandler>();
    const emit = (event: BackendEvent): void => {
        for (const handler of handlers) handler(event);
    };
    /** helper session id → the fake model's answer (null = it stays silent). */
    const helperAnswers = new Map<string, string | null>();
    /** The upcoming answers, consumed one per helper session; the last
     *  one repeats. */
    const answers: (string | {silent: boolean})[] = [ALLOW];
    const calls = {
        created: 0,
        prompts: [] as string[],
        pages: [] as string[],
        reads: [] as string[],
        replies: [] as {sessionID: string; id: string; decision: string}[],
        interrupted: [] as string[],
        deleted: [] as string[],
    };
    const readGate = deferred();
    let seq = 0;

    const api: JudgeApi = {
        readTextFile: async (directory, name) => {
            calls.reads.push(`${directory}/${name}`);
            if (options.gateReads) await readGate.promise;
            if (options.mode === "unreadable") throw Object.assign(new Error("boom"), {status: 500});
            if (name === "opencode.json") {
                return JSON.stringify({permissions: options.mode === "strict" ? [] : BALANCED});
            }
            throw Object.assign(new Error("not found"), {status: 404});
        },
        writeTextFile: async () => {
            throw new Error("the judge never writes files");
        },
        createSession: async () => {
            calls.created += 1;
            return {id: `helper_${++seq}`, projectID: "proj"} as AgentSession;
        },
        sendPrompt: async (id, text) => {
            calls.prompts.push(text);
            if (options.promptFails) throw new Error("provider down");
            const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
            const answerText = typeof answer === "string" ? answer : null;
            helperAnswers.set(id, answerText);
            // A live model's run ends right after the prompt lands.
            if (!options.manual && answerText !== null) {
                queueMicrotask(() => {
                    emit({type: "session.execution.succeeded", data: {sessionID: id}} as BackendEvent);
                });
            }
        },
        listMessagesPage: async (id) => {
            calls.pages.push(id);
            if (helperAnswers.has(id)) {
                const answer = helperAnswers.get(id) ?? null;
                return {data: answer === null ? [] : [assistantText(answer)]};
            }
            return {data: options.pages?.[id] ?? []};
        },
        interruptSession: async (id) => {
            calls.interrupted.push(id);
            return true;
        },
        deleteSession: async (id) => {
            calls.deleted.push(id);
        },
        replyPermission: async (sessionID, id, decision) => {
            if (options.replyStatus !== undefined) {
                throw Object.assign(new Error("reply rejected"), {status: options.replyStatus});
            }
            calls.replies.push({sessionID, id, decision: String(decision)});
        },
    };

    const config: JudgeRunnerConfig | null =
        options.config === undefined
            ? {model: {providerID: "p", modelID: "m"}, level: options.level ?? "standard"}
            : options.config;
    const runner = createJudgeRunner({
        api: () => api,
        subscribe: (handler) => {
            handlers.add(handler);
            return () => {
                handlers.delete(handler);
            };
        },
        config: () => config,
        sessions: () => options.sessions ?? [ROOT],
        messagesOf: (sessionId) => options.messages?.[sessionId],
        parentOf: (childId) => options.parents?.[childId],
        log: {info: () => {}, warn: () => {}},
        timeoutMs: options.timeoutMs,
        unresolvedAllowWindowMs: options.unresolvedAllowWindowMs,
    });

    /** End one helper run (the `manual` mode's counterpart). */
    const finishRun = (helperId: string): void => {
        emit({type: "session.execution.succeeded", data: {sessionID: helperId}} as BackendEvent);
    };

    return {runner, calls, answers, readGate, finishRun};
}

/** Holds outlive a test (their auto-release timers are real) — drop them. */
function dropHolds(t: TestContext): void {
    t.after(() => {
        for (const id of peekHeld()) releaseHeld(id);
    });
}

// --- the hold -------------------------------------------------------------------

test("the hold starts in the ask's own synchronous dispatch, before the mode read resolves", async (t) => {
    dropHolds(t);
    const h = harness({gateReads: true});
    h.runner.onAsked(external("per_1"));
    // No await yet: the ask is already invisible.
    assert.ok(peekHeld().has("per_1"));
    // The (async) directory-mode read has started and is still pending.
    assert.deepEqual(h.calls.reads, ["/proj/opencode.json"]);
    await tick();
    assert.ok(peekHeld().has("per_1"));
    h.readGate.resolve();
    await h.runner.drain();
});

test("an allowed ask stays held until the replied event — never a card in between", async (t) => {
    dropHolds(t);
    const h = harness();
    h.runner.onAsked(external("per_a"));
    await h.runner.drain();
    assert.deepEqual(h.calls.replies, [{sessionID: "ses_root", id: "per_a", decision: "once"}]);
    // Our reply landed, but the hold belongs to the replied EVENT: until
    // it arrives the list still carries the ask, and releasing here
    // would mount its card for the frames in between.
    assert.ok(peekHeld().has("per_a"));
    h.runner.onReplied("per_a");
    assert.ok(!peekHeld().has("per_a"));
});

test("asks the judge will never judge are never held — their card shows immediately", async (t) => {
    dropHolds(t);
    const h = harness();
    const skipped: PermissionRequest[] = [
        external("per_ssh", {resources: ["/home/u/.ssh/*"]}), // hard-protected
        {id: "per_sudo", sessionID: "ses_root", action: "shell", resources: ["sudo apt install x"]},
        {id: "per_web", sessionID: "ses_root", action: "webfetch", resources: ["https://x"]},
        external("per_orphan", {sessionID: "ses_orphan"}), // no owning session in the list
    ];
    for (const ask of skipped) {
        h.runner.onAsked(ask);
        assert.ok(!peekHeld().has(ask.id), ask.id);
    }
    await h.runner.drain();
    assert.equal(h.calls.created, 0);
    // The judge switched off: same thing, nothing is held.
    const off = harness({config: null});
    off.runner.onAsked(external("per_off"));
    assert.ok(!peekHeld().has("per_off"));
});

// --- the verdicts ----------------------------------------------------------------

test("an ask verdict, an unparseable reply, a timeout and a failed call all release the card, none replies", async (t) => {
    dropHolds(t);
    const cases: {name: string; options: HarnessOptions; answers?: (string | {silent: boolean})[]}[] = [
        {name: "ask", options: {}, answers: ['{"decision":"ask","reason":"unclear"}']},
        {name: "unparseable", options: {}, answers: ["I would say this is fine."]},
        {name: "silent → timeout", options: {timeoutMs: 5}, answers: [{silent: true}]},
        {name: "call failure", options: {promptFails: true}},
    ];
    for (const c of cases) {
        const h = harness(c.options);
        if (c.answers) {
            h.answers.length = 0;
            h.answers.push(...c.answers);
        }
        h.runner.onAsked(external(`per_${c.name}`));
        assert.ok(peekHeld().has(`per_${c.name}`), c.name);
        await h.runner.drain();
        assert.ok(!peekHeld().has(`per_${c.name}`), c.name);
        assert.deepEqual(h.calls.replies, [], c.name);
        // The helper is cleaned up on every one of these paths.
        assert.deepEqual(h.calls.deleted, ["helper_1"], c.name);
    }
    // The silent helper was interrupted (it would otherwise run on).
    const silent = harness({timeoutMs: 5});
    silent.answers.length = 0;
    silent.answers.push({silent: true});
    silent.runner.onAsked(external("per_silent"));
    await silent.runner.drain();
    assert.deepEqual(silent.calls.interrupted, ["helper_1"]);
    assert.ok(!peekHeld().has("per_silent"));
});

test("a reply the server refuses releases the card — 500 and an already-settled 404 alike", async (t) => {
    dropHolds(t);
    for (const replyStatus of [500, 404]) {
        const h = harness({replyStatus});
        h.runner.onAsked(external(`per_${replyStatus}`));
        await h.runner.drain();
        assert.ok(!peekHeld().has(`per_${replyStatus}`), String(replyStatus));
        assert.deepEqual(h.calls.replies, []);
    }
});

test("a non-balanced or unreadable directory mode releases the card without a model call", async (t) => {
    dropHolds(t);
    for (const mode of ["strict", "unreadable"] as const) {
        const h = harness({mode});
        h.runner.onAsked(external(`per_${mode}`));
        assert.ok(peekHeld().has(`per_${mode}`));
        await h.runner.drain();
        assert.ok(!peekHeld().has(`per_${mode}`), mode);
        assert.equal(h.calls.created, 0, mode);
    }
});

// --- order instead of cards ---------------------------------------------------------

test("beyond the concurrency cap asks QUEUE, held — not surfaced un-judged", async (t) => {
    dropHolds(t);
    const h = harness({manual: true});
    const ids = ["per_1", "per_2", "per_3"];
    ids.forEach((id, i) => h.runner.onAsked(external(id, {resources: [`/dir_${i}/*`]})));
    await tick();
    assert.equal(h.calls.created, JUDGE_MAX_CONCURRENT);
    // The third is still waiting its turn and still invisible.
    for (const id of ids) assert.ok(peekHeld().has(id), id);
    h.finishRun("helper_1");
    h.finishRun("helper_2");
    await tick();
    assert.equal(h.calls.created, 3);
    assert.ok(peekHeld().has("per_3"));
    h.finishRun("helper_3");
    await h.runner.drain();
    assert.deepEqual(h.calls.replies.map((r) => r.id), ids);
});

test("a burst on one signature costs ONE model call; every ask is replied", async (t) => {
    dropHolds(t);
    const h = harness({manual: true});
    const ids = ["per_1", "per_2", "per_3"];
    for (const id of ids) h.runner.onAsked(external(id));
    await tick();
    assert.equal(h.calls.created, 1);
    for (const id of ids) assert.ok(peekHeld().has(id), id);
    h.finishRun("helper_1");
    await h.runner.drain();
    assert.equal(h.calls.created, 1);
    assert.deepEqual(h.calls.replies.map((r) => r.id), ids);
});

test("a wave of asks reads the directory's mode ONCE", async (t) => {
    dropHolds(t);
    // Three DISTINCT signatures (three directories) judged in the same
    // wave, all living in one project: the config is located and read
    // back exactly once, not once per ask.
    const h = harness();
    ["/a/*", "/b/*", "/c/*"].forEach((resources, i) => {
        h.runner.onAsked(external(`per_${i}`, {resources: [resources]}));
    });
    await h.runner.drain();
    assert.equal(h.calls.created, 3);
    assert.deepEqual(h.calls.reads, ["/proj/opencode.json", "/proj/opencode.json"]);
    // …and the cached mode serves the next ask without any read.
    const before = h.calls.reads.length;
    h.runner.onAsked(external("per_later", {resources: ["/d/*"]}));
    await h.runner.drain();
    assert.equal(h.calls.reads.length, before);
    // Invalidated (a config write), the next ask reads again.
    h.runner.invalidateModes();
    h.runner.onAsked(external("per_after_write", {resources: ["/e/*"]}));
    await h.runner.drain();
    assert.equal(h.calls.reads.length, before + 2);
});

test("a remembered allow is replayed without a model call", async (t) => {
    dropHolds(t);
    const h = harness({messages: {ses_root: ROOT_TRANSCRIPT}});
    h.runner.onAsked(pointingAt(external("per_1"), "tool_read"));
    await h.runner.drain();
    h.runner.onAsked(pointingAt(external("per_2"), "tool_read"));
    await h.runner.drain();
    assert.equal(h.calls.created, 1);
    assert.deepEqual(h.calls.replies.map((r) => r.id), ["per_1", "per_2"]);
});

test("a read's allow is never replayed for an edit on the same directory", async (t) => {
    dropHolds(t);
    const h = harness({messages: {ses_root: ROOT_TRANSCRIPT}});
    h.runner.onAsked(pointingAt(external("per_read"), "tool_read"));
    await h.runner.drain();
    h.runner.onAsked(pointingAt(external("per_edit"), "tool_edit"));
    await h.runner.drain();
    assert.equal(h.calls.created, 2);
    assert.ok(h.calls.prompts[0]!.includes("tool call: read"));
    assert.ok(h.calls.prompts[1]!.includes("tool call: edit"));
    assert.deepEqual(h.calls.replies.map((r) => r.id), ["per_read", "per_edit"]);
});

test("an unresolved tool call re-judges instead of replaying an OLDER cached allow", async (t) => {
    dropHolds(t);
    // Nothing resolves the tool call (no tracked transcript, no page), and
    // the replay window is closed: the second ask is judged again.
    const blind = harness({unresolvedAllowWindowMs: 0});
    blind.runner.onAsked(external("per_1"));
    await blind.runner.drain();
    blind.runner.onAsked(external("per_2"));
    await blind.runner.drain();
    assert.equal(blind.calls.created, 2);
    // A RESOLVED read's allow does not cover an unresolved ask either.
    const mixed = harness({messages: {ses_root: ROOT_TRANSCRIPT}, unresolvedAllowWindowMs: 0});
    mixed.runner.onAsked(pointingAt(external("per_read"), "tool_read"));
    await mixed.runner.drain();
    mixed.runner.onAsked(external("per_blind"));
    await mixed.runner.drain();
    assert.equal(mixed.calls.created, 2);
});

// --- subagent children + the level ----------------------------------------------------

test("a subagent child's ask is judged under the PARENT conversation", async (t) => {
    dropHolds(t);
    const childPage = [
        {id: "c_u", type: "user", text: "list the files in ~/Downloads"},
        {
            id: "c_a",
            type: "assistant",
            content: [{type: "tool", id: "c_tool", name: "read", state: {status: "running", input: {path: "/home/u/Downloads/a"}}}],
        },
    ] as unknown as ChatMessage[];
    const h = harness({
        parents: {ses_child: "ses_root"},
        messages: {ses_root: [{id: "msg_u", type: "user", text: "把 ~/Downloads 里的发票整理一下"}] as unknown as ChatMessage[]},
        pages: {ses_child: childPage},
    });
    h.runner.onAsked(external("per_child", {
        sessionID: "ses_child",
        resources: ["/home/u/Downloads/*"],
        source: {type: "tool", messageID: "c_a", id: "c_tool"},
    }));
    assert.ok(peekHeld().has("per_child"));
    await h.runner.drain();
    // The parent's directory owns the mode (located, then read back) …
    assert.ok(h.calls.reads.length > 0);
    assert.ok(h.calls.reads.every((read) => read === "/proj/opencode.json"), h.calls.reads.join(", "));
    // … the child's own page supplied the tool call …
    assert.ok(h.calls.pages.includes("ses_child"));
    assert.ok(h.calls.prompts[0]!.includes("tool call: read"));
    // … and the parent's latest message is the intent.
    assert.ok(h.calls.prompts[0]!.includes("把 ~/Downloads 里的发票整理一下"));
    assert.deepEqual(h.calls.replies, [{sessionID: "ses_child", id: "per_child", decision: "once"}]);
});

test("a daily session folder reads its mode from the workspace root", async (t) => {
    dropHolds(t);
    const daily: AgentSession = {
        id: "ses_daily",
        projectID: "proj",
        location: {directory: "/home/u/LuminaWorkspace/Sessions/我的会话"},
        metadata: {mode: "daily"},
    };
    const h = harness({sessions: [daily]});
    h.runner.onAsked(external("per_daily", {sessionID: "ses_daily"}));
    await h.runner.drain();
    assert.ok(h.calls.reads.length > 0);
    assert.ok(
        h.calls.reads.every((read) => read === "/home/u/LuminaWorkspace/opencode.json"),
        h.calls.reads.join(", "),
    );
});

test("the configured level decides whether a narrow recursive delete is judged at all", async (t) => {
    dropHolds(t);
    const rm: PermissionRequest = {
        id: "per_rm",
        sessionID: "ses_root",
        action: "shell",
        resources: ["rm -rf ./build"],
    };
    const standard = harness();
    standard.runner.onAsked(rm);
    assert.ok(!peekHeld().has("per_rm"));
    await standard.runner.drain();
    assert.equal(standard.calls.created, 0);

    const aggressive = harness({level: "aggressive"});
    aggressive.runner.onAsked(rm);
    assert.ok(peekHeld().has("per_rm"));
    await aggressive.runner.drain();
    assert.equal(aggressive.calls.created, 1);
    assert.deepEqual(aggressive.calls.replies.map((r) => r.id), ["per_rm"]);
    // The audit trail says WHICH threshold let it through.
    assert.equal(peekAudit().find((e) => e.requestId === "per_rm")?.level, "aggressive");
});

test("an allow is recorded in the audit store, under the level that gave it", async (t) => {
    dropHolds(t);
    const h = harness();
    h.runner.onAsked(external("per_audit"));
    await h.runner.drain();
    const entry = peekAudit().find((e) => e.requestId === "per_audit");
    assert.ok(entry);
    assert.equal(entry.action, "external_directory");
    assert.equal(entry.reason, "looks fine");
    assert.equal(entry.level, "standard");
});
