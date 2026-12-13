import test from "node:test";
import assert from "node:assert/strict";
import type {ModelInfo} from "../../backend/types.ts";
import type {IntegrationInfo, OpencodeConfigEntry} from "../../backend/opencode/index.ts";
import {
    DEFAULT_MODEL_OUTPUT,
    apiFormatId,
    customProviderDefs,
    customProviderText,
    filterIntegrations,
    formatContextLimit,
    freshConfigWithProvider,
    globalConfigTarget,
    mergeCustomProvider,
    modelSupportsImage,
    parseLimitInput,
    parseOAuthInstructions,
    providerAvatarColor,
    providerModels,
    readWebSearch,
    removeCustomProvider,
    validateCustomProvider,
    WEBSEARCH_RANDOM,
    writeWebSearch,
} from "./modelConfig.ts";

const def = {
    id: "my-custom",
    name: "My Custom (local)",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "http://127.0.0.1:9999/v1",
    models: [
        {id: "test-model", name: "Test Model"},
        {id: "bare-model"},
    ],
};

test("mergeCustomProvider creates the provider section in an empty config", () => {
    const out = mergeCustomProvider("{}", def);
    assert.equal(out, JSON.stringify({
        provider: {
            "my-custom": {
                npm: "@ai-sdk/openai-compatible",
                name: "My Custom (local)",
                options: {baseURL: "http://127.0.0.1:9999/v1"},
                models: {"test-model": {name: "Test Model"}, "bare-model": {}},
            },
        },
    }, null, 2));
});

test("mergeCustomProvider preserves unrelated fields and entries", () => {
    const raw = JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        theme: "dark",
        provider: {
            anthropic: {options: {baseURL: "https://proxy.example/v1"}},
            other: {npm: "@ai-sdk/openai-compatible", options: {baseURL: "http://x/v1"}, models: {m1: {}}},
        },
    });
    const out = mergeCustomProvider(raw, def);
    assert.ok(out);
    const parsed = JSON.parse(out) as Record<string, any>;
    assert.equal(parsed.theme, "dark");
    assert.equal(parsed.$schema, "https://opencode.ai/config.json");
    assert.deepEqual(parsed.provider.anthropic, {options: {baseURL: "https://proxy.example/v1"}});
    assert.deepEqual(parsed.provider.other.models, {m1: {}});
    assert.equal(parsed.provider["my-custom"].npm, "@ai-sdk/openai-compatible");
});

test("mergeCustomProvider overwrites an existing entry with the same id", () => {
    const first = mergeCustomProvider("{}", def)!;
    const second = mergeCustomProvider(first, {...def, name: "Renamed"})!;
    const parsed = JSON.parse(second) as Record<string, any>;
    assert.equal(parsed.provider["my-custom"].name, "Renamed");
    assert.equal(Object.keys(parsed.provider).length, 1);
});

test("mergeCustomProvider rejects JSONC (comments) instead of mangling it", () => {
    const jsonc = `{
  // my carefully commented config
  "provider": {"a": {"npm": "x"}}
}`;
    assert.equal(mergeCustomProvider(jsonc, def), null);
    assert.equal(removeCustomProvider(jsonc, "a"), null);
});

test("mergeCustomProvider rejects a non-object provider section", () => {
    assert.equal(mergeCustomProvider('{"provider": 5}', def), null);
});

test("removeCustomProvider drops the entry and cleans up an empty section", () => {
    const withEntry = mergeCustomProvider('{"theme":"dark"}', def)!;
    const removed = removeCustomProvider(withEntry, "my-custom")!;
    const parsed = JSON.parse(removed) as Record<string, unknown>;
    assert.equal("provider" in parsed, false);
    assert.equal(parsed.theme, "dark");
});

test("removeCustomProvider is a no-op for an absent id", () => {
    const raw = '{"provider":{"other":{"npm":"x"}}}';
    assert.equal(removeCustomProvider(raw, "missing"), raw);
});

