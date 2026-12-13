import {useEffect, useState, type CSSProperties, type ReactNode} from "react";
import {motion} from "framer-motion";
import {Box} from "lucide-react";
import {error as logError} from "@tauri-apps/plugin-log";
import {useColors} from "../../hooks/colors.tsx";
import {useI18n} from "../../hooks/i18n.tsx";
import type {Backend} from "../../backend/backend.ts";
import type {ModelInfo} from "../../backend/types.ts";
import {whileHoverTap} from "../../lib/motion.ts";
import {providerAvatarColor} from "./modelConfig.ts";
import Switch from "./Switch.tsx";

/**
 * Shared chrome for the Model pane's sub-views (ToolModelPane /
 * WebSearchPane / ProviderDetail / CustomProviderDetail / the pane
 * shell): the labeled form field, the accent status badge, the provider
 * avatar, the model row's neutral badge, the listModels loading hook, and
 * the three pieces every TOOL pane is built from — its header (icon +
 * title + description + the feature's switch), one selectable row of its
 * list, and the states in which it cannot edit anything.
 * Extracted from ModelSettings.tsx when the pane split into files; the
 * tool-pane pieces from ToolModelPane.tsx when WebSearchPane needed the
 * same shapes.
 */

/** A labeled form field. Div-based (not <label>) so the row can contain
 *  buttons without label-activation side effects. */
export function Field({label, children}: {label: string; children: ReactNode}) {
    const colors = useColors();
    return (
        <div className="flex flex-col gap-1">
            <span className="text-xs font-medium" style={{color: colors.inactiveText}}>{label}</span>
            {children}
        </div>
    );
}

/** The small accent-tinted status badge (Connected / Enabled / Active)
 *  — ONE look wherever the pane marks a live state (was four
 *  hand-rolled copies whose text colors had already drifted). */
export function AccentBadge({label}: {label: string}) {
    const colors = useColors();
    return (
        <span
            className="shrink-0 text-2xs px-1.5 py-0.5 rounded-[var(--radius-xs)]"
            style={{
                background: colors.accentOverlay,
                color: colors.dark ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.7)",
            }}
        >
            {label}
        </span>
    );
}

/** The neutral pill badge a model row carries beside its name (the
 * context-limit "1M" / the「视觉」capability) — the same look the
 * composer's model picker badges vision models with. */
export function ModelBadge({label}: {label: string}) {
    const colors = useColors();
    return (
        <span
            className="shrink-0 rounded-full px-1.5 py-1 text-2xs leading-none"
            style={{background: colors.activeOverlay, color: colors.inactiveText}}
        >
            {label}
        </span>
    );
}

/** A quiet inline text action (the model lists'「全部开启/全部禁用」)
 * — the labeled button's 2xs sibling for header rows where a full
 * Button would outweigh the title it sits beside. */
export function TextAction({label, onClick, disabled}: {label: string; onClick: () => void; disabled?: boolean}) {
    const colors = useColors();
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className="shrink-0 h-6 px-1.5 rounded-[var(--radius-xs)] text-2xs leading-none cursor-pointer transition-colors duration-[var(--duration-fast)] hover:bg-[var(--lum-text-action-hover)] disabled:opacity-40 disabled:cursor-not-allowed"
            style={
                {
                    color: colors.inactiveText,
                    "--lum-text-action-hover": colors.hoverOverlay,
                } as React.CSSProperties
            }
        >
            {label}
        </button>
    );
}

/** The header every tool pane opens with: the feature's icon, its title
 *  and the optional Experimental pill, the one-line description under
 *  them, and the ON/OFF switch at the row's right edge. `enabled` is the
 *  feature's state (a model is picked / the tool is switched on) — the
 *  switch's accessible label follows it. Presentation only: the state
 *  and the save live with the pane. */
export function ToolPaneHeader({icon, title, description, experimental, enabled, onToggle}: {
    icon: ReactNode;
    title: string;
    description: string;
    experimental?: boolean;
    enabled: boolean;
    onToggle: (on: boolean) => void;
}) {
    const colors = useColors();
    const t = useI18n();
    return (
        <div className="flex items-center justify-between gap-4 px-0.5">
            <div className="flex flex-col gap-1 min-w-0">
                <div className="flex items-center gap-2">
                    {icon}
                    <span className="text-xs font-medium">{title}</span>
                    {experimental && (
                        <span
                            className="px-1.5 py-0.5 rounded-full text-2xs leading-normal"
                            style={{background: colors.recessedBg, color: "var(--color-warning)"}}
                        >
                            {t["Experimental"]}
                        </span>
                    )}
                </div>
                <p className="text-2xs leading-relaxed" style={{color: colors.inactiveText}}>
                    {description}
                </p>
            </div>
            <Switch
                checked={enabled}
                label={enabled ? t["Enabled"] : t["Disabled"]}
                onChange={onToggle}
            />
        </div>
    );
}

