import {test} from "node:test";
import assert from "node:assert/strict";
import {
    BUILTIN_BROWSER_DENY_RULE,
    browserEnabledOf,
    builtinBrowserRuleCurrent,
    freshConfigWithToolsPlugin,
    withBrowserEnabled,
    judgeLevelOf,
    JUDGE_LEVELS,
    LUMINA_DAILY_AGENT_ID,
    LUMINA_JUDGE_AGENT_ID,
    luminaDailyAgentMissing,
    luminaJudgeAgentCurrent,
    luminaJudgeAgentMissing,
    luminaToolsEntryPresent,
    luminaToolsPluginPath,
    managedCommandsCurrent,
    MANAGED_COMMAND_MARK,
    mcpCommandTemplate,
    mergeLuminaToolsPlugin,
    pluginCommandTemplate,
    readLuminaToolsOptions,
    visionCapableModels,
    withSystemPrompt,
    type JudgeLevel,
    type LuminaToolsOptions,
} from "./toolPluginConfig.ts";

const PATH = "/home/me/.config/opencode/plugins/lumina-tools";
const CFG = "/home/me/.config/opencode/opencode.json";
const OPTS = {vision: {model: "zhipuai-coding-plan/glm-5.3-flash"}};

test("merge adds the plugin entry and the vision agent to a fresh-ish config", () => {
    const raw = JSON.stringify({$schema: "https://opencode.ai/config.json", model: "openai/gpt"});
    const out = mergeLuminaToolsPlugin(raw, PATH, OPTS, CFG);
    assert.notEqual(out, null);
    const root = JSON.parse(out!);
    assert.deepEqual(root.plugins, [{package: PATH, options: OPTS}]);
    assert.equal(root.model, "openai/gpt"); // untouched
    assert.equal(root.agents["lumina-vision"].hidden, true);
    assert.deepEqual(root.agents["lumina-vision"].permissions, [
        {action: "*", resource: "*", effect: "deny"},
    ]);
});

test("merge preserves foreign plugins entries and foreign agents", () => {
    const raw = JSON.stringify({
        plugins: ["some-pkg", {package: "/elsewhere/other", options: {x: 1}}],
        agents: {"my-own": {name: "Mine"}},
    });
    const out = mergeLuminaToolsPlugin(raw, PATH, OPTS, CFG)!;
    const root = JSON.parse(out);
    assert.equal(root.plugins.length, 3);
    assert.deepEqual(root.plugins[0], "some-pkg");
    assert.deepEqual(root.plugins[1], {package: "/elsewhere/other", options: {x: 1}});
    assert.deepEqual(root.agents["my-own"], {name: "Mine"});
    assert.ok(root.agents["lumina-vision"]);
});

test("merge replaces our previous entry (no duplicates) on re-save", () => {
    const first = mergeLuminaToolsPlugin("{}", PATH, OPTS, CFG)!;
    const second = mergeLuminaToolsPlugin(
        first,
        PATH,
        {vision: {model: "deepseek/deepseek-flash"}},
        CFG,
    )!;
    const root = JSON.parse(second);
    assert.equal(root.plugins.length, 1);
    assert.equal(root.plugins[0].options.vision.model, "deepseek/deepseek-flash");
});

test("empty options keep the entry (plan_mode is always-on) but drop the vision agent", () => {
    const raw = JSON.stringify({
        plugins: [{package: PATH, options: OPTS}, "some-pkg"],
        agents: {"lumina-vision": {name: "V"}, keep: {name: "K"}},
    });
    const out = mergeLuminaToolsPlugin(raw, PATH, {}, CFG)!;
    const root = JSON.parse(out);
    assert.deepEqual(root.plugins, [{package: PATH, options: {}}, "some-pkg"]);
    assert.equal("lumina-vision" in root.agents, false);
    assert.ok(root.agents.keep);
    // The daily agent is always-on — written with the plugin, not an option.
    assert.ok(root.agents[LUMINA_DAILY_AGENT_ID]);
});

