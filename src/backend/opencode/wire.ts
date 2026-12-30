/**
 * OpenCode WIRE types that have no place in the contract (src/backend/
 * types.ts): the shapes of OpenCode's own configuration documents, its
 * plugin registry and its provider-authentication catalog. They back the
 * HOST-SPECIFIC half of the adapter — the methods that are deliberately NOT
 * on `Backend` (docs/BACKEND_CONTRACT.md §6) — and reach their consumers
 * only through the adapter's public entry (src/backend/opencode/index.ts),
 * never through the contract.
 *
 * Hand-defined from live observation of server v2.0.x (the npm SDK's
 * generated types drift from the installed server).
 */

// --- Integrations & credentials (verified against server v2.0.11) ---
//
// `/api/integration` enumerates every provider the server knows how to
// authenticate (226 on this build), each with its auth methods and the
// connections already established. Connecting a key (`connect/key`) or
// completing OAuth stores a credential and ACTIVATES the provider
// immediately — no server restart; the bus then emits `credential.updated`
// (EMPTY payload — consumers must re-fetch).

/** One extra input a key/oauth method may ask for (e.g. Azure's resource
 *  name). Only `type: "string"` fields exist on this server generation;
 *  answers ride the connect body's `answer` map. */
export interface IntegrationFormField {
    key: string;
    title?: string;
    required?: boolean;
    type: string;
    placeholder?: string;
}

/** Paste an API key (`POST /api/integration/{id}/connect/key`). */
export interface IntegrationKeyMethod {
    type: "key";
    label?: string;
    form?: IntegrationFormField[];
}

/** Provider is already authenticated via an environment variable. */
export interface IntegrationEnvMethod {
    type: "env";
    names: string[];
}

/** Browser OAuth (`POST /api/integration/{id}/connect/oauth` with this
 *  method's `id` as `methodID`). Supported by few providers (OpenAI's
 *  ChatGPT plans, GitHub Copilot, DigitalOcean, Zen, Poe, Snowflake, xAI). */
export interface IntegrationOAuthMethod {
    id: string;
    type: "oauth";
    label: string;
    form?: IntegrationFormField[];
}

export type IntegrationMethod =
    | IntegrationKeyMethod
    | IntegrationEnvMethod
    | IntegrationOAuthMethod;

/** An established connection. `credential` entries come from `/connect`
 *  flows (listed ACTIVE-FIRST — the server moves the active credential to
 *  index 0 on connect/activate; there is no explicit active flag on the
 *  wire); `env` entries mean an environment variable already works. */
export type IntegrationConnection =
    | {type: "credential"; id: string; label: string}
    | {type: "env"; name: string};

/** `GET /api/integration` entry. */
export interface IntegrationInfo {
    id: string;
    name: string;
    methods: IntegrationMethod[];
    connections: IntegrationConnection[];
}

/** `POST /api/integration/{id}/connect/oauth` result — open `url` in the
 *  system browser, then poll the attempt until it leaves "pending". */
export interface OAuthAttempt {
    attemptID: string;
    url: string;
    instructions: string;
    mode: "auto" | "code" | string;
    time?: {created?: number; expires?: number};
}

/** `GET /api/integration/{id}/connect/oauth/{attemptID}` — one of
 *  "pending" | "complete" | "failed" | "expired" (kept loose otherwise). */
export interface OAuthAttemptStatus {
    status: "pending" | "complete" | "failed" | "expired";
    [key: string]: unknown;
}

/** `GET /api/config` entry — configuration documents and discovery
 *  directories, lowest → highest priority. The FIRST entry is always the
 *  global config location (`~/.config/opencode` or the XDG override). */
export type OpencodeConfigEntry =
    | {type: "document"; path: string; info?: unknown}
    | {type: "directory"; path: string};

/** `GET /api/plugin` data entry — one LOADED plugin (server v2.0.11,
 *  curl-verified). `opencode.*` ids with source.type "builtin" are the
 *  server's own machinery (never user-toggleable); "local" is a plugin
 *  auto-discovered from a config root's `plugins/` directory (path points
 *  at its entry file), "package" one declared by a config document
 *  (npm name or local path in `target`). A plugin that FAILED to load
 *  carries state.status "failed" and may have NO id at all (the module
 *  never exported one) — such rows are display-only (the remove
 *  directive matches by id). A plugin disabled via a `plugins` remove
 *  directive simply does not appear here (see pluginsMcp.ts). */
export interface OpencodePluginInfo {
    /** The plugin's own declared id (its default export); absent when
     *  the module failed before exporting. */
    id?: string;
    source:
        | {type: "builtin"}
        | {type: "local"; path?: string}
        | {type: "package"; target?: string; version?: string; outdated?: boolean; updating?: boolean};
    state: {status: "active" | "failed"; error?: string; ref?: string};
}

/** `GET /api/websearch/provider` data entry — one REGISTERED search
 *  provider of the server's built-in `websearch` tool (v2.0.11:
 *  exa / firecrawl / parallel / tavily / tinyfish). The list is the
 *  whole registry, sorted by name; it says nothing about credentials. */
export interface WebSearchProviderInfo {
    id: string;
    name: string;
}

/** `GET /api/mcp` data entry — one MCP server from the effective config
 *  (server v2.0.11; DISABLED servers are listed too, as status
 *  "disabled" — curl-verified). The config-level toggle is
 *  `mcp.servers.<name>.disabled` (legacy shape: `mcp.<name>.enabled`),
 *  hot-reloaded on write. */
export interface McpServerInfo {
    name: string;
    status: {
        status: "connected" | "pending" | "disabled" | "failed" | "needs_auth";
        error?: string;
    };
    /** A remote server with OAuth enabled: the integration the server
     *  registered for itself at runtime (`mcp_<sha1(name + "\0" + url)
     *  [:16]>`, exactly one `type: "oauth"` method) — the ONLY way a
     *  `needs_auth` entry is signed in: there is no dedicated MCP auth
     *  endpoint, the sign-in is an OAuth attempt against this integration
     *  (api/integrations.ts getIntegration + opencode/useExtensions.ts).
     *  Absent on local servers and on remote ones with `oauth: false`,
     *  which have no flow to start. */
    integrationID?: string;
}
