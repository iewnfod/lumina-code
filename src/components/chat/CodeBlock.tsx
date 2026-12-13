import {memo, useMemo, useState, type CSSProperties, type ReactNode} from "react";
import {highlighter} from "@git-diff-view/react";
import {Maximize2} from "lucide-react";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import {useCopy} from "../../hooks/useCopy.ts";
import {usePhoneLayout} from "../../hooks/useLayoutMode.ts";
import {fadeClasses, useScrollEdges} from "../../hooks/useScrollEdges.ts";
import Hint from "../ui/Hint.tsx";
import Modal from "../ui/Modal.tsx";
import CodeBlockCard, {CODE_BLOCK_ACTION_BTN_CLASS} from "./CodeBlockCard.tsx";
import CopyButton from "./CopyButton.tsx";
import {
    CODE_BLOCK_MAX_LINES,
    countCodeLines,
    formatCodeLanguageLabel,
    formatLineNumbers,
    highlightWithEngine,
    type HighlightHastNode,
} from "./codeHighlightSupport.ts";

/**
 * Syntax-highlighted fenced code block (dispatched from Markdown.tsx's
 * MdPre for all non-Mermaid fences). Shares the Recessed card shell and
 * header bar with MermaidBlock via CodeBlockCard, keeping only the copy
 * button on the right, and reuses @git-diff-view/react's bundled lowlight
 * engine (zero extra dependencies; token colors match DiffViewBody).
 */

function hastClassName(properties?: Record<string, unknown>): string | undefined {
    const raw = properties?.className;
    if (Array.isArray(raw)) {
        const joined = raw.filter((v): v is string => typeof v === "string").join(" ");
        return joined || undefined;
    }
    return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/** Convert lowlight's HAST nodes into React elements without innerHTML. */
function renderHastNodes(nodes: HighlightHastNode[]): ReactNode[] {
    return nodes.map((node, index) => {
        if (node.type === "text") {
            return node.value ?? "";
        }
        if (node.type === "element") {
            const className = hastClassName(node.properties);
            const children = node.children ? renderHastNodes(node.children) : null;
            return (
                <span key={index} className={className}>
                    {children}
                </span>
            );
        }
        return null;
    });
}

const CodeBlock = memo(function CodeBlock({
    code,
    language,
}: {
    code: string;
    language: string | null;
}) {
    const colors = useColors();
    const t = useI18n();
    const mobile = usePhoneLayout();
    const {copied, copy} = useCopy();
    // Separate vertical and horizontal scrollers so the line-number gutter
    // stays fixed on the left while scrolling horizontally, and vertical
    // vs horizontal edge-fade masks never overwrite each other.
    const vEdges = useScrollEdges<HTMLDivElement>();
    const hEdges = useScrollEdges<HTMLPreElement>();
    const [expanded, setExpanded] = useState(false);

    const title = formatCodeLanguageLabel(language) ?? t["Plain text"];
    const lineCount = useMemo(() => countCodeLines(code), [code]);
    const lineNumbers = useMemo(() => formatLineNumbers(lineCount), [lineCount]);
    const gutterDigits = lineCount > 0 ? String(lineCount).length : 1;
    const overflow = lineCount > CODE_BLOCK_MAX_LINES;
    const theme = colors.dark ? "dark" : "light";

    const highlighted = useMemo(() => {
        const nodes = highlightWithEngine(code, language, highlighter.getHighlighterEngine());
        return nodes ? renderHastNodes(nodes) : null;
    }, [code, language]);

    const gutterStyle = {"--lum-code-digits": gutterDigits} as CSSProperties;

    return (
        <CodeBlockCard
            title={title}
            actions={
                <>
                    {overflow && (
                        <Hint label={t["Expand code"]}>
                            <button
                                type="button"
                                className={CODE_BLOCK_ACTION_BTN_CLASS}
                                aria-label={t["Expand code"]}
                                onClick={() => setExpanded(true)}
                            >
                                <Maximize2 size={13} className="shrink-0"/>
                            </button>
                        </Hint>
                    )}
                    <CopyButton
                        copied={copied}
                        onCopy={() => void copy(code)}
                        className={`${CODE_BLOCK_ACTION_BTN_CLASS}${copied ? " opacity-100" : ""}`}
                    />
                </>
            }
        >
            <div className="lum-md-code-pre" data-theme={theme}>
                <div
                    ref={vEdges.ref}
                    onScroll={vEdges.onScroll}
                    className={`lum-code-vscroll${overflow ? ` lum-code-clamped lum-fade-md${fadeClasses({top: vEdges.top, bottom: vEdges.bottom})}` : ""}`}
                >
                    <div className="lum-code-grid" style={gutterStyle}>
                        {lineCount > 0 && (
                            <span className="lum-code-gutter" aria-hidden="true">
                                {lineNumbers}
                            </span>
                        )}
                        <pre
                            ref={hEdges.ref}
                            onScroll={hEdges.onScroll}
                            className={`lum-code-hscroll${fadeClasses({left: hEdges.left, right: hEdges.right})}`}
                        >
                            <code>{highlighted ?? code}</code>
                        </pre>
                    </div>
                </div>
            </div>

            <Modal
                open={expanded}
                onClose={() => setExpanded(false)}
                title={title}
                width={960}
            >
                <div
                    className="flex items-center justify-between gap-2 px-4 h-9 shrink-0"
                    style={{borderBottom: `1px solid ${colors.glassBorder}`}}
                >
                    <span className="text-xs font-mono tabular-nums opacity-60 select-none">
                        {t["{n} lines"].replace("{n}", String(lineCount))}
                    </span>
                    <CopyButton
                        copied={copied}
                        onCopy={() => void copy(code)}
                        className={`${CODE_BLOCK_ACTION_BTN_CLASS}${copied ? " opacity-100" : ""}`}
                    />
                </div>
                <div
                    className="flex-1 min-h-0 overflow-y-auto lum-md-code-pre"
                    data-theme={theme}
                    style={mobile ? undefined : {maxHeight: "75vh"}}
                >
                    <div className="lum-code-grid lum-code-modal-grid" style={gutterStyle}>
                        {lineCount > 0 && (
                            <span className="lum-code-gutter" aria-hidden="true">
                                {lineNumbers}
                            </span>
                        )}
                        <pre className="lum-code-hscroll">
                            <code>{highlighted ?? code}</code>
                        </pre>
                    </div>
                </div>
            </Modal>
        </CodeBlockCard>
    );
});

export default CodeBlock;
