import {useCallback, useEffect, useState} from "react";
import {motion} from "framer-motion";
import {FolderInput, Plus, Settings} from "lucide-react";
import {Tab, Tabs} from "@heroui/react";
import Icon from "../assets/CO.svg";
import {isMacOS} from "../lib/platform.ts";
import {useNow} from "../hooks/useNow.ts";
import {CHROME_TITLE_BAR_HEIGHT} from "../constants.ts";
import {useSurfaceColors} from "../hooks/surfaceColors.ts";
import {useGlass} from "../hooks/useGlass.ts";
import {useCompositorBlurActive} from "../hooks/useBlurMyShell.ts";
import {glassSurface} from "../lib/glass.ts";
import {whileHoverTap} from "../lib/motion.ts";
import {useI18n, type TranslationKey} from "../hooks/i18n.tsx";
import {useScrollEdges, type ScrollEdges, fadeClasses} from "../hooks/useScrollEdges.ts";
import {useSidebarResizing, useSidebarWidth} from "../hooks/useSidebarWidth.ts";
import {getCollapsedFolders, setCollapsedFolders, useCollapsedFolders} from "../hooks/useCollapsedFolders.ts";
import {groupByDirectory, groupByTime, orderSessions, projectDirOf, summarizeModeActivity, type ModeActivitySummary, type SessionInfo, type TimeBucketId} from "./sessionGrouping.ts";
import {setAppMode, useAppMode, useGitAvailable, useModeSwitcherVisible} from "../opencode/appMode.ts";
import {useWorktreeDirs} from "../opencode/worktreeSessions.ts";
import {toggleSessionPin, useSessionPins} from "../hooks/useSessionPins.ts";
import SessionFolder, {MAX_PLAIN_VISIBLE_SESSIONS, MAX_VISIBLE_SESSIONS} from "./SessionFolder.tsx";
import Hint from "./ui/Hint.tsx";
import {Reveal} from "./ui/ExitPresence.tsx";
import type {CSSProperties, ReactNode} from "react";

/**
 * The app's sidebar — a vertical session list grouped by PROJECT
 * directory: a branch-worktree session joins its main repo's folder
 * (the branch rides the row as a chip, see SessionFolder) instead of
 * forking a second block for the worktree's codename path.
 * Ported from lumina-terminal's TabBar with the terminal-only machinery
 * stripped (tab tear-off/reorder drag controller, shell/app icons, update
 * banner, privileged-command dot); the layout, glass material, row anatomy
 * and motion are identical.
 *
 * The shell owns the folder state (which folders are collapsed, how far
 * each is expanded) and the ticking clock for relative ages; each group
 * renders through SessionFolder. The COLLAPSED set is persisted across
 * restarts (hooks/useCollapsedFolders.ts); the expanded width is the
 * persisted sidebar-width store (hooks/useSidebarWidth.ts), resized by
 * dragging the seam beside the bar (components/SidebarResizer.tsx).
 */

interface SessionBarProps {
    sessions: SessionInfo[];
    activeId: string | null;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    /** Create a session — in the given folder's directory, if any. */
    onNew: (directory?: string) => void;
    /** Open the import picker (external OpenCode sessions → sidebar).
     *  Absent renders no entry (the lumina-terminal port surface). */
    onImport?: () => void;
    /** Toggle the settings PAGE (the bottom-left gear, the VS Code
     *  shape — the settings surface is a full-area page over the
     *  conversation canvas, no longer a modal). Absent renders no
     *  entry. */
    onSettings?: () => void;
    /** Whether the settings page is open — drives the gear row's
     *  persistent active highlight. */
    settingsOpen?: boolean;
    /** How many external sessions the picker would offer (0/undefined
     *  hides the count, not the entry). */
    importableCount?: number;
    /** Hover prefetch — warms a session's stats before it's opened. */
    onSessionHover?: (id: string) => void;
    backgroundColor: string;
    foregroundColor: string;
    collapsed: boolean;
    /** Brand text shown in the sidebar's top-left. Falls back to "Lumina". */
    brandTitle?: string;
    /** Sessions with an execution in flight — show a pulsing indicator. */
    busyIds?: ReadonlySet<string>;
    /** Pending server requests per session (permissions + question
     *  forms) — shows a badge so blocked non-active sessions surface. */
    pendingCounts?: ReadonlyMap<string, number>;
}

/** Timeline bucket → its section header's i18n key (the DAILY half's
 *  groups — sessionGrouping's TimeBucketId rendered through t[]). */
