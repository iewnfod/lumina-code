import {memo, createContext, useContext, useEffect, useMemo, useState, type ReactNode} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
// KaTeX's own stylesheet + fonts are imported in main.css (NOT here) —
// see the note there: a component-level CSS import rides the JS chunk's
// injection, which a long-lived dev webview's HMR can fail to deliver.
import {warn} from "@tauri-apps/plugin-log";
import {rehypeInlineStyles} from "./rehypeStyles.ts";
import {openExternalUrl} from "../../lib/openExternal.ts";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import {fadeClasses, useScrollEdges} from "../../hooks/useScrollEdges.ts";
import {useConnection} from "../../backend/connectionContext.tsx";
import {requestStatsDocumentDrill} from "../../hooks/useStatsPanelMode.ts";
import {fileIconUrl} from "../../lib/fileIcons.ts";
import {absoluteWorkspacePath, isPreviewableDocument, resolveMarkdownImage} from "./attachmentPreview.ts";
import {splitMarkdownBlocks} from "./markdownBlocks.ts";
import {normalizeMathDelimiters} from "./markdownMath.ts";
import {mdCodeLanguage, mdCodeText} from "./mdCodeText.ts";
import {isMermaidLanguage} from "./mermaidSupport.ts";
import CodeBlock from "./CodeBlock.tsx";
import MermaidBlock from "./MermaidBlock.tsx";

/**
 * Markdown renderer for assistant text. Scoped styles live under `.lum-md`
 * in main.css so the chat typography stays part of the design-token system
 * (radii, mono font) instead of a parallel stylesheet. Links open in the
 * system browser — the webview must never navigate away.
 *
 * WORKSPACE PATHS: under a provided MarkdownWorkspaceContext, document
 * links (office / image / markdown) become drillable chips and local
 * images load their own bytes through the backend handle (useConnection
 * — every Markdown consumer renders under ConnectionProvider). See the
 * context's note below.
 *
 * MATH: remark-math turns `$…$` / `$$…$$` into math nodes and
 * rehype-katex renders them through KaTeX (colors inherit currentColor,
 * so light/dark both work untouched). LaTeX's own `\(…\)` / `\[…\]`
 * delimiters are folded into dollar form FIRST (markdownMath.ts —
 * CommonMark escapes would eat the backslashes otherwise). A truncated
 * formula mid-stream shows KaTeX's red error text and settles when the
 * closing delimiter arrives; currency like "$5 and $6" stays text
 * (remark-math refuses a closing `$` after a space).
 *
 * PERFORMANCE — two mechanisms keep streaming cheap (this was the frame
 * dropper on WebKitGTK):
 *
 * 1. The text is split into block chunks (markdownBlocks.ts) and each
 *    chunk renders through its own memoized MarkdownBlock. A chunk's text
 *    freezes once a later chunk exists, so during a stream only the TAIL
 *    chunk re-parses per delta — O(current block), not O(whole message) —
 *    and settled chunks keep their component instances and DOM nodes.
 *
 * 2. The custom component map lives at module scope. Defining it inline
 *    in the render creates new component types each render, which
 *    unmounts and remounts the entire markdown subtree on every streamed
 *    token — replaying entrance animations for the whole message (this was
 *    the root cause of the streaming flicker). With stable identities React
 *    reconciles by position and reuses DOM nodes, so the block-level
 *    entrance fade (`.lum-md.live > *` in main.css) runs only when a block
 *    is genuinely created.
 *
 * The `live` flag marks the message currently streaming: it is what scopes
 * the CSS entrance fade. Historical messages render fully opaque with no
 * animations — bulk-mounting a session's history (60 entries × every
 * block) used to start hundreds of concurrent opacity animations and drop
 * frames; now only genuinely-live blocks animate.
 */

/** Whether the enclosing Markdown message is still streaming — read by
 * MermaidBlock via MdPre so unfinished diagrams debounce and stay quiet
 * on intermediate syntax errors, without breaking MarkdownBlock's memo. */