test("customProviderDefs reads back only npm-carrying entries", () => {
    const raw = JSON.stringify({
        provider: {
            "my-custom": {
                npm: "@ai-sdk/openai-compatible",
                name: "My Custom",
                options: {baseURL: "http://127.0.0.1:9999/v1"},
                models: {"m1": {name: "M1"}, "m2": {}},
            },
            "anthropic": {options: {baseURL: "https://proxy/v1"}}, // override, not custom
            "broken": "not-an-object",
        },
    });
    assert.deepEqual(customProviderDefs(raw), [{
        id: "my-custom",
        name: "My Custom",
        npm: "@ai-sdk/openai-compatible",
        baseURL: "http://127.0.0.1:9999/v1",
        models: [{id: "m1", name: "M1"}, {id: "m2"}],
    }]);
    assert.deepEqual(customProviderDefs("not json"), []);
});

test("freshConfigWithProvider shapes a new document", () => {
    const parsed = JSON.parse(freshConfigWithProvider(def)) as Record<string, any>;
    assert.equal(parsed.$schema, "https://opencode.ai/config.json");
    assert.equal(parsed.provider["my-custom"].options.baseURL, def.baseURL);
});

test("globalConfigTarget resolves the first config entry", () => {
    const doc: OpencodeConfigEntry[] = [
        {type: "document", path: "/home/u/.config/opencode/opencode.json"},
        {type: "directory", path: "/home/u/.config/opencode"},
        {type: "directory", path: "/proj/.opencode"},
    ];
    assert.deepEqual(globalConfigTarget(doc), {
        directory: "/home/u/.config/opencode",
        file: "/home/u/.config/opencode/opencode.json",
        jsonc: false,
    });
});

test("globalConfigTarget handles the no-document case and flags jsonc", () => {
    const dirs: OpencodeConfigEntry[] = [{type: "directory", path: "/home/u/.config/opencode/"}];
    assert.deepEqual(globalConfigTarget(dirs), {
        directory: "/home/u/.config/opencode",
        file: "/home/u/.config/opencode/opencode.json",
        jsonc: false,
    });
    const jsoncDoc: OpencodeConfigEntry[] = [
        {type: "document", path: "/home/u/.config/opencode/opencode.jsonc"},
    ];
    assert.equal(globalConfigTarget(jsoncDoc)?.jsonc, true);
});

test("globalConfigTarget returns null for no entries", () => {
    assert.equal(globalConfigTarget([]), null);
});

function integration(id: string, name: string, connected: boolean): IntegrationInfo {
    return {
        id,
        name,
        methods: [{type: "key"}],
        connections: connected ? [{type: "credential", id: `c_${id}`, label: name}] : [],
    };
}

test("filterIntegrations matches name and id case-insensitively", () => {
    const list = [integration("anthropic", "Anthropic", false), integration("openai", "OpenAI", false)];
    assert.deepEqual(filterIntegrations(list, "anthro").map((i) => i.id), ["anthropic"]);
    assert.deepEqual(filterIntegrations(list, "OPENAI").map((i) => i.id), ["openai"]);
    assert.deepEqual(filterIntegrations(list, "").length, 2);
});

test("filterIntegrations sorts connected first, stably", () => {
    const list = [
        integration("aaa", "Aaa", false),
        integration("bbb", "Bbb", true),
        integration("ccc", "Ccc", false),
    ];
    assert.deepEqual(filterIntegrations(list, "").map((i) => i.id), ["bbb", "aaa", "ccc"]);
    // Query filtering applies before the connected-first sort.
    assert.deepEqual(filterIntegrations(list, "a").map((i) => i.id), ["aaa"]);
});

function model(providerID: string, modelID: string, extra: Partial<ModelInfo> = {}): ModelInfo {
    return {id: `${providerID}/${modelID}`, modelID, providerID, ...extra};
}

