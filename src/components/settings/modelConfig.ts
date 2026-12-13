import type {ModelInfo} from "../../backend/types.ts";
import type {IntegrationInfo} from "../../backend/opencode/index.ts";
import {globalConfigTarget, type GlobalConfigTarget} from "../../opencode/configFiles.ts";

/**
 * Pure helpers for the model-configuration modal: integration search, the
 * custom-provider config-file merge, and the web-search config field. The
 * server has no API for editing the `provider` section or the `websearch`
 * field of opencode.json (its experimental PATCH only accepts `shell`), so
 * both are managed by rewriting the raw global config — read (fs/read),
 * merge here, write (fs/write); the server hot-reloads the file within
 * ~2s. node-testable.
 */

export {globalConfigTarget, type GlobalConfigTarget};

/** One model entry of a custom provider (`models: {"<id>": {name, limit,
 * modalities}}`). */
export interface CustomProviderModelDef {
    id: string;
    name?: string;
    /** Token limits, written as `limit: {context, output}` — the server
     * (v2.0.11, verified live) REQUIRES both fields: a `limit` missing
     * `output` makes it silently drop the ENTIRE provider entry, so this is
     * only ever carried as a pair. */
    limit?: {context: number; output: number};
    /** Explicit image-input override (`modalities: {input: [...]}`).
     * Undefined = not set, inheriting the package default — which is image
     * input on BOTH API packages (verified live), so a model that cannot
     * see images needs an explicit false. */
    vision?: boolean;
}

/** Authoring shape of one custom provider entry in opencode.json — the
 *  docs' dialect (`npm` + `options.baseURL`), which the server accepts and
 *  normalizes internally. */
export interface CustomProviderDef {
    /** Provider key in the config (any string; letters/digits/`-`/`.`/`_`). */
    id: string;
    /** Display name in the model picker. */
    name: string;
    /** AI SDK package — one of API_FORMATS' npm values (see apiFormatId). */
    npm: string;
    baseURL: string;
    /** Stored as `options.apiKey` — PLAINTEXT in the config file (custom
     * providers have no server-side credential store; the detail form
     * warns about this). Undefined = not set. */
    apiKey?: string;
    models: CustomProviderModelDef[];
}

/** Parse the raw config text into its root object; null when it isn't
 *  plain JSON (JSONC with comments, garbage…). */
function parseRoot(raw: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return parsed as Record<string, unknown>;
    } catch {
        return null;
    }
}

function providerMap(root: Record<string, unknown>): Record<string, unknown> | null {
    const section = root["provider"];
    if (section === undefined) return {};
    if (section === null || typeof section !== "object" || Array.isArray(section)) return null;
    return section as Record<string, unknown>;
}