test("lumina-daily agent: primary mode, compact system, bash denied", () => {
    const root = JSON.parse(mergeLuminaToolsPlugin("{}", PATH, {}, CFG)!);
    const daily = root.agents[LUMINA_DAILY_AGENT_ID];
    assert.equal(daily.mode, "primary");
    assert.equal(daily.hidden, undefined);
    assert.equal(typeof daily.system, "string");
    // Tool gating rides deny rules (v2.0.11 has no agent.tools map).
    assert.deepEqual(daily.permissions, [{action: "bash", resource: "*", effect: "deny"}]);
    // Re-merge keeps exactly one entry (no duplicates, no drift).
    const again = JSON.parse(mergeLuminaToolsPlugin(JSON.stringify(root), PATH, {}, CFG)!);
    assert.deepEqual(again.agents[LUMINA_DAILY_AGENT_ID], daily);
});

test("no options means an empty options object, not a dropped entry", () => {
    const root = JSON.parse(mergeLuminaToolsPlugin("{}", PATH, {}, CFG)!);
    assert.deepEqual(root.plugins, [{package: PATH, options: {}}]);
});

test("merge refuses JSONC and malformed sections", () => {
    assert.equal(mergeLuminaToolsPlugin("{// comment\n}", PATH, OPTS, CFG), null);
    assert.equal(mergeLuminaToolsPlugin('{"plugins": "nope"}', PATH, OPTS, CFG), null);
    assert.equal(mergeLuminaToolsPlugin('{"agents": []}', PATH, OPTS, CFG), null);
});

test("readLuminaToolsOptions reads back our entry only", () => {
    const raw = JSON.stringify({
        plugins: [{package: "/elsewhere/other"}, {package: PATH, options: OPTS}],
    });
    assert.deepEqual(readLuminaToolsOptions(raw, PATH), OPTS);
    assert.deepEqual(readLuminaToolsOptions("{}", PATH), {});
    assert.equal(readLuminaToolsOptions("not json", PATH), null);
});

test("fresh config carries schema and entry; empty options keep the entry", () => {
    const root = JSON.parse(freshConfigWithToolsPlugin(PATH, OPTS, CFG));
    assert.equal(root.$schema, "https://opencode.ai/config.json");
    assert.deepEqual(root.plugins, [{package: PATH, options: OPTS}]);
    assert.ok(root.agents["lumina-vision"]);
    assert.ok(root.agents[LUMINA_DAILY_AGENT_ID]);
    const bare = JSON.parse(freshConfigWithToolsPlugin(PATH, {}, CFG));
    assert.deepEqual(bare.plugins, [{package: PATH, options: {}}]);
    // No vision agent without a model, but the daily agent persists.
    assert.equal("lumina-vision" in bare.agents, false);
    assert.ok(bare.agents[LUMINA_DAILY_AGENT_ID]);
});

test("luminaToolsEntryPresent distinguishes an absent entry from empty options", () => {
    const present = JSON.stringify({plugins: [{package: PATH, options: {}}]});
    const absent = JSON.stringify({plugins: ["some-pkg"]});
    assert.equal(luminaToolsEntryPresent(present, PATH), true);
    assert.equal(luminaToolsEntryPresent(absent, PATH), false);
    assert.equal(luminaToolsEntryPresent("{}", PATH), false);
    assert.equal(luminaToolsEntryPresent("not json", PATH), false);
});

test("luminaToolsPluginPath joins without doubling slashes", () => {
    assert.equal(
        luminaToolsPluginPath("/home/me/.config/opencode/"),
        "/home/me/.config/opencode/plugins/lumina-tools",
    );
});

test("withSystemPrompt sets the trimmed prompt and clears on empty", () => {
    assert.deepEqual(withSystemPrompt({}, "  Be terse.  "), {systemPrompt: "Be terse."});
    // Existing per-tool options ride along untouched.
    assert.deepEqual(withSystemPrompt({vision: {model: "a/b"}}, " hi "), {
        vision: {model: "a/b"},
        systemPrompt: "hi",
    });
    // Whitespace-only clears the field entirely (absent = off).
    assert.deepEqual(withSystemPrompt({systemPrompt: "old", vision: {model: "a/b"}}, " \n "), {
        vision: {model: "a/b"},
    });
    assert.deepEqual(withSystemPrompt({}, ""), {});
});