test("providerModels keeps only the provider's usable models, deduped and sorted", () => {
    const list = [
        model("b", "b1", {name: "B one"}),
        model("a", "zed", {name: "A zed"}),
        model("a", "mid"),
        model("a", "mid", {name: "A mid duplicate"}),
        model("a", "off", {enabled: false}),
        model("a", "old", {status: "deprecated"}),
    ];
    // Sorted by display name ("A zed" < "mid" case-insensitively); names
    // fall back to the model id; the first occurrence wins the dedupe.
    assert.deepEqual(providerModels(list, "a").map((m) => m.modelID), ["zed", "mid"]);
    assert.deepEqual(providerModels(list, "a").map((m) => m.name), ["A zed", undefined]);
});

test("providerModels is empty for unknown or inactive providers", () => {
    assert.deepEqual(providerModels([model("a", "a1")], "missing"), []);
    assert.deepEqual(providerModels([], "a"), []);
});

test("parseOAuthInstructions extracts the code from the xAI long form", () => {
    const out = parseOAuthInstructions(
        "Open https://auth.x.ai/activate on any device and enter code: WPWT-BMND",
    );
    assert.equal(out.code, "WPWT-BMND");
    assert.equal(out.text, "Open https://auth.x.ai/activate on any device");
});

test("parseOAuthInstructions extracts the code from the bare Copilot/Codex form", () => {
    assert.deepEqual(parseOAuthInstructions("Enter code: ABCD-1234"), {code: "ABCD-1234", text: ""});
    assert.deepEqual(parseOAuthInstructions("Enter code: LN2C-XM7M-9QPA"), {code: "LN2C-XM7M-9QPA", text: ""});
});

test("parseOAuthInstructions passes code-less instructions through untouched", () => {
    assert.deepEqual(
        parseOAuthInstructions("Complete Snowflake sign-in in your browser."),
        {code: null, text: "Complete Snowflake sign-in in your browser."},
    );
    assert.deepEqual(parseOAuthInstructions(""), {code: null, text: ""});
    // A phrase without a code-like token after it is prose, not a code.
    assert.deepEqual(
        parseOAuthInstructions("Authorize Example in your browser. This window will close automatically."),
        {code: null, text: "Authorize Example in your browser. This window will close automatically."},
    );
});

test("validateCustomProvider rejects missing fields, accepts a complete def", () => {
    assert.equal(validateCustomProvider(def), null);
    assert.equal(validateCustomProvider({...def, id: "not legal!"}), "fields");
    assert.equal(validateCustomProvider({...def, id: ""}), "fields");
    assert.equal(validateCustomProvider({...def, baseURL: "  "}), "fields");
    assert.equal(validateCustomProvider({...def, npm: ""}), "fields");
    assert.equal(validateCustomProvider({...def, models: [{id: "  ", name: ""}]}), "fields");
});

test("customProviderText builds fresh on absent config, merges otherwise", () => {
    assert.equal(customProviderText("", def), freshConfigWithProvider(def));
    const merged = customProviderText('{"provider":{}}', def);
    assert.equal(merged, mergeCustomProvider('{"provider":{}}', def));
    assert.notEqual(merged, null);
    // JSONC text (comments) is never rewritten — the merge refuses.
    assert.equal(customProviderText("{\"a\": 1} // c", def), mergeCustomProvider("{\"a\": 1} // c", def));
});

test("apiKey round-trips through options.apiKey", () => {
    const withKey = mergeCustomProvider("{}", {...def, apiKey: "sk-secret"})!;
    const parsed = JSON.parse(withKey) as Record<string, any>;
    assert.equal(parsed.provider["my-custom"].options.apiKey, "sk-secret");
    // Read-back picks the key up; a missing key leaves the field absent.
    assert.equal(customProviderDefs(withKey)[0].apiKey, "sk-secret");
    const withoutKey = mergeCustomProvider("{}", def)!;
    assert.equal("apiKey" in customProviderDefs(withoutKey)[0], false);
});

