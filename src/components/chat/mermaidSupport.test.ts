import assert from "node:assert/strict";
import {test} from "node:test";
import {
    clampMermaidZoom,
    createMermaidCache,
    isMermaidLanguage,
    mermaidCacheKey,
    normalizeMermaidError,
    parseSvgDimensions,
} from "./mermaidSupport.ts";

test("isMermaidLanguage matches mermaid case-insensitively and rejects others", () => {
    assert.equal(isMermaidLanguage("mermaid"), true);
    assert.equal(isMermaidLanguage("Mermaid"), true);
    assert.equal(isMermaidLanguage("MERMAID"), true);
    assert.equal(isMermaidLanguage("ts"), false);
    assert.equal(isMermaidLanguage("mermaid-extra"), false);
    assert.equal(isMermaidLanguage(""), false);
    assert.equal(isMermaidLanguage(null), false);
});

test("mermaidCacheKey separates dark and light themes for identical code", () => {
    const light = mermaidCacheKey("graph TD\nA-->B", false);
    const dark = mermaidCacheKey("graph TD\nA-->B", true);
    assert.notEqual(light, dark);
});

test("createMermaidCache evicts the least-recently-used entry past limit", () => {
    const cache = createMermaidCache(2);
    cache.set("a", "<svg>a</svg>");
    cache.set("b", "<svg>b</svg>");
    assert.equal(cache.size(), 2);

    // Touch "a" so "b" becomes the oldest entry.
    assert.equal(cache.get("a"), "<svg>a</svg>");
    cache.set("c", "<svg>c</svg>");

    assert.equal(cache.size(), 2);
    assert.equal(cache.get("b"), undefined);
    assert.equal(cache.get("a"), "<svg>a</svg>");
    assert.equal(cache.get("c"), "<svg>c</svg>");

    // Updating an existing key replaces its value without growing size.
    cache.set("a", "<svg>a2</svg>");
    assert.equal(cache.size(), 2);
    assert.equal(cache.get("a"), "<svg>a2</svg>");

    cache.clear();
    assert.equal(cache.size(), 0);
});

test("parseSvgDimensions reads viewBox first, then numeric width/height", () => {
    assert.deepEqual(
        parseSvgDimensions('<svg id="m1" width="100%" viewBox="0 0 640 320.5"><g/></svg>'),
        {width: 640, height: 320.5},
    );
    assert.deepEqual(
        parseSvgDimensions('<svg viewBox="-8, -8, 400, 200"></svg>'),
        {width: 400, height: 200},
    );
    assert.deepEqual(
        parseSvgDimensions('<svg width="300px" height="150"></svg>'),
        {width: 300, height: 150},
    );
    // Percentage dimensions without viewBox cannot determine natural pixels.
    assert.equal(parseSvgDimensions('<svg width="100%" height="100%"></svg>'), null);
    assert.equal(parseSvgDimensions('<svg viewBox="0 0 0 100"></svg>'), null);
    assert.equal(parseSvgDimensions("<div>not an svg</div>"), null);
});

test("normalizeMermaidError extracts the first meaningful line and caps length", () => {
    assert.equal(
        normalizeMermaidError(new Error("\n  Parse error on line 2:\n  A -->\n  Expecting NODE")),
        "Parse error on line 2:",
    );
    assert.equal(normalizeMermaidError({str: "Lexical error on line 1"}), "Lexical error on line 1");
    assert.equal(normalizeMermaidError("  Syntax error  "), "Syntax error");
    assert.equal(normalizeMermaidError(null), "");

    const long = "x".repeat(300);
    const out = normalizeMermaidError(long);
    assert.equal(out.length, 240);
    assert.equal(out.endsWith("…"), true);
});

test("clampMermaidZoom keeps zoom within bounds and avoids float noise", () => {
    assert.equal(clampMermaidZoom(0.1), 0.5);
    assert.equal(clampMermaidZoom(5), 3);
    assert.equal(clampMermaidZoom(1.25), 1.25);
    assert.equal(clampMermaidZoom(Number.NaN), 1);
});
