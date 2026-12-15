import {info} from "@tauri-apps/plugin-log";
import {motion} from "framer-motion";
import {Button as HeroUIButton, ButtonGroup} from "@heroui/react";
import {type CSSProperties} from "react";
import type {Backend} from "../../backend/backend.ts";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n, useLanguageChoice, setLanguage, type Language} from "../../hooks/i18n.tsx";
import {setThemePreference, useThemePreference, type ThemePreference} from "../../hooks/useThemePreference.ts";
import {setMobileLayoutMode, useMobileLayoutMode} from "../../hooks/useLayoutMode.ts";
import {setStatsPanelMode, useStatsPanelMode} from "../../hooks/useStatsPanelMode.ts";
import {setNotificationSettings, useNotificationSettings} from "../../hooks/useNotificationMode.ts";
import {setWindowOutline, useWindowOutline} from "../../hooks/useWindowOutline.ts";
import {setTypography, useTypography} from "../../hooks/useTypography.ts";
import {
    setAppMode,
    setModeSwitcherVisible,
    useAppMode,
    useGitAvailable,
    useModeSwitcherVisible,
} from "../../opencode/appMode.ts";
import {whileHoverTap} from "../../lib/motion.ts";
import {isLinux, isMobileApp} from "../../lib/platform.ts";
import {
    CODE_SIZE_MAX,
    CODE_SIZE_MIN,
    DEFAULT_TYPOGRAPHY,
    UI_SIZE_MAX,
    UI_SIZE_MIN,
    isDefaultTypography,
} from "../../lib/typography.ts";
import Button from "../ui/Button.tsx";
import Hint from "../ui/Hint.tsx";
import SettingRow from "./SettingRow.tsx";
import Switch from "./Switch.tsx";
import TextInput from "./TextInput.tsx";
import SectionHeader from "./SectionHeader.tsx";
import BlurMyShellSettings from "./BlurMyShellSettings.tsx";
import SystemPromptSection from "./SystemPromptSection.tsx";

/**
 * The settings modal's General pane: language, appearance, the
 * daily/dev mode and the sidebar switcher's visibility, desktop
 * notifications (three tiers + focus mute), the Linux window outline,
 * a Typography section (one control per row — family input, size
 * stepper), and the custom system prompt section (a server-config
 * editor — see SystemPromptSection below). Everything else acts
 * immediately (module stores persist the choice and notify their
 * subscribers — the whole chrome re-renders through useI18n /
 * useThemePreference / useWindowOutline / useTypography), so there is no
 * draft/save footer here.
 */

/** A SettingRow whose control is a segmented control — the HeroUI
 * ButtonGroup (ghost, sm): the selected option carries the same
 * lavender accent as the rail's selected tab, idle labels in
 * inactiveText. The group's own tokens (--accent, --focus) are pinned
 * to the brand palette in main.css. An option may be `disabled`; the
 * reason belongs in the ROW's description — wrapping a button in Hint
 * would make the tooltip the group's direct child and swallow the
 * variant/size injection (see the note inside). */
function OptionRow({
    label,
    description,
    options,
    selected,
    onSelect,
}: {
    label: string;
    description?: string;
    options: {value: string; text: string; disabled?: boolean}[];
    selected: string | null;
    onSelect: (value: string) => void;
}) {
    const colors = useColors();
    return (
        <SettingRow label={label} description={description}>
            {/* The segmented look: the group itself carries the neutral-fill
             * pill container (the buttons' own edge radii form its shape)
             * and a Separator hairline between the options. */}
            <ButtonGroup
                variant="ghost"
                size="sm"
                aria-label={label}
                className="rounded-[var(--radius-md)]"
                style={{background: "var(--lum-neutral-fill)"}}
            >
                {options.map((option, index) => {
                    const active = option.value === selected;
                    // NOTE: an ARRAY, not a Fragment — ButtonGroup injects its
                    // variant/size into DIRECT children only (Children.map +
                    // cloneElement); a Fragment would swallow the injection and
                    // the buttons would fall back to the primary variant (an
                    // all-cinnabar group). Children.map flattens arrays, so the
                    // separator and the button both register as direct children.
                    return [
                        ...(index > 0 ? [<ButtonGroup.Separator key={`${option.value}-sep`}/>] : []),
                        <HeroUIButton
                            key={option.value}
                            isDisabled={option.disabled}
                            onPress={() => onSelect(option.value)}
                            style={
                                active
                                    ? {
                                        // Same lavender accent as the sidebar's selected session.
                                        "--button-bg": colors.accentOverlay,
                                        "--button-bg-hover": colors.accentOverlay,
                                        "--button-bg-pressed": colors.accentOverlay,
                                        "--button-fg": colors.textPrimary,
                                    } as CSSProperties
                                    : {"--button-fg": colors.inactiveText} as CSSProperties
                            }
                        >
                            {option.text}
                        </HeroUIButton>,
                    ];
                })}
            </ButtonGroup>
        </SettingRow>
    );
}

