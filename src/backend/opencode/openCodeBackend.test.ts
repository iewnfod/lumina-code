import {test, type TestContext} from "node:test";
import assert from "node:assert/strict";
import {EVENT_TYPES, isEventType, type EventTypesMatchEventMap} from "../events.ts";
import type {AgentSession} from "../types.ts";
import {OpenCodeBackend} from "./api/index.ts";
import {toBackendEvent} from "./events.ts";
import type {OpencodeEvent} from "./eventStream.ts";

/**
 * The OpenCode adapter at its two seams, with NO network: the transport's
 * `fetch` is scripted, so the real request path (URL, envelope unwrap,
 * error shape) runs end to end against canned replies.
 *
 *  - the contract half that is more than a delegate: `listSessions`
 *    (the hidden-limit quirk absorbed as `complete`) and `ping`;
 *  - the event boundary: wire frames in, contract events out.
 */

type Reply = {status?: number; body: unknown};

/** Script the transport's fetches: each call records its URL and pops the
 *  next reply. Returns the recorded URLs; `t.after` restores the real fetch. */
function scriptFetch(t: TestContext, replies: Reply[]): string[] {
    const urls: string[] = [];
    const original = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = original;
    });
    globalThis.fetch = (async (input: string | URL | Request) => {
        urls.push(String(input));
        const next = replies.shift();
        if (!next) throw new Error("unexpected fetch: no reply scripted");
        return new Response(JSON.stringify(next.body), {status: next.status ?? 200});
    }) as typeof fetch;
    return urls;
}

function session(i: number): AgentSession {
    return {id: `ses_${i}`, projectID: "prj_test"};
}

// --- the event boundary ---------------------------------------------------

test("EVENT_TYPES and EventMap name the same events", () => {
    // Compile-time half: the alias resolves to `true` only when neither
    // side has a type the other lacks — a divergence fails the build here.
    const exhaustive: EventTypesMatchEventMap = true;
    assert.equal(exhaustive, true);
    // Runtime half: every listed name is recognized, nothing else is.
    assert.ok(EVENT_TYPES.length > 0);
    for (const type of EVENT_TYPES) assert.equal(isEventType(type), true, type);
    assert.equal(new Set(EVENT_TYPES).size, EVENT_TYPES.length);
    assert.equal(isEventType("session.compacted"), false);
    assert.equal(isEventType(""), false);
});

test("toBackendEvent passes contract events through unchanged", () => {
    const frame: OpencodeEvent = {
        type: "session.text.delta",
        data: {sessionID: "ses_a", assistantMessageID: "msg_a", ordinal: 0, delta: "he"},
    };
    const event = toBackendEvent(frame);
    assert.ok(event);
    assert.equal(event.type, "session.text.delta");
    assert.equal(event, frame);
    for (const type of EVENT_TYPES) {
        assert.notEqual(toBackendEvent({type, data: {}}), null, type);
    }
});

test("toBackendEvent drops every event the frontend does not consume", () => {
    assert.equal(toBackendEvent({type: "session.compacted", data: {sessionID: "ses_a"}}), null);
    assert.equal(toBackendEvent({type: "installation.updated", data: {}}), null);
    assert.equal(toBackendEvent({type: "tui.toast.show", data: undefined}), null);
});

// --- listSessions: the hidden limit absorbed as `complete` ----------------

