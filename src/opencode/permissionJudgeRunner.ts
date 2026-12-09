import type {AgentSession, ChatMessage, PermissionRequest} from "../backend/types.ts";
import type {Backend} from "../backend/backend.ts";
import type {BackendEventHandler} from "../backend/events.ts";
import {readProjectPermissions, type ProjectFsApi} from "./projectPermissions.ts";
import type {PermissionModeId} from "./permissionModes.ts";
import {LUMINA_JUDGE_AGENT_ID, type JudgeLevel} from "./toolPluginConfig.ts";
import {
    assistantReplyText,
    buildJudgePrompt,
    cacheAgeMs,
    cacheGet,
    cachePut,
    cheapGate,
    createJudgeScheduler,
    JUDGE_MAX_CONCURRENT,
    JUDGE_TIMEOUT_MS,
    ladderDirectoryOf,
    markHeld,
    parseVerdict,
    pushAudit,
    releaseHeld,
    resolveJudgeContext,
    signatureOf,
    type JudgeScheduler,
    type JudgeToolCall,
    type JudgeVerdict,
    type VerdictCache,
} from "./permissionJudge.ts";

/**
 * The permission judge's ORCHESTRATION — everything that happens to one
 * `permission.asked` between the gate and the verdict, with no React
 * and no app singletons: every outside touch is a dep the hook injects
 * (hooks/usePermissionJudge.ts is the thin wiring; the decisions live in
 * permissionJudge.ts). node-tested end to end against a fake backend +
 * bus (permissionJudgeRunner.test.ts).
 *
 * THE HOLD (why this module exists in this shape): an ask the judge is
 * going to look at must be INVISIBLE from the instant it arrives — card,
 * sidebar badge and desktop notification — and an allowed ask must never
 * become visible at all. Both rest on WHERE the hold is marked and
 * released relative to the list that renders the card:
 *
 * - MARKED synchronously inside `onAsked`, before the first `await`. The
 *   caller adds the ask to its state in the same bus dispatch, so the
 *   two land in one commit. (Marking it after the async directory-mode
 *   read left one fs/read round trip per ask in which the card mounted
 *   and the notification fired.)
 * - for an ALLOW, released by the `permission.replied` EVENT alone (the
 *   same dispatch that removes the ask from the list). Releasing when our
 *   reply's HTTP response returns would un-hide an ask whose removal is
 *   still in flight on the event stream — two channels, no ordering
 *   guarantee — and flash its card.
 * - every other exit releases right here: not judged (before any await,
 *   or right after the mode read), ask / timeout / failure (once the
 *   verdict is known). permissionJudge's auto-release timer is the
 *   backstop for a lost event.
 *
 * ORDER INSTEAD OF CARDS: an ask beyond JUDGE_MAX_CONCURRENT queues under
 * its signature and stays held. Jobs sharing a signature never overlap,
 * so a burst on one directory costs ONE model call — the siblings read
 * the warm verdict cache.
 *
 * SUBAGENT CHILDREN: an ask from a session outside the root-only sidebar
 * list (an explore/review child — the exploration phase's main source of
 * external-directory asks) is judged under the PARENT conversation's
 * directory and mode, with the parent's latest user message as the
 * intent. The child's transcript is untracked, so the triggering tool
 * call is pulled from its newest message page once, inside the hold.
 */

/** The backend slice the runner touches — narrowed so the node tests
 *  stay fake-able (a full `Backend` satisfies it). */
export type JudgeApi = Pick<
    Backend,
    "createSession" | "sendPrompt" | "listMessagesPage" | "interruptSession" | "deleteSession" | "replyPermission"
> &
    ProjectFsApi;

/** What one call needs: the helper session's pinned model + the
 *  configured threshold (the gate's shell table follows the level; the
 *  agent's system text follows it through the config document). */
export interface JudgeRunnerConfig {
    model: {providerID: string; modelID: string};
    level: JudgeLevel;
}

/** The case file's two intent signals (resolveJudgeContext's shape). */
interface JudgeContext {
    toolCall: JudgeToolCall | null;
    lastUserText: string | null;
}

/** Everything the runner touches outside its own module — read through
 *  getters where the value moves under it (a reconnect replaces the api,
 *  a settings save replaces the config, the session list reorders). */