test("systemPrompt round-trips through merge/read and survives vision re-saves", () => {
    const withPrompt = withSystemPrompt(OPTS, "Always answer in Chinese.");
    const raw = mergeLuminaToolsPlugin("{}", PATH, withPrompt, CFG)!;
    assert.deepEqual(readLuminaToolsOptions(raw, PATH), {
        vision: OPTS.vision,
        systemPrompt: "Always answer in Chinese.",
    });
    // A vision-only re-save that spreads the read-back options keeps the
    // plugin-level field (the Tools tab's contract).
    const current = readLuminaToolsOptions(raw, PATH)!;
    const resaved = mergeLuminaToolsPlugin(raw, PATH, {...current, vision: {model: "x/y"}}, CFG)!;
    assert.equal(JSON.parse(resaved).plugins[0].options.systemPrompt, "Always answer in Chinese.");
    // Clearing it (empty save) drops the field but keeps the entry.
    const cleared = mergeLuminaToolsPlugin(raw, PATH, withSystemPrompt(current, ""), CFG)!;
    const root = JSON.parse(cleared);
    assert.equal("systemPrompt" in root.plugins[0].options, false);
    assert.equal(root.plugins[0].options.vision.model, "zhipuai-coding-plan/glm-5.3-flash");
});

test("luminaDailyAgentMissing detects the upgrade path", () => {
    const withAgent = mergeLuminaToolsPlugin("{}", PATH, OPTS, CFG)!;
    assert.equal(luminaDailyAgentMissing(withAgent), false);
    // The pre-daily config shape (entry + agents with only vision).
    assert.equal(luminaDailyAgentMissing('{"agents": {"lumina-vision": {}}}'), true);
    assert.equal(luminaDailyAgentMissing('{"agents": []}'), true); // wrong shape = missing
    assert.equal(luminaDailyAgentMissing("{}"), true); // no agents section
});

test("tool_output default is planted once and never overrides the user's", () => {
    const planted = JSON.parse(mergeLuminaToolsPlugin("{}", PATH, OPTS, CFG)!);
    assert.deepEqual(planted.tool_output, {max_lines: 2000, max_bytes: 65536});
    // A user's own ceiling survives every re-merge.
    const custom = mergeLuminaToolsPlugin(
        JSON.stringify({tool_output: {max_lines: 10}}),
        PATH,
        OPTS,
        CFG,
    )!;
    assert.deepEqual(JSON.parse(custom).tool_output, {max_lines: 10});
    // A wrong-shaped value (array) is replaced by the default.
    const broken = JSON.parse(mergeLuminaToolsPlugin('{"tool_output": []}', PATH, OPTS, CFG)!);
    assert.deepEqual(broken.tool_output, {max_lines: 2000, max_bytes: 65536});
});

test("visionCapableModels filters on image input with catalog hygiene", () => {
    const models = [
        {providerID: "a", modelID: "text-only", capabilities: {input: ["text"]}},
        {providerID: "a", modelID: "vision", capabilities: {input: ["text", "image"]}},
        {providerID: "a", modelID: "no-caps"},
        {providerID: "a", modelID: "off", capabilities: {input: ["text", "image"]}, enabled: false},
        {providerID: "a", modelID: "old", capabilities: {input: ["text", "image"]}, status: "deprecated"},
    ];
    assert.deepEqual(
        visionCapableModels(models).map((m) => m.modelID),
        ["vision"],
    );
});

// --- managed slash commands (/mcp, /plugin) ------------------------------

test("command templates bake the config path, marker, cat block and $ARGUMENTS", () => {
    for (const template of [mcpCommandTemplate(CFG), pluginCommandTemplate(CFG)]) {
        assert.ok(template.startsWith(MANAGED_COMMAND_MARK));
        assert.ok(template.includes("!`cat '" + CFG + "'`")); // live-config snapshot block
        assert.ok(template.includes(CFG)); // instructions name the exact path
        assert.ok(template.trimEnd().endsWith("$ARGUMENTS"));
        assert.ok(template.includes("Never run any `opencode` command")); // the no-CLI rule
    }
});

