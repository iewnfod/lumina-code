import {memo, useEffect, useMemo, useState} from "react";
import {openPath} from "@tauri-apps/plugin-opener";
import {warn} from "@tauri-apps/plugin-log";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import {useConnection} from "../../backend/connectionContext.tsx";
import {
    docstructSidecarPath,
    docstructStale,
    parseDocstruct,
    type Docstruct,
    type DocstructBlock,
} from "../../opencode/docstruct.ts";
import type {DocRow} from "../../opencode/workspaceDocuments.ts";
import {isImagePath, isMarkdownPath, splitFilePath} from "../chat/attachmentPreview.ts";
import Markdown, {MarkdownWorkspaceContext} from "../chat/Markdown.tsx";
import {BodyBox} from "./statsChrome.tsx";

/**
 * The DAILY side's document-preview DRILL BODY: clicking a PREVIEWABLE
 * row (office, image, markdown) in DocumentsSection — or a document
 * link in assistant text — aims the workspace-activity panel here, the
 * same drill model as FileDiffBody / TerminalBody / SubagentBody
 * (overview → detail, back button in the panel header).
 *
 * OFFICE documents render the SIDECAR's structure, not the file's
 * layout: a docx renders as a theme-colored document flow
 * (headings/paragraphs/lists/tables/embedded images — a CONTENT
 * preview: docx pagination is computed by Word's layout engine at
 * render time, so no pages, paper chrome or fixed page width are
 * simulated), a pptx as one 16:9 card per slide (a slide IS a fixed
 * canvas — the white card is accurate). Fidelity is "what the document
 * says", not "how Word paginates it" — the panel header's system-app
 * buttons (beside the collapse button) cover the real look. Documents
 * without a sidecar (user's own, foreign) say so and offer the system
 * app instead; a size mismatch (edited in Word since generation) shows
 * a staleness banner but still renders.
 *
 * IMAGE rows skip the sidecar entirely — the pixels ARE the preview:
 * the file's own bytes load through readFileBlob into a blob URL (the
 * AttachmentPreview lifecycle — revoked on swap/unmount) and render at
 * the panel's width, scrolling when tall.
 *
 * MARKDOWN rows need no sidecar either — the file's own TEXT is the
 * content: read through fs/read and rendered by the shared Markdown
 * component, with the file's own directory as the workspace context so
 * relative paths INSIDE the document resolve (a linked .docx drills on,
 * a relative image loads its pixels). A daily-mode reader does not know
 * what a `.md` file is and has no editor for it — the preview is the
 * only way the document is readable at all.
 *
 * The row's path may sit in a SUBFOLDER of the workspace, so every
 * read target splits from the full path (splitFilePath), never
 * assuming the workspace root.
 */

/** Markdown preview size ceiling. Past it the file is not rendered —
 *  the notice offers the system app instead. Two checks share it: on
 *  the row's byte count BEFORE the read (a scanned row always carries
 *  it), and on the text's length AFTER the read (a document LINK drills
 *  with a size-0 row; UTF-16 units, so a CJK document counts fewer than
 *  its bytes — a runaway guard, not an exact byte match). */
const MARKDOWN_PREVIEW_MAX_BYTES = 512 * 1024;

/** Resolve one sidecar image path (absolute or workspace-relative) into
 * fs/read's directory + name pair; null when it cannot be split. */
function imageReadTarget(path: string, workspaceDir: string): {directory: string; name: string} | null {
    if (path.startsWith("/")) return splitFilePath(path);
    return {directory: workspaceDir, name: path};
}

/** Collect every image path a sidecar references (docx blocks + pptx
 * slides) — the component preloads them all into blob URLs. Pure. */
export function sidecarImagePaths(doc: Docstruct): string[] {
    const paths: string[] = [];
    for (const block of doc.blocks ?? []) {
        if (block.type === "image") paths.push(block.path);
    }
    for (const slide of doc.slides ?? []) {
        if (slide.image) paths.push(slide.image);
    }
    return paths;
}