export interface JudgeRunnerDeps {
    api: () => JudgeApi | null;
    subscribe: (handler: BackendEventHandler) => () => void;
    /** The judge's configuration; null = off. */
    config: () => JudgeRunnerConfig | null;
    /** The sidebar's ROOT session list (children never appear in it). */
    sessions: () => readonly AgentSession[];
    /** A session's tracked transcript; undefined = untracked. */
    messagesOf: (sessionId: string) => readonly ChatMessage[] | undefined;
    /** The parent conversation behind a subagent child, when known. */
    parentOf: (childId: string) => string | undefined;
    log: {info: (message: string) => void; warn: (message: string) => void};
    /** The model call's ceiling (default JUDGE_TIMEOUT_MS). */
    timeoutMs?: number;
    /** How recent a cached ALLOW an ask with an UNRESOLVED tool call may
     *  replay (default UNRESOLVED_ALLOW_WINDOW_MS; 0 = never). */
    unresolvedAllowWindowMs?: number;
    /** The scheduler to queue under (default: one shared per app run). */
    scheduler?: JudgeScheduler;
}

export interface JudgeRunner {
    /** `permission.asked` — the whole intake: gate, hold, mode read,
     *  judgment, release. Returns before anything async runs. */
    onAsked(request: PermissionRequest): void;
    /** `permission.replied` — an ask settled (ours or the human's). */
    onReplied(requestId: string): void;
    /** Forget the directory → mode cache (a config write may have
     *  switched a directory's ladder). */
    invalidateModes(): void;
    /** Resolve once every judgment started so far has settled. */
    drain(): Promise<void>;
}

/** One scheduler per app run: the concurrency budget is global, and a
 *  remount of the provider must not double it. */
const sharedScheduler = createJudgeScheduler(JUDGE_MAX_CONCURRENT);

/** How long a directory's mode is trusted without a re-read. */
const MODE_TTL_MS = 30_000;

/** An ask whose tool call stayed UNRESOLVED replays a cached allow only
 *  when that entry is younger than this — i.e. it was written moments ago
 *  by the sibling ahead of it in the same scheduler lane, the same wave
 *  of tool calls. An older allow covered a tool nobody can name (the tool
 *  name is what separates a read from a write), so the ask is judged
 *  again instead of inheriting it. */
const UNRESOLVED_ALLOW_WINDOW_MS = 5_000;

/** Resolve once the helper session's run reaches a terminal state (or
 *  the timeout fires — the caller then interrupts and falls back).
 *  Subscribed BEFORE the prompt POST so a fast model cannot slip an
 *  event between the send and the listener. `cancel` tears the listener
 *  and the timer down on paths that never await the outcome (a failed
 *  send) — without it they would linger until the timeout. */
function waitForRunEnd(
    subscribe: (handler: BackendEventHandler) => () => void,
    sessionID: string,
    timeoutMs: number,
): {promise: Promise<"ended" | "timeout">; cancel: () => void} {
    let settled = false;
    let off = (): void => {};
    let finish = (_value: "ended" | "timeout"): void => {};
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    const promise = new Promise<"ended" | "timeout">((resolve) => {
        finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            off();
            resolve(value);
        };
    });
    off = subscribe((event) => {
        if (settled) return;
        if (
            (event.type === "session.execution.succeeded" ||
                event.type === "session.execution.failed" ||
                event.type === "session.execution.interrupted") &&
            (event.data as {sessionID?: string}).sessionID === sessionID
        ) {
            finish("ended");
        }
    });
    return {promise, cancel: () => finish("ended")};
}