test("merge plants the managed commands and foreign commands survive", () => {
    const raw = JSON.stringify({commands: {"mine": {template: "user's own"}}});
    const out = mergeLuminaToolsPlugin(raw, PATH, OPTS, CFG)!;
    const root = JSON.parse(out);
    assert.equal(root.commands.mine.template, "user's own"); // untouched
    assert.equal(root.commands.mcp.description, "添加或管理 MCP 服务器");
    assert.equal(root.commands.plugin.description, "添加或管理插件");
    assert.equal(root.commands.mcp.template, mcpCommandTemplate(CFG));
    assert.equal(root.commands.plugin.template, pluginCommandTemplate(CFG));
    // A fresh config carries them too.
    const fresh = JSON.parse(freshConfigWithToolsPlugin(PATH, OPTS, CFG));
    assert.ok(fresh.commands.mcp.template.startsWith(MANAGED_COMMAND_MARK));
});

test("a user-defined same-name command is respected, ours is updated", () => {
    const userMcp = JSON.stringify({
        commands: {mcp: {template: "my own mcp helper: $ARGUMENTS"}},
    });
    const out = JSON.parse(mergeLuminaToolsPlugin(userMcp, PATH, OPTS, CFG)!);
    assert.equal(out.commands.mcp.template, "my own mcp helper: $ARGUMENTS"); // never touched
    assert.ok(out.commands.plugin.template.startsWith(MANAGED_COMMAND_MARK)); // still planted
    // A STALE managed entry (our mark, older wording) is refreshed in place.
    const stale = JSON.stringify({
        commands: {mcp: {template: MANAGED_COMMAND_MARK + "\nold wording"}},
    });
    const refreshed = JSON.parse(mergeLuminaToolsPlugin(stale, PATH, OPTS, CFG)!);
    assert.equal(refreshed.commands.mcp.template, mcpCommandTemplate(CFG));
});

test("merge refuses a malformed commands section", () => {
    assert.equal(mergeLuminaToolsPlugin('{"commands": []}', PATH, OPTS, CFG), null);
    assert.equal(mergeLuminaToolsPlugin('{"commands": "nope"}', PATH, OPTS, CFG), null);
});

test("managedCommandsCurrent detects missing, stale and current states", () => {
    const current = mergeLuminaToolsPlugin("{}", PATH, OPTS, CFG)!;
    assert.equal(managedCommandsCurrent(current, CFG), true);
    // Missing one of the two.
    const onlyMcp = JSON.stringify({
        commands: {mcp: {template: mcpCommandTemplate(CFG)}},
    });
    assert.equal(managedCommandsCurrent(onlyMcp, CFG), false);
    // Stale wording under our mark.
    const stale = JSON.stringify({
        commands: {
            mcp: {template: MANAGED_COMMAND_MARK + "\nold"},
            plugin: {template: pluginCommandTemplate(CFG)},
        },
    });
    assert.equal(managedCommandsCurrent(stale, CFG), false);
    // Different config path → different baked template → stale.
    assert.equal(managedCommandsCurrent(current, "/other/path/opencode.json"), false);
    // Unreadable / wrong-shaped.
    assert.equal(managedCommandsCurrent("not json", CFG), false);
    assert.equal(managedCommandsCurrent('{"commands": []}', CFG), false);
});

// --- Permission judge (L2 AI permission evaluation) --------------------------

test("judge agent: planted when its model is configured, removed when not", () => {
    const withJudge = mergeLuminaToolsPlugin("{}", PATH, {permissionJudge: {model: "x/flash"}}, CFG)!;
    let root = JSON.parse(withJudge);
    const agent = root.agents[LUMINA_JUDGE_AGENT_ID];
    assert.ok(agent);
    assert.equal(agent.hidden, true);
    assert.equal(agent.mode, "subagent");
    assert.equal(agent.steps, 1);
    assert.deepEqual(agent.permissions, [{action: "*", resource: "*", effect: "deny"}]);
    // The two speed/schema knobs: hard token ceiling + zero temperature,
    // via the per-agent request body override.
    assert.deepEqual(agent.request, {body: {max_tokens: 300, temperature: 0}});
    assert.ok(typeof agent.system === "string" && agent.system.includes("minified JSON"));

    const without = mergeLuminaToolsPlugin(withJudge, PATH, {}, CFG)!;
    root = JSON.parse(without);
    assert.equal(LUMINA_JUDGE_AGENT_ID in root.agents, false);
});