/** One selectable row of a tool pane's list — a model to pick, a search
 *  provider to fix. Two separate dimmers, kept apart on purpose: the
 *  label greys out while the FEATURE is off (`inactive` — the list has
 *  nothing to select), and the button stops taking input while a save is
 *  running too (`disabled`) without greying the labels mid-save. The
 *  selected row wears the Enabled badge; `trailing` slots a quiet extra
 *  badge (a connected provider) in front of it. The hover wash plus the
 *  button spring are the row's whole affordance. */
export function ToolPaneRow({label, sub, selected, inactive, disabled, onClick, trailing}: {
    label: string;
    /** A dimmed second line under the label (the model reference, an
     *  environment variable name). */
    sub?: string;
    selected: boolean;
    inactive: boolean;
    disabled: boolean;
    onClick: () => void;
    trailing?: ReactNode;
}) {
    const colors = useColors();
    const t = useI18n();
    return (
        <motion.button
            type="button"
            disabled={disabled}
            onClick={onClick}
            {...(disabled ? {} : whileHoverTap)}
            className={`flex items-center justify-between gap-2 w-full px-2.5 py-2 rounded-[var(--radius-sm)] text-left transition-colors duration-[var(--duration-fast)] ${
                disabled ? "cursor-default" : "cursor-pointer hover:bg-[var(--lum-row-hover)]"
            }`}
            style={{"--lum-row-hover": colors.hoverOverlay} as CSSProperties}
        >
            <span
                className="min-w-0 flex-1 truncate leading-normal text-xs"
                style={inactive ? {color: colors.inactiveText} : undefined}
            >
                {label}
                {sub && (
                    <span className="block text-2xs truncate leading-normal" style={{color: colors.inactiveText}}>
                        {sub}
                    </span>
                )}
            </span>
            {trailing}
            {selected && <AccentBadge label={t["Enabled"]}/>}
        </motion.button>
    );
}

/** The two states in which a tool pane can edit nothing: a JSONC document
 *  (never machine-rewritten — the comments would die) and a document
 *  that is not loaded yet or failed to load. Callers render it in place
 *  of the pane; `jsonc` wins when both apply. */
export function ToolPaneUnavailable({jsonc, configError}: {jsonc: boolean; configError: boolean}) {
    const colors = useColors();
    const t = useI18n();
    if (jsonc) {
        return (
            <p className="text-xs leading-relaxed py-2" style={{color: colors.inactiveText}}>
                {t["The config file uses JSONC (comments) and cannot be edited here. Open it to edit manually."]}
            </p>
        );
    }
    return (
        <p className="text-xs py-4 text-center" style={{color: colors.inactiveText}}>
            {configError ? t["Failed to load config"] : t["Loading..."]}
        </p>
    );
}

/** A provider's identity mark. Official integrations get a colored
 * initial (hue hashed from the id, stable across renders); custom
 * providers get the wireframe cube the design calls for. `size` is the
 * box's pixel edge (nav rows 24, detail headers 36). */
export function ProviderAvatar({name, providerId, custom, size = 24}: {
    name: string;
    providerId: string;
    /** Custom providers render the cube glyph on a neutral chip. */
    custom?: boolean;
    size?: number;
}) {
    const colors = useColors();
    if (custom) {
        return (
            <span
                className="inline-flex items-center justify-center shrink-0 rounded-[var(--radius-sm)]"
                style={{
                    width: size,
                    height: size,
                    background: colors.activeOverlay,
                    color: colors.inactiveText,
                }}
            >
                <Box size={Math.round(size * 0.6)}/>
            </span>
        );
    }
    const initial = (name.trim()[0] ?? "?").toUpperCase();
    return (
        <span
            aria-hidden
            className="inline-flex items-center justify-center shrink-0 rounded-[var(--radius-sm)] font-semibold text-white select-none"
            style={{
                width: size,
                height: size,
                background: providerAvatarColor(providerId, colors.dark),
                fontSize: Math.max(10, Math.round(size * 0.45)),
            }}
        >
            {initial}
        </span>
    );
}

/** Load the model list through the api once per (api, deps) with the
 *  pane's shared cancel-safe shape — ToolModelPane and ProviderDetail both
 *  filter the full list differently; the loading/failure handling is
 *  identical. `filter` runs on the raw list; `deps` refetch when they
 *  change (ProviderDetail passes the integration's connections so a
 *  fresh credential refetches its models). */
export function useModelsList(
    api: Backend | null,
    filter: (models: ModelInfo[]) => ModelInfo[],
    deps: unknown[] = [],
): {models: ModelInfo[] | null; modelsFailed: boolean} {
    const [models, setModels] = useState<ModelInfo[] | null>(null);
    const [modelsFailed, setModelsFailed] = useState(false);
    useEffect(() => {
        if (!api) return;
        let cancelled = false;
        api.listModels().then((list) => {
            if (cancelled) return;
            setModels(filter(list ?? []));
            setModelsFailed(false);
        }).catch((e) => {
            if (cancelled) return;
            setModelsFailed(true);
            logError(`Failed to list models: ${e}`).catch(() => {});
        });
        return () => {
            cancelled = true;
        };
        // The filter/deps are the caller's refetch contract (mirrors the
        // hand-rolled effect this replaced).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [api, ...deps]);
    return {models, modelsFailed};
}
