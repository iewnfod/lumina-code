import {useEffect, useState} from "react";
import {Folder, FolderSearch, GitBranch} from "lucide-react";
import {open as openDialog} from "@tauri-apps/plugin-dialog";
import {warn} from "@tauri-apps/plugin-log";
import {useColors} from "../../hooks/colors.tsx";
import {sessionMode} from "../../opencode/appMode.ts";
import {useConnection} from "../../backend/connectionContext.tsx";
import {probeDirectoryInRepo} from "../../opencode/gitRepo.ts";
import {registeredSessionIds, unionMembership} from "../../opencode/sessionRegistry.ts";
import {serverWhitelistIds} from "../../opencode/sessionWhitelistSync.ts";
import type {ProjectInfo} from "../../backend/types.ts";
import {folderLabel} from "../../lib/path.ts";
import PopoverMenu, {MenuItem, MenuLabel} from "../ui/PopoverMenu.tsx";
import ToolbarButton from "./ToolbarButton.tsx";
import Hint from "../ui/Hint.tsx";
import NonGitRepoModal from "./NonGitRepoModal.tsx";
import {acceptNonRepoDir, isNonRepoAccepted} from "./nonRepoAcceptance.ts";
import {useI18n} from "../../hooks/i18n.tsx";

/**
 * Project-directory picker for the not-yet-started session: quick picks
 * from the server's known projects, plus the native folder picker
 * (Tauri dialog plugin). DEV ONLY — the daily mode owns one fixed
 * workspace and never shows this picker; there is deliberately NO
 * "default directory" item either (dev sessions must name a real
 * project, so the unset state shows the plain "Project" label and the
 * send button stays blocked until a choice is made — useSessionFlow's
 * sendBlocked). The BRANCH binding is its own sibling button
 * (BranchPicker) — a branch is a first-class choice, not a sub-item of
 * the folder menu.
 */