function finitePositive(n: unknown): n is number {
    return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/** A model entry's `limit`, adopted only when BOTH context and output are
 * finite positives — a hand-written limit missing `output` would make the
 * server drop the whole provider entry (verified live on v2.0.11), so it
 * reads back as unset and the next save drops it, healing the entry. */
function parseModelLimit(model: Record<string, unknown> | null): {context: number; output: number} | undefined {
    if (!model) return undefined;
    const limit = model["limit"];
    if (limit === null || typeof limit !== "object" || Array.isArray(limit)) return undefined;
    const l = limit as Record<string, unknown>;
    if (!finitePositive(l["context"]) || !finitePositive(l["output"])) return undefined;
    return {context: l["context"], output: l["output"]};
}

/** A model entry's `modalities.input` folded into the vision flag: the
 * array's image membership when `modalities` is present, undefined when
 * absent (inherit the package default — image on both API packages). */
function parseModelVision(model: Record<string, unknown> | null): boolean | undefined {
    if (!model) return undefined;
    const modalities = model["modalities"];
    if (modalities === null || typeof modalities !== "object" || Array.isArray(modalities)) return undefined;
    const input = (modalities as Record<string, unknown>)["input"];
    if (!Array.isArray(input)) return undefined;
    return input.includes("image");
}

/** The custom providers defined in the raw config (entries carrying a
 *  `npm` package — fully self-defined, vs. overrides of known providers). */
export function customProviderDefs(raw: string): CustomProviderDef[] {
    const root = parseRoot(raw);
    if (!root) return [];
    const section = providerMap(root);
    if (!section) return [];
    const defs: CustomProviderDef[] = [];
    for (const [id, entry] of Object.entries(section)) {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
        const e = entry as Record<string, unknown>;
        if (typeof e["npm"] !== "string") continue;
        const options = (e["options"] ?? {}) as Record<string, unknown>;
        const models: CustomProviderModelDef[] = [];
        const modelsMap = e["models"];
        if (modelsMap !== null && typeof modelsMap === "object" && !Array.isArray(modelsMap)) {
            for (const [modelId, model] of Object.entries(modelsMap as Record<string, unknown>)) {
                const entry =
                    model !== null && typeof model === "object" && !Array.isArray(model)
                        ? model as Record<string, unknown>
                        : null;
                const name =
                    entry !== null && typeof entry["name"] === "string" ? entry["name"] as string : undefined;
                const limit = parseModelLimit(entry);
                const vision = parseModelVision(entry);
                models.push({
                    id: modelId,
                    ...(name ? {name} : {}),
                    ...(limit ? {limit} : {}),
                    ...(vision !== undefined ? {vision} : {}),
                });
            }
        }
        defs.push({
            id,
            name: typeof e["name"] === "string" ? e["name"] : id,
            npm: e["npm"] as string,
            baseURL: typeof options["baseURL"] === "string" ? options["baseURL"] : "",
            ...(typeof options["apiKey"] === "string" && options["apiKey"] !== ""
                ? {apiKey: options["apiKey"] as string}
                : {}),
            models,
        });
    }
    return defs;
}

/** The config object for one model entry: name, the token-limit PAIR
 * (never half-written — the server drops the whole provider on a limit
 * missing `output`, verified live on v2.0.11), and the explicit
 * image-input override. */
function modelEntry(m: CustomProviderModelDef): Record<string, unknown> {
    const entry: Record<string, unknown> = {};
    if (m.name) entry["name"] = m.name;
    if (m.limit && finitePositive(m.limit.context) && finitePositive(m.limit.output)) {
        entry["limit"] = {context: m.limit.context, output: m.limit.output};
    }
    if (m.vision === true) entry["modalities"] = {input: ["text", "image"]};
    else if (m.vision === false) entry["modalities"] = {input: ["text"]};
    return entry;
}

/** The opencode.json entry for one custom provider (docs' dialect). */
function providerEntry(def: CustomProviderDef): Record<string, unknown> {
    const models: Record<string, Record<string, unknown>> = {};
    for (const m of def.models) models[m.id] = modelEntry(m);
    return {
        npm: def.npm,
        ...(def.name ? {name: def.name} : {}),
        options: {
            baseURL: def.baseURL,
            ...(def.apiKey ? {apiKey: def.apiKey} : {}),
        },
        ...(Object.keys(models).length > 0 ? {models} : {}),
    };
}

/** Merge one custom provider into the raw config text, preserving every
 *  other field. Returns the new text, or null when the file isn't plain
 *  JSON (JSONC must not be machine-rewritten) or `provider` isn't an
 *  object. */
export function mergeCustomProvider(raw: string, def: CustomProviderDef): string | null {
    const root = parseRoot(raw);
    if (!root) return null;
    const section = providerMap(root);
    if (!section) return null;

    section[def.id] = providerEntry(def);
    root["provider"] = section;
    return JSON.stringify(root, null, 2);
}

/** Drop one provider entry (no-op when absent — idempotent). Returns the
 *  new text or null under the same rules as {@link mergeCustomProvider};
 *  an empty `provider` section is removed entirely. */
export function removeCustomProvider(raw: string, id: string): string | null {
    const root = parseRoot(raw);
    if (!root) return null;
    const section = providerMap(root);
    if (!section) return null;
    if (!(id in section)) return raw;
    delete section[id];
    if (Object.keys(section).length > 0) root["provider"] = section;
    else delete root["provider"];
    return JSON.stringify(root, null, 2);
}

/** Fresh config text for a file that doesn't exist yet. */
export function freshConfigWithProvider(def: CustomProviderDef): string {
    return JSON.stringify(
        {$schema: "https://opencode.ai/config.json", provider: {[def.id]: providerEntry(def)}},
        null,
        2,
    );
}

/** One provider's catalog models, picker-ready: server-disabled and
 *  deprecated entries dropped, duplicates merged (first occurrence
 *  wins), sorted by display name — the same hygiene rules
 *  useModelCatalog applies to the whole catalog. The server only lists
 *  models for ACTIVE providers, so an unconnected integration yields []. */
export function providerModels(models: ModelInfo[], providerID: string): ModelInfo[] {
    const usable = models.filter(
        (m) => m.providerID === providerID && m.enabled !== false && m.status !== "deprecated",
    );
    return usable
        .filter((m, i) => usable.findIndex((o) => o.modelID === m.modelID) === i)
        .sort((a, b) => (a.name ?? a.modelID).localeCompare(b.name ?? b.modelID));
}

/** Case-insensitive search over integration name/id, connected
 *  (credential-holding) integrations first; stable otherwise. */
export function filterIntegrations(list: IntegrationInfo[], query: string): IntegrationInfo[] {
    const q = query.trim().toLowerCase();
    const matched = q
        ? list.filter((i) => i.name.toLowerCase().includes(q) || i.id.toLowerCase().includes(q))
        : list.slice();
    return matched.sort((a, b) => Number(hasCredential(b)) - Number(hasCredential(a)));
}

function hasCredential(i: IntegrationInfo): boolean {
    return i.connections.some((c) => c.type === "credential");
}

/** Parsed view of an OAuth attempt's `instructions` string. `code` is the
 * device-flow verification code when the instructions carry one; `text` is
 * the human-facing remainder ("" when the whole string was just the code). */
export interface ParsedOAuthInstructions {
    code: string | null;
    text: string;
}

/** Splits an OAuth attempt's server-authored `instructions` into the
 * device-flow verification code (when present) and the remaining prose.
 * The server (v2.0.11) builds these strings from a handful of templates:
 *   xAI/Grok:        "Open https://… on any device and enter code: WPWT-BMND"
 *   GitHub Copilot:  "Enter code: ABCD-1234"
 *   OpenAI Codex:    "Enter code: XXX-XXX-XXX"
 *   code-less flows: "Complete Snowflake sign-in in your browser."
 * The code token is uppercase alnum (dashes allowed, 4–20 chars) right
 * after an "enter code:" tail — matched case-insensitively on the phrase
 * only, so the token itself stays verbatim for display/copy. */
export function parseOAuthInstructions(instructions: string): ParsedOAuthInstructions {
    const trimmed = instructions.trim();
    // m[1] = prose head (lazy — the only way to reach the $ anchor is
    // through the "enter code: TOKEN" tail), m[2] = the code token.
    const m = /^(.*?)[,;:]?\s*(?:and\s+)?enter\s+code:\s*([A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9])\s*$/i.exec(
        trimmed,
    );
    if (!m) return {code: null, text: trimmed};
    return {code: m[2], text: m[1].replace(/[,;:]$/, "").trim()};
}

/** Default package for custom providers — any OpenAI-compatible API. */
export const DEFAULT_NPM = "@ai-sdk/openai-compatible";

/** Provider IDs the config accepts (keys of the `provider` object). */
export const PROVIDER_ID_RE = /^[A-Za-z0-9._-]+$/;

/** Which field of a custom provider def failed validation (the save path
 * maps each to its user-facing message). */
export type CustomProviderInvalid = "fields" | null;

/** Validate an add/edit form draft before it is written to the config:
 * a provider needs a config-legal id, a base URL, a package and at
 *  least one non-empty model id. Pure. */
export function validateCustomProvider(def: CustomProviderDef): CustomProviderInvalid {
    if (
        !PROVIDER_ID_RE.test(def.id) || def.baseURL.trim() === "" ||
        def.npm.trim() === "" || def.models.filter((m) => m.id.trim() !== "").length === 0
    ) {
        return "fields";
    }
    return null;
}

/** The config text a save writes: a fresh document when the file was
 * absent (""), a merge into the current text otherwise. Null = the
 * current text is JSONC (comments) the merge must not touch. */
export function customProviderText(rawConfig: string, def: CustomProviderDef): string | null {
    return rawConfig === "" ? freshConfigWithProvider(def) : mergeCustomProvider(rawConfig, def);
}

// --- The provider-nav redesign's pure helpers (all node-tested) ---

/** The API formats the custom-provider form offers: a stable picker id
 * plus the npm package each writes into the config. Any OTHER npm value
 * (hand-written in the config) maps to "custom" — the picker shows it as
 * a read-only extra option instead of silently rewriting it. */
export interface ApiFormatOption {
    id: "openai" | "anthropic";
    npm: string;
}

export const API_FORMATS: readonly ApiFormatOption[] = [
    {id: "openai", npm: "@ai-sdk/openai-compatible"},
    {id: "anthropic", npm: "@ai-sdk/anthropic"},
];

/** Classify a def's npm package for the API-format picker. */
export function apiFormatId(npm: string): "openai" | "anthropic" | "custom" {
    for (const format of API_FORMATS) {
        if (format.npm === npm) return format.id;
    }
    return "custom";
}

/** Output limit assumed when the user enters only a context window — the
 * server requires the pair (see CustomProviderModelDef.limit). */
export const DEFAULT_MODEL_OUTPUT = 8192;

/** Editor strings → a model limit: both blank/non-positive → null (no limit
 * written); context alone adopts {@link DEFAULT_MODEL_OUTPUT} (the common
 * "the model card only states the context window" case); output alone is
 * meaningless without a context window and reads as null too. */
export function parseLimitInput(contextText: string, outputText: string): {context: number; output: number} | null {
    const context = parsePositiveInt(contextText);
    if (context == null) return null;
    return {context, output: parsePositiveInt(outputText) ?? DEFAULT_MODEL_OUTPUT};
}

function parsePositiveInt(text: string): number | null {
    const trimmed = text.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n > 0 ? n : null;
}

/** The context-limit badge text ("1M", "1.5M", "128K") for a model row;
 * null = no badge (unknown/absent limit). */
export function formatContextLimit(tokens: number | undefined | null): string | null {
    if (tokens == null || !Number.isFinite(tokens) || tokens <= 0) return null;
    if (tokens >= 1_000_000) {
        const millions = tokens / 1_000_000;
        const text = Number.isInteger(millions) ? String(millions) : String(Number(millions.toFixed(1)));
        return `${text}M`;
    }
    if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
    return String(Math.round(tokens));
}

/** Deterministic avatar background for an official provider: a hue
 * hashed from the provider id (stable across renders/sessions), tuned
 * per theme so white initials stay readable on it. */
export function providerAvatarColor(id: string, dark: boolean): string {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
        hash = (hash * 31 + id.charCodeAt(i)) % 100_000;
    }
    const hue = hash % 360;
    return dark ? `hsl(${hue} 38% 36%)` : `hsl(${hue} 58% 48%)`;
}