test("listSessions reads one bounded list and reports it complete below the limit", async (t) => {
    const urls = scriptFetch(t, [{body: [session(1), session(2), session(3)]}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    const list = await api.listSessions();
    assert.deepEqual(urls, ["http://127.0.0.1:4096/api/session?limit=2000"]);
    assert.deepEqual(list.sessions.map((s) => s.id), ["ses_1", "ses_2", "ses_3"]);
    assert.equal(list.complete, true);
});

test("listSessions reports an incomplete list at exactly the limit", async (t) => {
    const full = Array.from({length: 2000}, (_, i) => session(i));
    scriptFetch(t, [{body: full}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    const list = await api.listSessions();
    assert.equal(list.sessions.length, 2000);
    assert.equal(list.complete, false);
});

test("listSessions unwraps the data envelope and tolerates a null body", async (t) => {
    scriptFetch(t, [{body: {data: [session(7)]}}, {body: null}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    const wrapped = await api.listSessions();
    assert.equal(wrapped.sessions.length, 1);
    assert.equal(wrapped.complete, true);
    const empty = await api.listSessions();
    assert.deepEqual(empty, {sessions: [], complete: true});
});

// --- ping -----------------------------------------------------------------

test("ping issues the smallest list read and ignores the body", async (t) => {
    const urls = scriptFetch(t, [{body: [session(1)]}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    assert.equal(await api.ping(), undefined);
    assert.deepEqual(urls, ["http://127.0.0.1:4096/api/session?limit=1"]);
});

test("ping rejects with the HTTP status when the backend refuses", async (t) => {
    scriptFetch(t, [{status: 401, body: {error: "unauthorized"}}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:stale");
    await assert.rejects(api.ping(), (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.equal((e as {status?: number}).status, 401);
        return true;
    });
});

// --- info -----------------------------------------------------------------

test("info reads the backend's own version report", async (t) => {
    scriptFetch(t, [{body: {version: "2.0.11", pid: 1}}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    assert.deepEqual(await api.info(), {version: "2.0.11", pid: 1});
});

// --- web search providers (the host-specific registry) ---------------------

test("listWebSearchProviders unwraps the {location, data} reply and passes an empty list through", async (t) => {
    // The first reply is the server's warmup answer; the adapter must not
    // retry, drop or synthesize anything — the caller owns the re-check.
    const urls = scriptFetch(t, [
        {body: {location: {directory: "/home/me/proj"}, data: []}},
        {body: {location: {directory: "/home/me/proj"}, data: [{id: "exa", name: "Exa"}, {id: "tavily", name: "Tavily"}]}},
    ]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    assert.deepEqual(await api.listWebSearchProviders(), []);
    assert.deepEqual(await api.listWebSearchProviders(), [{id: "exa", name: "Exa"}, {id: "tavily", name: "Tavily"}]);
    assert.deepEqual(urls, [
        "http://127.0.0.1:4096/api/websearch/provider",
        "http://127.0.0.1:4096/api/websearch/provider",
    ]);
});

test("listWebSearchProviders falls back to an empty list when the reply carries no data", async (t) => {
    scriptFetch(t, [{body: {location: {directory: "/home/me/proj"}}}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    assert.deepEqual(await api.listWebSearchProviders(), []);
});

// --- one integration (the Extensions pane resolves an MCP server's OAuth method here) ---

test("getIntegration unwraps the {location, data} reply and addresses the id in the path", async (t) => {
    // A remote MCP server registers an integration at runtime (id
    // `mcp_<hash>`, one oauth method) — the shape below is curl-verified on
    // v2.0.11.
    const urls = scriptFetch(t, [
        {
            body: {
                location: {directory: "/home/me/proj"},
                data: {
                    id: "mcp_071f612f9d7abc20",
                    name: "sentry",
                    metadata: {source: "mcp"},
                    methods: [{id: "mcp_071f612f9d7abc20", type: "oauth", label: "sentry"}],
                    connections: [],
                },
            },
        },
    ]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    const info = await api.getIntegration("mcp_071f612f9d7abc20");
    assert.equal(info.name, "sentry");
    assert.deepEqual(info.methods.map((method) => method.type), ["oauth"]);
    assert.deepEqual(urls, ["http://127.0.0.1:4096/api/integration/mcp_071f612f9d7abc20"]);
});

test("getIntegration rejects when the reply carries no data", async (t) => {
    scriptFetch(t, [{body: {location: {directory: "/home/me/proj"}}}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    await assert.rejects(api.getIntegration("mcp_missing"), /integration mcp_missing/);
});

test("getIntegration surfaces the HTTP status of a missing integration", async (t) => {
    scriptFetch(t, [{status: 404, body: {error: "Integration not found: mcp_gone"}}]);
    const api = new OpenCodeBackend("http://127.0.0.1:4096", "Basic opencode:x");
    await assert.rejects(api.getIntegration("mcp_gone"), (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.equal((e as {status?: number}).status, 404);
        return true;
    });
});