/** A −/+ px stepper, in the segmented control's visual language. Bounds
 *  come from lib/typography.ts's clamp ranges; the store re-clamps, so
 *  this only keeps the buttons honest. */
function SizeStepper({
    value,
    min,
    max,
    onChange,
}: {
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
}) {
    const colors = useColors();
    const t = useI18n();
    const step = (delta: -1 | 1, glyph: string, hint: string, disabled: boolean) => (
        <Hint label={hint}>
            <motion.button
                type="button"
                disabled={disabled}
                aria-label={hint}
                onClick={() => onChange(value + delta)}
                {...whileHoverTap}
                className={`h-9 w-9 shrink-0 rounded-[var(--radius-sm)] text-sm font-medium transition-colors duration-[var(--duration-fast)] ${
                    disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer hover:bg-[var(--lum-step-hover)]"
                }`}
                style={{"--lum-step-hover": colors.hoverOverlay, color: colors.inactiveText} as CSSProperties}
            >
                {glyph}
            </motion.button>
        </Hint>
    );
    return (
        <div className="flex items-center gap-1.5" role="group" aria-label={t["Font size"]}>
            {step(-1, "−", t["Decrease font size"], value <= min)}
            <span className="w-12 text-center text-sm tabular-nums" style={{color: colors.inactiveText}}>
                {value}px
            </span>
            {step(1, "+", t["Increase font size"], value >= max)}
        </div>
    );
}