type LoadState =
    | {phase: "loading"}
    | {phase: "no-sidecar"}
    | {phase: "ready"; doc: Docstruct}
    | {phase: "image"; url: string}
    | {phase: "image-failed"}
    | {phase: "markdown"; text: string}
    | {phase: "markdown-failed"}
    | {phase: "too-large"};

const DocumentPreviewBody = memo(function DocumentPreviewBody({
    row,
    directory,
}: {
    /** The document row being previewed — the panel resolves it LIVE so a
     * refreshed scan's byte count flows into the staleness check. */
    row: DocRow;
    /** The workspace directory (sidecar location + relative image base). */
    directory: string | null;
}) {
    const t = useI18n();
    const colors = useColors();
    const {api} = useConnection();
    const [state, setState] = useState<LoadState>({phase: "loading"});
    const fileName = row.path.split("/").pop() ?? row.path;
    // An image row previews its own pixels, a markdown row its rendered
    // text; everything else loads the office-tools sidecar.
    const isImage = isImagePath(row.path);
    const isMarkdown = isMarkdownPath(row.path);
    // The markdown preview's workspace context: the FILE's own directory,
    // so relative links and images inside the document resolve against
    // where it lives (a subfolder file, not the workspace root).
    const fileDirectory = splitFilePath(row.path)?.directory ?? directory;
    // The state for a row that cannot be loaded at all (no backend
    // handle / no workspace): each kind degrades to its own notice.
    const unloadedState: LoadState =
        isImage ? {phase: "image-failed"} : isMarkdown ? {phase: "markdown-failed"} : {phase: "no-sidecar"};

    // (Re)load the preview for the row being shown: an image reads its
    // own bytes (no sidecar — the pixels ARE the preview), a markdown
    // file its own text (no sidecar either), everything else loads the
    // office-tools structure sidecar.
    useEffect(() => {
        let cancelled = false;
        let createdUrl: string | null = null;
        setState({phase: "loading"});
        (async () => {
            if (!api || !directory) {
                if (!cancelled) setState(unloadedState);
                return;
            }
            if (isImage) {
                // The row's path is absolute and may sit in a SUBFOLDER
                // of the workspace — split it, never assume the root.
                const target = splitFilePath(row.path);
                if (!target) {
                    if (!cancelled) setState({phase: "image-failed"});
                    return;
                }
                try {
                    const blob = await api.readFileBlob(target.directory, target.name);
                    if (blob == null) throw new Error("file not found");
                    const url = URL.createObjectURL(blob);
                    if (cancelled) {
                        URL.revokeObjectURL(url);
                        return;
                    }
                    createdUrl = url;
                    setState({phase: "image", url});
                } catch (e) {
                    warn(`Image preview read failed for ${row.path}: ${e}`).catch(() => {});
                    if (!cancelled) setState({phase: "image-failed"});
                }
                return;
            }
            if (isMarkdown) {
                // The scanned row's byte count decides BEFORE the read.
                if (row.size > MARKDOWN_PREVIEW_MAX_BYTES) {
                    if (!cancelled) setState({phase: "too-large"});
                    return;
                }
                // The file's own directory + name: the row's path is
                // absolute and may sit in a SUBFOLDER of the workspace.
                const target = splitFilePath(row.path);
                if (!target) {
                    if (!cancelled) setState({phase: "markdown-failed"});
                    return;
                }
                try {
                    const text = await api.readTextFile(target.directory, target.name);
                    if (text == null) throw new Error("file not found");
                    // The text's own length decides AFTER the read (a
                    // size-0 row — what a document LINK drills with).
                    if (!cancelled) {
                        setState(text.length > MARKDOWN_PREVIEW_MAX_BYTES
                            ? {phase: "too-large"}
                            : {phase: "markdown", text});
                    }
                } catch (e) {
                    warn(`Markdown preview read failed for ${row.path}: ${e}`).catch(() => {});
                    if (!cancelled) setState({phase: "markdown-failed"});
                }
                return;
            }
            try {
                // The sidecar's location derives through the shared join
                // (docstructSidecarPath) — one definition with the plugin's
                // writer — then splits back into fs/read's flat pair.
                const target = splitFilePath(docstructSidecarPath(directory, fileName));
                if (!target) {
                    if (!cancelled) setState({phase: "no-sidecar"});
                    return;
                }
                const raw = await api.readTextFile(target.directory, target.name);
                const doc = raw === null ? null : parseDocstruct(raw);
                if (!cancelled) setState(doc ? {phase: "ready", doc} : {phase: "no-sidecar"});
            } catch (e) {
                warn(`Document sidecar read failed for ${fileName}: ${e}`).catch(() => {});
                if (!cancelled) setState({phase: "no-sidecar"});
            }
        })();
        return () => {
            cancelled = true;
            if (createdUrl) URL.revokeObjectURL(createdUrl);
        };
        // (unloadedState derives from isImage/isMarkdown — both listed.)
    }, [api, directory, fileName, isImage, isMarkdown, row.path, row.size]);

    const doc = state.phase === "ready" ? state.doc : null;

    // Embedded images: blob URLs per sidecar path (the AttachmentPreview
    // lifecycle — object URLs revoked on swap/unmount).
    const imagePaths = useMemo(() => (doc ? sidecarImagePaths(doc) : []), [doc]);
    const [images, setImages] = useState<Map<string, string>>(new Map());
    useEffect(() => {
        if (!doc || !api || !directory || imagePaths.length === 0) {
            setImages(new Map());
            return;
        }
        let cancelled = false;
        const created: string[] = [];
        (async () => {
            const next = new Map<string, string>();
            for (const path of imagePaths) {
                const target = imageReadTarget(path, directory);
                if (!target) continue;
                try {
                    const blob = await api.readFileBlob(target.directory, target.name);
                    if (blob == null) continue;
                    const url = URL.createObjectURL(blob);
                    created.push(url);
                    next.set(path, url);
                } catch {
                    // one unreadable image never blocks the preview
                }
            }
            if (!cancelled) setImages(next);
        })();
        return () => {
            cancelled = true;
            for (const url of created) URL.revokeObjectURL(url);
        };
    }, [doc, api, directory, imagePaths]);

    // Unknown size (a drill arriving before the scan, size 0) reads as
    // fresh — the panel's live row resolution fills the real count in.
    const stale = doc !== null && docstructStale(doc, row.size);

    const openExternally = () => {
        openPath(row.path).catch((e) => {
            warn(`Failed to open ${row.path}: ${e}`).catch(() => {});
        });
    };

    return (
        // ONE scroller: BodyBox's own (lum-fade-md + conditional top/
        // bottom fades — the same mask the diff preview scrolls under).
        // The previous inner overflow-y-auto starved it (flex-1 min-h-0
        // meant the INNER layer always overflowed first), so the fades
        // never fired.
        <div className="lum-enter flex flex-col flex-1 min-h-0 gap-1.5">
            {/* The leave-the-app actions (open in system app / show in
             * folder) live in the PANEL HEADER beside the collapse button
             * (SessionStatsCard's document branch) — the header owns every
             * drill's chrome. The staleness banner stays OUTSIDE the
             * scroller: pinned above it, never scrolled away. */}
            {stale && (
                <div className="mx-2 px-2 py-1 rounded-[var(--radius-xs)] text-2xs select-none shrink-0"
                    style={{background: "var(--color-warning)", color: "#fff"}}>
                    {t["This document was modified outside the app — preview may be outdated"]}
                </div>
            )}
            <div className="flex-1 min-h-0 flex flex-col">
                <BodyBox fill className="px-2 pt-2 pb-3">
                    {state.phase === "loading" && (
                        <div className="flex justify-center py-8 opacity-50">
                            <span className="lum-loading"><span/><span/><span/></span>
                        </div>
                    )}
                    {(state.phase === "no-sidecar" || state.phase === "image-failed" ||
                        state.phase === "markdown-failed" || state.phase === "too-large") && (
                        <div className="flex flex-col items-center gap-3 py-8 px-4 text-center">
                            <p className="text-xs opacity-50 select-none">
                                {state.phase === "image-failed"
                                    ? t["Failed to load this image"]
                                    : state.phase === "markdown-failed"
                                        ? t["Failed to load this document"]
                                        : state.phase === "too-large"
                                            ? t["This file is too large to preview in the app"]
                                            : t["No in-app preview — this document was not generated here"]}
                            </p>
                            <button
                                type="button"
                                className="text-xs px-3 py-1.5 rounded-[var(--radius-sm)] lum-wash"
                                style={{background: colors.activeOverlay, color: colors.textPrimary}}
                                onClick={openExternally}
                            >
                                {t["Open in system app"]}
                            </button>
                        </div>
                    )}
                    {state.phase === "image" && (
                        // The pixels ARE the preview: panel-width render,
                        // the BodyBox scroller handles tall images.
                        <div className="flex justify-center py-2">
                            <img
                                src={state.url}
                                alt={fileName}
                                className="max-w-full rounded-[var(--radius-xs)]"
                            />
                        </div>
                    )}
                    {state.phase === "markdown" && (
                        // The shared Markdown reading surface. The file's
                        // own directory rides the workspace context, so a
                        // document link inside drills on and a relative
                        // image loads. select-text: the panel root is
                        // select-none (UI chrome), a document's text is
                        // meant to be copyable.
                        <div className="select-text">
                            <MarkdownWorkspaceContext.Provider value={fileDirectory}>
                                <Markdown>{state.text}</Markdown>
                            </MarkdownWorkspaceContext.Provider>
                        </div>
                    )}
                    {doc && (
                        doc.format === "docx"
                            ? <WordPaper blocks={doc.blocks ?? []} images={images}/>
                            : <SlideDeck slides={doc.slides ?? []} images={images}/>
                    )}
                </BodyBox>
            </div>
        </div>
    );
});

