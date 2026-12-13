import {debug, warn} from "@tauri-apps/plugin-log";
import {
    createMermaidCache,
    MERMAID_FONT_FAMILY,
    mermaidCacheKey,
    normalizeMermaidError,
} from "./mermaidSupport.ts";

/**
 * Lazy Mermaid rendering engine.
 *
 * Key invariants:
 * - Dynamic `import("mermaid")` keeps the library out of the initial
 *   bundle until a conversation actually contains a ```mermaid fence.
 * - `mermaid.initialize()` mutates module-global config, so all
 *   initialize+render calls run through one serial queue — concurrent
 *   blocks or theme switches can never cross-contaminate each other.
 * - `securityLevel: "strict"` + `suppressErrorRendering: true` ensure
 *   untrusted AI diagrams cannot execute scripts and failed parses do
 *   not append leftover "Syntax error" SVGs into `document.body`.
 * - An in-memory LRU cache keyed by `(theme, source)` lets history
 *   remounts and session switches paint synchronously on frame 1.
 */

type MermaidModule = typeof import("mermaid")["default"];
type MermaidTheme = "default" | "dark";

const svgCache = createMermaidCache();

let mermaidPromise: Promise<MermaidModule> | null = null;
let configuredTheme: MermaidTheme | null = null;
let renderSeq = 0;
let renderChain: Promise<void> = Promise.resolve();

function loadMermaid(): Promise<MermaidModule> {
    if (!mermaidPromise) {
        mermaidPromise = import("mermaid")
            .then((mod) => mod.default)
            .catch((e) => {
                // Allow a later render attempt to retry module loading.
                mermaidPromise = null;
                warn(`mermaid: failed to load module: ${e}`).catch(() => {});
                throw e;
            });
    }
    return mermaidPromise;
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = renderChain.then(task, task);
    // Keep the chain settled regardless of individual diagram failures.
    renderChain = next.then(() => undefined, () => undefined);
    return next;
}

/** Synchronous cache lookup — lets MermaidBlock initialize with an
 * already-rendered SVG when remounting history or switching sessions. */
export function peekCachedMermaid(code: string, dark: boolean): string | null {
    return svgCache.get(mermaidCacheKey(code, dark)) ?? null;
}

/** Render Mermaid source to a sanitized SVG string for the given theme. */
export function renderMermaid(
    code: string,
    dark: boolean,
    options?: {quiet?: boolean},
): Promise<string> {
    const key = mermaidCacheKey(code, dark);
    const cached = svgCache.get(key);
    if (cached !== undefined) return Promise.resolve(cached);

    return enqueue(async () => {
        const hit = svgCache.get(key);
        if (hit !== undefined) return hit;

        const mermaid = await loadMermaid();
        const theme: MermaidTheme = dark ? "dark" : "default";
        if (configuredTheme !== theme) {
            mermaid.initialize({
                startOnLoad: false,
                securityLevel: "strict",
                suppressErrorRendering: true,
                theme,
                fontFamily: MERMAID_FONT_FAMILY,
                // Silence Mermaid's own console logger (AGENTS.md §3.5).
                logLevel: 5,
            });
            configuredTheme = theme;
        }

        const id = `lum-mmd-${++renderSeq}`;
        try {
            const {svg} = await mermaid.render(id, code);
            svgCache.set(key, svg);
            return svg;
        } catch (err) {
            // Belt-and-braces cleanup in case an internal render path
            // leaves a temporary node behind despite suppressErrorRendering.
            if (typeof document !== "undefined") {
                document.getElementById(`d${id}`)?.remove();
            }
            if (!options?.quiet) {
                const summary = normalizeMermaidError(err);
                debug(`mermaid: render failed: ${summary || err}`).catch(() => {});
            }
            throw err;
        }
    });
}
