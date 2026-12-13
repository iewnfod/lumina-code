import type {Backend} from "../backend.ts";
import {OpenCodeBackend} from "./api/index.ts";

/**
 * The OpenCode adapter's PUBLIC entry — the ONE module under
 * `src/backend/opencode/` the rest of the app may import
 * (docs/BACKEND_CONTRACT.md §10, rule R1). The transport below it
 * (`api/*`, `eventStream.ts`, `wire.ts`) is private to the adapter.
 *
 * Three things leave this file:
 *
 *  - `OpenCodeBackend` — the OpenCode backend. Its CONTRACT half satisfies
 *    `Backend` (src/backend/backend.ts) and is what the connection context
 *    hands to the app; consumers are typed against `Backend` and never
 *    import this class for that half.
 *  - `asOpenCode()` — the one door from contract-typed code to the
 *    host-specific half (below).
 *  - the WIRE types of the host-specific surface (`wire.ts`) — imported
 *    only by the files on the boundary test's allowlist, the code that
 *    genuinely depends on an OpenCode-only mechanism.
 */

export {OpenCodeBackend};
export type {OpencodeEvent} from "./eventStream.ts";
export type {
    IntegrationConnection,
    IntegrationEnvMethod,
    IntegrationFormField,
    IntegrationInfo,
    IntegrationKeyMethod,
    IntegrationMethod,
    IntegrationOAuthMethod,
    McpServerInfo,
    OAuthAttempt,
    OAuthAttemptStatus,
    OpencodeConfigEntry,
    OpencodePluginInfo,
    WebSearchProviderInfo,
} from "./wire.ts";

/**
 * Narrow the contract handle to the OpenCode backend — or null when the
 * connected backend is something else. The ONE door from contract-typed
 * code to the host-specific surface (the methods and wire types that are
 * deliberately NOT on `Backend`): a caller that gets null degrades exactly
 * as it would without the capability (skip, disable the pane, stay
 * local-only), never crashes. Only allowlisted files call this (the
 * boundary test, rule R2).
 */
export function asOpenCode(api: Backend | null): OpenCodeBackend | null {
    return api instanceof OpenCodeBackend ? api : null;
}
