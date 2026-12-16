import { describe, expect, it } from 'vitest';
import { reconnectDelayMs, reconnectWindowExpired, RECONNECT_WINDOW_MS, ROOM_RECONNECT_GRACE_MS } from './reconnect';

describe('bounded room reconnection schedule', () => {
  it('backs off quickly and caps each retry delay', () => {
    expect([0, 1, 2, 3, 4, 20].map(reconnectDelayMs)).toEqual([250, 500, 500, 500, 500, 500]);
  });

  it('keeps retrying through the server grace and stops within a fixed window', () => {
    const startedAt = 50_000;
    expect(RECONNECT_WINDOW_MS).toBe(ROOM_RECONNECT_GRACE_MS + 3_000);
    expect(reconnectWindowExpired(startedAt, startedAt + 14_999)).toBe(false);
    expect(reconnectWindowExpired(startedAt, startedAt + ROOM_RECONNECT_GRACE_MS)).toBe(false);
    expect(reconnectWindowExpired(startedAt, startedAt + RECONNECT_WINDOW_MS)).toBe(true);
  });
});
