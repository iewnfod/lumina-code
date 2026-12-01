import {useCallback, useMemo} from "react";
import TitleBar from "./components/TitleBar.tsx";
import SessionSurface from "./components/SessionSurface.tsx";
import StatsCardSwap from "./components/StatsCardSwap.tsx";
import SessionBar from "./components/SessionBar.tsx";
import SidebarResizer from "./components/SidebarResizer.tsx";
import WelcomeScreen from "./components/WelcomeScreen.tsx";
import BootScreen from "./components/BootScreen.tsx";
import ChatView from "./components/chat/ChatView.tsx";
import {ComposerSelectionProvider, useComposerSelectionValue} from "./components/composer/selectionContext.tsx";
import WorkspaceStatsCard from "./components/stats/WorkspaceStatsCard.tsx";
import SettingsPage, {settingsTabLabel, type SettingsTab} from "./components/settings/SettingsPage.tsx";
import ImportSessionsModal from "./components/ImportSessionsModal.tsx";
import RenameSessionModal from "./components/RenameSessionModal.tsx";
import MaskedSurface from "./components/ui/MaskedSurface.tsx";
import {useMaximized} from "./hooks/maximized.ts";
import {usePaddingOffset} from "./hooks/paddingOffset.ts";
import {useDragRegionDoubleClick} from "./hooks/useDragRegionDoubleClick.ts";
import {useGlass} from "./hooks/useGlass.ts";
import {useI18n, type TranslationKey} from "./hooks/i18n.tsx";
import {usePhoneLayout} from "./hooks/useLayoutMode.ts";
import {useSystemTheme} from "./hooks/useSystemTheme.ts";
import {useThemePreference} from "./hooks/useThemePreference.ts";
import {useSurfaceColors} from "./hooks/surfaceColors.ts";
import {ColorsProvider, useColors} from "./hooks/colors.tsx";
import {useWindowOutline} from "./hooks/useWindowOutline.ts";
import {useBmsFocusRefresh, useCompositorBlurActive} from "./hooks/useBlurMyShell.ts";
import {useWindowFirstShow} from "./hooks/useWindowFirstShow.ts";
import {useChromeThemeSync} from "./hooks/useChromeThemeSync.ts";
import {useNotifications} from "./hooks/useNotifications.ts";
import {useServerFrp} from "./hooks/useServerFrp.ts";
import {useSettingsSync} from "./hooks/useSettingsSync.ts";
import {useBackLevel} from "./hooks/useBackLevel.ts";
import {toggleSessionPin, useSessionPins} from "./hooks/useSessionPins.ts";
import {glassSurface, windowOutline} from "./lib/glass.ts";
import {isColorDark, withAlpha} from "./lib/color.ts";
import {isLinux, isCefRuntime, isMobileApp} from "./lib/platform.ts";
import {appThemeFor, type ChromeTheme} from "./lib/theme.ts";
import {useOpenCode} from "./backend/opencode/useOpenCode.ts";
import type {ConnectionErrorReason} from "./backend/backend.ts";
import {sessionMode, setAppMode, gitAvailable, useAppMode, useGitProbe} from "./opencode/appMode.ts";
import {useSessionFlow} from "./opencode/useSessionFlow.ts";
import {useDirectoryBranch} from "./opencode/useDirectoryBranch.ts";
import {useLuminaToolsInstall} from "./opencode/useLuminaTools.ts";
import {useOfficeToolsInstall} from "./opencode/useOfficeTools.ts";
import {CatalogProvider} from "./opencode/catalogContext.tsx";
import {ConnectionProvider, useConnection} from "./backend/connectionContext.tsx";
import {SessionDataProvider, useSessionData} from "./opencode/sessionDataContext.tsx";
import {ensureSessionSeeded, interruptSessionRun} from "./opencode/useSessionMessages.ts";
import {useWorktreeDirs} from "./opencode/worktreeSessions.ts";
import {flatSessionOrder, cycleSessionId, traySessionRows} from "./components/sessionGrouping.ts";
import {useKeyboardShortcuts} from "./hooks/useKeyboardShortcuts.ts";
import {useTraySessions} from "./hooks/useTraySessions.ts";
import {useAppSurfaces} from "./hooks/useAppSurfaces.ts";
import {requestComposerFocus} from "./hooks/useComposerFocus.ts";
import {prefetchSessionActivity} from "./opencode/useSessionActivity.ts";
import type {SessionUsage} from "./backend/types.ts";

/** The mobile remote connection's actionable errors (useOpenCode's
 * ConnectionErrorReason): shown in the WELCOME screen's status line in
 * the user's language instead of the raw wire message — same keys the
 * login screen used to own, now shared by the connection-stage gate. */
