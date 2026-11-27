/** Client of the MoveLogic Rust API v2 (contracts/README.md). Bearer tokens come from the LeCodes server function apiToken(). */
import type { PlanResult, PlannerRect, Pose, ScanCapture, ScanStatus } from "../scene/types"

const pending = (): never => { throw new Error("not implemented") }

/** Typed failure of an API call; `code` follows contracts/README.md, status 0 = network. */
export class ApiError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly status: number, message?: string) { super(message ?? code) }
}

/** Base URL: the PUBLIC_MOVELOGIC_API project key, overridable on this device for development. */
export function apiBase(): string { return pending() }
export function setApiBaseOverride(url: string | null): boolean { return pending() }

export type FrameUpload = { frame_id: string; file: File; source: "camera" | "gallery" | "ar" }
export async function submitScan(frames: FrameUpload[], roomHint: ScanCapture["room_hint"] | null): Promise<ScanStatus> { return pending() }
export async function getScan(scan_id: string): Promise<ScanStatus> { return pending() }
/** Polls with the server's poll_after_ms plus jitter and backoff on network errors until a terminal state or !isCurrent(). */
export async function waitForScan(scan_id: string, options: { onUpdate: (status: ScanStatus) => void; isCurrent: () => boolean }): Promise<ScanStatus> { return pending() }
export async function cancelScan(scan_id: string): Promise<ScanStatus> { return pending() }
export async function deleteScan(scan_id: string): Promise<void> { pending() }
export async function claimScans(): Promise<number> { return pending() }

export type PlanMoveInput = { room_width_m: number; room_depth_m: number; object_id: string; object: PlannerRect; goal: Pose; obstacles: PlannerRect[] }
export type PlanSequenceInput = { room_width_m: number; room_depth_m: number; objects: { object_id: string; rect: PlannerRect; goal: Pose | null }[] }
export async function planMove(input: PlanMoveInput): Promise<PlanResult> { return pending() }
export async function planSequence(input: PlanSequenceInput): Promise<PlanResult> { return pending() }

/** Short Russian message for any error thrown by this module or the network. */
export function errorMessage(error: unknown): string { return pending() }