/** Whether a model row earns the「视觉」badge — image input capability
 * (the same rule visionCapableModels filters lists by, verified against
 * server v2.0.11: `capabilities.input: ["text", "image", …]`). */
export function modelSupportsImage(m: {capabilities?: {input?: string[]}}): boolean {
    return (m.capabilities?.input ?? []).includes("image");
}

// --- Web search (the server's built-in `websearch` tool) ---
//
// v2.0.11 facts (probed live on an isolated instance, schema read off
// /openapi.json): `websearch` is `false | {provider: <id> | "random"}`
// and nothing else (additionalProperties: false). `false` removes the
// tool from model requests; a provider id fixes the search provider ("A
// provider you chose directly never fails over"); "random" picks a
// registered provider and switches on a rate limit. The registered ids
// come from the SERVER (api/websearch.ts), never from a list here — an id
// the server does not know is dropped from its evaluation, and a newer
// server's providers must appear without an app update.

/** The provider id that means "pick a registered provider automatically". */
export const WEBSEARCH_RANDOM = "random";

/** The `websearch` field read back to a state. `invalid` is a READ state:
 *  a shape the server's schema rejects (true, {}, a bare string…) — the
 *  server treats it as "no selection", so the pane shows the unset choice
 *  plus a notice and never rewrites the file on its own. */
