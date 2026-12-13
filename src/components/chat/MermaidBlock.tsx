import {memo, useEffect, useMemo, useRef, useState} from "react";
import {AlertCircle, Code2, Eye, Maximize2, Minus, Plus} from "lucide-react";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import {useCopy} from "../../hooks/useCopy.ts";
import {usePhoneLayout} from "../../hooks/useLayoutMode.ts";
import {fadeClasses, useScrollEdges} from "../../hooks/useScrollEdges.ts";
import Hint from "../ui/Hint.tsx";
import Modal from "../ui/Modal.tsx";
import CopyButton from "./CopyButton.tsx";
import {peekCachedMermaid, renderMermaid} from "./mermaidRenderer.ts";
import {
    clampMermaidZoom,
    MERMAID_DEBOUNCE_MS,
    MERMAID_ZOOM_MAX,
    MERMAID_ZOOM_MIN,
    MERMAID_ZOOM_STEP,
    normalizeMermaidError,
    parseSvgDimensions,
} from "./mermaidSupport.ts";

/**
 * Mermaid diagram renderer for ```mermaid fenced blocks (dispatched from
 * Markdown.tsx's MdPre).
 *
 * Surface & controls:
 * - Recessed surface (`colors.recessedBg` + `colors.glassBorder` +
 *   `--radius-md`), matching tool/code cards in AGENTS.md §3.8.
 * - Compact header bar with diagram/source toggle, modal zoom viewer and
 *   raw-source copy (reusing CopyButton + Hint).
 *
 * Streaming & error behavior:
 * - While `live` is true (streaming message), renders are debounced and
 *   syntax errors stay quiet: a previously rendered SVG stays visible
 *   until a later valid state supersedes it; before any valid render,
 *   the raw source displays without a red error banner.
 * - Once `live` turns false, the final source renders immediately (or
 *   synchronously from the LRU cache on remounts); a genuinely invalid
 *   diagram shows a concise error bar above the raw source.
 */

const ACTION_BTN_CLASS =
    "h-6 w-6 inline-flex items-center justify-center rounded-[var(--radius-xs)] lum-wash cursor-pointer select-none opacity-65 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-glass)]";