test("judge agent: options round-trip through readLuminaToolsOptions", () => {
    const out = mergeLuminaToolsPlugin("{}", PATH, {permissionJudge: {model: "x/flash"}}, CFG)!;
    const opts = readLuminaToolsOptions(out, PATH);
    assert.ok(opts !== null);
    assert.deepEqual(opts!.permissionJudge, {model: "x/flash"});
});

test("luminaJudgeAgentMissing: only flags when the model is configured and the agent is absent", () => {
    const withBoth = mergeLuminaToolsPlugin("{}", PATH, {permissionJudge: {model: "x/flash"}}, CFG)!;
    assert.equal(luminaJudgeAgentMissing(withBoth, {permissionJudge: {model: "x/flash"}}), false);
    // Model configured but the agents section lost the entry (an
    // options-unchanged upgrade path).
    assert.equal(luminaJudgeAgentMissing("{}", {permissionJudge: {model: "x/flash"}}), true);
    assert.equal(luminaJudgeAgentMissing(withBoth, {}), false);
    assert.equal(luminaJudgeAgentMissing("not json", {permissionJudge: {model: "x/flash"}}), false);
});

test("luminaJudgeAgentCurrent: a stale judge agent definition triggers the refresh", () => {
    const options: LuminaToolsOptions = {permissionJudge: {model: "x/flash"}};
    const withCurrent = mergeLuminaToolsPlugin("{}", PATH, options, CFG)!;
    assert.equal(luminaJudgeAgentCurrent(withCurrent, options), true);
    // The agent entry drifted (a hand edit or an older app's wording):
    const drifted = JSON.parse(withCurrent);
    drifted.agents[LUMINA_JUDGE_AGENT_ID].system = "old wording";
    assert.equal(luminaJudgeAgentCurrent(JSON.stringify(drifted), options), false);
    // Absent / unreadable → not current.
    assert.equal(luminaJudgeAgentCurrent("{}", options), false);
    assert.equal(luminaJudgeAgentCurrent("not json", options), false);
});

// --- The high-risk level --------------------------------------------------------

const STANDARD_OPTIONS: LuminaToolsOptions = {permissionJudge: {model: "x/flash"}};
const AGGRESSIVE_OPTIONS: LuminaToolsOptions = {permissionJudge: {model: "x/flash", level: "aggressive"}};

function judgeAgentOf(configText: string): Record<string, unknown> {
    return JSON.parse(configText).agents[LUMINA_JUDGE_AGENT_ID] as Record<string, unknown>;
}

test("judgeLevelOf: absent or unknown reads as standard", () => {
    assert.deepEqual([...JUDGE_LEVELS], ["standard", "aggressive"]);
    assert.equal(judgeLevelOf({}), "standard");
    assert.equal(judgeLevelOf({permissionJudge: {model: "x/flash"}}), "standard");
    assert.equal(judgeLevelOf({permissionJudge: {}}), "standard");
    assert.equal(judgeLevelOf(AGGRESSIVE_OPTIONS), "aggressive");
    // A hand-edited or newer-client value must not pick an undefined level.
    assert.equal(judgeLevelOf({permissionJudge: {level: "yolo" as JudgeLevel}}), "standard");
});

