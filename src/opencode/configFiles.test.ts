import test from "node:test";
import assert from "node:assert/strict";
import {OpenCodeBackend} from "../backend/opencode/index.ts";
import {updateGlobalConfig} from "./configFiles.ts";

/**
 * `updateGlobalConfig` — the locked read→merge→write every global-config
 * editor shares (custom providers, the web-search field). The api is a
 * REAL adapter instance with the three methods the write touches
 * overridden: the module takes the concrete handle, and the fake stays
 * compiler-checked against its real signatures (the
 * sessionWhitelistSync.test.ts pattern). plugin-log's calls reject
 * harmlessly in node (guarded at the call site).
 */

function fakeApi(opts: {
    /** Config entries the server lists; defaults to one global document. */
    entries?: unknown[];
    /** The document's current text; null = the file does not exist. */
    content?: string | null;
    /** Make fs/read throw (any non-404 failure). */
    readThrow?: boolean;
    /** Make fs/write throw. */
    writeThrow?: boolean;
} = {}): {api: OpenCodeBackend; writes: string[]; content: () => string | null} {
    const writes: string[] = [];
    let content = opts.content ?? null;
    // A REAL adapter instance with the three methods overridden (a plain
    // object would not satisfy the concrete handle the module takes).
    const api = Object.assign(
        new OpenCodeBackend("http://opencode.test", "Basic opencode:x"),
        {
            listConfigEntries: async () => opts.entries ?? [{type: "document", path: "/cfg/opencode.json"}],
            readTextFile: async () => {
                if (opts.readThrow) throw new Error("read failed");
                return content;
            },
            writeTextFile: async (_path: string, text: string) => {
                if (opts.writeThrow) throw new Error("write failed");
                content = text;
                writes.push(text);
            },
        },
    );
    return {api, writes, content: () => content};
}

const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;

test("updateGlobalConfig writes the built text to the global document and reports success", async () => {
    const {api, writes, content} = fakeApi({content: JSON.stringify({model: "a/b"})});
    const seen: string[] = [];
    const result = await updateGlobalConfig(api, (fresh) => {
        seen.push(fresh);
        return JSON.stringify({...parse(fresh), websearch: false});
    }, "test");
    assert.equal(result, null);
    // The builder runs on the text read INSIDE the lock — the document as
    // it is now, not a copy the caller read earlier.
    assert.deepEqual(seen, [JSON.stringify({model: "a/b"})]);
    assert.deepEqual(writes, [JSON.stringify({model: "a/b", websearch: false})]);
    assert.deepEqual(parse(content()!), {model: "a/b", websearch: false});
});

test("updateGlobalConfig hands an absent file to the builder as an empty string", async () => {
    const {api, writes} = fakeApi({content: null});
    const result = await updateGlobalConfig(api, (fresh) => {
        assert.equal(fresh, "");
        return JSON.stringify({websearch: {provider: "tavily"}});
    }, "test");
    assert.equal(result, null);
    assert.deepEqual(writes, [JSON.stringify({websearch: {provider: "tavily"}})]);
});

test("updateGlobalConfig writes nothing when the builder refuses (null = JSONC)", async () => {
    const original = JSON.stringify({model: "a/b"});
    const {api, writes, content} = fakeApi({content: original});
    const result = await updateGlobalConfig(api, () => null, "test");
    assert.equal(result, "jsonc");
    assert.deepEqual(writes, []);
    assert.equal(content(), original);
});

test("updateGlobalConfig writes nothing when the server lists no config location", async () => {
    const {api, writes} = fakeApi({entries: [], content: "{}"});
    const result = await updateGlobalConfig(api, () => "{\"x\":1}", "test");
    // The vanished-target refusal rides the existing "jsonc" class — the
    // document is not ours to rewrite either way.
    assert.equal(result, "jsonc");
    assert.deepEqual(writes, []);
});

test("updateGlobalConfig never writes over a document it failed to read", async () => {
    // A failed read must not read as "absent": rewriting on that
    // assumption would clobber a config we could not see.
    const {api, writes} = fakeApi({readThrow: true});
    const result = await updateGlobalConfig(api, () => "{\"x\":1}", "test");
    assert.equal(result, "io");
    assert.deepEqual(writes, []);
});

test("updateGlobalConfig reports a failed write and a throwing builder as io", async () => {
    const unwritable = fakeApi({content: "{}", writeThrow: true});
    assert.equal(await updateGlobalConfig(unwritable.api, () => "{}", "test"), "io");

    const {api, writes} = fakeApi({content: "{}"});
    const result = await updateGlobalConfig(api, () => {
        throw new Error("merge exploded");
    }, "test");
    assert.equal(result, "io");
    assert.deepEqual(writes, []);
});

test("updateGlobalConfig serializes concurrent writers: each builds on the previous write", async () => {
    const {api, writes, content} = fakeApi({content: "{}"});
    const merge = (key: string, value: unknown) => async () =>
        updateGlobalConfig(api, (fresh) => JSON.stringify({...parse(fresh), [key]: value}), key);
    const results = await Promise.all([merge("first", 1)(), merge("second", 2)(), merge("third", 3)()]);
    assert.deepEqual(results, [null, null, null]);
    assert.deepEqual(writes.length, 3);
    // The last writer saw BOTH earlier writes — no read→merge→write pair
    // interleaved with another's.
    assert.deepEqual(parse(content()!), {first: 1, second: 2, third: 3});
    assert.deepEqual(writes.map((text) => Object.keys(parse(text))), [["first"], ["first", "second"], ["first", "second", "third"]]);
});
