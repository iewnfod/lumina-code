import {error as logError} from "@tauri-apps/plugin-log";
import type {OpenCodeBackend} from "../backend/opencode/index.ts";
import type {OpencodeConfigEntry} from "../backend/opencode/index.ts";
import {serializeConfigWrite} from "./pluginConfigShared.ts";

/**
 * Where the global opencode.json lives, derived from `GET /api/config`
 * (entries are ordered lowest → highest priority; the FIRST entry is
 * always the global location). The discovery half is pure; the api-bound
 * helpers below are the shared steps every server-config editor repeats —
 * the discovery+read (`readGlobalConfig`) and the locked read→merge→write
 * (`updateGlobalConfig`). Shared by the settings config editors
 * (ModelSettings — custom providers and the web-search field — /
 * SystemPromptSection / WebSearchPane) and the attachment divert
 * (visionAttachments.ts).
 */

export interface GlobalConfigTarget {
    directory: string;
    file: string;
    /** A document we must not machine-rewrite (comments would die). */
    jsonc: boolean;
}

export function globalConfigTarget(entries: OpencodeConfigEntry[]): GlobalConfigTarget | null {
    const first = entries[0];
    if (!first) return null;
    if (first.type === "document") {
        const dir = first.path.split("/").slice(0, -1).join("/");
        return {directory: dir, file: first.path, jsonc: !first.path.endsWith(".json")};
    }
    const dir = first.path.replace(/\/+$/, "");
    return {directory: dir, file: `${dir}/opencode.json`, jsonc: false};
}

/** The global config document, discovered AND read in one step — the
 *  chain every server-config editor hand-rolled before (listConfigEntries
 *  → globalConfigTarget → file name → readTextFile). Returns null when
 *  the server lists no config location; `text` is null when the document
 *  is absent and "" when it exists but is empty. Read failures THROW —
 *  callers own their degrade path (a failed read must never read as
 *  "absent"; rewriting on that assumption would clobber a config we
 *  failed to read). node-testable via a fake api. */
export async function readGlobalConfig(
    api: OpenCodeBackend,
): Promise<{target: GlobalConfigTarget; text: string | null} | null> {
    const entries = await api.listConfigEntries();
    const target = globalConfigTarget(entries ?? []);
    if (!target) return null;
    const name = target.file.split("/").pop() ?? "opencode.json";
    const text = await api.readTextFile(target.directory, name);
    return {target, text};
}

/** Why an {@link updateGlobalConfig} write did not land. `jsonc` = the
 *  document is not ours to machine-rewrite (it carries comments, or the
 *  builder refused for another shape reason); `io` = any other failure
 *  (a read that threw, a failed write, a builder that threw). */
export type GlobalConfigWriteError = "jsonc" | "io";

/** Rewrite the global config document: INSIDE the shared config write
 *  lock, re-read the document fresh, let `build` derive the new text
 *  from IT, and write that back. A genuine read→merge→write batch — the
 *  lumina-tools / office-tools installers' batches serialize against it,
 *  and an edit saved between the caller's own load and this write is
 *  merged instead of clobbered.
 *
 *  `build` receives the document's current text ("" when the file does
 *  not exist yet — a first save creates it) and returns the new text, or
 *  null to refuse (a JSONC document must not be rewritten). A read that
 *  THROWS never reaches `build`: an unreadable document is not an empty
 *  one. `what` names the editor in the failure log line. Returns null on
 *  success, or the error class for the caller's message. */
export async function updateGlobalConfig(
    api: OpenCodeBackend,
    build: (freshText: string) => string | null,
    what: string,
): Promise<GlobalConfigWriteError | null> {
    try {
        await serializeConfigWrite(async () => {
            const doc = await readGlobalConfig(api);
            // A config location that vanished between the caller's load
            // and this write is the same refusal as JSONC: the document
            // is not ours to rewrite.
            if (!doc) throw new Error("jsonc");
            const text = build(doc.text ?? "");
            if (text === null) throw new Error("jsonc");
            await api.writeTextFile(doc.target.file, text);
        });
        return null;
    } catch (e) {
        logError(`Global config write failed (${what}): ${e}`).catch(() => {});
        return e instanceof Error && e.message === "jsonc" ? "jsonc" : "io";
    }
}
