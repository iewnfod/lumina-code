import type {WebSearchProviderInfo} from "../wire.ts";
import {ApiTransport} from "./transport.ts";

/**
 * The WEB SEARCH domain of the opencode REST client — the server's
 * built-in search-provider registry, read by the Model settings' web
 * search pane. Verified against server v2.0.11.
 *
 * v2.0.11 facts (probed live on an isolated instance and read off the
 * embedded source):
 *
 *  - `websearch` is a SERVER-BUILT-IN tool (`opencode.tool.websearch`),
 *    not a plugin's. Its config is the top-level `websearch` field of
 *    opencode.json: `false` removes the tool from model requests,
 *    `{provider: <id> | "random"}` picks the provider. The field is
 *    edited through the config document (components/settings/
 *    modelConfig.ts) — the experimental config PATCH accepts `shell`
 *    only.
 *  - the registry holds five built-in providers — exa, firecrawl,
 *    parallel, tavily, tinyfish. `GET /api/websearch/provider` lists
 *    ALL of them and says nothing about credentials (each provider's key
 *    lives in the integrations catalog, `/api/integration`), and every
 *    one of them answers without a key (the server's keyless mode).
 *  - WARMUP: the FIRST call per server answers `[]` while the location's
 *    websearch service lazily initializes; the list is complete about
 *    250ms later (five cold starts: 222–250ms). The adapter passes the
 *    answer through — callers re-check an empty list once (the
 *    BranchPicker precedent for the VCS twin of this race).
 *  - the reply is `{location, data}` — NOT `{"data": …}`-enveloped —
 *    hence requestLocationData.
 *
 * This domain is HOST-SPECIFIC (docs/BACKEND_CONTRACT.md §6): it stays on
 * `OpenCodeBackend`, is absent from `Backend`, and reaches its consumers
 * only through `asOpenCode()`.
 */
export interface WebSearchApi {
    listWebSearchProviders(): Promise<WebSearchProviderInfo[]>;
}

/** The web search domain methods (see the interface); composed onto the
 *  OpenCodeBackend prototype in index.ts. */
export const websearchApi: WebSearchApi & ThisType<ApiTransport> = {
    /** Every registered search provider (see the module header). An
     *  EMPTY list can be the warmup answer — re-check once before
     *  believing it. */
    listWebSearchProviders(): Promise<WebSearchProviderInfo[]> {
        return this.requestLocationData("/api/websearch/provider", [] as WebSearchProviderInfo[]);
    },
};