export default function DirectoryPicker({
    directory,
    onChange,
    align = "start",
}: {
    /** Absolute working directory for the next session; null = server default. */
    directory: string | null;
    onChange: (directory: string | null) => void;
    /** PopoverMenu panel alignment — MOBILE's welcome cluster passes
     *  "auto" so the panel clamps into the viewport (see PopoverMenu). */
    align?: "start" | "auto";
}) {
    const colors = useColors();
    const t = useI18n();
    const {api} = useConnection();
    const [projects, setProjects] = useState<ProjectInfo[]>([]);
    // The directory awaiting the NON-REPO confirmation (dev mode): a
    // picked directory that probed as "not inside a git work tree"
    // parks here until the modal's verdict — 创建仓库 / 无视风险继续
    // applies it via onChange, closing abandons the choice.
    const [pendingRepo, setPendingRepo] = useState<string | null>(null);

    /** Apply a directory choice through the non-repo gate. Quick picks
     * carrying the server's vcs marker skip the probe, and so do
     * directories the user has ALREADY accepted (nonRepoAcceptance —
     * 无视风险并继续 persists, the modal never re-asks); everything
     * else (the native browse, unmarked quick picks) is probed through
     * the server's shell (opencode/gitRepo.ts — exit-code semantics,
     * repo subdirectories count as inside). A FAILED probe reads as
     * unknown and never blocks the choice; only a confirmed non-repo
     * opens the confirmation modal. */
    const selectDirectory = async (dir: string, knownGit: boolean) => {
        if (knownGit || !api || isNonRepoAccepted(dir)) {
            onChange(dir);
            return;
        }
        const inRepo = await probeDirectoryInRepo(api, dir);
        if (inRepo !== false) {
            onChange(dir);
            return;
        }
        setPendingRepo(dir);
    };

    // The server's project list accumulates every directory it ever touched
    // (probe runs, deleted sessions, the root, the home itself) and can hold
    // duplicates under different ids. Keep only directories that are real
    // quick-picks: non-root, not the server home, deduped by canonical path,
    // and still hosting at least one whitelisted DEV root session (see the
    // liveDirs note below for why daily sessions don't count).
    useEffect(() => {
        if (!api) return;
        let cancelled = false;
        (async () => {
            try {
                const [projects, sessions, location] = await Promise.all([
                    api.listProjects(),
                    api.listSessions().then(({sessions}) => sessions),
                    api.getLocation(),
                ]);
                if (cancelled) return;
                const home = location?.directory;
                // Same whitelist as the sidebar (sessionRegistry.ts ∪
                // sessionWhitelistSync.ts): a directory only stays a
                // quick-pick if one of OUR whitelisted sessions lives
                // in it — strangers (TUI/other instances) must not
                // seed the picker. DEV sessions only: daily sessions
                // each auto-create a folder under LuminaWorkspace/
                // Sessions/, and those are not code projects to
                // suggest (the same rule as useSessionFlow's preselect
                // effect). This picker is dev-only, so no dev session
                // anywhere → an empty list + "Browse…" (never a
                // fallback to every known project, which would list
                // the daily folders wholesale).
                const members = unionMembership(registeredSessionIds(), serverWhitelistIds());
                const liveDirs = new Set(
                    (sessions ?? [])
                        .filter((s) =>
                            !s.parentID && members.has(s.id) && sessionMode(s) === "dev")
                        .map((s) => s.directory ?? s.location?.directory)
                        .filter((d): d is string => !!d),
                );
                const byCanonical = new Map<string, ProjectInfo>();
                for (const p of (projects ?? [])
                    .filter((p) =>
                        p.canonical && p.canonical !== "/" && p.canonical !== "." &&
                        p.canonical !== home)
                    .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))) {
                    if (!liveDirs.has(p.canonical)) continue;
                    if (!byCanonical.has(p.canonical)) byCanonical.set(p.canonical, p);
                }
                // Cap the quick-picks at 5 — the menu must stay scannable.
                setProjects([...byCanonical.values()].slice(0, 5));
            } catch {
                // Leave the list empty — the native picker still works.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [api]);

    /** Native folder picker (system dialog via the Tauri plugin). */
    const browse = async () => {
        try {
            const chosen = await openDialog({
                directory: true,
                multiple: false,
                title: t["Choose This Folder"],
                defaultPath: directory ?? undefined,
            });
            if (typeof chosen === "string" && chosen.trim() !== "") {
                await selectDirectory(chosen, false);
            }
        } catch (e) {
            warn(`Native folder dialog failed: ${e}`).catch(() => {});
        }
    };

    return (
        <>
        <PopoverMenu
            align={align}
            trigger={({open, toggle}) => (
                // The trigger shows only the folder's last segment — the
                // hint carries the full path (nothing to add for the
                // default), idling while the menu is open.
                <Hint label={open ? null : directory}>
                    <ToolbarButton
                        icon={<Folder size={14}/>}
                        label={directory ? folderLabel(directory) : t["Project"]}
                        active={open}
                        onClick={toggle}
                    />
                </Hint>
            )}
        >
            {(close) => (
                <div className="w-64">
                    {projects.length > 0 && <MenuLabel>{t["Recent Projects"]}</MenuLabel>}
                    {projects.map((p) => (
                        <div key={p.id}>
                            <MenuItem
                                selected={directory === p.canonical}
                                onClick={() => {
                                    close();
                                    // The server's vcs marker is the free fast
                                    // path; unmarked picks still probe.
                                    void selectDirectory(p.canonical, !!p.vcs);
                                }}
                            >
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                    {p.vcs && <GitBranch size={11} className="shrink-0 opacity-50"/>}
                                    <span className="truncate">{folderLabel(p.canonical)}</span>
                                </span>
                            </MenuItem>
                        </div>
                    ))}
                    <div className="my-1 border-t" style={{borderColor: colors.glassBorder}}/>
                    <MenuItem
                        onClick={() => {
                            close();
                            void browse();
                        }}
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <FolderSearch size={13}/>
                            {t["Browse..."]}
                        </span>
                    </MenuItem>
                </div>
            )}
        </PopoverMenu>
        {pendingRepo != null && (
            <NonGitRepoModal
                directory={pendingRepo}
                onCancel={() => setPendingRepo(null)}
                onConfirm={(initialized) => {
                    // Both verdicts apply the selection; only cancel
                    // abandons it. An IGNORED risk is remembered — the
                    // modal never re-asks for this directory (an
                    // initialized one is a real repo now; the probe
                    // passes on its own).
                    if (!initialized) acceptNonRepoDir(pendingRepo);
                    onChange(pendingRepo);
                    setPendingRepo(null);
                }}
            />
        )}
        </>
    );
}