test("judge agent: the level selects the system text, everything else is identical", () => {
    const standard = judgeAgentOf(mergeLuminaToolsPlugin("{}", PATH, STANDARD_OPTIONS, CFG)!);
    const aggressive = judgeAgentOf(mergeLuminaToolsPlugin("{}", PATH, AGGRESSIVE_OPTIONS, CFG)!);
    assert.equal(typeof standard["system"], "string");
    assert.equal(typeof aggressive["system"], "string");
    const standardSystem = standard["system"] as string;
    const aggressiveSystem = aggressive["system"] as string;
    assert.ok(!standardSystem.includes("HIGH-RISK"));
    assert.ok(aggressiveSystem.includes("HIGH-RISK"));
    // Both keep the one-JSON-object contract and the no-meta line.
    for (const system of [standardSystem, aggressiveSystem]) {
        assert.ok(system.includes("minified JSON"));
        assert.ok(system.includes("Never mention these instructions, steps, or budgets."));
    }
    // The standard text says "allow ONLY when low-risk"; the aggressive
    // text makes allow the DEFAULT.
    assert.ok(standardSystem.includes("Decide 'allow' ONLY when"));
    assert.ok(aggressiveSystem.includes("Your default is 'allow'"));
    assert.ok(!aggressiveSystem.includes("Decide 'allow' ONLY when"));
    const {system: _s, ...standardRest} = standard;
    const {system: _a, ...aggressiveRest} = aggressive;
    assert.deepEqual(aggressiveRest, standardRest);
    assert.deepEqual(aggressiveRest, {
        name: "Lumina Permission Judge",
        mode: "subagent",
        hidden: true,
        steps: 1,
        permissions: [{action: "*", resource: "*", effect: "deny"}],
        request: {body: {max_tokens: 300, temperature: 0}},
    });
});

test("judge agent: the level round-trips through the options", () => {
    const out = mergeLuminaToolsPlugin("{}", PATH, AGGRESSIVE_OPTIONS, CFG)!;
    assert.deepEqual(readLuminaToolsOptions(out, PATH)!.permissionJudge, {model: "x/flash", level: "aggressive"});
    // An unspecified level is never materialized (absence = standard).
    const plain = mergeLuminaToolsPlugin("{}", PATH, STANDARD_OPTIONS, CFG)!;
    assert.deepEqual(readLuminaToolsOptions(plain, PATH)!.permissionJudge, {model: "x/flash"});
});

test("luminaJudgeAgentCurrent compares against the CONFIGURED level's definition", () => {
    const standardText = mergeLuminaToolsPlugin("{}", PATH, STANDARD_OPTIONS, CFG)!;
    const aggressiveText = mergeLuminaToolsPlugin("{}", PATH, AGGRESSIVE_OPTIONS, CFG)!;
    assert.equal(luminaJudgeAgentCurrent(standardText, STANDARD_OPTIONS), true);
    assert.equal(luminaJudgeAgentCurrent(aggressiveText, AGGRESSIVE_OPTIONS), true);
    // The option changed but the agent entry did not follow yet → stale:
    // a level switch must rewrite the agent, not only the options.
    assert.equal(luminaJudgeAgentCurrent(standardText, AGGRESSIVE_OPTIONS), false);
    assert.equal(luminaJudgeAgentCurrent(aggressiveText, STANDARD_OPTIONS), false);
    // An unconfigured judge never counts as stale (nothing to compare for).
    assert.equal(luminaJudgeAgentCurrent("{}", {}), false);
});

test("built-in browser tool set: on by default, the deny rule is written once and last", () => {
    const raw = JSON.stringify({
        permissions: [
            {action: "edit", resource: "*", effect: "allow"},
            {action: "browser", resource: "web/*", effect: "deny"},
        ],
    });
    const out = mergeLuminaToolsPlugin(raw, PATH, {}, CFG)!;
    const root = JSON.parse(out);
    // The user's own rules keep their order (a narrower browser rule is
    // theirs); ours is appended last.
    assert.deepEqual(root.permissions, [
        {action: "edit", resource: "*", effect: "allow"},
        {action: "browser", resource: "web/*", effect: "deny"},
        BUILTIN_BROWSER_DENY_RULE,
    ]);
    // Re-merge never duplicates it, even when a stale copy sat earlier.
    const duped = JSON.stringify({permissions: [BUILTIN_BROWSER_DENY_RULE, {action: "bash", resource: "*", effect: "allow"}]});
    const again = JSON.parse(mergeLuminaToolsPlugin(duped, PATH, {}, CFG)!);
    assert.deepEqual(again.permissions, [{action: "bash", resource: "*", effect: "allow"}, BUILTIN_BROWSER_DENY_RULE]);
    const fresh = JSON.parse(freshConfigWithToolsPlugin(PATH, {}, CFG));
    assert.deepEqual(fresh.permissions, [BUILTIN_BROWSER_DENY_RULE]);
});

