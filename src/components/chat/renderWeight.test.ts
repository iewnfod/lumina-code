import assert from "node:assert/strict";
import {test} from "node:test";
import type {ChatAssistantMessage, ChatMessage, ChatUserMessage} from "../../backend/types.ts";
import {
    messageRenderWeight,
    textRenderWeight,
    transcriptEntryKey,
    WEIGHT_BLOCK_MATH,
    WEIGHT_CODE_LINE,
    WEIGHT_ENTRY,
    WEIGHT_INLINE_MATH,
    WEIGHT_MERMAID,
    WEIGHT_PART,
    WEIGHT_PER_CHAR,
    windowStartByWeight,
} from "./renderWeight.ts";

/** Text-volume weight of a string — the baseline every content term is
 *  asserted on top of. Computed by the module's own expression, so float
 *  rounding never turns an equality into a flake. */
function volume(text: string): number {
    return text.length * WEIGHT_PER_CHAR;
}

/** Window start over a plain weight array, from the tail. */
function startOf(
    weights: number[],
    budget: number,
    min = 0,
    max = Number.POSITIVE_INFINITY,
    from = weights.length,
): number {
    return windowStartByWeight(weights.length, (i) => weights[i] ?? 0, from, budget, min, max);
}

function user(id: string, text = "hi", localKey?: string): ChatUserMessage {
    return {id, type: "user", text, ...(localKey ? {localKey} : {})};
}

function assistant(id: string, content: ChatAssistantMessage["content"]): ChatAssistantMessage {
    return {id, type: "assistant", content};
}

// --- textRenderWeight ---

test("prose without formulas, code or backslashes is priced by length alone", () => {
    const text = "Just a paragraph of plain prose.\n\nAnd another one.";
    assert.equal(textRenderWeight(text), volume(text));
});

test("backslashes alone (markdown escapes) trigger the scan but add no cost", () => {
    const text = "a \\* b \\_ c \\\\ d";
    assert.equal(textRenderWeight(text), volume(text));
});

test("inline formulas count one inline unit each", () => {
    const text = "x $a$ y $b$ z";
    assert.equal(textRenderWeight(text), volume(text) + 2 * WEIGHT_INLINE_MATH);
});

test("display formulas count one display unit each, across lines or on one line", () => {
    assert.equal(textRenderWeight("$$\nx^2\n$$"), volume("$$\nx^2\n$$") + WEIGHT_BLOCK_MATH);
    assert.equal(textRenderWeight("$$x$$"), volume("$$x$$") + WEIGHT_BLOCK_MATH);
});

test("display and inline formulas are told apart in one text", () => {
    const text = "$$x$$ and $y$";
    assert.equal(textRenderWeight(text), volume(text) + WEIGHT_BLOCK_MATH + WEIGHT_INLINE_MATH);
});

test("an odd dollar count prices a truncated formula as half-written", () => {
    const text = "$a$ and $b";
    assert.equal(textRenderWeight(text), volume(text) + 1.5 * WEIGHT_INLINE_MATH);
});

test("fenced code is priced per content line; the fence lines themselves are free", () => {
    const text = "```js\nconst a = 1;\nconst b = 2;\n```";
    assert.equal(textRenderWeight(text), volume(text) + 2 * WEIGHT_CODE_LINE);
});

test("dollars inside a fenced block are content, never formulas", () => {
    const text = "```\n$a$ $b$\n$$\n```";
    assert.equal(textRenderWeight(text), volume(text) + 2 * WEIGHT_CODE_LINE);
});

test("an unclosed fence keeps pricing its tail as code", () => {
    const text = "```\n$x$\nstill open";
    assert.equal(textRenderWeight(text), volume(text) + 2 * WEIGHT_CODE_LINE);
});

test("tilde fences behave like backtick fences", () => {
    const text = "~~~\n$x$\n~~~";
    assert.equal(textRenderWeight(text), volume(text) + WEIGHT_CODE_LINE);
});