// --- Word rendering -----------------------------------------------------------

/** The document flow: blocks rendered in the panel's own surface and the
 * theme's colors — a CONTENT preview, not a paper simulation. docx is a
 * flow format (pagination is computed by Word's layout engine at render
 * time), so no pages, page chrome or fixed paper width are simulated;
 * the panel header's system-app buttons cover the real look. */
function WordPaper({blocks, images}: {blocks: DocstructBlock[]; images: Map<string, string>}) {
    const colors = useColors();
    return (
        <div className="w-full py-2" style={{color: colors.textPrimary}}>
            {blocks.map((block, i) => (
                <WordBlock key={i} block={block} images={images}/>
            ))}
        </div>
    );
}

function WordBlock({block, images}: {block: DocstructBlock; images: Map<string, string>}) {
    const colors = useColors();
    switch (block.type) {
        case "heading": {
            const size = block.level === 1 ? "text-[19px]" : block.level === 2 ? "text-[15px]" : "text-[13.5px]";
            return (
                <p className={`${size} font-bold leading-snug mt-4 mb-1.5 first:mt-0`}>
                    {block.text}
                </p>
            );
        }
        case "paragraph":
            return (
                <p className="text-[12.5px] leading-[1.7] my-1.5"
                    style={{fontWeight: block.bold ? 600 : undefined, fontStyle: block.italic ? "italic" : undefined}}>
                    {block.text}
                </p>
            );
        case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
                <ListTag className={`text-[12.5px] leading-[1.7] my-1.5 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}>
                    {block.items.map((item, i) => <li key={i} className="my-0.5">{item}</li>)}
                </ListTag>
            );
        }
        case "table": {
            const header = block.header ?? null;
            return (
                <div className="my-2.5 overflow-x-auto">
                    <table className="w-full text-[11.5px] border-collapse">
                        <tbody>
                            {header && (
                                <tr>
                                    {header.map((cell, i) => (
                                        <th key={i} className="border px-1.5 py-1 text-left font-semibold"
                                            style={{borderColor: colors.glassBorder}}>{cell}</th>
                                    ))}
                                </tr>
                            )}
                            {block.rows.map((row, r) => (
                                <tr key={r}>
                                    {row.map((cell, c) => (
                                        <td key={c} className="border px-1.5 py-1 align-top"
                                            style={{borderColor: colors.glassBorder}}>{cell}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        }
        case "image": {
            const url = images.get(block.path);
            return (
                <figure className="my-3 flex flex-col items-center gap-1.5">
                    {url != null
                        ? <img src={url} alt={block.caption ?? ""} className="max-w-full rounded-[var(--radius-xs)]"/>
                        : <div className="w-full h-14 rounded-[var(--radius-xs)] flex items-center justify-center text-2xs opacity-60"
                            style={{background: colors.activeOverlay}}>[image]</div>}
                    {block.caption && (
                        <figcaption className="text-[10.5px] opacity-60">{block.caption}</figcaption>
                    )}
                </figure>
            );
        }
        default:
            // Forward compatibility: a newer plugin's unknown block
            // renders as nothing rather than breaking the preview.
            return null;
    }
}

// --- PPT rendering --------------------------------------------------------------

function SlideDeck({slides, images}: {slides: NonNullable<Docstruct["slides"]>; images: Map<string, string>}) {
    return (
        <div className="flex flex-col gap-3 mb-3">
            {slides.map((slide, i) => (
                <SlideCard key={i} index={i + 1} total={slides.length} slide={slide} images={images}/>
            ))}
        </div>
    );
}

function SlideCard({
    index,
    total,
    slide,
    images,
}: {
    index: number;
    total: number;
    slide: NonNullable<Docstruct["slides"]>[number];
    images: Map<string, string>;
}) {
    const imageUrl = slide.image ? images.get(slide.image) : undefined;
    return (
        <div
            className="rounded-[var(--radius-sm)] overflow-hidden relative"
            style={{background: "#ffffff", color: "#1f2328", boxShadow: "0 1px 6px rgba(0,0,0,0.14)"}}
        >
            <div className="aspect-video flex flex-col p-[5%]">
                {slide.title && (
                    <p className={`font-bold leading-tight ${slide.layout === "title" ? "text-[clamp(15px,2.8vw,22px)] mt-[8%] mb-1.5 text-center" : "text-[clamp(12px,1.8vw,16px)] mb-[3%]"}`}
                        style={{color: "#111418"}}>
                        {slide.title}
                    </p>
                )}
                {slide.subtitle && (
                    <p className={`text-[clamp(10px,1.4vw,12.5px)] ${slide.layout === "title" ? "text-center opacity-70" : "opacity-70"} mb-1.5`}>
                        {slide.subtitle}
                    </p>
                )}
                {slide.bullets && slide.bullets.length > 0 && (
                    <ul className={`text-[clamp(9.5px,1.35vw,12px)] leading-[1.55] space-y-1 ${slide.layout === "title" ? "text-center" : ""}`}>
                        {slide.bullets.map((bullet, i) => (
                            <li key={i} className="flex gap-2" style={{paddingLeft: bullet.level * 14}}>
                                <span aria-hidden className="shrink-0 opacity-60">•</span>
                                <span className="min-w-0">{bullet.text}</span>
                            </li>
                        ))}
                    </ul>
                )}
                {imageUrl != null && (
                    <div className="flex-1 min-h-0 flex items-center justify-center mt-1.5">
                        <img src={imageUrl} alt="" className="max-w-full max-h-full object-contain rounded-[var(--radius-xs)]"/>
                    </div>
                )}
            </div>
            {/* Page number chip. */}
            <span className="absolute bottom-1 right-2 text-[9px] tabular-nums select-none" style={{color: "#8b949e"}}>
                {index} / {total}
            </span>
            {slide.notes && (
                <div className="px-[5%] py-1 text-[10px] border-t"
                    style={{borderColor: "#eaeef2", color: "#6e7781", background: "#f8f9fb"}}>
                    {slide.notes}
                </div>
            )}
        </div>
    );
}

export default DocumentPreviewBody;
