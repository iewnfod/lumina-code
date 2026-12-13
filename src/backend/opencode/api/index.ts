import type {Backend} from "../../backend.ts";
import {ApiTransport} from "./transport.ts";
import {sessionsApi, type SessionApi} from "./sessions.ts";
import {vcsApi, type VcsApi} from "./vcs.ts";
import {shellApi, type ShellApi} from "./shell.ts";
import {catalogApi, type CatalogApi} from "./catalog.ts";
import {requestsApi, type RequestApi} from "./requests.ts";
import {integrationsApi, type IntegrationApi} from "./integrations.ts";
import {configApi, type ConfigApi} from "./config.ts";
import {websearchApi, type WebSearchApi} from "./websearch.ts";
import {fsApi, type FsApi} from "./fs.ts";

/**
 * `OpenCodeBackend` — the OpenCode BACKEND: a thin typed REST client for the
 * opencode server, and the first implementation of the frontend's
 * `Backend` contract (src/backend/backend.ts). The class declaration
 * asserts the contract (`implements Backend`): its contract half —
 * sessions, catalog, attention, files, shells, diffs, branches — is what
 * the connection context hands to the app, typed as `Backend`, and what
 * every store, hook and component depends on.
 *
 * The HOST-SPECIFIC domains on top of the contract —
 * `integrationsApi` (provider authentication), `configApi` (config
 * documents, loaded plugins, MCP servers) and `websearchApi` (the built-in
 * search-provider registry) — are OpenCode's own machinery with no neutral
 * shape yet (docs/BACKEND_CONTRACT.md §6). They stay on this class, are
 * reached only through `asOpenCode()` by the files on the boundary test's
 * allowlist, and are absent from `Backend`.
 *
 * Hand-rolled instead of using the SDK's runtime because the installed
 * server (v2.0.x) and the SDK's generated client drift on paths and body
 * encoding — the endpoints we use are more predictable pinned here,
 * against the paths verified against the real server (see each domain
 * file for its endpoint map and the live-verified quirks):
 *   sessions.ts      — session lifecycle, liveness, prompts, inbox, revert
 *   vcs.ts           — working-copy/turn diffs, branches, worktrees
 *   shell.ts         — background shells + the awaitShell poll primitive
 *   catalog.ts       — models/agents/providers/projects/commands/switches
 *   requests.ts      — permission asks + forms (the server→user channels)
 *   integrations.ts  — provider auth (API keys, OAuth, credentials)  [host]
 *   config.ts        — config documents, loaded plugins, MCP servers  [host]
 *   websearch.ts     — the built-in search-provider registry          [host]
 *   fs.ts            — location-confined reads + absolute-path writes
 *
 * The SDK is not used at all: its generated shapes drifted too, and
 * `types.ts` carried the hand-defined ones long before the contract
 * existed. Response envelope: the server wraps payloads as
 * `{"data": ...}`; the transport unwraps when present so callers get the
 * raw payload (transport.ts).
 *
 * COMPOSITION: the same-named interface below merges the domain method
 * declarations onto the class's instance type (declaration merging), and
 * the Object.assign pastes the method objects onto the prototype at
 * runtime — types and values stay in lockstep with zero inference
 * gymnastics. The domain objects are ThisType-bound to ApiTransport, so
 * their bodies see the (public-for-composition, @internal — see
 * transport.ts) plumbing members.
 *
 * PRIVATE TO THE ADAPTER: nothing outside src/backend/opencode/ imports
 * this file — the adapter's public entry (../index.ts) re-exports the
 * class. src/backend/boundary.test.ts enforces it.
 */
export interface OpenCodeBackend extends
    ApiTransport,
    SessionApi,
    VcsApi,
    ShellApi,
    CatalogApi,
    RequestApi,
    IntegrationApi,
    ConfigApi,
    WebSearchApi,
    FsApi {}

export class OpenCodeBackend extends ApiTransport implements Backend {
    constructor(baseUrl: string, authorization: string) {
        super(baseUrl, authorization);
    }
}

Object.assign(OpenCodeBackend.prototype, {
    ...sessionsApi,
    ...vcsApi,
    ...shellApi,
    ...catalogApi,
    ...requestsApi,
    ...integrationsApi,
    ...configApi,
    ...websearchApi,
    ...fsApi,
});