test("a mermaid fence is one diagram — its lines are not code and its dollars not math", () => {
    const text = "```mermaid\ngraph TD\nA-->B\n```";
    assert.equal(textRenderWeight(text), volume(text) + WEIGHT_MERMAID);
    const decorated = "```Mermaid\nA[$$x$$]\n```";
    assert.equal(textRenderWeight(decorated), volume(decorated) + WEIGHT_MERMAID);
});

test("dollars inside inline code are content, never formulas", () => {
    const text = "cost `$5` or `$$` here";
    assert.equal(textRenderWeight(text), volume(text));
});

test("LaTeX's own delimiters count as formulas after normalization", () => {
    const inline = "\\(x\\)";
    assert.equal(textRenderWeight(inline), volume(inline) + WEIGHT_INLINE_MATH);
    const display = "\\[\nx\n\\]";
    assert.equal(textRenderWeight(display), volume(display) + WEIGHT_BLOCK_MATH);
});

test("LaTeX delimiters inside inline code stay untouched", () => {
    const text = "literal `\\(x\\)` here";
    assert.equal(textRenderWeight(text), volume(text));
});

test("a blank line inside display math does not split the formula", () => {
    const text = "$$\na = b\n\nc = d\n$$";
    assert.equal(textRenderWeight(text), volume(text) + WEIGHT_BLOCK_MATH);
});

// --- messageRenderWeight ---

test("a user message is the entry weight plus its text volume", () => {
    assert.equal(messageRenderWeight(user("u", "hello")), WEIGHT_ENTRY + volume("hello"));
});

test("a model-switch marker carries the bare entry weight", () => {
    const marker: ChatMessage = {id: "m", type: "model-switched", model: {id: "x", providerID: "p"}};
    assert.equal(messageRenderWeight(marker), WEIGHT_ENTRY);
});

test("an assistant message sums its text parts and charges each activity part once", () => {
    const message = assistant("a", [
        {type: "text", text: "$x$"},
        {type: "reasoning", text: "thinking " + ".".repeat(4000)},
        {type: "tool", id: "t", name: "bash", state: {status: "completed"}},
        {type: "text", text: "$$\ny\n$$"},
    ]);
    const expected =
        WEIGHT_ENTRY
        + volume("$x$") + WEIGHT_INLINE_MATH
        + WEIGHT_PART
        + WEIGHT_PART
        + volume("$$\ny\n$$") + WEIGHT_BLOCK_MATH;
    assert.equal(messageRenderWeight(message), expected);
});

test("an activity-only message is still heavier than an empty one", () => {
    const empty = assistant("e", []);
    const tools = assistant("t", [
        {type: "tool", id: "t1", name: "read", state: {status: "completed"}},
        {type: "tool", id: "t2", name: "grep", state: {status: "completed"}},
    ]);
    assert.equal(messageRenderWeight(empty), WEIGHT_ENTRY);
    assert.equal(messageRenderWeight(tools), WEIGHT_ENTRY + 2 * WEIGHT_PART);
});

// --- transcriptEntryKey ---

test("a user message keys by localKey, falling back to its id", () => {
    assert.equal(transcriptEntryKey(user("srv_1", "hi", "local-1")), "local-1");
    assert.equal(transcriptEntryKey(user("srv_1")), "srv_1");
    assert.equal(transcriptEntryKey(assistant("as_1", [])), "as_1");
});

// --- windowStartByWeight ---

test("entries within the budget are all admitted", () => {
    assert.equal(startOf([1, 1, 1], 10), 0);
});

test("the walk stops before an entry that would exceed the budget", () => {
    // tail (1) admitted; the 5 would make 6 > 3 → stop.
    assert.equal(startOf([1, 1, 5, 1], 3), 3);
    // 1 + 5 = 6 and 6 + 1 = 7 both fit; the last 1 would make 8 > 7.
    assert.equal(startOf([1, 1, 5, 1], 7), 1);
});

test("the budget boundary is inclusive", () => {
    assert.equal(startOf([1, 1, 1], 3), 0);
    assert.equal(startOf([1, 1, 1], 2), 1);
});

