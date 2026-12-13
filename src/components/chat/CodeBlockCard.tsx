import type {ReactNode} from "react";
import {useColors} from "../../hooks/colors.tsx";

/**
 * Shared Recessed card chrome for fenced Markdown blocks — used by both
 * plain syntax-highlighted code blocks (CodeBlock) and Mermaid diagrams
 * (MermaidBlock) so their border, radius, header bar and action buttons
 * stay one single source of truth (AGENTS.md §3.2 & §3.8).
 */

export const CODE_BLOCK_ACTION_BTN_CLASS =
    "h-6 w-6 inline-flex items-center justify-center rounded-[var(--radius-xs)] lum-wash cursor-pointer select-none opacity-65 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-glass)]";

export default function CodeBlockCard({
    title,
    meta,
    actions,
    className,
    children,
}: {
    /** Language or block label shown on the left side of the header bar. */
    title: string;
    /** Optional secondary status next to the title (e.g. Mermaid rendering hint). */
    meta?: ReactNode;
    /** Right-side header controls (copy button, view toggles, etc.). */
    actions?: ReactNode;
    /** Optional extra class on the outer card container. */
    className?: string;
    children: ReactNode;
}) {
    const colors = useColors();
    return (
        <div
            className={className ? `lum-md-card ${className}` : "lum-md-card"}
            style={{
                background: colors.recessedBg,
                border: `1px solid ${colors.glassBorder}`,
            }}
        >
            <div
                className="flex items-center justify-between gap-2 pl-3 pr-1 h-8"
                style={{
                    borderBottom: `1px solid ${colors.glassBorder}`,
                    background: "var(--lum-neutral-wash)",
                }}
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span className="text-2xs font-medium tracking-wide opacity-60 select-none truncate">
                        {title}
                    </span>
                    {meta}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    {actions}
                </div>
            </div>
            {children}
        </div>
    );
}
