import {createContext, useContext, useMemo, type ReactNode} from "react";
import type {Backend, BackendStatus} from "./backend.ts";
import type {BackendEventHandler} from "./events.ts";

/**
 * The connection context — the app's ONE distribution point for the
 * connected BACKEND handle (`api`, typed with the contract — never with a
 * concrete backend) and the event bus (`subscribe`), both owned by the
 * composition root's connection hook, plus the connection's lifecycle
 * status.
 *
 * This is the base layer of the three-context split (connection /
 * catalog / session data): components that need a raw handle for a
 * self-contained concern (settings' credential flows, the composer's
 * file/command lookups, the terminal drill's output polling) read it
 * here instead of threading `api`/`subscribe` props through every
 * level. Domain data does NOT live here — see catalogContext.tsx and
 * sessionDataContext.tsx, whose providers consume this one.
 *
 * `subscribe` deliberately OUTLIVES connection instances: handlers
 * register once for the app's lifetime and keep receiving across
 * reconnects and credential rotations — the stores re-seed through the
 * CURRENT handle, never a dead one.
 */

interface ConnectionContextValue {
    /** The connected backend, or null while disconnected — every consumer
     *  already handles that shape (it was the prop signature before). */
    api: Backend | null;
    subscribe: (handler: BackendEventHandler) => () => void;
    status: BackendStatus;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

export function ConnectionProvider({
    api,
    subscribe,
    status,
    children,
}: ConnectionContextValue & {children: ReactNode}) {
    const value = useMemo(() => ({api, subscribe, status}), [api, subscribe, status]);
    return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

/** The backend handle + event bus + connection status. */
export function useConnection(): ConnectionContextValue {
    const ctx = useContext(ConnectionContext);
    if (!ctx) throw new Error("useConnection requires ConnectionProvider");
    return ctx;
}