test("built-in browser tool set: switching it off removes only our rule", () => {
    const off = {browser: {enabled: false}};
    const on = mergeLuminaToolsPlugin("{}", PATH, {}, CFG)!;
    const out = mergeLuminaToolsPlugin(on, PATH, off, CFG)!;
    const root = JSON.parse(out);
    // No `permissions: []` litter when nothing else is there …
    assert.equal("permissions" in root, false);
    // … while the rest of the write still happened.
    assert.deepEqual(root.plugins[0].options, off);
    assert.ok(root.agents[LUMINA_DAILY_AGENT_ID]);
    // A foreign browser rule survives the off-switch untouched.
    const foreign = JSON.stringify({
        permissions: [{action: "browser", resource: "x", effect: "deny"}, BUILTIN_BROWSER_DENY_RULE],
    });
    const kept = JSON.parse(mergeLuminaToolsPlugin(foreign, PATH, off, CFG)!);
    assert.deepEqual(kept.permissions, [{action: "browser", resource: "x", effect: "deny"}]);
});

test("built-in browser tool set: a non-array permissions section is left alone", () => {
    const raw = JSON.stringify({permissions: {deny: ["bash"]}});
    const out = mergeLuminaToolsPlugin(raw, PATH, {}, CFG);
    // The rule is skipped, the rest of the write proceeds.
    assert.notEqual(out, null);
    const root = JSON.parse(out!);
    assert.deepEqual(root.permissions, {deny: ["bash"]});
    assert.equal(root.plugins.length, 1);
});

test("builtinBrowserRuleCurrent: the rule's presence must match the option", () => {
    const on = mergeLuminaToolsPlugin("{}", PATH, {}, CFG)!;
    const off = mergeLuminaToolsPlugin("{}", PATH, {browser: {enabled: false}}, CFG)!;
    assert.equal(builtinBrowserRuleCurrent(on, {}), true);
    assert.equal(builtinBrowserRuleCurrent(off, {browser: {enabled: false}}), true);
    // A hand edit (or an older build) dropped the rule → stale.
    assert.equal(builtinBrowserRuleCurrent("{}", {}), false);
    // The option changed but the rule did not follow yet → stale.
    assert.equal(builtinBrowserRuleCurrent(on, {browser: {enabled: false}}), false);
    assert.equal(builtinBrowserRuleCurrent(off, {}), false);
    // A section we cannot write into never counts as stale; unreadable text does.
    assert.equal(builtinBrowserRuleCurrent('{"permissions": {"deny": []}}', {}), true);
    assert.equal(builtinBrowserRuleCurrent("not json", {}), false);
});

test("browserEnabledOf: absent reads as on; the option round-trips", () => {
    assert.equal(browserEnabledOf({}), true);
    assert.equal(browserEnabledOf({browser: {}}), true);
    assert.equal(browserEnabledOf({browser: {enabled: true}}), true);
    assert.equal(browserEnabledOf({browser: {enabled: false}}), false);
    const out = mergeLuminaToolsPlugin("{}", PATH, {browser: {enabled: false}}, CFG)!;
    assert.deepEqual(readLuminaToolsOptions(out, PATH), {browser: {enabled: false}});
});

test("withBrowserEnabled: on is stored as absence, off materializes; siblings survive", () => {
    const base = {vision: {model: "a/b"}, browser: {enabled: false}};
    // ON removes the field — the default never lands in the document.
    assert.deepEqual(withBrowserEnabled(base, true), {vision: {model: "a/b"}});
    // OFF writes exactly the opt-out.
    assert.deepEqual(withBrowserEnabled({vision: {model: "a/b"}}, false), {
        vision: {model: "a/b"},
        browser: {enabled: false},
    });
    // A copy: the input is never mutated.
    assert.deepEqual(base, {vision: {model: "a/b"}, browser: {enabled: false}});
});
