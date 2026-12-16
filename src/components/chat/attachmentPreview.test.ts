import {test} from "node:test";
import assert from "node:assert/strict";
import {
    absoluteWorkspacePath,
    attachmentChips,
    capPreviewLines,
    dataUriText,
    divertedPreviewSource,
    inlineFilePreviewSource,
    isImagePath,
    isMarkdownPath,
    isPreviewableDocument,
    PREVIEW_MAX_LINES,
    previewKind,
    resolveMarkdownImage,
    splitFilePath,
} from "./attachmentPreview.ts";
import type {UserMessageFile} from "../../backend/types.ts";

function file(fields: Partial<UserMessageFile>): UserMessageFile {
    return fields;
}

function b64(s: string): string {
    return Buffer.from(s, "utf8").toString("base64");
}

test("previewKind: mime wins, extension is the fallback", () => {
    assert.equal(previewKind("shot.png", "image/png"), "image");
    assert.equal(previewKind("a.txt", "text/plain"), "text");
    assert.equal(previewKind("a.json", "application/json"), "text");
    assert.equal(previewKind("a.svg", "image/svg+xml"), "image");
    assert.equal(previewKind("feed.xml", "application/atom+xml"), "text");
    // Staged files often carry an empty/absent mime — the name decides.
    assert.equal(previewKind("main.ts", undefined), "text");
    assert.equal(previewKind("main.ts", ""), "text");
    assert.equal(previewKind("photo.jpg", ""), "image");
    assert.equal(previewKind("logo.SVG", ""), "image");
    // Unknown or binary: not previewable.
    assert.equal(previewKind("doc.pdf", "application/pdf"), null);
    assert.equal(previewKind("archive.tar", ""), null);
    assert.equal(previewKind(".gitignore", ""), null);
    assert.equal(previewKind(undefined, undefined), null);
});

test("isImagePath: extension rule over bare paths (no mime)", () => {
    assert.equal(isImagePath("/home/u/pics/截图.png"), true);
    assert.equal(isImagePath("/w/sub dir/shot.JPEG"), true);
    assert.equal(isImagePath("/w/report.docx"), false);
    assert.equal(isImagePath("/w/noext"), false);
    assert.equal(isImagePath("/w/.hidden"), false);
});

test("isMarkdownPath: .md / .markdown by extension, case-insensitive", () => {
    assert.equal(isMarkdownPath("/w/笔记.md"), true);
    assert.equal(isMarkdownPath("/w/sub dir/README.MARKDOWN"), true);
    assert.equal(isMarkdownPath("/w/notes.txt"), false);
    assert.equal(isMarkdownPath("/w/noext"), false);
    // A dotfile has no extension.
    assert.equal(isMarkdownPath("/w/.md"), false);
});

test("isPreviewableDocument: office ∪ image ∪ markdown", () => {
    assert.equal(isPreviewableDocument("/w/a.docx"), true);
    assert.equal(isPreviewableDocument("/w/a.pptx"), true);
    assert.equal(isPreviewableDocument("/w/a.png"), true);
    assert.equal(isPreviewableDocument("/w/a.md"), true);
    assert.equal(isPreviewableDocument("/w/a.pdf"), false);
    assert.equal(isPreviewableDocument("/w/notes.txt"), false);
});

test("absoluteWorkspacePath: absolute as-is, relative joined, URLs and empties null", () => {
    assert.equal(absoluteWorkspacePath("/w/sub/a.md", "/w"), "/w/sub/a.md");
    assert.equal(absoluteWorkspacePath("./a.md", "/w/"), "/w/a.md");
    assert.equal(absoluteWorkspacePath("img/a.png", "/w"), "/w/img/a.png");
    // %-encodings decode; non-ASCII stays verbatim.
    assert.equal(absoluteWorkspacePath("a%20b.md", "/w"), "/w/a b.md");
    assert.equal(absoluteWorkspacePath("%E7%AC%94%E8%AE%B0.md", "/w"), "/w/笔记.md");
    // A lone '%' survivor is taken verbatim.
    assert.equal(absoluteWorkspacePath("100%.md", "/w"), "/w/100%.md");
    assert.equal(absoluteWorkspacePath("./a.md", null), null);
    assert.equal(absoluteWorkspacePath("https://x.dev/a.md", "/w"), null);
    assert.equal(absoluteWorkspacePath("mailto:a@b.c", "/w"), null);
    assert.equal(absoluteWorkspacePath("", "/w"), null);
    // Protocol-relative: a URL, not a path.
    assert.equal(absoluteWorkspacePath("//cdn.x.dev/a.png", "/w"), null);
});

test("resolveMarkdownImage: local images read, URLs and non-images render directly", () => {
    assert.deepEqual(resolveMarkdownImage("./截图.png", "/w/sub"), {
        kind: "read",
        directory: "/w/sub",
        name: "截图.png",
    });
    assert.deepEqual(resolveMarkdownImage("img/a.JPG", "/w"), {kind: "read", directory: "/w/img", name: "a.JPG"});
    // Absolute: needs no workspace.
    assert.deepEqual(resolveMarkdownImage("/abs/pics/shot.png", null), {
        kind: "read",
        directory: "/abs/pics",
        name: "shot.png",
    });
    // Remote and protocol-relative URLs render as given.
    assert.deepEqual(resolveMarkdownImage("https://x.dev/a.png", "/w"), {kind: "direct", src: "https://x.dev/a.png"});
    assert.deepEqual(resolveMarkdownImage("//cdn.x.dev/a.png", "/w"), {kind: "direct", src: "//cdn.x.dev/a.png"});
    // No workspace: a relative src stays the browser's business.
    assert.deepEqual(resolveMarkdownImage("./a.png", null), {kind: "direct", src: "./a.png"});
    // Not an image extension, or no src at all.
    assert.deepEqual(resolveMarkdownImage("./a.pdf", "/w"), {kind: "direct", src: "./a.pdf"});
    assert.deepEqual(resolveMarkdownImage(undefined, "/w"), {kind: "direct", src: ""});
});