const MarkdownLiveContext = createContext(false);

// Dispatches ```mermaid fences to MermaidBlock and everything else to
// CodeBlock (both share CodeBlockCard's Recessed header/border chrome).
// Kept hook-free except for the static context read so a streaming fence
// transitioning from ``` to ```mermaid never changes hook count.
function MdPre({children}: {children?: ReactNode}) {
    const live = useContext(MarkdownLiveContext);
    const language = mdCodeLanguage(children);
    const code = mdCodeText(children);
    if (isMermaidLanguage(language)) {
        return <MermaidBlock code={code} live={live}/>;
    }
    return <CodeBlock code={code} language={language}/>;
}

// Tables: chrome/scroller split (the fade-system rule — masks multiply
// into backgrounds, so the border+radius live on the .lum-md-table wrap
// and the .lum-md-table-scroll div inside is the horizontal scroller).
// The horizontal fades are WIDTH-AWARE: a table that fits its column
// renders mask-free; each side fades only while content is actually
// hidden beyond it (useScrollEdges' left/right flags).
function MdTable({children}: {children?: ReactNode}) {
    const edges = useScrollEdges<HTMLDivElement>();
    return (
        <div className="lum-md-table">
            <div
                ref={edges.ref}
                onScroll={edges.onScroll}
                className={`lum-md-table-scroll${fadeClasses(edges)}`}
            >
                <table>{children}</table>
            </div>
        </div>
    );
}

/**
 * The workspace directory LOCAL PATHS in markdown resolve against:
 * document links (office / image / markdown) become the drillable chip
 * and local images load their own bytes. AssistantBlock provides the
 * session's directory, the workspace panel's markdown preview the
 * previewed file's own directory; every other Markdown consumer — gate
 * cards, tool outputs, todo documents, subagent reports — stays
 * un-provided and keeps the plain link + as-given image behavior. A
 * context rather than a prop so the module-scoped component map (the
 * streaming-performance invariant above) keeps its stable identities —
 * memoized blocks re-render on a context CHANGE only, which is exactly
 * a directory switch.
 */
export const MarkdownWorkspaceContext = createContext<string | null>(null);

/** One markdown link. A PREVIEWABLE-document href — office, image or
 *  markdown, absolute or relative to the provided workspace
 *  (attachmentPreview.ts's isPreviewableDocument, the same rule the
 *  workspace panel's document rows click through) — renders as the
 *  `.lum-file-mention` chip, the @-file token's look, and clicking
 *  drills the workspace-activity panel into the document's preview
 *  (requestStatsDocumentDrill; the row's real byte count arrives with
 *  the panel's refresh). Everything else stays the system-browser
 *  link. */
function MdLink({href, children}: {href?: string; children?: ReactNode}) {
    const workspace = useContext(MarkdownWorkspaceContext);
    const absolute = typeof href === "string" ? absoluteWorkspacePath(href, workspace) : null;
    if (absolute !== null && isPreviewableDocument(absolute)) {
        return (
            <button
                type="button"
                // Exempt from the stats panel's outside-click collapse —
                // this click AIMS the panel, same as the turn-edit rows.
                data-lum-stats-drill
                className="lum-file-mention lum-md-doc"
                style={{backgroundImage: `url("${fileIconUrl(absolute)}")`}}
                onClick={() => requestStatsDocumentDrill({path: absolute, size: 0, change: null})}
            >
                {children}
            </button>
        );
    }
    return (
        <a
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
                e.preventDefault();
                if (href) openExternalUrl(href).catch(() => {});
            }}
        >
            {children}
        </a>
    );
}

/**
 * One markdown image. A LOCAL image — an absolute path, or one relative
 * to the provided workspace — loads its own bytes through fs/read into
 * a blob URL (revoked on swap/unmount, the AttachmentPreview lifecycle).
 * Every other src renders as given: http(s) URLs, non-image extensions,
 * and any relative path under a consumer that provides no workspace.
 * A read that fails renders a quiet placeholder carrying the alt text —
 * never the browser's broken-image glyph.
 */