test("min entries are admitted whatever they weigh", () => {
    assert.equal(startOf([100, 100, 100], 10, 2), 1);
    assert.equal(startOf([100, 100, 100], 10, 5), 0);
});

test("max caps the window even inside the budget", () => {
    assert.equal(startOf([1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 100, 0, 3), 7);
});

test("max also bounds the min guarantee", () => {
    assert.equal(startOf([100, 100, 100, 100], 0, 5, 2), 2);
});

test("an empty transcript yields an empty window", () => {
    assert.equal(startOf([], 120, 2, 120), 0);
});

test("a session of over-budget entries admits only the min guarantee", () => {
    // five diagrams per entry ≈ 126 points: one entry exceeds a whole step.
    const heavy = Array.from({length: 10}, () => 126);
    assert.equal(startOf(heavy, 120, 2), 8);
});

test("an expansion from a given start advances at least one entry, budgeted", () => {
    const weights = [100, 100, 100, 1, 1];
    // window starts at 3; the next entry (100) fits the step alone, the
    // one after would not → exactly one entry admitted.
    assert.equal(startOf(weights, 120, 1, 120, 3), 2);
    // light entries: three more fit within a budget of 3.
    assert.equal(startOf([1, 1, 1, 5], 3, 1, 120, 3), 0);
});

test("an expansion that cannot advance (already at the top) stays put", () => {
    assert.equal(startOf([1, 1, 1], 120, 1, 120, 0), 0);
});

test("a from beyond the length is clamped to the tail", () => {
    assert.equal(startOf([1, 1, 1], 100, 0, 120, 10), 0);
});

test("weights are consulted lazily — only the entries the walk looks at", () => {
    const weights = [1000, 1000, 100, 1];
    const consulted: number[] = [];
    const start = windowStartByWeight(
        weights.length,
        (i) => {
            consulted.push(i);
            return weights[i] ?? 0;
        },
        weights.length,
        120,
        0,
        10,
    );
    assert.equal(start, 2);
    assert.deepEqual(consulted, [3, 2, 1]);
});

test("the calibration sizes typical sessions as intended", () => {
    /** Entries a fresh window admits from a long session where every
     *  entry weighs the same. */
    const admitted = (entryWeight: number): number => {
        const weights = Array.from({length: 200}, () => entryWeight);
        return weights.length - startOf(weights, 120);
    };

    // A typical turn: a short user message + an assistant reply of ~1500
    // characters with three tool calls. The initial budget holds roughly
    // the old 60-entry window.
    const turn =
        messageRenderWeight(user("u", "please continue")) +
        messageRenderWeight(
            assistant("a", [
                {type: "text", text: "x".repeat(1500)},
                {type: "tool", id: "t1", name: "read", state: {status: "completed"}},
                {type: "tool", id: "t2", name: "edit", state: {status: "completed"}},
                {type: "tool", id: "t3", name: "bash", state: {status: "completed"}},
            ]),
        );
    const typical = admitted(turn / 2);
    assert.ok(typical >= 44 && typical <= 70, `typical session admits ${typical} entries`);

    // A formula-heavy reply (10 inline + 3 display) shrinks the window
    // to a handful of entries.
    const formulaTurn = messageRenderWeight(
        assistant("f", [{type: "text", text: "$a$ ".repeat(10) + "$$x$$\n\n".repeat(3)}]),
    );
    const formula = admitted(formulaTurn);
    assert.ok(formula >= 4 && formula <= 8, `formula session admits ${formula} entries`);

    // A diagram-heavy reply (five diagrams) is admitted one entry per
    // expansion step (the step's one-entry guarantee), never two.
    const diagramTurn = messageRenderWeight(
        assistant("d", [{type: "text", text: "```mermaid\ngraph TD\nA-->B\n```\n\n".repeat(5)}]),
    );
    assert.ok(diagramTurn > 120, `a five-diagram reply weighs ${diagramTurn}`);
    assert.equal(startOf(Array.from({length: 20}, () => diagramTurn), 120, 1, 120, 10), 9);
});