test("apiFormatId classifies the known packages, flags anything else custom", () => {
    assert.equal(apiFormatId("@ai-sdk/openai-compatible"), "openai");
    assert.equal(apiFormatId("@ai-sdk/anthropic"), "anthropic");
    assert.equal(apiFormatId("@ai-sdk/google"), "custom");
    assert.equal(apiFormatId(""), "custom");
});

test("formatContextLimit badges common context windows", () => {
    assert.equal(formatContextLimit(1_000_000), "1M");
    assert.equal(formatContextLimit(1_048_576), "1M");
    assert.equal(formatContextLimit(1_500_000), "1.5M");
    assert.equal(formatContextLimit(2_000_000), "2M");
    assert.equal(formatContextLimit(128_000), "128K");
    assert.equal(formatContextLimit(200_000), "200K");
    assert.equal(formatContextLimit(32_000), "32K");
    // No badge for unknown/absent/degenerate values.
    assert.equal(formatContextLimit(undefined), null);
    assert.equal(formatContextLimit(null), null);
    assert.equal(formatContextLimit(0), null);
    assert.equal(formatContextLimit(Number.NaN), null);
    assert.equal(formatContextLimit(-5), null);
});

test("providerAvatarColor is stable per id and theme-tuned", () => {
    const light = providerAvatarColor("bigmodel", false);
    const dark = providerAvatarColor("bigmodel", true);
    assert.match(light, /^hsl\(\d+ 58% 48%\)$/);
    assert.match(dark, /^hsl\(\d+ 38% 36%\)$/);
    assert.equal(providerAvatarColor("bigmodel", false), light);
    assert.notEqual(dark, light);
});

test("modelSupportsImage matches the image-input capability rule", () => {
    assert.equal(modelSupportsImage({capabilities: {input: ["text", "image"]}}), true);
    assert.equal(modelSupportsImage({capabilities: {input: ["text"]}}), false);
    assert.equal(modelSupportsImage({}), false);
    assert.equal(modelSupportsImage({capabilities: {}}), false);
});

const capableDef = {
    id: "my-custom",
    name: "My Custom (local)",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "http://127.0.0.1:9999/v1",
    models: [
        {id: "sighted", name: "Sighted", limit: {context: 200000, output: 8192}, vision: true},
        {id: "blind", limit: {context: 128000, output: 4096}, vision: false},
        {id: "untouched"},
    ],
};

test("model limit and vision serialize into limit + modalities shapes", () => {
    const parsed = JSON.parse(mergeCustomProvider("{}", capableDef)!) as Record<string, any>;
    const models = parsed.provider["my-custom"].models;
    assert.deepEqual(models.sighted, {name: "Sighted", limit: {context: 200000, output: 8192}, modalities: {input: ["text", "image"]}});
    assert.deepEqual(models.blind, {limit: {context: 128000, output: 4096}, modalities: {input: ["text"]}});
    // Untouched entries stay bare — nothing is invented for them.
    assert.deepEqual(models.untouched, {});
});

test("customProviderDefs reads limit and vision back (round-trip)", () => {
    const raw = mergeCustomProvider("{}", capableDef)!;
    assert.deepEqual(customProviderDefs(raw)[0].models, capableDef.models);
});

test("a hand-written limit missing output reads back as unset (self-heal)", () => {
    // The server drops the ENTIRE provider over such a limit (verified live
    // on v2.0.11) — reading it as unset means the next save drops the broken
    // key instead of preserving the poison.
    const raw = JSON.stringify({
        provider: {
            p: {
                npm: "@ai-sdk/openai-compatible",
                options: {baseURL: "http://x/v1"},
                models: {m: {name: "M", limit: {context: 64000}}},
            },
        },
    });
    assert.deepEqual(customProviderDefs(raw)[0].models, [{id: "m", name: "M"}]);
});