export type WebSearchSetting =
    | {state: "unset"}
    | {state: "disabled"}
    | {state: "provider"; id: string}
    | {state: "invalid"};

/** The values a save may write. */
export type WebSearchChoice = Exclude<WebSearchSetting, {state: "invalid"}>;

/** Read the `websearch` field of a raw config text. "" (an absent file)
 *  and a missing field both read as unset; null when the text is not
 *  plain JSON (the caller's JSONC refusal owns that case). */
export function readWebSearch(raw: string): WebSearchSetting | null {
    const root = raw === "" ? {} : parseRoot(raw);
    if (!root) return null;
    const value = root["websearch"];
    if (value === undefined) return {state: "unset"};
    if (value === false) return {state: "disabled"};
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const provider = (value as Record<string, unknown>)["provider"];
        if (typeof provider === "string" && provider !== "") return {state: "provider", id: provider};
    }
    return {state: "invalid"};
}

/** Merge a web-search choice into the raw config text, preserving every
 *  other field. "unset" REMOVES the field (the server's default state);
 *  a provider choice replaces the previous object wholesale. Returns the
 *  new text, or null under the same rules as {@link mergeCustomProvider};
 *  "" is written as a fresh document. */
export function writeWebSearch(raw: string, next: WebSearchChoice): string | null {
    const root: Record<string, unknown> | null = raw === "" ? {} : parseRoot(raw);
    if (!root) return null;
    if (next.state === "disabled") root["websearch"] = false;
    else if (next.state === "provider") root["websearch"] = {provider: next.id};
    else delete root["websearch"];
    return JSON.stringify(root, null, 2);
}