function MdImg({src, alt}: {src?: string; alt?: string}) {
    const t = useI18n();
    const colors = useColors();
    const {api} = useConnection();
    const workspace = useContext(MarkdownWorkspaceContext);
    const source = useMemo(() => resolveMarkdownImage(src, workspace), [src, workspace]);
    // null = still loading (or not a read at all); "error" = the read
    // failed; otherwise the blob URL.
    const [loaded, setLoaded] = useState<{url: string} | "error" | null>(null);

    useEffect(() => {
        if (source.kind !== "read") return;
        let cancelled = false;
        let createdUrl: string | null = null;
        setLoaded(null);
        (async () => {
            try {
                const blob = api ? await api.readFileBlob(source.directory, source.name) : null;
                if (blob == null) throw new Error("file not found");
                const url = URL.createObjectURL(blob);
                if (cancelled) {
                    URL.revokeObjectURL(url);
                    return;
                }
                createdUrl = url;
                setLoaded({url});
            } catch (e) {
                warn(`Markdown image read failed (${source.directory}/${source.name}): ${e}`).catch(() => {});
                if (!cancelled) setLoaded("error");
            }
        })();
        return () => {
            cancelled = true;
            if (createdUrl) URL.revokeObjectURL(createdUrl);
        };
    }, [source, api]);

    // Hooks first (the early returns below).
    if (source.kind === "direct") return <img src={source.src} alt={alt}/>;
    if (loaded === "error") {
        return (
            <span
                className="inline-flex max-w-full items-center justify-center rounded-[var(--radius-sm)] px-2 py-1 text-2xs opacity-60"
                style={{background: colors.activeOverlay}}
            >
                {alt || t["Image unavailable"]}
            </span>
        );
    }
    if (loaded === null) return null;
    return <img src={loaded.url} alt={alt}/>;
}

// Module scope — stable component identities across renders (see the
// PERFORMANCE note in the header comment). The plugin ARRAYS live here
// for the same reason: one shared constant documents the module-scope
// discipline.
const mdComponents = {
    a: MdLink,
    img: MdImg,
    table: MdTable,
    pre: MdPre,
};

const remarkPlugins = [remarkGfm, remarkMath];
// rehypeInlineStyles AFTER rehype-katex: objectifies every inline style
// the katex HTML carries, because hast-util-to-jsx-runtime's STRING
// path goes through the broken style-to-js CJS interop and silently
// DROPS the attribute (see rehypeStyles.ts for the full post-mortem) —
// the object path bypasses it entirely.
const rehypePlugins = [rehypeKatex, rehypeInlineStyles];

/** One block chunk. Memoized on its text: while a message streams only
 * the tail chunk's text changes, so every settled chunk skips re-parsing
 * AND keeps its DOM (no entrance replays). ReactMarkdown renders a
 * fragment of block elements — chunks stay invisible wrappers and the
 * `.lum-md > block` scoped styles keep working unchanged. */
const MarkdownBlock = memo(function MarkdownBlock({children}: {children: string}) {
    return (
        <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            components={mdComponents}
        >
            {children}
        </ReactMarkdown>
    );
});

const Markdown = memo(function Markdown({children, live}: {children: string; live?: boolean}) {
    // LaTeX's own delimiters (\(…\), \[…\]) fold into the dollar forms
    // BEFORE chunking — CommonMark escapes would otherwise eat the
    // backslashes, and the chunker's frozen chunks must never hold a
    // half-rewritten formula.
    const normalized = normalizeMathDelimiters(children);
    const chunks = splitMarkdownBlocks(normalized);
    return (
        <MarkdownLiveContext.Provider value={Boolean(live)}>
            <div className={live ? "lum-md live" : "lum-md"}>
                {chunks.map((chunk, i) => (
                    <MarkdownBlock key={i}>{chunk}</MarkdownBlock>
                ))}
            </div>
        </MarkdownLiveContext.Provider>
    );
});

export default Markdown;
