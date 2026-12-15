import {isAssistantMessage, isUserMessage, type ChatMessage} from "../../backend/types.ts";
import {FENCE_CLOSE, FENCE_OPEN} from "./markdownBlocks.ts";
import {normalizeMathDelimiters} from "./markdownMath.ts";
import {isMermaidLanguage} from "./mermaidSupport.ts";

/**
 * Transcript render-weight budget (pure) — the sizing rule behind
 * ChatView's render window. Node-tested in renderWeight.test.ts.
 *
 * The window used to be a fixed entry count (60). A count says nothing
 * about what an entry costs to mount: an assistant message of forty
 * formulas or five Mermaid diagrams costs far more than a one-line reply,
 * and sixty heavy entries froze the view on open — the formulas render
 * synchronously inside the markdown parse, and every diagram takes a slot
 * on the renderer's serial queue with DOM measurement behind it. So the
 * window is sized by WEIGHT instead:
 *
 * - `messageRenderWeight` estimates one transcript entry's bulk-mount
 *   cost from its content: formulas, diagrams, code lines, text volume.
 * - `windowStartByWeight` walks back from the tail and admits entries
 *   until the accumulated weight would exceed a budget.
 *
 * What this does NOT bound: a single heavy entry. The window decides how
 * many entries mount at once, it never splits one — a message that alone
 * carries a hundred formulas still mounts whole (chunk-level deferral
 * inside Markdown.tsx is the same estimate-vs-real-height risk as the
 * reverted content-visibility / virtual-list attempts, see
 * useTranscriptScroll.ts). What the budget does for such an entry: it
 * exceeds a whole step by itself, so a scroll-up expansion admits it
 * ALONE, never stacked with other heavy entries.
 *
 * Weights are only evaluated when the window is (re)sized — on first
 * mount and on scroll-up expansion — never per streaming frame, and
 * `windowStartByWeight` consults them lazily, so opening a long session
 * prices only the entries it admits.
 */

// --- Weights (render-cost points per unit) ---
// INITIAL CALIBRATION: order-of-magnitude estimates, not measurements.
// Tune here after profiling a real formula- or diagram-heavy session.

/** Weight of one transcript entry, before any content. */
export const WEIGHT_ENTRY = 1;
/** Text volume: one point per 2000 characters (the markdown parse). */
export const WEIGHT_PER_CHAR = 1 / 2000;
/** One tool / reasoning part — a folded card whose body mounts lazily. */
export const WEIGHT_PART = 0.5;
/** One inline formula (`$…$`). */
export const WEIGHT_INLINE_MATH = 1;
/** One display formula (`$$…$$`) — the display layout costs several
 *  times an inline one. */
export const WEIGHT_BLOCK_MATH = 3;
/** One Mermaid diagram: a render on the serial queue, DOM measurement
 *  behind it. */
export const WEIGHT_MERMAID = 25;
/** Code volume: one point per 200 fenced-code lines. */
export const WEIGHT_CODE_LINE = 1 / 200;

// --- Window sizing ---

/** The weight a freshly opened transcript may mount in one go. */
export const RENDER_BUDGET = 120;
/** The weight one scroll-up expansion adds. */
export const RENDER_BUDGET_STEP = 120;
/** A freshly sized window always holds at least this many entries (one
 *  question-answer pair), whatever they weigh. */
export const RENDER_MIN_ENTRIES = 2;
/** Entry cap for one sizing pass — an explicit guard, independent of the
 *  weight constants, against a session of near-weightless entries
 *  mounting hundreds at once. */
export const RENDER_MAX_ENTRIES = 120;
/** When no more entries than this remain above the window, the next
 *  older page is fetched — network prefetch only; it never changes what
 *  mounts. */
export const RENDER_PREFETCH_ENTRIES = 60;

/** Characters whose presence makes a text worth scanning. Prose with
 *  none of them is priced by length alone. */