export function createJudgeRunner(deps: JudgeRunnerDeps): JudgeRunner {
    const scheduler = deps.scheduler ?? sharedScheduler;
    const timeoutMs = deps.timeoutMs ?? JUDGE_TIMEOUT_MS;
    const unresolvedAllowWindowMs = deps.unresolvedAllowWindowMs ?? UNRESOLVED_ALLOW_WINDOW_MS;
    const verdictCache: VerdictCache = new Map();
    const modeCache = new Map<string, {mode: PermissionModeId; at: number}>();
    /** Directory → the mode read in flight. Judgments queue, so a burst
     *  reaches this step together — without the dedupe every ask of the
     *  wave would re-read the same config (two fs/reads each). */
    const modeReads = new Map<string, Promise<PermissionModeId | null>>();
    /** Bumped by invalidateModes: a read that STARTED before the
     *  invalidation may still answer its ask, but must not refill the
     *  cache with a pre-write answer. */
    let modeGeneration = 0;
    /** The judgment chains still running — what `drain` waits on. */
    const inFlight = new Set<Promise<void>>();

    const resolveMode = (api: JudgeApi, directory: string): Promise<PermissionModeId | null> => {
        const now = Date.now();
        const hit = modeCache.get(directory);
        if (hit && hit.at > now - MODE_TTL_MS) return Promise.resolve(hit.mode);
        const pending = modeReads.get(directory);
        if (pending) return pending;
        const generation = modeGeneration;
        const read = (async () => {
            try {
                const state = await readProjectPermissions(api, directory);
                // A failed read stays uncached (and unjudged): the next
                // ask retries.
                if (state.kind !== "ok") return null;
                if (generation === modeGeneration) {
                    modeCache.set(directory, {mode: state.mode, at: Date.now()});
                }
                return state.mode;
            } finally {
                modeReads.delete(directory);
            }
        })();
        modeReads.set(directory, read);
        return read;
    };

    /** The session whose DIRECTORY and MODE govern an ask: the asking
     *  session itself, or the parent conversation for a subagent child.
     *  `messages` is that owner's tracked transcript. */
    const ownerOf = (
        sessionId: string,
    ): {session: AgentSession; messages: readonly ChatMessage[] | undefined} | null => {
        const list = deps.sessions();
        const own = list.find((s) => s.id === sessionId);
        if (own) return {session: own, messages: deps.messagesOf(sessionId)};
        const parentId = deps.parentOf(sessionId);
        if (parentId === undefined) return null;
        const parent = list.find((s) => s.id === parentId);
        return parent ? {session: parent, messages: deps.messagesOf(parentId)} : null;
    };

    /** ONE model call: a transient helper session, the case file as its
     *  prompt, the reply parsed leniently. null = no verdict (timeout,
     *  call failure, unparseable reply) — the caller falls back to the
     *  human card. The helper is deleted whatever happens. */
    const callJudgeModel = async (
        api: JudgeApi,
        config: JudgeRunnerConfig,
        request: PermissionRequest,
        context: JudgeContext,
    ): Promise<JudgeVerdict | null> => {
        let helperId: string | null = null;
        try {
            const session = await api.createSession({
                agent: LUMINA_JUDGE_AGENT_ID,
                model: config.model,
                metadata: {source: "lumina-tools"},
                title: "permission-judge",
            });
            helperId = session.id;
            const wait = waitForRunEnd(deps.subscribe, helperId, timeoutMs);
            try {
                await api.sendPrompt(helperId, buildJudgePrompt(request, context.toolCall, context.lastUserText));
                if ((await wait.promise) === "timeout") {
                    const id = helperId;
                    api.interruptSession(id)
                        .catch((e) => deps.log.warn(`Permission judge interrupt failed on ${id}: ${e}`));
                    deps.log.warn(`Permission judge timed out on ${request.id}; falling back to the card`);
                    return null;
                }
                const page = await api.listMessagesPage(helperId);
                return parseVerdict(assistantReplyText(page.data ?? []));
            } finally {
                wait.cancel();
            }
        } catch (e) {
            deps.log.warn(`Permission judge call failed on ${request.id}: ${e}`);
            return null;
        } finally {
            if (helperId) {
                const id = helperId;
                api.deleteSession(id)
                    .catch((e) => deps.log.warn(`Permission judge helper cleanup failed on ${id}: ${e}`));
            }
        }
    };

    /** Apply an ALLOW: reply `once` (never a saved rule) and record the
     *  audit entry once the reply landed. True when OUR reply landed;
     *  false on any failure (a 404 = already settled — the human clicked
     *  first, or the sibling client judged too). */
    const replyAllow = async (
        api: JudgeApi,
        request: PermissionRequest,
        reason: string,
        level: JudgeLevel,
    ): Promise<boolean> => {
        const now = Date.now();
        try {
            await api.replyPermission(request.sessionID, request.id, "once");
            pushAudit({
                requestId: request.id,
                sessionID: request.sessionID,
                action: request.action,
                resources: request.resources,
                reason,
                time: now,
                level,
            });
            deps.log.info(
                `Permission judge allowed ${request.action} ${request.resources.join(", ")}: ${reason || "(no reason)"}`,
            );
            return true;
        } catch (e) {
            if ((e as {status?: number}).status !== 404) {
                deps.log.warn(`Permission judge reply failed on ${request.id}: ${e}`);
            }
            return false;
        }
    };

    /** Run (or join) the judgment of one HELD ask and apply the verdict.
     *  True when OUR allow reply landed; false when the ask stays pending
     *  for the human. */
    const judgeAsk = async (
        api: JudgeApi,
        config: JudgeRunnerConfig,
        request: PermissionRequest,
        contextIn: JudgeContext,
    ): Promise<boolean> => {
        let context = contextIn;
        await scheduler.run(signatureOf(request, context.toolCall), async () => {
            // Re-arm the auto-release: the queued wait must not eat into
            // this ask's judgment window.
            markHeld(request.id);
            // The triggering tool call is unknown when the asking session's
            // transcript is untracked (a subagent child, a background
            // conversation) — pull that session's newest page once.
            if (!context.toolCall) {
                const page = await api.listMessagesPage(request.sessionID).catch(() => null);
                const resolved = page?.data ? resolveJudgeContext(page.data, request.source) : null;
                if (resolved?.toolCall) context = {...context, toolCall: resolved.toolCall};
            }
            const now = Date.now();
            const sig = signatureOf(request, context.toolCall);
            const remembered = cacheGet(verdictCache, sig, now);
            // An UNRESOLVED tool call never replays an older cached ALLOW
            // (the tool name is what separates a read from a write): only
            // a cached "ask", or an allow from the wave it queued with.
            const age = cacheAgeMs(verdictCache, sig, now);
            const fromThisWave = age !== null && age < unresolvedAllowWindowMs;
            if (remembered && (remembered.verdict === "ask" || context.toolCall || fromThisWave)) return;
            const verdict =
                (await callJudgeModel(api, config, request, context)) ?? {verdict: "ask", reason: ""};
            // Remember it either way: the SAME signature (the siblings
            // queued behind this call, the next tool call in the
            // directory) skips the model — an allow is replayed, an ask
            // goes straight to the card.
            cachePut(verdictCache, sig, verdict, now);
        });
        const verdict = cacheGet(verdictCache, signatureOf(request, context.toolCall), Date.now());
        if (verdict?.verdict !== "allow") {
            deps.log.info(`Permission judge asks the human (card released): ${verdict?.reason || "(no reason)"}`);
            return false;
        }
        return replyAllow(api, request, verdict.reason, config.level);
    };

    /** Everything after the synchronous hold. Owns the hold's release on
     *  every path EXCEPT a landed allow (see the module doc). Never
     *  rejects. */
    const runJudgment = async (
        api: JudgeApi,
        config: JudgeRunnerConfig,
        request: PermissionRequest,
        context: JudgeContext,
        directory: string,
    ): Promise<void> => {
        let replied = false;
        try {
            const mode = await resolveMode(api, directory);
            if (mode !== "balanced") {
                deps.log.info(
                    `Permission judge skipped (mode ${mode ?? "unknown"} in ${directory}): ${request.resources.join(", ")}`,
                );
                return;
            }
            replied = await judgeAsk(api, config, request, context);
        } catch (e) {
            deps.log.warn(`Permission judge run failed on ${request.id}: ${e}`);
        } finally {
            if (!replied) releaseHeld(request.id);
        }
    };

    return {
        onAsked(request) {
            const api = deps.api();
            const config = deps.config();
            if (!api || !config) return;
            // The cheap synchronous gate FIRST — an ask we will never judge
            // must not cost a config read and is NEVER held: its card shows
            // immediately. The tool call and user intent come from the
            // in-memory message store (sync, free).
            const own = resolveJudgeContext(deps.messagesOf(request.sessionID) ?? [], request.source);
            const cheap = cheapGate(request, own.toolCall, true, verdictCache, Date.now(), config.level);
            if (!cheap.proceed) {
                // Observability: every silent skip of the user-facing
                // feature logs its reason (asks are low-frequency,
                // user-visible events — one line each is fine).
                deps.log.info(
                    `Permission judge skipped (${cheap.reason}): ${request.action} ${request.resources.join(", ")}`,
                );
                return;
            }
            // WILL be judged (or released by a gate below): hold NOW, in
            // the ask event's own synchronous dispatch.
            markHeld(request.id);

            const owner = ownerOf(request.sessionID);
            if (!owner) {
                releaseHeld(request.id);
                deps.log.info(
                    `Permission judge skipped (no owning session for ${request.sessionID}): ${request.resources.join(", ")}`,
                );
                return;
            }
            // A subagent child has no tracked transcript of its own: the
            // intent is the PARENT conversation's latest user message.
            const context: JudgeContext = {
                toolCall: own.toolCall,
                lastUserText:
                    own.lastUserText ??
                    (owner.messages ? resolveJudgeContext(owner.messages, undefined).lastUserText : null),
            };
            const sessionDirectory = owner.session.location?.directory ?? owner.session.directory;
            if (!sessionDirectory) {
                releaseHeld(request.id);
                deps.log.info(
                    `Permission judge skipped (owning session has no directory): ${request.resources.join(", ")}`,
                );
                return;
            }
            // The ladder's directory ≠ the session's directory for DAILY
            // sessions (their per-session folders carry no config; the
            // workspace root owns the ladder — the same mapping the
            // permission picker makes).
            const directory = ladderDirectoryOf(sessionDirectory, owner.session.metadata?.["mode"]);
            const run = runJudgment(api, config, request, context, directory);
            inFlight.add(run);
            const done = (): void => {
                inFlight.delete(run);
            };
            void run.then(done, done);
        },
        onReplied(requestId) {
            // The ask settled (ours or the human's) — release the hold so
            // nothing stays suppressed. For our own allows this is the
            // ONE release, in the same dispatch as the list's removal.
            releaseHeld(requestId);
        },
        invalidateModes() {
            modeGeneration += 1;
            modeCache.clear();
            modeReads.clear();
        },
        async drain() {
            while (inFlight.size > 0) {
                await Promise.all([...inFlight]);
            }
        },
    };
}
