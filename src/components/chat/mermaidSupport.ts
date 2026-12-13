/**
 * Pure Mermaid support utilities (no React, no DOM) — language check,
 * bounded LRU SVG cache, natural-dimension parsing for the expanded
 * viewer, and concise error formatting. Node-tested in
 * mermaidSupport.test.ts.
 */

/** Font stack passed to mermaid.initialize — mirrors main.css's bundled
 * Noto Sans faces so SVG text measurement matches rendered glyphs
 * (including CJK labels on Linux WebKitGTK). */
export const MERMAID_FONT_FAMILY =
    '"Noto Sans", "Noto Sans SC", system-ui, -apple-system, sans-serif';

/** Streaming debounce delay before re-rendering a changing diagram. */
export const MERMAID_DEBOUNCE_MS = 350;

/** Max rendered SVG entries retained in memory across session switches. */
export const MERMAID_CACHE_LIMIT = 64;

export const MERMAID_ZOOM_MIN = 0.5;
export const MERMAID_ZOOM_MAX = 3;
export const MERMAID_ZOOM_STEP = 0.25;

/** Does a fenced-block language tag identify a Mermaid diagram? */
export function isMermaidLanguage(lang: string | null): boolean {
    return lang !== null && lang.toLowerCase() === "mermaid";
}

/** Cache key pairing diagram source with the active luminance theme. */
export function mermaidCacheKey(code: string, dark: boolean): string {
    return `${dark ? "d" : "l"}\0${code}`;
}

export interface MermaidCache {
    get(key: string): string | undefined;
    set(key: string, svg: string): void;
    clear(): void;
    size(): number;
}

/** Bounded LRU cache backed by Map insertion order. */
export function createMermaidCache(limit = MERMAID_CACHE_LIMIT): MermaidCache {
    const cap = Math.max(1, Math.floor(limit));
    const entries = new Map<string, string>();
    return {
        get(key: string): string | undefined {
            const value = entries.get(key);
            if (value === undefined) return undefined;
            // Refresh recency.
            entries.delete(key);
            entries.set(key, value);
            return value;
        },
        set(key: string, svg: string): void {
            if (entries.has(key)) entries.delete(key);
            entries.set(key, svg);
            while (entries.size > cap) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) break;
                entries.delete(oldest);
            }
        },
        clear(): void {
            entries.clear();
        },
        size(): number {
            return entries.size;
        },
    };
}

function parsePxNumber(raw: string): number | null {
    const match = /^\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*$/i.exec(raw);
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** Extract the natural width/height of a Mermaid SVG string from the
 * root `<svg>` tag's `viewBox`, falling back to explicit numeric
 * `width`/`height` attributes. Returns null if undetermined. */
export function parseSvgDimensions(svg: string): {width: number; height: number} | null {
    const tagMatch = /<svg\b[^>]*>/i.exec(svg);
    if (!tagMatch) return null;
    const openTag = tagMatch[0];

    const viewBoxMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(openTag);
    if (viewBoxMatch) {
        const parts = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
            return {width: parts[2], height: parts[3]};
        }
    }

    const widthMatch = /\bwidth\s*=\s*["']([^"']+)["']/i.exec(openTag);
    const heightMatch = /\bheight\s*=\s*["']([^"']+)["']/i.exec(openTag);
    if (widthMatch && heightMatch) {
        const width = parsePxNumber(widthMatch[1]);
        const height = parsePxNumber(heightMatch[1]);
        if (width !== null && height !== null) {
            return {width, height};
        }
    }
    return null;
}

const MAX_ERROR_LEN = 240;

/** Reduce a Mermaid parse/render exception to a single readable line. */
export function normalizeMermaidError(err: unknown): string {
    let raw = "";
    if (typeof err === "string") {
        raw = err;
    } else if (err instanceof Error) {
        raw = err.message;
    } else if (err && typeof err === "object") {
        const record = err as {message?: unknown; str?: unknown};
        if (typeof record.message === "string") raw = record.message;
        else if (typeof record.str === "string") raw = record.str;
    }
    const firstLine = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line !== "") ?? "";
    if (firstLine.length <= MAX_ERROR_LEN) return firstLine;
    return `${firstLine.slice(0, MAX_ERROR_LEN - 1)}…`;
}

/** Clamp a zoom scale factor into the supported range. */
export function clampMermaidZoom(scale: number): number {
    if (!Number.isFinite(scale)) return 1;
    const clamped = Math.min(MERMAID_ZOOM_MAX, Math.max(MERMAID_ZOOM_MIN, scale));
    return Math.round(clamped * 100) / 100;
}
