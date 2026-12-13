import assert from "node:assert/strict";
import {test} from "node:test";
import {
    CODE_BLOCK_MAX_LINES,
    countCodeLines,
    formatCodeLanguageLabel,
    formatLineNumbers,
    highlightWithEngine,
    MAX_HIGHLIGHT_CHARS,
    MAX_HIGHLIGHT_LINES,
    resolveHighlightLanguage,
    shouldHighlightCode,
    type HighlightEngine,
    type HighlightHastNode,
} from "./codeHighlightSupport.ts";

test("formatCodeLanguageLabel normalizes common language identifiers", () => {
    assert.equal(formatCodeLanguageLabel("ts"), "TypeScript");
    assert.equal(formatCodeLanguageLabel("TypeScript"), "TypeScript");
    assert.equal(formatCodeLanguageLabel("tsx"), "TSX");
    assert.equal(formatCodeLanguageLabel("js"), "JavaScript");
    assert.equal(formatCodeLanguageLabel("py"), "Python");
    assert.equal(formatCodeLanguageLabel("rs"), "Rust");
    assert.equal(formatCodeLanguageLabel("cpp"), "C++");
    assert.equal(formatCodeLanguageLabel("c++"), "C++");
    assert.equal(formatCodeLanguageLabel("cs"), "C#");
    assert.equal(formatCodeLanguageLabel("sh"), "Shell");
    assert.equal(formatCodeLanguageLabel("bash"), "Bash");
    assert.equal(formatCodeLanguageLabel("jsonc"), "JSONC");
    assert.equal(formatCodeLanguageLabel("yml"), "YAML");
    assert.equal(formatCodeLanguageLabel("dockerfile"), "Dockerfile");
    assert.equal(formatCodeLanguageLabel("ets"), "ArkTS");
});

test("formatCodeLanguageLabel returns null for empty or plain-text tags", () => {
    assert.equal(formatCodeLanguageLabel(null), null);
    assert.equal(formatCodeLanguageLabel(""), null);
    assert.equal(formatCodeLanguageLabel("   "), null);
    assert.equal(formatCodeLanguageLabel("text"), null);
    assert.equal(formatCodeLanguageLabel("txt"), null);
    assert.equal(formatCodeLanguageLabel("plaintext"), null);
    assert.equal(formatCodeLanguageLabel("PLAIN"), null);
});

test("formatCodeLanguageLabel preserves unknown language tags verbatim", () => {
    assert.equal(formatCodeLanguageLabel("glsl"), "glsl");
    assert.equal(formatCodeLanguageLabel("  WGSL  "), "WGSL");
});

test("resolveHighlightLanguage matches registered names and alias fallbacks", () => {
    const registered = new Set(["typescript", "javascript", "bash", "json", "ini", "cpp", "xml", "rust"]);
    const has = (lang: string) => registered.has(lang);

    assert.equal(resolveHighlightLanguage("typescript", has), "typescript");
    assert.equal(resolveHighlightLanguage("tsx", has), "typescript");
    assert.equal(resolveHighlightLanguage("JSX", has), "javascript");
    assert.equal(resolveHighlightLanguage("zsh", has), "bash");
    assert.equal(resolveHighlightLanguage("jsonc", has), "json");
    assert.equal(resolveHighlightLanguage("toml", has), "ini");
    assert.equal(resolveHighlightLanguage("c++", has), "cpp");
    assert.equal(resolveHighlightLanguage("svelte", has), "xml");
    assert.equal(resolveHighlightLanguage("rs", has), "rust");
    assert.equal(resolveHighlightLanguage("arkts", has), "typescript");
});

test("resolveHighlightLanguage skips empty, plain-text, and unregistered languages", () => {
    const has = (lang: string) => lang === "typescript";

    assert.equal(resolveHighlightLanguage(null, has), null);
    assert.equal(resolveHighlightLanguage("", has), null);
    assert.equal(resolveHighlightLanguage("plaintext", has), null);
    assert.equal(resolveHighlightLanguage("txt", has), null);
    assert.equal(resolveHighlightLanguage("unknownlang", has), null);
});

test("countCodeLines and formatLineNumbers handle empty, single and multi-line code", () => {
    assert.equal(countCodeLines(""), 0);
    assert.equal(countCodeLines("const a = 1;"), 1);
    assert.equal(countCodeLines("a\nb\nc"), 3);
    assert.equal(countCodeLines("a\n".repeat(CODE_BLOCK_MAX_LINES) + "last"), CODE_BLOCK_MAX_LINES + 1);

    assert.equal(formatLineNumbers(0), "");
    assert.equal(formatLineNumbers(1), "1");
    assert.equal(formatLineNumbers(3), "1\n2\n3");
});

test("shouldHighlightCode enforces character and line bounds", () => {
    assert.equal(shouldHighlightCode(""), false);
    assert.equal(shouldHighlightCode("const a = 1;"), true);
    assert.equal(shouldHighlightCode("a".repeat(MAX_HIGHLIGHT_CHARS)), true);
    assert.equal(shouldHighlightCode("a".repeat(MAX_HIGHLIGHT_CHARS + 1)), false);
    assert.equal(shouldHighlightCode("x\n".repeat(MAX_HIGHLIGHT_LINES - 1) + "x"), true);
    assert.equal(shouldHighlightCode("x\n".repeat(MAX_HIGHLIGHT_LINES) + "x"), false);
});

test("highlightWithEngine delegates to registered language and degrades safely", () => {
    const calls: Array<{lang: string; value: string}> = [];
    const sampleNodes: HighlightHastNode[] = [
        {type: "element", tagName: "span", properties: {className: ["hljs-keyword"]}, children: [{type: "text", value: "const"}]},
        {type: "text", value: " a = 1;"},
    ];
    const engine: HighlightEngine = {
        registered: (lang) => lang === "typescript",
        highlight: (lang, value) => {
            calls.push({lang, value});
            return {children: sampleNodes};
        },
    };

    assert.deepEqual(highlightWithEngine("const a = 1;", "tsx", engine), sampleNodes);
    assert.deepEqual(calls, [{lang: "typescript", value: "const a = 1;"}]);

    // Plain or unregistered languages never invoke highlight().
    assert.equal(highlightWithEngine("hello", null, engine), null);
    assert.equal(highlightWithEngine("hello", "plaintext", engine), null);
    assert.equal(highlightWithEngine("hello", "brainfuck", engine), null);
    assert.equal(calls.length, 1);

    // Engine failures fall back to null instead of throwing.
    const failingEngine: HighlightEngine = {
        registered: () => true,
        highlight: () => {
            throw new Error("boom");
        },
    };
    assert.equal(highlightWithEngine("const a = 1;", "typescript", failingEngine), null);
});