const CONNECTION_ERROR_TEXT: Record<ConnectionErrorReason, TranslationKey> = {
    "no-desktop": "No desktop registered for this account. Enable remote access in the desktop app's Server settings first.",
    "desktop-offline": "Cannot reach your desktop. Make sure Lumina Code is running on your computer with remote access enabled.",
};

/**
 * Layout shell, ported from lumina-terminal's App.tsx: outer transparent
 * window frame with rounded corners, then SessionBar (left glass sidebar) +
 * TitleBar over a MaskedSurface content area that exposes the chrome glass
 * layer through its rounded corners.
 *
 * Split in two since the context refactor: InnerApp is the connection +
 * theme shell (useOpenCode, the palette, the three providers), AppBody is
 * everything else — it consumes the contexts (connection / catalog /
 * session data) and hosts the session flow, the surface choreography and
 * the chrome.
 *
 * The conversation row (`.lum-row`) is a CSS size CONTAINER: the
 * conversation column's width tiers and the stats panel's flow-vs-float
 * are container queries in main.css — the browser measures, nothing in
 * JS does. The chrome palette is derived ONCE and provided through
 * ColorsProvider (hooks/colors.tsx) plus the --lum-wash CSS vars seeded
 * on the root.
 */

function InnerApp({isMaximized}: {isMaximized: boolean}) {
    const themePreference = useThemePreference();
    const systemTheme = useSystemTheme();
    const resolvedTheme = themePreference === "system" ? systemTheme : themePreference;
    const {theme: effectiveTheme, bg: effectiveBg, fg: effectiveFg, dark, contentBg} = appThemeFor(resolvedTheme);

    // The ONE palette derivation: provided via ColorsProvider and seeded
    // as the app-wide hover-wash CSS vars below.
    const colors = useSurfaceColors(effectiveBg);

    // Glass material filling the content area. The chat surface is clipped to
    // a rounded rectangle; its four corners are transparent, exposing this
    // chrome layer beneath — so the chrome reads as a continuous frame
    // wrapping the content with rounded inner corners.
    const {supportsGlass} = useGlass();

    // Compositor blur (GNOME + Blur my Shell): when live, the window
    // base paints translucent and the extension blurs behind the whole
    // window — see hooks/useBlurMyShell.ts.
    const compositorBlur = useCompositorBlurActive();

    // The Linux window outline is a user preference (General settings);
    // see the outline overlay in AppBody.
    const outlineEnabled = useWindowOutline();

    // --- OpenCode connection (the context split's base layer) ---
    const {status: connectionStatus, api, subscribe} = useOpenCode();

    useWindowFirstShow();

    // The user may toggle Blur my Shell (or its applications component)
    // in GNOME's UI while Lumina is unfocused — re-probe on focus regain
    // so a stale "active" can't leave the window see-through without
    // blur. No-op off Linux.
    useBmsFocusRefresh();

    useChromeThemeSync(effectiveBg, dark, systemTheme);

    // The chrome glass layer is derived per connection state (supportsGlass
    // flips only on platform; compositorBlur on the BMS probe), so
    // computing it inline is fine.
    const chromeGlass = glassSurface(effectiveBg, supportsGlass, {blurPx: 16, compositorBlur});

    return (
        <ColorsProvider colors={colors}>
        <ConnectionProvider api={api} subscribe={subscribe} status={connectionStatus}>
            <CatalogProvider>
                <SessionDataProvider>
                    <AppBody
                        isMaximized={isMaximized}
                        effectiveTheme={effectiveTheme}
                        effectiveBg={effectiveBg}
                        effectiveFg={effectiveFg}
                        contentBg={contentBg}
                        chromeGlass={chromeGlass}
                        outlineEnabled={outlineEnabled}
                        compositorBlur={compositorBlur}
                    />
                </SessionDataProvider>
            </CatalogProvider>
        </ConnectionProvider>
        </ColorsProvider>
    );
}