test("model limit parsing rejects non-numeric and non-positive pairs", () => {
    const raw = JSON.stringify({
        provider: {
            p: {
                npm: "@ai-sdk/openai-compatible",
                options: {baseURL: "http://x/v1"},
                models: {
                    a: {limit: {context: "200000", output: 100}},
                    b: {limit: {context: 0, output: 100}},
                    c: {limit: 5},
                    d: {limit: {context: 200000, output: 8192}},
                },
            },
        },
    });
    const models = customProviderDefs(raw)[0].models;
    assert.equal("limit" in models.find((m) => m.id === "a")!, false);
    assert.equal("limit" in models.find((m) => m.id === "b")!, false);
    assert.equal("limit" in models.find((m) => m.id === "c")!, false);
    assert.deepEqual(models.find((m) => m.id === "d")!.limit, {context: 200000, output: 8192});
});

test("modalities.input folds into the vision flag, absent modalities stays unset", () => {
    const raw = JSON.stringify({
        provider: {
            p: {
                npm: "@ai-sdk/anthropic",
                options: {baseURL: "http://x/v1"},
                models: {
                    on: {modalities: {input: ["text", "image"]}},
                    off: {modalities: {input: ["text"]}},
                    unset: {},
                    outputOnly: {modalities: {output: ["text"]}},
                },
            },
        },
    });
    const models = customProviderDefs(raw)[0].models;
    assert.equal(models.find((m) => m.id === "on")!.vision, true);
    assert.equal(models.find((m) => m.id === "off")!.vision, false);
    assert.equal("vision" in models.find((m) => m.id === "unset")!, false);
    // modalities without an input array is not a vision statement.
    assert.equal("vision" in models.find((m) => m.id === "outputOnly")!, false);
});

test("parseLimitInput maps editor strings onto the required pair", () => {
    // Blank / invalid context → no limit at all.
    assert.equal(parseLimitInput("", ""), null);
    assert.equal(parseLimitInput("  ", "4096"), null);
    assert.equal(parseLimitInput("abc", "4096"), null);
    assert.equal(parseLimitInput("-5", "4096"), null);
    assert.equal(parseLimitInput("1.5", "4096"), null);
    // Context alone adopts the documented default output.
    assert.deepEqual(parseLimitInput("200000", ""), {context: 200000, output: DEFAULT_MODEL_OUTPUT});
    assert.deepEqual(parseLimitInput(" 128000 ", "  "), {context: 128000, output: DEFAULT_MODEL_OUTPUT});
    // Both given → verbatim.
    assert.deepEqual(parseLimitInput("200000", "32768"), {context: 200000, output: 32768});
    // Output alone is meaningless without a context window.
    assert.equal(parseLimitInput("", "4096"), null);
});

// --- Web search (the server's built-in `websearch` tool; config field) ---

/** The raw config text with a given `websearch` value (undefined = absent). */
function withWebSearch(value: unknown): string {
    return JSON.stringify({$schema: "https://opencode.ai/config.json", ...(value === undefined ? {} : {websearch: value})});
}

test("readWebSearch reads every documented state of the field", () => {
    assert.deepEqual(readWebSearch(""), {state: "unset"});
    assert.deepEqual(readWebSearch("{}"), {state: "unset"});
    assert.deepEqual(readWebSearch(withWebSearch(undefined)), {state: "unset"});
    assert.deepEqual(readWebSearch(withWebSearch(false)), {state: "disabled"});
    assert.deepEqual(readWebSearch(withWebSearch({provider: "tavily"})), {state: "provider", id: "tavily"});
    // "random" is an ordinary provider id on the wire — the pane maps it
    // to its own row.
    assert.deepEqual(readWebSearch(withWebSearch({provider: WEBSEARCH_RANDOM})), {state: "provider", id: "random"});
});

