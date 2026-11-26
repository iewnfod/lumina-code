import {isEventType, type BackendEvent} from "../events.ts";
import type {OpencodeEvent} from "./eventStream.ts";

/**
 * The event-stream BOUNDARY of the adapter: one raw SSE frame becomes the
 * contract's typed event — or nothing. Frames whose type the frontend does
 * not consume are dropped HERE, so no domain code ever meets an OpenCode
 * event name that is not in the contract's `EventMap` (adding a consumed
 * event means adding it there first).
 *
 * Milestone 1 is a pass-through: OpenCode's event names and payloads ARE
 * the contract vocabulary (docs/BACKEND_CONTRACT.md §4). A backend whose
 * frames differ maps them in its own twin of this function.
 */
export function toBackendEvent(frame: OpencodeEvent): BackendEvent | null {
    return isEventType(frame.type) ? (frame as BackendEvent) : null;
}