export default function GeneralSettings({api}: {api: Backend | null}) {
    const t = useI18n();
    // Reactive read (NOT currentLanguage-style one-shot): the choice can
    // change while the resolved dictionary stays identical (explicit
    // zh-cn ↔ follow-system on a zh system), so the picker must subscribe
    // to the stored choice itself.
    const language = useLanguageChoice();
    const theme = useThemePreference();
    const outline = useWindowOutline();
    const layoutMode = useMobileLayoutMode();
    const panelMode = useStatsPanelMode();
    const notifications = useNotificationSettings();
    const typography = useTypography();
    // The daily/dev split (opencode/appMode.ts). The selected option is
    // the EFFECTIVE mode (a git-less machine forces daily); dev is
    // enterable only on a CONFIRMED git machine — the sidebar's rule.
    const appMode = useAppMode();
    const git = useGitAvailable();
    const switcherVisible = useModeSwitcherVisible();

    // Language names stay in their own language regardless of the active
    // one (same convention as the old title-bar language menu); the
    // "system" option label localizes.
    const languageOptions = [
        {value: "system", text: t["Follow System"]},
        {value: "en-us", text: "English"},
        {value: "zh-cn", text: "简体中文"},
    ];
    const themeOptions = [
        {value: "system", text: t["Follow System"]},
        {value: "light", text: t["Light"]},
        {value: "dark", text: t["Dark"]},
    ];
    // The mobile app's LAYOUT (tablet mode — hooks/useLayoutMode.ts):
    // auto resolves by the Material 600px shortest-side breakpoint, the
    // other two pin the layout. Mobile-only row (the desktop app has
    // no layout choice to make).
    const layoutOptions = [
        {value: "auto", text: t["Automatic"]},
        {value: "phone", text: t["Phone"]},
        {value: "desktop", text: t["Desktop"]},
    ];
    const panelOptions = [
        {value: "auto", text: t["Auto collapse"]},
        {value: "always", text: t["Always open"]},
    ];
    // "Off" reuses the existing key (thinking depth's tier label); the
    // tiers map onto NotificationMode verbatim.
    const notifyOptions = [
        {value: "off", text: t["Off"]},
        {value: "minimal", text: t["Runs only"]},
        {value: "full", text: t["Full"]},
    ];
    const devLocked = git !== true;
    const modeOptions = [
        {value: "daily", text: t["Daily"]},
        {value: "dev", text: t["Development"], disabled: devLocked},
    ];

    return (
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 lum-fade-top lum-fade-bottom lum-fade-md">
            {/* Static edge fade (both single-edge classes, always on): the
             * py-5 padding covers the 28px-tier band's solid reach, so
             * resting content stays crisp — no scroll tracking needed
             * (see main.css's fade-system docs). */}
            <div className="flex flex-col gap-5">
                <OptionRow
                    label={t["Language"]}
                    options={languageOptions}
                    selected={language ?? "system"}

                    onSelect={(value) => {
                        const lang: Language | null = value === "en-us" || value === "zh-cn" ? value : null;
                        info(`Language set to ${lang ?? "system"} from settings`).catch(() => {});
                        setLanguage(lang);
                    }}
                />
                <OptionRow
                    label={t["Appearance"]}
                    options={themeOptions}
                    selected={theme}

                    onSelect={(value) => {
                        info(`Theme preference set to ${value} from settings`).catch(() => {});
                        setThemePreference(value as ThemePreference);
                    }}
                />
                {/* The daily/dev split — the same switch as the sidebar's
                    tabs and the keyboard shortcut. While dev is locked
                    (no confirmed git) the description says why instead
                    of describing the setting. */}
                <OptionRow
                    label={t["Current mode"]}
                    description={
                        devLocked
                            ? t["Install git to use development mode"]
                            : t["Which half of the app is active: Daily or Development"]
                    }
                    options={modeOptions}
                    selected={appMode}

                    onSelect={(value) => {
                        if (value !== "daily" && value !== "dev") return;
                        info(`App mode set to ${value} from settings`).catch(() => {});
                        setAppMode(value);
                    }}
                />
                {/* Hides only the sidebar's switcher row; the shortcut and
                    the row above keep switching modes. */}
                <SettingRow
                    label={t["Show mode switcher"]}
                    description={t["Show the Daily / Development switcher at the top of the sidebar"]}
                >
                    <Switch
                        checked={switcherVisible}

                        label={switcherVisible ? t["Enabled"] : t["Disabled"]}
                        onChange={(next) => {
                            info(`Mode switcher visibility set to ${next} from settings`).catch(() => {});
                            setModeSwitcherVisible(next);
                        }}
                    />
                </SettingRow>
                {/* The mobile app's layout (tablet mode): phone chrome vs
                    the desktop layout (docked sidebar, tab-rail settings,
                    centered modals — the remote opencode connection is
                    layout-independent either way). The connection stays
                    remote; only the chrome changes. */}
                {isMobileApp() && (
                    <OptionRow
                        label={t["Layout"]}
                        description={t["Which layout the app uses on this device"]}
                        options={layoutOptions}
                        selected={layoutMode}

                        onSelect={(value) => {
                            const mode = value === "phone" || value === "desktop" ? value : "auto";
                            info(`Mobile layout mode set to ${mode} from settings`).catch(() => {});
                            setMobileLayoutMode(mode);
                        }}
                    />
                )}
                {/* The session-activity panel's expansion mode: auto
                    collapses on outside clicks/Escape; always mounts it
                    expanded and keeps it open (a manual collapse lasts
                    until the card remounts — a session switch). */}
                <OptionRow
                    label={t["Workspace activity"]}
                    description={t["Whether the workspace activity panel collapses on outside clicks or stays open"]}
                    options={panelOptions}
                    selected={panelMode}

                    onSelect={(value) => {
                        info(`Stats panel mode set to ${value} from settings`).catch(() => {});
                        setStatsPanelMode(value === "always" ? "always" : "auto");
                    }}
                />
                {/* Desktop notifications: off / run ends only / run ends
                    + every user-attention event (see
                    opencode/notificationTriggers.ts for the tiers). */}
                <OptionRow
                    label={t["Notifications"]}
                    description={t["When to show desktop notifications"]}
                    options={notifyOptions}
                    selected={notifications.mode}

                    onSelect={(value) => {
                        const mode = value === "off" || value === "minimal" ? value : "full";
                        info(`Notification mode set to ${mode} from settings`).catch(() => {});
                        setNotificationSettings({...notifications, mode});
                    }}
                />
                {/* Focus mute sub-setting — only meaningful when
                    notifications exist at all. */}
                {notifications.mode !== "off" && (
                    <SettingRow
                        label={t["Mute when focused"]}
                        description={t["Skip notifications for the open session while the window is focused"]}
                    >
                        <Switch
                            checked={notifications.muteFocusedCurrent}

                            label={notifications.muteFocusedCurrent ? t["Enabled"] : t["Disabled"]}
                            onChange={(next) => {
                                info(`Notification focus mute set to ${next} from settings`).catch(() => {});
                                setNotificationSettings({...notifications, muteFocusedCurrent: next});
                            }}
                        />
                    </SettingRow>
                )}
                {/* Linux-only: the outline exists to replace the compositor
                    shadow DEs like some wlroots setups don't draw — on
                    macOS/Windows it would be redundant chrome. App.tsx
                    gates the outline itself on isLinux() too. */}
                {isLinux() && (
                    <SettingRow
                        label={t["Window outline"]}
                        description={t["Show a thin window edge when the desktop draws no shadow"]}
                    >
                        <Switch
                            checked={outline}

                            label={outline ? t["Enabled"] : t["Disabled"]}
                            onChange={(next) => {
                                info(`Window outline set to ${next} from settings`).catch(() => {});
                                setWindowOutline(next);
                            }}
                        />
                    </SettingRow>
                )}
                <BlurMyShellSettings/>
                {/* Typography section — one control per row (family input,
                    size stepper), preview + reset at the bottom. Same
                    header style as AboutSettings' Dependencies group. */}
                <div className="flex flex-col gap-4">
                    <SectionHeader label={t["Fonts"]}/>
                    <SettingRow label={t["Interface font"]}>
                        <div className="w-48">
                            <TextInput

                                value={typography.sansFamily}
                                placeholder={t["Default"]}
                                onChange={(sansFamily) => setTypography({...typography, sansFamily})}
                            />
                        </div>
                    </SettingRow>
                    <SettingRow label={t["Interface font size"]}>
                        <SizeStepper
                            value={typography.uiSizePx}
                            min={UI_SIZE_MIN}
                            max={UI_SIZE_MAX}

                            onChange={(uiSizePx) => setTypography({...typography, uiSizePx})}
                        />
                    </SettingRow>
                    <SettingRow label={t["Code font"]}>
                        <div className="w-48">
                            <TextInput

                                value={typography.monoFamily}
                                placeholder={t["Default"]}
                                mono
                                onChange={(monoFamily) => setTypography({...typography, monoFamily})}
                            />
                        </div>
                    </SettingRow>
                    <SettingRow label={t["Code font size"]}>
                        <SizeStepper
                            value={typography.codeSizePx}
                            min={CODE_SIZE_MIN}
                            max={CODE_SIZE_MAX}

                            onChange={(codeSizePx) => setTypography({...typography, codeSizePx})}
                        />
                    </SettingRow>
                    <div className="flex justify-end">
                        <Button
                            label={t["Reset to default"]}
                            disabled={isDefaultTypography(typography)}

                            onClick={() => {
                                info("Typography reset to defaults from settings").catch(() => {});
                                setTypography({...DEFAULT_TYPOGRAPHY});
                            }}
                        />
                    </div>
                </div>
                {/* Custom system prompt — the only server-backed row here
                 * (the value lives in the global opencode.json's plugin
                 * options, not a module store), so it owns its draft/save
                 * flow; hidden while disconnected. */}
                {api && <SystemPromptSection api={api}/>}
            </div>
        </div>
    );
}