test("readWebSearch reports shapes the server's schema rejects as invalid", () => {
    // v2.0.11 accepts `false | {provider: string}` only. The server treats
    // each of these as "no selection" — the pane shows the same state plus
    // a notice instead of silently rewriting the file.
    for (const value of [true, null, "tavily", [], {}, {provider: ""}, {provider: 7}, {providers: ["exa"]}]) {
        assert.deepEqual(readWebSearch(withWebSearch(value)), {state: "invalid"}, JSON.stringify(value));
    }
});

test("readWebSearch refuses text that is not plain JSON", () => {
    assert.equal(readWebSearch("{\n  // a JSONC comment\n}"), null);
    assert.equal(readWebSearch("not json"), null);
});

test("writeWebSearch writes the three documented values and preserves unrelated fields", () => {
    const raw = JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: "anthropic/claude-sonnet-5-5",
        provider: {"my-custom": {npm: "@ai-sdk/openai-compatible"}},
        plugins: ["a", {package: "/x/y", options: {vision: {model: "a/b"}}}],
    });
    const unrelated = (text: string) => {
        const parsed = JSON.parse(text) as Record<string, any>;
        return {schema: parsed.$schema, model: parsed.model, provider: parsed.provider, plugins: parsed.plugins};
    };

    const disabled = writeWebSearch(raw, {state: "disabled"})!;
    assert.deepEqual(JSON.parse(disabled).websearch, false);
    assert.deepEqual(unrelated(disabled), unrelated(raw));

    const picked = writeWebSearch(raw, {state: "provider", id: "tavily"})!;
    assert.deepEqual(JSON.parse(picked).websearch, {provider: "tavily"});
    assert.deepEqual(unrelated(picked), unrelated(raw));

    const automatic = writeWebSearch(raw, {state: "provider", id: WEBSEARCH_RANDOM})!;
    assert.deepEqual(JSON.parse(automatic).websearch, {provider: "random"});
});

test("writeWebSearch unset removes the field and replaces any previous value", () => {
    // Off → on with nothing to restore writes "unset": the field goes away
    // entirely, never `true` or `{}`.
    const off = writeWebSearch(withWebSearch(false), {state: "unset"})!;
    assert.equal("websearch" in JSON.parse(off), false);
    const picked = writeWebSearch(withWebSearch({provider: "exa"}), {state: "provider", id: "parallel"})!;
    assert.deepEqual(JSON.parse(picked).websearch, {provider: "parallel"});
    // An unrecognized hand-written value is replaced wholesale — no
    // leftover sub-key survives the rewrite.
    const healed = writeWebSearch(withWebSearch({provider: "exa", extra: 1}), {state: "provider", id: "exa"})!;
    assert.deepEqual(JSON.parse(healed).websearch, {provider: "exa"});
});

test("writeWebSearch creates the field in an absent or empty document", () => {
    // "" is the installer's "file does not exist yet" — it must read as an
    // empty document, not as unparseable text.
    const fromEmpty = writeWebSearch("", {state: "provider", id: "tavily"})!;
    assert.deepEqual(JSON.parse(fromEmpty), {websearch: {provider: "tavily"}});
    assert.equal(writeWebSearch("", {state: "unset"}), JSON.stringify({}, null, 2));
});

test("writeWebSearch refuses text that is not plain JSON", () => {
    assert.equal(writeWebSearch("{\n  // a JSONC comment\n}", {state: "disabled"}), null);
    assert.equal(writeWebSearch("not json", {state: "disabled"}), null);
});

test("web search reads back whatever writeWebSearch wrote", () => {
    const choices = [
        {state: "disabled"},
        {state: "provider", id: "tavily"},
        {state: "provider", id: WEBSEARCH_RANDOM},
    ] as const;
    for (const choice of choices) {
        assert.deepEqual(readWebSearch(writeWebSearch("{}", choice)!), choice);
    }
    assert.deepEqual(readWebSearch(writeWebSearch(withWebSearch(false), {state: "unset"})!), {state: "unset"});
});