const TIME_BUCKET_LABELS: Record<TimeBucketId, TranslationKey> = {
    today: "Today",
    yesterday: "Yesterday",
    week: "Previous 7 Days",
    month: "Previous 30 Days",
    earlier: "Earlier",
};

export default function SessionBar(props: SessionBarProps) {
    const {sessions, activeId, onSelect, onClose, onNew, onImport, onSettings, settingsOpen, importableCount, onSessionHover, backgroundColor, foregroundColor, collapsed, brandTitle, busyIds, pendingCounts} = props;
    const t = useI18n();

    // Ticking "now" so relative ages stay fresh (minute resolution —
    // re-rendering every 30s is plenty and keeps the list calm).
    const now = useNow(30_000);

    const colors = useSurfaceColors(backgroundColor);
    const {supportsGlass} = useGlass();
    const compositorBlur = useCompositorBlurActive();
    // The DAILY/DEV split (opencode/appMode.ts): the HeroUI tabs row is
    // the mode switcher, rendered once the git probe has SETTLED either
    // way — a CONFIRMED git-less machine keeps the tabs visible with
    // the dev half DISABLED (hovering it asks for a git install; its
    // features all assume git), while an UNKNOWN probe hides the row
    // entirely (nothing to switch yet). The probe itself fires at the
    // CONNECTION level (AppBody's useGitProbe — this bar is lazily
    // mounted inside the phone drawer); this component only READS the
    // verdict.
    const mode = useAppMode();
    const git = useGitAvailable();
    // The settings page's "Show mode switcher" switch (default on) hides
    // the ROW only: the two-page slider, the keyboard shortcut and the
    // settings page keep switching modes, so hiding it never strands
    // the user in one half.
    const switcherVisible = useModeSwitcherVisible();
    const showSwitcher = git !== null && switcherVisible;
    // The TWO-PAGE slider exists only on a confirmed git machine: with
    // git missing, useAppMode forces "daily", so the dev page would be
    // unreachable dead weight — the list renders as the plain single
    // page instead.
    const dualPage = git === true;
    const devDisabled = git === false;
    const dailySessions = sessions.filter((s) => s.mode === "daily");
    const devSessions = sessions.filter((s) => s.mode === "dev");
    // Mode-switcher indicators: surface running / pending activity on the
    // INACTIVE mode only — the focused mode's session rows are already
    // visible right below, so repeating badges on the active tab is noise.
    // A disabled dev tab (git-less machine) is unreachable and stays quiet.
    const dailyStatus = mode !== "daily"
        ? summarizeModeActivity(dailySessions, busyIds, pendingCounts)
        : null;
    const devStatus = mode !== "dev" && !devDisabled
        ? summarizeModeActivity(devSessions, busyIds, pendingCounts)
        : null;
    // The expanded width comes from the sidebar-width module store (the
    // resize seam in App sets it per pointermove — this subscription keeps
    // the per-move re-renders inside the sidebar, AppBody never re-renders).
    const sidebarWidth = useSidebarWidth();
    // While the seam is being dragged the width transition must be OFF: a
    // 400ms spring per pointermove would lag the pointer (rubber-banding).
    // The transition stays for the collapse/expand animation otherwise.
    const resizingSidebar = useSidebarResizing();
    // Conditional edge fades for the session list — ONE TRACKER PER
    // PAGE now (each half scrolls on its own while the slider slides):
    // content sits flush at the top (px-1.5 only), so the fades must
    // appear only while a side actually has hidden content.
    const dailyEdges = useScrollEdges<HTMLDivElement>();
    const devEdges = useScrollEdges<HTMLDivElement>();
    // Branch-worktree bindings feed the PROJECT grouping (a worktree
    // session merges into its main repo's folder) — subscribing here
    // also re-groups live the moment sendFirst records a new binding.
    const worktreeDirs = useWorktreeDirs();

    // Folders the user has collapsed (by directory path), PERSISTED across
    // restarts (hooks/useCollapsedFolders.ts — the sidebar-width pattern).
    // The active session's folder always re-expands so the open tab can't
    // vanish, which also un-collapses a restored open session's folder on
    // load. Reads/writes go through the module store synchronously; the eq
    // short-circuit keeps an unchanged set from touching the state file.
    const collapsedDirs = useCollapsedFolders();
    // Folders expanded past the default reveal; each "Show more" press
    // reveals another batch (entries store the ABSOLUTE target visible
    // count — the default being pinnedCount + cap). Deliberately NOT
    // persisted — restart resets the reveal to the default.
    const [extraDirs, setExtraDirs] = useState<Map<string, number>>(new Map());
    // The user's pinned sessions (per-project ordering preference,
    // persisted across restarts — hooks/useSessionPins.ts): pinned rows
    // float to the top of their folder and bypass the reveal cap.
    const pinnedIds = useSessionPins();
    const toggleFolder = useCallback((directory: string) => {
        const next = new Set(getCollapsedFolders());
        if (next.has(directory)) next.delete(directory);
        else next.add(directory);
        setCollapsedFolders(next);
    }, []);
    // Timeline sections the user collapsed (the DAILY half, keyed by
    // bucket id). Deliberately MEMORY-ONLY, unlike the dev half's
    // persisted collapsedDirs: a bucket key ("today") shifts MEANING
    // across midnight — a persisted fold would keep folding tomorrow's
    // sessions under today's stale verdict — so it must not survive a
    // restart. The active session's bucket never folds at all (see
    // renderGroups), the twin of the dev half's re-expand effect.
    const [timelineCollapsed, setTimelineCollapsed] = useState<Set<string>>(new Set());
    const toggleTimeline = useCallback((bucket: string) => {
        setTimelineCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(bucket)) next.delete(bucket);
            else next.add(bucket);
            return next;
        });
    }, []);
    useEffect(() => {
        if (activeId === null) return;
        // The folder key is the PROJECT directory — a branch-worktree
        // session's folder is its main repo's, so the re-expand lookup
        // maps through the same bindings the grouping uses.
        const dir = projectDirOf(sessions.find((s) => s.id === activeId)?.directory, worktreeDirs);
        const prev = getCollapsedFolders();
        if (prev.has(dir)) setCollapsedFolders(new Set([...prev].filter((d) => d !== dir)));
    }, [activeId, sessions, worktreeDirs]);

    const showMore = useCallback((directory: string, target: number) => {
        setExtraDirs((prev) => new Map(prev).set(directory, target));
    }, []);
    // Collapse back to the default reveal (pinnedCount + cap) — drop the
    // entry so the base stays dynamic as pins come and go.
    const showLess = useCallback((directory: string) => {
        setExtraDirs((prev) => {
            if (!prev.has(directory)) return prev;
            const next = new Map(prev);
            next.delete(directory);
            return next;
        });
    }, []);

    /** One half's folder list. The DAILY half is a TIMELINE: pinned
     *  sessions lift into a headerless top region (a pin must stay
     *  visible whatever its age — a pinned month-old session would
     *  otherwise sink into 「更早」), the rest bucket into the timeline
     *  sections (今天 / 昨天 / …, local CALENDAR days — the mode owns
     *  exactly one workspace, so time is the useful axis). The dev half
     *  groups by project as before. The show more/less state stays
     *  keyed by the group key, and the halves' keys never collide (""
     *  only ever belongs to the daily pinned region; timeline bucket
     *  ids are bare words, dev buckets are directory paths — and the
     *  halves never share the page). */
    const renderGroups = (list: SessionInfo[], plain: boolean) => {
        const rows: {key: string; sessions: SessionInfo[]; label?: string}[] = [];
        if (plain) {
            const pinnedRows: SessionInfo[] = [];
            const rest: SessionInfo[] = [];
            for (const s of list) (pinnedIds.has(s.id) ? pinnedRows : rest).push(s);
            if (pinnedRows.length > 0) rows.push({key: "", sessions: pinnedRows});
            for (const [bucket, bucketSessions] of groupByTime(rest, now)) {
                rows.push({key: bucket, sessions: bucketSessions, label: t[TIME_BUCKET_LABELS[bucket]]});
            }
        } else {
            for (const [directory, dirSessions] of groupByDirectory(list, worktreeDirs)) {
                rows.push({key: directory, sessions: dirSessions});
            }
        }
        return rows.map(({key, sessions: rawSessions, label}) => {
            // Pinned rows float to the top first (stable within each
            // half) — every count below derives from the ordered list.
            const groupSessions = orderSessions(rawSessions, pinnedIds);
            const pinnedCount = rawSessions.reduce((n, s) => n + (pinnedIds.has(s.id) ? 1 : 0), 0);
            const activeIndex = activeId === null ? -1 : groupSessions.findIndex((s) => s.id === activeId);
            // The daily half's two shapes: the headerless pinned region
            // shows EVERYTHING (its rows are the user's explicit
            // keep-visible picks — no cap, no expander), a timeline
            // section folds through the memory-only timelineCollapsed
            // set — and the ACTIVE session's bucket never folds (the
            // open row must stay reachable; this is the timeline twin
            // of the dev half's re-expand effect below). The dev half
            // keeps its persisted per-directory collapse.
            const pinnedRegion = plain && label == null;
            const collapsedFolder = plain
                ? label != null && timelineCollapsed.has(key) && activeIndex === -1
                : collapsedDirs.has(key);
            // Pinned rows DON'T count against the cap: the default
            // reveal is every pinned row + the folder's N most-recent
            // others; each "Show more" reveals another batch of the
            // same size (stored as the absolute target visible count).
            // The active session always stays visible even beyond the
            // current target. The DAILY half's timeline sections carry
            // a much higher guard (50 vs 5) — everything visible by
            // default, the cap existing purely as a DOM-size guard.
            const cap = plain ? MAX_PLAIN_VISIBLE_SESSIONS : MAX_VISIBLE_SESSIONS;
            const target = extraDirs.get(key) ?? pinnedCount + cap;
            const visibleCount = pinnedRegion
                ? groupSessions.length
                : Math.min(
                    groupSessions.length,
                    Math.max(target, activeIndex + 1),
                );
            return (
                <SessionFolder
                    key={key}
                    directory={key}
                    label={label}
                    sessions={groupSessions}
                    visibleSessions={groupSessions.slice(0, visibleCount)}
                    activeId={activeId}
                    busyIds={busyIds}
                    pendingCounts={pendingCounts}
                    pinnedIds={pinnedIds}
                    pinnedCount={pinnedCount}
                    onTogglePin={toggleSessionPin}
                    collapsed={collapsedFolder}
                    now={now}
                    foregroundColor={foregroundColor}
                    onSelect={onSelect}
                    onClose={onClose}
                    onSessionHover={onSessionHover}
                    onToggleFolder={plain ? toggleTimeline : toggleFolder}
                    onNewInFolder={onNew}
                    onShowMore={showMore}
                    onShowLess={showLess}
                    plain={plain}
                    maxVisible={cap}
                />
            );
        });
    };

    /** One mode-tab status indicator (the sidebar's busy dot / pending
     *  pill) in an INLINE unfurl slot — Reveal's column twin: it grows
     *  in from zero width and collapses out, so the label beside it
     *  glides instead of jumping. `spacer` is the slot end facing the
     *  label: the fixed-width spacer INSIDE the slot is the gap to it
     *  (a flex gap on the tab would appear the instant a zero-width
     *  slot mounts and jog the centred label). `content` renders only
     *  while present; Reveal keeps the last one as the collapsing
     *  ghost, so a finished run's dot stays visible while it folds. */
    const renderModeIndicator = (
        present: boolean,
        spacer: "start" | "end",
        content: ReactNode,
    ) => (
        <Reveal
            as="span"
            present={present}
            enterClassName="lum-inline-enter"
            exitClassName="lum-inline-exit"
            className="shrink-0"
        >
            <span className="flex items-center">
                {spacer === "start" && <span className="w-1.5 shrink-0"/>}
                {present ? content : null}
                {spacer === "end" && <span className="w-1.5 shrink-0"/>}
            </span>
        </Reveal>
    );

    /** Mode tab content: label flanked by the sidebar's own busy dot
     *  (left) and pending-count pill (right) when the mode is inactive. */
    const renderModeTab = (
        label: string,
        status: ModeActivitySummary | null,
        hint?: string | null,
    ) => {
        const text = <span className="block min-w-0 truncate">{label}</span>;
        const busy = status?.busy ?? false;
        const pending = status?.pending ?? 0;
        return (
            <>
                {renderModeIndicator(busy, "end", (
                    <span
                        className="w-1.5 h-1.5 rounded-full animate-pulse pointer-events-none"
                        style={{backgroundColor: "var(--color-brand-lavender)"}}
                    />
                ))}
                {hint ? (
                    <Hint label={hint} className="min-w-0 max-w-full">
                        {text}
                    </Hint>
                ) : text}
                {renderModeIndicator(pending > 0, "start", (
                    <span
                        className="min-w-4 h-4 px-1 rounded-full text-2xs font-semibold leading-4 text-center tabular-nums select-none shrink-0"
                        style={{backgroundColor: "var(--color-warning)", color: "#fff"}}
                    >
                        {pending}
                    </span>
                ))}
            </>
        );
    };

    /** One scrolling half-page of the slider. */
    const page = (list: SessionInfo[], edges: ScrollEdges<HTMLDivElement>, plain: boolean) => (
        <div
            ref={edges.ref}
            onScroll={edges.onScroll}
            className={`h-full overflow-y-auto overflow-x-hidden px-1.5 lum-fade-md ${isMacOS() ? "pt-1.5" : ""}${fadeClasses(edges)}`}
            data-tauri-drag-region
        >
            {renderGroups(list, plain)}
        </div>
    );

    // The sidebar wears the glass material over the content canvas. On
    // platforms where backdrop-filter is unreliable (Linux/Wayland), this
    // falls back to an opaque derived surface — same visual role, no blur —
    // unless compositor blur is live (Blur my Shell), in which case it
    // goes translucent and the extension blurs behind the window.
    const glass = glassSurface(backgroundColor, supportsGlass, {blurPx: 16, compositorBlur});

    return (
        <div
            className={`flex flex-col h-full select-none overflow-hidden${
                resizingSidebar
                    ? ""
                    : " transition-[width,min-width,opacity] duration-[var(--duration-slow)] ease-[var(--ease-spring)]"
            }`}
            style={{
                width: collapsed ? 0 : sidebarWidth,
                minWidth: collapsed ? 0 : sidebarWidth,
                ...glass,
            }}
        >
            {/* On macOS this intentionally stays empty: the native Overlay
                traffic lights occupy this full-width chrome row. Keeping it
                equal to TitleBar prevents the first session row from sliding
                underneath the window controls. */}
            <div
                data-tauri-drag-region
                className="shrink-0 px-3 flex flex-row items-center"
                style={{
                    height: CHROME_TITLE_BAR_HEIGHT,
                    color: foregroundColor,
                }}
            >
                <div className="flex flex-row items-center gap-1.5" data-tauri-drag-region>
                    {!isMacOS() && (
                        <>
                            <img
                                src={Icon}
                                alt=""
                                className="h-5 w-5 pointer-events-none"
                            />
                            <span className="text-sm font-medium truncate leading-tight">
                                {brandTitle ?? "Lumina"}
                            </span>
                        </>
                    )}
                </div>
            </div>

            {/* The mode switcher — HeroUI tabs with the sliding selection
                indicator. Rendered once the git probe has SETTLED: a
                confirmed git-less machine shows the dev tab DISABLED
                (isDisabled + the install-git hover hint — discoverable
                rather than vanished), and while the probe is still
                pending there is simply nothing to switch yet. */}
            {showSwitcher && (
                <div className="lum-mode-tabs shrink-0 px-3 pt-1 pb-2" data-tauri-drag-region>
                    <Tabs
                        aria-label={t["Mode"]}
                        selectedKey={mode}
                        onSelectionChange={(key) => {
                            if (key === "daily" || key === "dev") setAppMode(key);
                        }}
                    >
                        {/* Segmented-control background: the neutral ladder's
                            fill token over the chrome glass (the badge/chip
                            precedent), pill-shaped. */}
                        <Tabs.List
                            aria-label={t["Mode"]}
                            className="rounded-full"
                            style={{background: "var(--lum-neutral-fill)"}}
                        >
                            {/* The indicator lives INSIDE each Tab (the
                                react-aria pattern: it renders within the
                                SELECTED tab and animates across via the
                                SharedElement transition — as a TabList
                                sibling it renders outside the transition
                                scope and crashes). The disabled dev tab
                                carries its hint INSIDE the tab (Hint's
                                tooltip trigger must not wrap a Tab —
                                TabList builds its collection from direct
                                Tab children). */}
                            <Tab id="daily">
                                {renderModeTab(t["Daily"], dailyStatus)}
                                <Tabs.Indicator/>
                            </Tab>
                            <Tab id="dev" isDisabled={devDisabled}>
                                {renderModeTab(
                                    t["Development"],
                                    devStatus,
                                    devDisabled ? t["Install git to use development mode"] : null,
                                )}
                                <Tabs.Indicator/>
                            </Tab>
                        </Tabs.List>
                    </Tabs>
                </div>
            )}

            {/* The session list: a TWO-PAGE HORIZONTAL SLIDER when the
                dev half is enterable (both halves stay MOUNTED — collapsed
                folders, scroll positions and "show more" states survive
                a switch; only the strip translates, CSS owns the motion
                per §3.7), or a plain single scrolling page on a
                git-less machine. */}
            <div className="flex-1 min-h-0 overflow-hidden" data-tauri-drag-region>
                <div
                    className={
                        dualPage
                            ? "flex h-full w-[200%] transition-transform duration-[var(--duration-slow)] ease-[var(--ease-glass)]"
                            : "h-full"
                    }
                    style={dualPage
                        ? {transform: mode === "daily" ? "translateX(0)" : "translateX(-50%)"}
                        : undefined}
                >
                    <div className={dualPage ? "w-1/2 h-full min-w-0" : "h-full"}>
                        {page(dailySessions, dailyEdges, true)}
                    </div>
                    {dualPage && (
                        <div className="w-1/2 h-full min-w-0">{page(devSessions, devEdges, false)}</div>
                    )}
                </div>
            </div>

            {/* Bottom actions. Settings leads the group (the row the
             * old Plugins & MCP entry used to occupy): toggles the
             * full-area settings PAGE over the conversation canvas, the
             * accent highlight staying lit while the page is open so
             * the toggle reads at a glance. The Plugins & MCP entry
             * MOVED INTO the settings page (the extensions tab) — no
             * sidebar row anymore. */}
            {onSettings && (
                <div className="shrink-0 px-1.5 pt-0.5">
                    <motion.button
                        type="button"
                        {...whileHoverTap}
                        className={`w-full flex flex-row items-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] cursor-pointer transition-colors duration-[var(--duration-base)] ease-[var(--ease-glass)] ${
                            settingsOpen ? "" : "hover:bg-[var(--lum-new-session-hover)]"
                        }`}
                        style={
                            settingsOpen
                                ? {
                                    background: colors.accentOverlay,
                                    color: colors.textPrimary,
                                } as CSSProperties
                                : {
                                    "--lum-new-session-hover": colors.hoverOverlay,
                                    color: colors.inactiveText,
                                } as CSSProperties
                        }
                        onClick={onSettings}
                    >
                        <Settings size={14}/>
                        <span className="text-sm truncate leading-tight">{t["Settings"]}</span>
                    </motion.button>
                </div>
            )}

            {/* Import leads external OpenCode sessions (TUI/CLI/other
                instances) into the sidebar via the picker modal; the
                trailing count (import candidates in the shared storage)
                surfaces multi-instance activity at a glance. */}
            {onImport && (
                <div className="shrink-0 px-1.5 pt-0.5">
                    <motion.button
                        type="button"
                        {...whileHoverTap}
                        className="w-full flex flex-row items-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] cursor-pointer hover:bg-[var(--lum-new-session-hover)] transition-colors duration-[var(--duration-base)] ease-[var(--ease-glass)]"
                        style={{
                            "--lum-new-session-hover": colors.hoverOverlay,
                            color: colors.inactiveText,
                        } as CSSProperties}
                        onClick={onImport}
                    >
                        <FolderInput size={14}/>
                        <span className="text-sm truncate leading-tight">{t["Import Session"]}</span>
                        {importableCount != null && importableCount > 0 && (
                            <span
                                className="ml-auto shrink-0 min-w-4 h-4 px-1 rounded-full text-2xs font-semibold leading-4 text-center tabular-nums select-none"
                                style={{background: "var(--lum-neutral-fill)", color: "var(--lum-neutral-text)"}}
                            >
                                {importableCount}
                            </span>
                        )}
                    </motion.button>
                </div>
            )}

            {/* New session — its own full-width row at the sidebar's bottom
                (bottom-left of the window). No folder given → App defaults
                to the previous session's project (each folder header's +
                pins that folder). */}
            <div className="shrink-0 px-1.5 pt-0.5 pb-1.5">
                <motion.button
                    type="button"
                    {...whileHoverTap}
                    className="w-full flex flex-row items-center gap-2 px-3 py-2 rounded-[var(--radius-sm)] cursor-pointer hover:bg-[var(--lum-new-session-hover)] transition-colors duration-[var(--duration-base)] ease-[var(--ease-glass)]"
                    style={{
                        "--lum-new-session-hover": colors.hoverOverlay,
                        color: colors.inactiveText,
                    } as CSSProperties}
                    onClick={() => onNew()}
                >
                    <Plus size={14}/>
                    <span className="text-sm truncate leading-tight">{t["New Session"]}</span>
                </motion.button>
            </div>
        </div>
    );
}
