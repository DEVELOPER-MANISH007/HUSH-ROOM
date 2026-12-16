export const ROOM_RECONNECT_GRACE_MS = 15_000;
export const RECONNECT_WINDOW_MS = ROOM_RECONNECT_GRACE_MS + 3_000;

export function reconnectDelayMs(attempt: number): number {
  return Math.min(250 * 2 ** Math.max(0, Math.floor(attempt)), 500);
}

export function reconnectWindowExpired(startedAt: number, now = Date.now()): boolean {
  return now - startedAt >= RECONNECT_WINDOW_MS;
}