const SCAN_TRIGGER = /[$`\\]/;

/** The language a fence declares: the first word of its info string. */
function fenceLanguage(line: string, markerEnd: number): string | null {
    const word = line.slice(markerEnd).trim().split(/\s+/)[0];
    return word ? word : null;
}

/** Estimate what one markdown TEXT costs to mount: its volume, its
 * formulas (inline and display, in either delimiter syntax), its Mermaid
 * diagrams and its fenced-code lines. Code is never mistaken for math —
 * fenced blocks and inline code spans pass unscanned, their `$` and
 * backslashes are content. */
export function textRenderWeight(text: string): number {
    let weight = text.length * WEIGHT_PER_CHAR;
    if (!SCAN_TRIGGER.test(text)) return weight;
    // LaTeX's own delimiters (`\(…\)`, `\[…\]`) fold into the dollar
    // forms first (markdownMath.ts) so those formulas count too. Only a
    // backslash can carry them, so the normalization is skipped otherwise.
    const scanned = text.includes("\\") ? normalizeMathDelimiters(text) : text;

    let fence: {marker: string; length: number; mermaid: boolean} | null = null;
    const prose: string[] = [];
    for (const line of scanned.split("\n")) {
        if (fence) {
            const close = FENCE_CLOSE.exec(line);
            if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
                fence = null;
            } else if (!fence.mermaid) {
                weight += WEIGHT_CODE_LINE;
            }
            continue;
        }
        const open = FENCE_OPEN.exec(line);
        if (open) {
            const mermaid = isMermaidLanguage(fenceLanguage(line, open[0].length));
            if (mermaid) weight += WEIGHT_MERMAID;
            fence = {marker: open[1][0], length: open[1].length, mermaid};
            continue;
        }
        prose.push(line.replace(/`[^`]*`/g, ""));
    }

    // `$$` pairs are display formulas; the single `$` left over pair up
    // as inline ones. An odd count (a truncated formula mid-stream) prices
    // as the half-written formula it is.
    const dollars = prose.join("\n");
    const display = (dollars.match(/\$\$/g)?.length ?? 0) / 2;
    const inline = (dollars.replace(/\$\$/g, "").match(/\$/g)?.length ?? 0) / 2;
    return weight + display * WEIGHT_BLOCK_MATH + inline * WEIGHT_INLINE_MATH;
}

/** Estimate what one transcript entry costs to mount (see
 *  {@link textRenderWeight} for the text terms). Every non-text part is
 *  one folded card. */
export function messageRenderWeight(m: ChatMessage): number {
    if (isUserMessage(m)) return WEIGHT_ENTRY + m.text.length * WEIGHT_PER_CHAR;
    if (!isAssistantMessage(m)) return WEIGHT_ENTRY;
    let weight = WEIGHT_ENTRY;
    for (const part of m.content) {
        weight += part.type === "text" ? textRenderWeight(part.text) : WEIGHT_PART;
    }
    return weight;
}

/** Stable identity of one transcript entry for the render window's
 *  anchor — the same rule TranscriptList keys a message row by: a user
 *  message keeps its `localKey` across the optimistic→server id swap, so
 *  an anchor sitting on a bubble being adopted never goes missing. */
export function transcriptEntryKey(m: ChatMessage): string {
    return isUserMessage(m) ? m.localKey ?? m.id : m.id;
}

/** Where a weight-budgeted window starts. Walking back from index
 *  `from`: the first `min` entries are admitted whatever they weigh,
 *  further entries while the accumulated weight stays within `budget`,
 *  and at most `max` entries in total. `weightAt` is consulted lazily —
 *  only for the entries the walk actually looks at. */
export function windowStartByWeight(
    length: number,
    weightAt: (index: number) => number,
    from: number,
    budget: number,
    min: number,
    max: number,
): number {
    let start = Math.min(Math.max(from, 0), length);
    let taken = 0;
    let total = 0;
    while (taken < min && taken < max && start > 0) {
        total += weightAt(--start);
        taken++;
    }
    while (taken < max && start > 0) {
        const next = weightAt(start - 1);
        if (total + next > budget) break;
        total += next;
        start--;
        taken++;
    }
    return start;
}
