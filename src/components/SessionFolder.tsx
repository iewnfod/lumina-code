import {type CSSProperties} from "react";
import {motion} from "framer-motion";
import {ChevronRight, Pin, Plus, X} from "lucide-react";
import {useColors} from "../hooks/colors.tsx";
import {whileHoverTap} from "../lib/motion.ts";
import ExitPresence, {ExitList} from "./ui/ExitPresence.tsx";
import {folderLabel} from "../lib/path.ts";
import {useWorktreeDirs} from "../opencode/worktreeSessions.ts";
import {useI18n} from "../hooks/i18n.tsx";
import {isMobileApp} from "../lib/platform.ts";
import {relativeAge, type SessionInfo} from "./sessionGrouping.ts";
import SessionTitle from "./SessionTitle.tsx";
import Hint from "./ui/Hint.tsx";

/** Sessions shown per folder before the "Show more" expander. */
export const MAX_VISIBLE_SESSIONS = 5;
/** The DAILY half's flat list cap — everything visible by default; the
 *  cap (and its expander) exists purely as a DOM-size guard for a
 *  future with hundreds of sessions. */
export const MAX_PLAIN_VISIBLE_SESSIONS = 50;

/**
 * One folder group in the sidebar: collapsible header (label + per-folder
 * new-session button + disclosure chevron), the session list, and the
 * "Show more / Show less" expander. The parent (SessionBar) owns which
 * folders are collapsed and how far each is expanded; this component
 * renders the state it's handed.
 *
 * `plain` strips the directory chrome for the DAILY half in TWO shapes:
 * with a `label` it renders a TIMELINE section header (今天 / 昨天 /
 * … — no new-session button, no path hint: the mode owns exactly one
 * workspace, and the header toggles collapse through the same
 * onToggleFolder); without one it is the headerless PINNED region at
 * the top of the list — always expanded, rows only. Both keep the much
 * higher reveal cap (`maxVisible`, 50 vs the dev folders' 5), the busy
 * dots, badges, ages and the show more/less expander.
 *
 * Motion is CSS: the folder body folds through .lum-fold (grid rows —
 * the browser animates the real height), the chevron rotates via a
 * transition, rows appear with .lum-enter and unmount without exit
 * choreography. The header's chevron and the buttons keep framer only
 * for the shared hover/tap spring.
 */