function AppBody({
    isMaximized,
    effectiveTheme,
    effectiveBg,
    effectiveFg,
    contentBg,
    chromeGlass,
    outlineEnabled,
    compositorBlur,
}: {
    isMaximized: boolean;
    effectiveTheme: ChromeTheme;
    effectiveBg: string;
    effectiveFg: string;
    contentBg: string | null;
    chromeGlass: React.CSSProperties;
    outlineEnabled: boolean;
    compositorBlur: boolean;
}) {
    const t = useI18n();
    const colors = useColors();
    const {api, subscribe, status: connectionStatus} = useConnection();
    const {pendingCounts, foreignSessions, renameSession} = useSessionData();
    const {
        sessions,
        busyIds,
        activeId,
        setActiveId,
        activeSession,
        effectiveModel,
        effectiveAgent,
        approveAgent,
        pendingDirectory,
        pendingBranch,
        changeModel,
        changeAgent,
        changeStagedBranch,
        newSession,
        changeDirectory,
        sendFirst,
        deleteSession,
        sendBlocked,
    } = useSessionFlow();
    const busy = activeId !== null && busyIds.has(activeId);
    // The active session's working directory — scopes the stats card's
    // workspace diff AND keys the card layer: same-directory session
    // switches keep the card mounted (no exit/enter animation), a
    // cross-directory switch remounts it so it animates with the swap.
    const activeDirectory = activeSession
        ? activeSession.directory ?? activeSession.location?.directory ?? null
        : null;
    // The title bar's branch chip: the ACTIVE session's directory, or
    // the welcome screen's staged project (useDirectoryBranch caches per
    // directory, so switches paint instantly). On the welcome screen a
    // STAGED branch wins — that is the branch the first send will pin.
    const titleBranch = useDirectoryBranch(api, activeDirectory ?? pendingDirectory);
    const shownBranch = activeSession ? titleBranch : (pendingBranch ?? titleBranch);
    // Cumulative usage of the open session (seeded from the session list,
    // live-patched by session.usage.updated) — feeds the composer's ring.
    const activeUsage: SessionUsage | null = activeSession
        ? {tokens: activeSession.tokens, cost: activeSession.cost}
        : null;
    const connected = connectionStatus.state === "connected";

    // Keep Lumina Code's custom-tools plugin installed on the server (its
    // always-on plan_mode tool — the model's way to switch the session
    // into Plan Mode — must exist from the first prompt on). No-op once
    // current; failures only log.
    useLuminaToolsInstall();

    // The office-tools plugin (write_document / read_document) rides the
    // same connect-time install discipline; its config writes share the
    // lock with the installer above.
    useOfficeToolsInstall();

    // Desktop notifications (Settings → General → Notifications): watches
    // run ends and user-attention events across every root session, gated
    // by the stored mode + focus mute. Pure decisions live in
    // opencode/notificationTriggers.ts.
    useNotifications(activeId);

    // REMOTE ACCESS (frp direct route): while the server connection is
    // configured AND remote-enabled, registers the local opencode
    // password with the server and supervises the frpc sidecar — mobile
    // clients then hit this machine's opencode directly through
    // /t/<routeId>/ on the server (see hooks/useServerFrp.ts +
    // src-tauri/src/frp.rs). No-op on mobile.
    useServerFrp();

    // MULTI-CLIENT SETTINGS SYNC: reconciles the synced settings (system
    // prompt, vision tool, model visibility) against the account's
    // authoritative copy on lumina-code-server — pure LWW per key, local
    // edits upload, other devices' values land (hooks/useSettingsSync.ts
    // + opencode/settingsSync.ts). Idle without a server connection.
    useSettingsSync();

    // The dev-mode GIT GATE's probe (opencode/appMode.ts), mounted at
    // the CONNECTION level: the phone layout's SessionBar (the old
    // mount point) is lazily mounted inside the drawer, and the boot
    // gate (BootScreen) now WAITS on the probe's settlement — mounting
    // it there too would leave a closed drawer's boot waiting on a
    // probe that never starts. Once per connection; a settled verdict
    // short-circuits re-probes.
    useGitProbe(api);

    // Overlay-surface orchestration (settings page / mobile drawer /
    // import modal) — hooks/useAppSurfaces.ts.
    const {
        settings, openSettings, closeSettings, toggleSettings, setSettingsTab,
        drawerOpen, setDrawerOpen, closeDrawer,
        importOpen, setImportOpen,
        renameOpen, setRenameOpen,
    } = useAppSurfaces();

    // The mobile LAYOUT split (see hooks/useLayoutMode.ts — tablet
    // mode): `phoneLayout` drives the LAYOUT branches — the sidebar as
    // a DRAWER (TitleBar hamburger, the only session navigation on a
    // phone) vs DOCKED, the stats resize seam, the corner cutaways. In
    // tablet mode (layout pinned/auto-resolved to "desktop") the
    // sidebar docks like the desktop's, the resize seam mounts, and
    // the stats panel's flex-sibling container-query tier becomes
    // reachable (a wide row) with no further gating here.
    const phoneLayout = usePhoneLayout();
    // The user's pinned sessions (hooks/useSessionPins.ts) — feeds the
    // title-bar ⋯ menu's pin entry for the ACTIVE session (all
    // platforms; the sidebar reads the same store through SessionBar's
    // own subscription).
    const pinnedIds = useSessionPins();
    // SYSTEM BACK closes the drawer (phone layout): it is the top page
    // level while open — same as tapping the scrim.
    useBackLevel(phoneLayout && drawerOpen, closeDrawer);
    // The sidebar gear's toggle: opening RESUMES the last-viewed pane
    // (the tab survives a close; only a deep-link overrides it).
    // Sidebar navigation LEAVES the settings surface: clicking a session
    // (or new-session) is an explicit intent to view the conversation —
    // the settings page is a PEER surface of the session/welcome swap,
    // and the gear row is what swaps back to it.
    const selectSession = useCallback((id: string) => {
        setActiveId(id);
        closeSettings();
    }, [setActiveId, closeSettings]);
    // Forwards the folder's directory (a folder-header "+") into the
    // flow's newSession — dropping it here left the welcome composer's
    // staged directory untouched when composing with no active session.
    const startNewSession = useCallback((directory?: string) => {
        newSession(directory);
        closeSettings();
    }, [newSession, closeSettings]);
    const changeSettingsTab = useCallback((tab: SettingsTab | null) => {
        setSettingsTab(tab);
    }, []);
    // Stable so the memoized ChatView/ChatInput subtree skips re-rendering.
    const openModelConfig = useCallback(() => openSettings("model"), [openSettings]);

    // The session-import picker (the sidebar's Import row): external
    // OpenCode sessions (TUI/CLI/other instances) joining the whitelist.
    // The modal consumes the session-data context itself; App owns only
    // the open flag, like the settings modal. (The Plugins & MCP manager
    // moved INTO the settings page — the extensions tab.)

    const sessionInfos = sessions.map((s) => ({
        id: s.id,
        name: s.title?.trim() || t["Untitled"],
        directory: s.directory ?? s.location?.directory,
        updatedAt: s.time?.updated,
        mode: sessionMode(s),
    }));

    // Sidebar hover prefetch: warm a session's activity stats AND its
    // message store before it is opened, so a click lands on cached data
    // — the surface choreography then skips its loading phase entirely
    // and the entrance starts right after the exit.
    const hoverPrefetchSession = useCallback((id: string) => {
        if (!api) return;
        const directory = sessionInfos.find((s) => s.id === id)?.directory ?? null;
        prefetchSessionActivity(api, subscribe, id, directory);
        ensureSessionSeeded(api, id);
    }, [api, subscribe, sessionInfos]);

    // --- 全局快捷键（lib/shortcuts.ts + hooks/useKeyboardShortcuts.ts）---
    // The listener mounts ONCE and reads actions through a ref, so
    // rebuilding this map per render is fine — every callback closes
    // over live flow state.
    const appMode = useAppMode();
    const worktreeDirs = useWorktreeDirs();
    // 会话循环顺序 = 当前模式那半边侧栏的可见平铺（flatSessionOrder 与
    // SessionBar 的 renderGroups 同源）——快捷键的跳转与屏幕上的行序
    // 一致；欢迎屏下 null activeId 落在首/末行。
    const cycleOrder = useMemo(
        () =>
            flatSessionOrder(
                sessionInfos.filter((s) => s.mode === appMode),
                worktreeDirs,
                pinnedIds,
                appMode === "daily",
            ),
        [sessionInfos, worktreeDirs, pinnedIds, appMode],
    );
    const shortcutActions = useMemo(
        () => ({
            newSession: startNewSession,
            toggleSettings,
            importSessions: () => {
                // Opens the session-import picker — same as the sidebar's
                // Import row (an overlay modal, safe over any surface).
                setImportOpen(true);
            },
            interruptSession: () => {
                // Only a genuinely running session stops; the shared
                // discipline (stopping marker + inbox sweep) is the
                // transcript stop button's own interruptSessionRun.
                if (!api || !activeId || !busy) return;
                void interruptSessionRun(api, activeId);
            },
            nextSession: () => {
                const id = cycleSessionId(cycleOrder, activeId, 1);
                if (id !== null && id !== activeId) selectSession(id);
            },
            prevSession: () => {
                const id = cycleSessionId(cycleOrder, activeId, -1);
                if (id !== null && id !== activeId) selectSession(id);
            },
            focusComposer: () => {
                // The settings surface unloads the composer — closing it
                // swaps the session/welcome surface back while the focus
                // token already carries the request (the newly mounted
                // ChatInput focuses on mount when the token is > 0).
                if (settings.open) closeSettings();
                requestComposerFocus();
            },
            switchMode: () => {
                // Same GIT GATE as the sidebar's switcher (appMode.ts):
                // dev is enterable only on a CONFIRMED git machine —
                // unknown (probe pending/failed) keeps the switch hidden
                // in the UI, so it stays inert here too, while leaving
                // dev is always allowed.
                if (appMode === "daily" && gitAvailable() !== true) return;
                setAppMode(appMode === "daily" ? "dev" : "daily");
            },
        }),
        [api, activeId, busy, cycleOrder, appMode, startNewSession, toggleSettings, setImportOpen, selectSession, settings.open, closeSettings],
    );
    useKeyboardShortcuts(shortcutActions);

    // The SYSTEM TRAY's running-session segment (src-tauri/src/tray.rs +
    // hooks/useTraySessions.ts): the busy rows in sidebar order go up to
    // the native menu; an entry's click comes back down as the session to
    // open. Which daily/dev half that is, is THIS layer's call — the tray
    // only knows an id.
    const openSessionFromTray = useCallback((id: string) => {
        const target = sessionInfos.find((s) => s.id === id);
        // Deleted meanwhile / not in the whitelist: Rust already showed
        // the window, there is nothing here to switch to.
        if (!target) return;
        // Both updates land in one batch. A session of the OTHER half
        // switches the mode first — useSessionFlow's mode-switch effect
        // keeps the left half's memory intact when the active id already
        // belongs to the new mode (its memory guard), so switching back
        // still reopens where the user left off. selectSession also
        // leaves the settings surface, like a sidebar click.
        if (target.mode !== appMode) setAppMode(target.mode);
        selectSession(id);
    }, [sessionInfos, appMode, selectSession]);
    useTraySessions(traySessionRows(sessionInfos, busyIds), openSessionFromTray);

    const placeholderSubtitle = connectionStatus.state === "connecting"
        ? t["Connecting to OpenCode..."]
        : connectionStatus.state === "error"
            ? (connectionStatus.reason ? t[CONNECTION_ERROR_TEXT[connectionStatus.reason]] : connectionStatus.message)
            : null;

    // While the settings page is the live surface, the chrome reads like
    // the WELCOME screen: no selected session in the sidebar, no session
    // title or branch chip in the title bar — the settings page is a peer
    // surface, never a second tab coexisting with the session. The real
    // activeId is untouched underneath (closing the settings surface
    // returns to it); only the PRESENTATION is blanked. ONE exception —
    // the PHONE layout's title bar hosts the settings navigation itself
    // (the pushed pane renders bare, see SettingsPage): the root list
    // shows 「设置」 and a pushed second level shows the pane's label,
    // with the bar's left cluster swapping the drawer hamburger for a
    // back arrow while pushed.
    const surfaceSession = settings.open ? null : activeSession;
    const surfaceActiveId = settings.open ? null : activeId;
    const settingsSurfaceTitle = settings.open && phoneLayout
        ? (settings.tab != null ? settingsTabLabel(settings.tab, t) : t["Settings"])
        : null;

    // A branch pick on an EXISTING (empty) session cannot rehome it —
    // the session's directory is immutable server-side — so it takes the
    // changeDirectory route: drop the empty session (nothing to lose
    // before the first message), stage the branch, back to the welcome
    // screen where sendFirst honors it. On the welcome screen (no
    // activeId) the wrapper degrades to a plain stage.
    const handleStagedBranchChange = useCallback((branch: string | null) => {
        if (branch !== null && activeId) {
            changeDirectory(activeDirectory);
        }
        changeStagedBranch(branch);
    }, [activeId, activeDirectory, changeDirectory, changeStagedBranch]);

    // The composer's selection channel (selectionContext): App-level
    // state, provided once instead of threading through ChatView →
    // ChatInput → ComposerToolbar. directory/usage switch source with
    // the surface (session-bound vs the welcome screen's staged picks),
    // exactly as the two former prop call sites passed them.
    const composerSelection = useComposerSelectionValue({
        agent: effectiveAgent,
        model: effectiveModel,
        onAgentChange: changeAgent,
        onModelChange: changeModel,
        directory: activeSession ? activeDirectory : pendingDirectory,
        onDirectoryChange: changeDirectory,
        stagedBranch: pendingBranch,
        onStagedBranchChange: handleStagedBranchChange,
        onOpenModelConfig: openModelConfig,
        usage: activeUsage,
    });

    return (
        <div
            className="relative w-full h-full overflow-hidden flex flex-row"
            style={{
                // The window's base. Opaque by default; under compositor
                // blur (GNOME + Blur my Shell) it goes translucent so the
                // extension's blur behind the window shows through — the
                // chrome surfaces above keep their own tints. Dark keeps
                // slightly more ink than light (readability over the
                // blurred desktop).
                background: compositorBlur
                    ? withAlpha(effectiveBg, isColorDark(effectiveBg) ? 0.9 : 0.88)
                    : effectiveBg,
                // App-wide hover-wash defaults (the .lum-wash class reads
                // them): one place instead of a per-site CSS var.
                "--lum-wash": colors.hoverOverlay,
                "--lum-wash-active": colors.activeOverlay,
                "--lum-wash-accent": colors.accentOverlay,
                // The runtime glass hairline, exposed for stylesheets that
                // can't reach the React context (the HeroUI tooltip
                // override in main.css).
                "--lum-glass-border": colors.glassBorder,
            } as React.CSSProperties}
        >
            {/* The sidebar: DOCKED (desktop + tablet mode) or the phone
             * layout's DRAWER (TitleBar hamburger, the only session
             * navigation on a phone). The props are identical — only the
             * three action callbacks wrap closeDrawer in the drawer — so
             * they are built once here. */}
            {(() => {
                const sidebar = (
                    <SessionBar
                        sessions={sessionInfos}
                        activeId={surfaceActiveId}
                        onSelect={phoneLayout ? (id: string) => {
                            selectSession(id);
                            closeDrawer();
                        } : selectSession}
                        onClose={deleteSession}
                        onNew={phoneLayout ? (directory?: string) => {
                            startNewSession(directory);
                            closeDrawer();
                        } : startNewSession}
                        onImport={phoneLayout ? () => {
                            setImportOpen(true);
                            closeDrawer();
                        } : () => setImportOpen(true)}
                        onSettings={phoneLayout ? () => {
                            toggleSettings();
                            closeDrawer();
                        } : toggleSettings}
                        settingsOpen={settings.open}
                        importableCount={foreignSessions.length}
                        onSessionHover={hoverPrefetchSession}
                        backgroundColor={effectiveBg}
                        foregroundColor={effectiveFg}
                        collapsed={false}
                        brandTitle="Lumina Code"
                        busyIds={busyIds}
                        pendingCounts={pendingCounts}
                    />
                );
                if (!phoneLayout) return sidebar;
                return drawerOpen ? (
                    <div className="lum-m-drawer-scrim" onClick={closeDrawer}>
                        <div
                            className="lum-m-drawer"
                            onClick={(e) => e.stopPropagation()}
                            // The glass base: SessionBar's surface is TRANSLUCENT glass,
                            // which on desktop composites over the app's opaque base. In
                            // the drawer it would composite over the scrim (this div is
                            // the scrim's child) — glass over 40% black = a much darker
                            // sidebar than desktop. Painting the app base here restores
                            // the desktop composite: glass tint over effectiveBg.
                            style={{background: effectiveBg}}
                        >
                            {sidebar}
                        </div>
                    </div>
                ) : null;
            })()}
            <div className="flex-1 flex flex-col min-w-0">
                <TitleBar
                    theme={effectiveTheme}
                    title={settingsSurfaceTitle ?? (surfaceSession ? surfaceSession.title?.trim() || t["Untitled"] : null)}
                    branch={settings.open ? null : shownBranch}
                    isMaximized={isMaximized}
                    onMenu={phoneLayout ? () => setDrawerOpen(true) : undefined}
                    // MOBILE settings second level: the bar's left slot
                    // becomes the pane's back arrow (replacing the drawer
                    // hamburger) while a pane is pushed — the pushed page
                    // itself renders bare.
                    onBack={phoneLayout && settings.open && settings.tab != null ? () => changeSettingsTab(null) : undefined}
                    // Pin entry (all platforms): only while a session is
                    // open — the ⋯ menu's pin item acts on the ACTIVE
                    // session. Desktop keeps the sidebar row's hover pin
                    // too; the menu is the always-visible surface.
                    onTogglePin={activeId && !settings.open ? () => toggleSessionPin(activeId) : undefined}
                    sessionPinned={activeId ? pinnedIds.has(activeId) : undefined}
                    // Rename entry (all platforms): same gating as pin —
                    // only while a session is the live surface (hidden on
                    // settings, which has no "current session").
                    onRenameSession={activeId && !settings.open ? () => setRenameOpen(true) : undefined}
                    // Delete entry (all platforms): only while a session
                    // is open (TitleBar renders the ⋯ menu only when this
                    // is passed). Hidden on the settings surface too:
                    // there is no "current session" while settings is
                    // live (the welcome-screen reading).
                    onDeleteSession={activeId && !settings.open ? () => deleteSession(activeId) : undefined}
                />
                <div className="flex-1 relative overflow-hidden">
                    {/* Chrome glass layer filling the content area. The
                        surface above is clipped to a rounded rectangle, so
                        its four corners are transparent and expose this
                        layer — making the chrome read as a continuous frame
                        wrapping the content. cef 分支注：这层露角与
                        MaskedSurface 的圆角裁剪都是页内 chrome（露出的是
                        本层，不是桌面），不透明窗口下照常工作，CEF 不归零
                        —— 曾经把二者当"透明窗口时代的设计"一并关闭，拼角
                        处的圆滑倒角随之消失。CEF 真正不能自绘的只有窗口
                        级的 windowOutline（WM 原生圆角半径对不上）。 */}
                    <div
                        aria-hidden
                        className="absolute inset-0"
                        style={{...chromeGlass, zIndex: 0}}
                    />
                    <MaskedSurface
                        className="absolute inset-0"
                        style={{zIndex: 1}}
                        // Phone layout: square corners — the rounded
                        // cutaways (the desktop 拼接倒角 seam aesthetic)
                        // read as window chrome and have no place on a
                        // fullscreen phone. Tablet mode keeps them: they
                        // are IN-PAGE chrome (they expose the glass layer
                        // below, never the desktop) and read as the
                        // desktop layout's aesthetic, not window chrome.
                        radius={phoneLayout ? 0 : undefined}
                    >
                        {/* The conversation canvas — its own opaque bg in
                            light mode, distinct from the chrome glass frame
                            around it. Dark mode stays transparent so the
                            glass shows through. `relative` anchors the
                            stats card layer below. */}
                        <div
                            className="relative w-full h-full"
                            style={contentBg ? {background: contentBg} : undefined}
                        >
                            {/* The flex ROW — conversation and workspace
                                stats panel as REAL siblings. `.lum-row` is
                                the CSS size container the column tiers and
                                the stats panel's flow/float query against
                                (main.css) — the browser measures, no JS.
                                The panel is OUTSIDE the surface swap below
                                and keyed by directory; no exit animation on
                                the panel layer itself — the surface swap
                                covers the transition. */}
                            <div className="lum-row relative flex h-full w-full">
                                {/* Session ↔ welcome ↔ settings swap THROUGH
                                    SessionSurface: SEQUENTIAL phases —
                                    exit plays out, a loading loop covers
                                    the successor's fetch, and the
                                    entrance starts only once the
                                    successor's first frame is
                                    renderable (see SessionSurface). The
                                    settings PAGE is a PEER surface of
                                    the other two (the sidebar gear swaps
                                    to it like a session switch — the
                                    leaving surface unloads completely);
                                    it is always-ready, so it enters
                                    right after the exit with no loading
                                    phase. */}
                                {/* The composer's selection channel — provided
                                    around the surface swap so BOTH surfaces
                                    (welcome composer + session transcript)
                                    and every picker below them read the same
                                    App-level state (selectionContext). */}
                                <ComposerSelectionProvider value={composerSelection}>
                                <SessionSurface
                                    targetKey={settings.open ? "settings" : activeSession ? `session-${activeSession.id}` : "welcome"}
                                    render={(key) =>
                                        key === "settings" ? (
                                            <SettingsPage
                                                tab={settings.tab}
                                                onTabChange={changeSettingsTab}
                                                onClose={closeSettings}
                                                api={api}
                                            />
                                        ) : key === "welcome" ? (
                                            <WelcomeScreen
                                                foregroundColor={effectiveFg}
                                                subtitle={placeholderSubtitle ?? undefined}
                                                disabled={!connected}
                                                onSend={(text, files, fileRefs, command) => void sendFirst(text, files, fileRefs, command)}
                                                sendBlocked={sendBlocked}
                                            />
                                        ) : (
                                            <ChatView
                                                sessionId={activeSession?.id ?? ""}
                                                busy={busy}
                                                disabled={!connected}
                                                approveAgent={approveAgent}
                                            />
                                        )
                                    }
                                />
                                </ComposerSelectionProvider>
                                {/* Workspace stats panel — shows the DIRECTORY's
                                    working-copy diff plus the ACTIVE session's
                                    terminals/subagents. Keyed by directory so
                                    same-directory session switches keep it
                                    mounted (content swaps in place, instantly
                                    on wholesale swaps — ExitList enter); a
                                    cross-directory switch (a daily↔dev mode
                                    switch, a cross-project jump) goes through
                                    StatsCardSwap's SEQUENTIAL swap — the
                                    leaving card rises out ALONE (frozen
                                    snapshot, lum-surface-exit's keyframes)
                                    and the successor mounts with .lum-enter
                                    once the hold ends, the conversation
                                    swap's 250ms + 250ms cadence. Never
                                    rendered on the welcome screen. On the
                                    MOBILE app the panel mounts
                                    too — on the phone layout it is always an
                                    overlay over the conversation (mobile.css
                                    widens the expanded panel to span the row;
                                    a phone row can never reach the wide-row
                                    flex-sibling tier), while tablet mode
                                    (hooks/useLayoutMode.ts) lets the
                                    container-query tiers decide exactly like
                                    a desktop window. */}
                                <StatsCardSwap
                                    swapKey={settings.open || !activeSession ? null : (activeDirectory ?? "")}
                                    render={(dir) => (
                                        <WorkspaceStatsCard
                                            key={dir}
                                            sessionId={activeSession!.id}
                                            directory={activeDirectory}
                                            // The ACTIVE session's mode picks the card's
                                            // workspace scope (git diff vs documents).
                                            mode={sessionMode(activeSession!)}
                                            busyIds={busyIds}
                                            agent={effectiveAgent}
                                        />
                                    )}
                                />
                            </div>
                        </div>
                    </MaskedSurface>
                </div>
            </div>
            {/* The drag seam between the sidebar and the conversation
                area: an invisible overlay sash over the boundary — drag
                to resize (persisted), double-click to reset. Rendered
                AFTER the content column so its absolute box (main.css)
                paints above it; hidden with the sidebar when collapsed.
                Off the PHONE layout only — tablet mode docks the
                sidebar and the seam (pointer-capture drag) works on
                touch. */}
            {!phoneLayout && <SidebarResizer collapsed={false}/>}
            {/* The session-import picker (the sidebar's Import row). */}
            <ImportSessionsModal
                open={importOpen}
                onClose={() => setImportOpen(false)}
            />
            {/* The session-rename dialog (the title bar's ⋯ menu). Bound
                to the CURRENT activeSession — switching away (or the
                settings surface taking over) unmounts it outright, so a
                stale dialog can never rename the wrong session. */}
            {renameOpen && activeSession && !settings.open && (
                <RenameSessionModal
                    session={activeSession}
                    onClose={() => setRenameOpen(false)}
                    onRename={(title) => renameSession(activeSession.id, title)}
                />
            )}
            {/* Linux window outline: some desktop environments draw no
                compositor shadow, so the borderless window's edge is
                invisible against a matching wallpaper. An inset box-shadow
                overlay (not border/outline) — no layout shift, follows the
                rounded corners, and paints above the content which would
                otherwise cover a container-edge line. Hidden when maximized
                like the rounded frame above; toggleable in General settings.
                Not drawn under the CEF shell either — its window is opaque
                with the WM's native corners (see the cef note above). */}
            {isLinux() && !isCefRuntime() && !isMaximized && outlineEnabled && (
                <div
                    aria-hidden
                    className="lum-enter absolute inset-0 rounded-[var(--radius-lg)] pointer-events-none"
                    style={{
                        boxShadow: `inset 0 0 0 1px ${windowOutline(effectiveBg)}`,
                        zIndex: 9999,
                    }}
                />
            )}
            {/* The boot gate (see components/BootScreen.tsx): a full-screen
                overlay covering the whole chrome until the app is genuinely
                usable — connection + session list + model catalog + the
                dev-mode git probe + the restored session's seed all
                landed. Mobile shows it from the
                first frame (the remote route's latency is the norm there);
                desktop only intervenes past a grace period, so the local
                fast path never sees it. Renders null permanently once
                revealed. */}
            <BootScreen activeId={activeId} bg={effectiveBg} fg={effectiveFg}/>
        </div>
    );
}

function App() {
    const isMaximized = useMaximized();
    const paddingOffset = usePaddingOffset(isMaximized);
    useDragRegionDoubleClick();

    return (
        <div
            className="w-screen h-screen overflow-hidden relative"
            style={{
                padding: paddingOffset,
                background: "transparent",
            }}
        >
            {/* The rounded window frame is DESKTOP chrome — the mobile app
             * IS the screen (fullscreen activity), where the rounding cuts
             * the title bar's top corners open against the transparent
             * html behind. Mobile stays square. */}
            <div className={`w-full h-full overflow-hidden ${isMaximized || isMobileApp() ? "" : "rounded-[var(--radius-lg)]"}`}>
                <InnerApp isMaximized={isMaximized}/>
            </div>
        </div>
    );
}

export default App;