test("splitFilePath: file:// URIs and absolute paths → flat read target", () => {
    assert.deepEqual(splitFilePath("file:///home/u/p/main.ts"), {directory: "/home/u/p", name: "main.ts"});
    assert.deepEqual(splitFilePath("/cfg/attachments/m1-ab3f-shot.png"), {
        directory: "/cfg/attachments",
        name: "m1-ab3f-shot.png",
    });
    assert.deepEqual(splitFilePath("/root.txt"), {directory: "/", name: "root.txt"});
    assert.equal(splitFilePath("no-slash.txt"), null);
    assert.equal(splitFilePath("/trailing/"), null);
});

test("dataUriText decodes utf-8 (CJK intact), rejects non-data/broken URIs", () => {
    assert.equal(dataUriText(`data:text/plain;base64,${b64("你好, world")}`), "你好, world");
    assert.equal(dataUriText("data:text/plain;base64,!!!"), null); // undecodable
    assert.equal(dataUriText("/plain/path.txt"), null); // not a data URI
});

test("inlineFilePreviewSource: ready image from a data-URI uri", () => {
    const uri = "data:image/png;base64,AAAA";
    assert.deepEqual(inlineFilePreviewSource(file({name: "shot.png", mime: "image/png", uri})), {
        kind: "image",
        name: "shot.png",
        src: uri,
    });
});

test("inlineFilePreviewSource: ready text from a base64 data URI (bare data + mime)", () => {
    const source = inlineFilePreviewSource(file({name: "notes.md", mime: "text/markdown", data: b64("# hi\n你好")}));
    assert.deepEqual(source, {kind: "text", name: "notes.md", content: "# hi\n你好"});
});

test("inlineFilePreviewSource: file:// mentions resolve to a server read", () => {
    assert.deepEqual(
        inlineFilePreviewSource(file({name: "main.ts", uri: "file:///w/src/main.ts"})),
        {kind: "text", name: "main.ts", read: {directory: "/w/src", name: "main.ts"}},
    );
    assert.deepEqual(
        inlineFilePreviewSource(file({name: "img.png", mime: "image/png", uri: "file:///w/img.png"})),
        {kind: "image", name: "img.png", read: {directory: "/w", name: "img.png"}},
    );
});

test("inlineFilePreviewSource: null for unpreviewable or contentless files", () => {
    assert.equal(inlineFilePreviewSource(file({name: "doc.pdf", mime: "application/pdf"})), null);
    assert.equal(inlineFilePreviewSource(file({name: "x.ts"})), null); // neither uri nor data
    // A text kind whose bytes won't decode previews nothing.
    assert.equal(inlineFilePreviewSource(file({name: "a.txt", mime: "text/plain", uri: "data:text/plain;base64,!!!"})), null);
});

test("divertedPreviewSource: always an image read from its saved path", () => {
    assert.deepEqual(
        divertedPreviewSource({name: "截图 1.png", path: "/cfg/attachments/m8xk-ab3f-__.png"}),
        {kind: "image", name: "截图 1.png", read: {directory: "/cfg/attachments", name: "m8xk-ab3f-__.png"}},
    );
    assert.equal(divertedPreviewSource({name: "x.png", path: "noslash"}), null);
});

test("capPreviewLines: CRLF-normalized, truncated past the cap", () => {
    assert.deepEqual(capPreviewLines("a\r\nb\nc"), {lines: ["a", "b", "c"], truncated: false});
    const big = Array.from({length: PREVIEW_MAX_LINES + 5}, (_, i) => `line ${i}`).join("\n");
    const {lines, truncated} = capPreviewLines(big);
    assert.equal(truncated, true);
    assert.equal(lines.length, PREVIEW_MAX_LINES);
    assert.equal(lines[lines.length - 1], `line ${PREVIEW_MAX_LINES - 1}`);
    // Exactly at the cap is not truncated.
    const exact = Array.from({length: PREVIEW_MAX_LINES}, (_, i) => `l${i}`).join("\n");
    assert.equal(capPreviewLines(exact).truncated, false);
});

test("attachmentChips: inline files then diverted, keys stable, chips carry preview sources", () => {
    const chips = attachmentChips(
        [
            {name: "shot.png", mime: "image/png", uri: "data:image/png;base64,AAAA"},
            {name: "doc.pdf", mime: "application/pdf"},
        ],
        [{name: "截图.png", path: "/cfg/attachments/m8xk-ab3f-__.png"}],
    );
    assert.equal(chips.length, 3);
    assert.deepEqual(chips.map((c) => c.key), ["file:0", "file:1", "divert:/cfg/attachments/m8xk-ab3f-__.png"]);
    // Image chip: inline thumb + ready preview source.
    assert.equal(chips[0].isImageThumb, true);
    assert.equal(chips[0].thumb, "data:image/png;base64,AAAA");
    assert.equal(chips[0].source?.kind, "image");
    assert.equal(chips[0].path, undefined);
    // Non-previewable binary: thumb/model as before, source null (inert chip).
    assert.equal(chips[1].source, null);
    assert.equal(chips[1].isImageThumb, false);
    // Diverted: icon-only chip (no thumb), hover path, image read source.
    assert.equal(chips[2].thumb, null);
    assert.equal(chips[2].path, "/cfg/attachments/m8xk-ab3f-__.png");
    assert.equal(chips[2].source?.kind, "image");
    // A missing name falls back to "file".
    assert.equal(attachmentChips([{}], null)[0].name, "file");
});