const MermaidBlock = memo(function MermaidBlock({code, live}: {code: string; live: boolean}) {
    const colors = useColors();
    const t = useI18n();
    const mobile = usePhoneLayout();
    const {copied, copy} = useCopy();
    const codeEdges = useScrollEdges<HTMLSpanElement>();
    const svgBoxRef = useRef<HTMLDivElement>(null);

    const [svg, setSvg] = useState<string | null>(() => peekCachedMermaid(code, colors.dark));
    const [error, setError] = useState<string | null>(null);
    const [view, setView] = useState<"diagram" | "code">("diagram");
    const [expanded, setExpanded] = useState(false);
    // Keep the inline SVG unmounted through Modal's 150ms exit transition
    // so two copies of the same SVG (and its `<marker id>` defs) never
    // overlap in the DOM.
    const [inlineHeld, setInlineHeld] = useState(false);
    const [placeholderHeight, setPlaceholderHeight] = useState<number | null>(null);
    const [zoom, setZoom] = useState(1);

    useEffect(() => {
        if (expanded) {
            setInlineHeld(true);
            return;
        }
        if (!inlineHeld) return;
        const timer = window.setTimeout(() => {
            setInlineHeld(false);
            setPlaceholderHeight(null);
        }, 170);
        return () => window.clearTimeout(timer);
    }, [expanded, inlineHeld]);

    useEffect(() => {
        if (code.trim() === "") {
            setSvg(null);
            setError(null);
            return;
        }
        const cached = peekCachedMermaid(code, colors.dark);
        if (cached !== null) {
            setSvg(cached);
            setError(null);
            return;
        }

        let cancelled = false;
        const run = () => {
            renderMermaid(code, colors.dark, {quiet: live})
                .then((rendered) => {
                    if (cancelled) return;
                    setSvg(rendered);
                    setError(null);
                })
                .catch((err) => {
                    if (cancelled) return;
                    // While streaming, keep the last good diagram (or the
                    // quiet source view) rather than flashing parse errors
                    // on half-written tokens.
                    if (live) return;
                    setSvg(null);
                    setError(normalizeMermaidError(err) || t["Failed to render diagram"]);
                });
        };

        if (live) {
            const timer = window.setTimeout(run, MERMAID_DEBOUNCE_MS);
            return () => {
                cancelled = true;
                window.clearTimeout(timer);
            };
        }

        run();
        return () => {
            cancelled = true;
        };
    }, [code, colors.dark, live, t]);

    const dims = useMemo(() => (svg ? parseSvgDimensions(svg) : null), [svg]);
    const showDiagram = svg !== null && view === "diagram";

    const openExpanded = () => {
        if (!svg) return;
        // Hold the inline box's height while the modal owns the single
        // mounted copy of this SVG, avoiding both duplicate `<marker id>`
        // collisions and transcript scroll jumps.
        const measured = svgBoxRef.current?.offsetHeight ?? 0;
        setPlaceholderHeight(measured > 0 ? measured : null);
        setZoom(1);
        setExpanded(true);
    };

    const closeExpanded = () => {
        setExpanded(false);
    };

    return (
        <div
            className="lum-md-mermaid"
            style={{
                background: colors.recessedBg,
                border: `1px solid ${colors.glassBorder}`,
            }}
        >
            <div
                className="flex items-center justify-between gap-2 px-3 h-8"
                style={{
                    borderBottom: `1px solid ${colors.glassBorder}`,
                    background: "var(--lum-neutral-wash)",
                }}
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span className="text-2xs font-medium tracking-wide opacity-60 select-none">
                        Mermaid
                    </span>
                    {live && svg === null && code.trim() !== "" && (
                        <span className="text-2xs opacity-45 truncate">
                            {t["Rendering diagram..."]}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    {svg !== null && (
                        <>
                            <Hint label={view === "diagram" ? t["View source"] : t["View diagram"]}>
                                <button
                                    type="button"
                                    className={ACTION_BTN_CLASS}
                                    aria-label={view === "diagram" ? t["View source"] : t["View diagram"]}
                                    onClick={() => setView((v) => (v === "diagram" ? "code" : "diagram"))}
                                >
                                    {view === "diagram"
                                        ? <Code2 size={14} className="shrink-0"/>
                                        : <Eye size={14} className="shrink-0"/>}
                                </button>
                            </Hint>
                            <Hint label={t["Expand diagram"]}>
                                <button
                                    type="button"
                                    className={ACTION_BTN_CLASS}
                                    aria-label={t["Expand diagram"]}
                                    onClick={openExpanded}
                                >
                                    <Maximize2 size={13} className="shrink-0"/>
                                </button>
                            </Hint>
                        </>
                    )}
                    <CopyButton
                        copied={copied}
                        onCopy={() => void copy(code)}
                        className={`${ACTION_BTN_CLASS}${copied ? " opacity-100" : ""}`}
                    />
                </div>
            </div>

            {error !== null && (
                <div
                    className="flex items-start gap-2 px-3 py-2 text-xs"
                    style={{
                        borderBottom: `1px solid ${colors.glassBorder}`,
                        color: "var(--color-danger-text)",
                    }}
                >
                    <AlertCircle size={14} className="shrink-0 mt-0.5"/>
                    <div className="min-w-0 break-words">
                        <span className="font-medium">{t["Failed to render diagram"]}</span>
                        {error !== t["Failed to render diagram"] && (
                            <span className="opacity-80"> — {error}</span>
                        )}
                    </div>
                </div>
            )}

            {showDiagram ? (
                expanded || inlineHeld ? (
                    <div
                        className="lum-md-mermaid-svg"
                        style={placeholderHeight !== null ? {height: placeholderHeight} : undefined}
                    />
                ) : (
                    <div
                        ref={svgBoxRef}
                        className="lum-md-mermaid-svg"
                        // Safe: rendered with securityLevel: "strict" (DOMPurify
                        // + HTML label encoding + click scripts disabled) and
                        // bindFunctions is never called.
                        dangerouslySetInnerHTML={{__html: svg}}
                    />
                )
            ) : (
                <pre className="lum-md-mermaid-code">
                    <span
                        ref={codeEdges.ref}
                        onScroll={codeEdges.onScroll}
                        className={`lum-md-pre-scroll${fadeClasses(codeEdges)}`}
                    >
                        <code>{code}</code>
                    </span>
                </pre>
            )}

            <Modal
                open={expanded && svg !== null}
                onClose={closeExpanded}
                title="Mermaid"
                width={960}
            >
                <div
                    className="flex items-center justify-between gap-2 px-4 h-9 shrink-0"
                    style={{borderBottom: `1px solid ${colors.glassBorder}`}}
                >
                    <div className="flex items-center gap-1">
                        <Hint label={t["Zoom out"]}>
                            <button
                                type="button"
                                className={ACTION_BTN_CLASS}
                                aria-label={t["Zoom out"]}
                                disabled={zoom <= MERMAID_ZOOM_MIN}
                                onClick={() => setZoom((z) => clampMermaidZoom(z - MERMAID_ZOOM_STEP))}
                            >
                                <Minus size={14} className="shrink-0"/>
                            </button>
                        </Hint>
                        <Hint label={t["Reset zoom"]}>
                            <button
                                type="button"
                                className="h-6 px-2 rounded-[var(--radius-xs)] lum-wash cursor-pointer select-none text-xs font-mono tabular-nums opacity-75 hover:opacity-100"
                                onClick={() => setZoom(1)}
                            >
                                {Math.round(zoom * 100)}%
                            </button>
                        </Hint>
                        <Hint label={t["Zoom in"]}>
                            <button
                                type="button"
                                className={ACTION_BTN_CLASS}
                                aria-label={t["Zoom in"]}
                                disabled={zoom >= MERMAID_ZOOM_MAX}
                                onClick={() => setZoom((z) => clampMermaidZoom(z + MERMAID_ZOOM_STEP))}
                            >
                                <Plus size={14} className="shrink-0"/>
                            </button>
                        </Hint>
                    </div>
                    <CopyButton
                        copied={copied}
                        onCopy={() => void copy(code)}
                        className={`${ACTION_BTN_CLASS}${copied ? " opacity-100" : ""}`}
                    />
                </div>
                <div
                    className="flex-1 min-h-0 overflow-auto p-6"
                    style={mobile ? undefined : {maxHeight: "75vh"}}
                >
                    <div className="flex min-w-full min-h-full">
                        {svg !== null && (
                            <div
                                className="lum-mermaid-modal-svg m-auto shrink-0"
                                style={{
                                    width: dims
                                        ? `${Math.round(dims.width * zoom)}px`
                                        : `${Math.round(zoom * 100)}%`,
                                }}
                                dangerouslySetInnerHTML={{__html: svg}}
                            />
                        )}
                    </div>
                </div>
            </Modal>
        </div>
    );
});

export default MermaidBlock;