export default function SessionFolder({
    directory,
    label,
    sessions,
    visibleSessions,
    activeId,
    busyIds,
    pendingCounts,
    pinnedIds,
    pinnedCount = 0,
    onTogglePin,
    collapsed,
    now,
    foregroundColor,
    onSelect,
    onClose,
    onSessionHover,
    onToggleFolder,
    onNewInFolder,
    onShowMore,
    onShowLess,
    plain = false,
    maxVisible = MAX_VISIBLE_SESSIONS,
}: {
    /** The group's PROJECT directory — branch-worktree sessions arrive
     * merged into their main repo's folder ("" = the no-directory
     * bucket). On a plain group it only keys the show more/less and
     * collapse state. */
    directory: string;
    /** Plain groups only (the DAILY half): the section header's literal
     * text (今天 / 昨天 / …) — rendered in place of the directory
     * chrome, WITHOUT the new-session button (one workspace, no
     * per-folder directory to pin) or path hint. Absent on a plain
     * group = the headerless pinned region. */
    label?: string;
    /** Every session in the folder (PINNED-FIRST — the parent orders
     *  through sessionGrouping's orderSessions before slicing). */
    sessions: SessionInfo[];
    /** The slice currently revealed (pins + cap + expansions). */
    visibleSessions: SessionInfo[];
    activeId: string | null;
    busyIds?: ReadonlySet<string>;
    pendingCounts?: ReadonlyMap<string, number>;
    /** The user's pinned-session set (hooks/useSessionPins.ts) — drives
     *  the per-row pin button's state. */
    pinnedIds?: ReadonlySet<string>;
    /** Pinned rows in THIS folder — they bypass the reveal cap, so the
     *  expander's base is pinnedCount + maxVisible. */
    pinnedCount?: number;
    /** Toggle a session's pin (the indicator-slot button). */
    onTogglePin?: (id: string) => void;
    collapsed: boolean;
    /** Ticking "now" for relative ages (owned by SessionBar). */
    now: number;
    foregroundColor: string;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    /** Hover prefetch — warms a session's stats before it's opened. */
    onSessionHover?: (id: string) => void;
    onToggleFolder: (directory: string) => void;
    /** New session pinned to this folder (header +). */
    onNewInFolder: (directory?: string) => void;
    /** Reveal another batch — the value is the NEXT target visible
     *  count (the current one + the batch size). */
    onShowMore: (directory: string, target: number) => void;
    /** Collapse back to the default reveal (pinnedCount + cap). */
    onShowLess: (directory: string) => void;
    /** Plain mode (the DAILY half): a TIMELINE section when `label` is
     *  given (header + collapse), otherwise the headerless pinned
     *  region — rows only, always expanded. The `directory` prop then
     *  only keys the show more/less and collapse state. */
    plain?: boolean;
    /** The initial reveal cap ("Show more" grows past it in the same
     *  batch size). The DAILY half passes the higher flat-list guard. */
    maxVisible?: number;
}) {
    const colors = useColors();
    const t = useI18n();
    // MOBILE has no real hover: a finger press synthesizes hover first,
    // which would reveal the row's delete X mid-tap — the tap meant to
    // OPEN the session lands on the just-revealed X and deletes it. So
    // mobile rows carry NO delete affordance at all (deleting lives in
    // the title-bar ⋯ menu, App → TitleBar's onDeleteSession), and the
    // age/badge never hover-fade (the fade existed only to cross-fade
    // INTO the X). Desktop keeps the hover pattern unchanged.
    const mobile = isMobileApp();
    // Branch-worktree bindings feed the per-row branch chips — the
    // group is the PROJECT (the parent already grouped by main repo),
    // the branch is per-session metadata.
    const worktreeDirs = useWorktreeDirs();
    const visibleCount = visibleSessions.length;
    // The default reveal = pinned rows + the cap: pinned rows bypass the
    // cap entirely, so every expander threshold shifts by pinnedCount.
    const base = pinnedCount + maxVisible;
    // A plain group with NO label is the daily half's headerless pinned
    // region — no header, never folds. Every other shape (a directory
    // folder, a plain timeline section) folds through `collapsed`.
    const headerless = plain && label == null;

    return (
        <div>
            {!headerless && (
                <div
                    className="group/folder w-full flex items-center gap-1 px-3 pt-1.5 pb-1 text-2sm tracking-wider cursor-pointer transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-glass)] hover:opacity-70"
                    style={{color: colors.inactiveText}}
                    onClick={() => onToggleFolder(directory)}
                >
                {/* A TIMELINE section header (the daily half): the literal
                  * label is the whole content — no new-session button
                  * (the mode owns exactly one workspace, there is no
                  * per-section directory to pin) and no path hint. */}
                {label != null && (
                    <span className="block min-w-0 flex-1 truncate text-left">
                        {label}
                    </span>
                )}
                {/* The directory header shows the project directory's last
                  * segment (branch sessions share this folder; their branch
                  * is the row chip below) — the hint carries the full path. */}
                {label == null && (
                    <>
                    <Hint label={directory || undefined} className="min-w-0 flex-1">
                        <span className="block truncate text-left">
                            {directory ? folderLabel(directory) : t["Other Sessions"]}
                        </span>
                    </Hint>
                    <Hint label={t["New Session"]}>
                        <button
                            type="button"
                            className="shrink-0 flex items-center p-0.5 rounded-[var(--radius-xs)] opacity-0 lum-wash transition-opacity duration-[var(--duration-fast)] cursor-pointer group-hover/folder:opacity-100"
                            style={{"--lum-wash": colors.hoverOverlay} as CSSProperties}
                            onClick={(e) => {
                                e.stopPropagation();
                                onNewInFolder(directory || undefined);
                            }}
                        >
                            <Plus size={12} />
                        </button>
                    </Hint>
                    </>
                )}
                <span
                    className={`shrink-0 flex items-center transition-rotate duration-[var(--duration-base)] ease-[var(--ease-spring)] ${collapsed ? "" : "rotate-90"}`}
                >
                    <ChevronRight size={12} />
                </span>
            </div>
            )}
            {/* The folder body folds via .lum-fold (grid rows) and its
                rows mount only while open (held through the collapse
                transition — the exit engine): collapsed folders keep NO
                rows in the DOM. Session rows themselves leave through
                ExitList: a deleted row (user close, helper-session
                sweep) collapses in place, budget-limited so bulk sweeps
                don't stack twenty animations at once. */}
            <div className="lum-fold -mx-1.5" data-open={headerless || !collapsed}>
                {/* Breathing room inside the animated clip: horizontal
                    padding (with the matching negative margin above) keeps
                    row hover washes from being cut off at the sides, bottom
                    padding gives entering rows' rise room — all on an inner
                    layer so collapsing to 0fr clips it away too. A
                    HEADERLESS group (the pinned region) has no header
                    above, so the top padding stands in for the header's
                    breathing room. */}
                <div className={headerless ? "px-1.5 pt-1 pb-2" : "px-1.5 pt-0.5 pb-2"}>
                    <ExitPresence present={headerless || !collapsed} exitMs={300} budget={false}>
                        {() => (<>
                    <ExitList
                        items={visibleSessions}
                        keyOf={(session) => session.id}
                        exitMs={250}
                        exit={{animation: "lum-row-exit"}}
                        rowClassName="my-0.5"
                    >
                        {(session) => {
                            const isActive = session.id === activeId;
                            const pendingCount = pendingCounts?.get(session.id);
                            const isPinned = pinnedIds?.has(session.id) ?? false;
                            // The session's branch binding — present only
                            // for branch-worktree sessions (rows of the
                            // merged project folder).
                            const worktreeBinding =
                                session.directory != null ? worktreeDirs[session.directory] : undefined;
                            return (
                                <div className="lum-enter relative -mx-1.5 px-1.5 cursor-pointer">
                                    <div
                                        className={`group relative flex flex-row items-center justify-between pl-7 pr-3 py-2 rounded-[var(--radius-sm)] lum-wash ${isActive ? "bg-[var(--lum-wash-accent)]" : ""}`}
                                        style={{
                                            // The active row washes with the accent; a
                                            // plain row with the default hover wash.
                                            "--lum-wash": isActive ? colors.accentOverlay : colors.hoverOverlay,
                                        } as CSSProperties}
                                        onClick={() => onSelect(session.id)}
                                        onPointerEnter={() => onSessionHover?.(session.id)}
                                    >
                                        {/* The INDICATOR SLOT (the indent gutter left of the row) is
                                            shared by the busy dot and the pin: busy → the pulsing
                                            dot (a transient state wins the slot, the pin steps
                                            aside); pinned → the always-on filled pin; otherwise
                                            (DESKTOP) a hover-revealed pin outline that pins — the
                                            delete-X pattern down to the box: the trigger wrapper
                                            is the trailing slot's w-5 h-4, the button fills it
                                            and carries the delete X's exact classes (left-1
                                            keeps the title's 4px gap, the trailing slot's ml-1).
                                            MOBILE has no hover, so its pin is
                                            DISPLAY-ONLY: a pinned row still shows the filled pin
                                            (state must be visible, not just implied by the
                                            folder's ordering), but it never takes a tap — the
                                            toggle surface stays the title-bar ⋯ menu. */}
                                        {busyIds?.has(session.id) ? (
                                            <span
                                                className="absolute left-3 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full animate-pulse pointer-events-none"
                                                style={{backgroundColor: "var(--color-brand-lavender)"}}
                                            />
                                        ) : mobile ? (
                                            isPinned && (
                                                <span
                                                    className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center justify-center w-3.5 h-3.5 pointer-events-none"
                                                    style={{color: isActive ? foregroundColor : colors.inactiveText}}
                                                >
                                                    <Pin size={11} fill="currentColor"/>
                                                </span>
                                            )
                                        ) : onTogglePin && (
                                            <Hint
                                                label={isPinned ? t["Unpin session"] : t["Pin session"]}
                                                className="absolute left-1 top-1/2 -translate-y-1/2 w-5 h-4"
                                            >
                                                <button
                                                    type="button"
                                                    className={`w-full h-full flex items-center justify-center cursor-pointer rounded-[var(--radius-xs)] lum-wash${
                                                        isPinned
                                                            ? ""
                                                            : " opacity-0 transition-opacity duration-[var(--duration-fast)] group-hover:opacity-100"
                                                    }`}
                                                    style={{
                                                        "--lum-wash": colors.activeOverlay,
                                                        color: isActive ? foregroundColor : colors.inactiveText,
                                                    } as CSSProperties}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onTogglePin(session.id);
                                                    }}
                                                >
                                                    <Pin size={12} fill={isPinned ? "currentColor" : "none"}/>
                                                </button>
                                            </Hint>
                                        )}
                                        <div className="flex items-center gap-2 min-w-0 flex-1">
                                            <SessionTitle
                                                text={session.name}
                                                className="text-sm leading-tight"
                                                style={{
                                                    color: isActive ? foregroundColor : colors.inactiveText,
                                                }}
                                            />
                                        </div>
                                        {/* A branch-worktree session wears its branch
                                         * as a quiet chip — the folder is the PROJECT,
                                         * the branch is per-session metadata; the hint
                                         * carries the worktree's full (codename) path. */}
                                        {worktreeBinding && (
                                            <Hint label={session.directory ?? undefined} className="shrink-0">
                                                <span
                                                    className="text-2xs px-1.5 py-px rounded-[var(--radius-xs)]"
                                                    style={{background: "var(--lum-neutral-fill)", color: "var(--lum-neutral-text)"}}
                                                >
                                                    {worktreeBinding.branch}
                                                </span>
                                            </Hint>
                                        )}
                                        {/* Pending badge, age and the delete button
                                            share one fixed-width slot; hover cross-fades
                                            to the delete button so the title never shifts.
                                            A pending count (permissions + questions) takes
                                            the slot over from the age. MOBILE renders the
                                            badge/age without the fade and NO delete button
                                            (see `mobile` above). */}
                                        <div className="relative shrink-0 ml-1 w-5 h-4">
                                            {pendingCount != null && (
                                                <Hint label={t["Permission request"]} className="absolute inset-0">
                                                    <span
                                                        className={`w-full h-full flex items-center justify-end${mobile ? "" : " transition-opacity duration-[var(--duration-fast)] group-hover:opacity-0"}`}
                                                    >
                                                        <span
                                                            className="min-w-4 h-4 px-1 rounded-full text-2xs font-semibold leading-4 text-center select-none"
                                                            style={{backgroundColor: "var(--color-warning)", color: "#fff"}}
                                                        >
                                                            {pendingCount}
                                                        </span>
                                                    </span>
                                                </Hint>
                                            )}
                                            {pendingCount == null && session.updatedAt != null && (
                                                <span
                                                    className={`absolute inset-0 flex items-center justify-end text-2xs tabular-nums${mobile ? "" : " transition-opacity duration-[var(--duration-fast)] group-hover:opacity-0"}`}
                                                    style={{color: colors.inactiveText}}
                                                >
                                                    {relativeAge(session.updatedAt, now)}
                                                </span>
                                            )}
                                            {!mobile && (
                                                <Hint label={t["Delete session"]} className="absolute inset-0">
                                                    <button
                                                        className="w-full h-full flex items-center justify-center cursor-pointer opacity-0 rounded-[var(--radius-xs)] lum-wash transition-opacity duration-[var(--duration-fast)] group-hover:opacity-100"
                                                        style={{
                                                            "--lum-wash": colors.activeOverlay,
                                                            color: isActive ? foregroundColor : colors.inactiveText,
                                                        } as CSSProperties}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            onClose(session.id);
                                                        }}
                                                    >
                                                        <X size={12} />
                                                    </button>
                                                </Hint>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        }}
                    </ExitList>
                    {/* Expanded: split into two halves — left keeps
                        revealing another batch (the next absolute target
                        = current visible + batch size), right collapses
                        back to the default reveal (pins + cap). Fully
                        expanded → collapse only. The expander exists only
                        while NON-pinned sessions hide below the base (pins
                        are always visible). The DAILY half rides the same
                        expander past its higher cap. */}
                    {sessions.length > base && (
                        visibleCount > base ? (
                            <div className="flex flex-row w-full gap-1">
                                {visibleCount < sessions.length && (
                                    <motion.button
                                        type="button"
                                        {...whileHoverTap}
                                        className="flex-1 min-w-0 flex items-center justify-center px-2 py-1.5 text-2xs cursor-pointer rounded-[var(--radius-sm)] lum-wash"
                                        style={{color: colors.inactiveText} as CSSProperties}
                                        onClick={() => onShowMore(directory, visibleCount + maxVisible)}
                                    >
                                        {`${t["Show more"]} (${sessions.length - visibleCount})`}
                                    </motion.button>
                                )}
                                <motion.button
                                    type="button"
                                    {...whileHoverTap}
                                    className="flex-1 min-w-0 flex items-center justify-center px-2 py-1.5 text-2xs cursor-pointer rounded-[var(--radius-sm)] lum-wash"
                                    style={{color: colors.inactiveText} as CSSProperties}
                                    onClick={() => onShowLess(directory)}
                                >
                                    {t["Show less"]}
                                </motion.button>
                            </div>
                        ) : (
                            <motion.button
                                type="button"
                                {...whileHoverTap}
                                className="w-full flex items-center px-7 py-1.5 text-2xs cursor-pointer rounded-[var(--radius-sm)] lum-wash"
                                style={{color: colors.inactiveText} as CSSProperties}
                                onClick={() => onShowMore(directory, visibleCount + maxVisible)}
                            >
                                {`${t["Show more"]} (${sessions.length - visibleCount})`}
                            </motion.button>
                        )
                    )}
                    </>)}
                </ExitPresence>
                </div>
            </div>
        </div>
    );
}
