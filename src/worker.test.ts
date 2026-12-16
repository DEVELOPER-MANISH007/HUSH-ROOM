import { describe, expect, it } from 'vitest';
import { createRoomToken, createTurnRestCredentials, isValidSignalingMessage, ROOM_TOKEN_PATTERN, roomLifetimeSeconds } from '../worker/security';
describe('invitation token rules', () => {
  it('generates a unique 256-bit URL-safe token', () => {
    const first = createRoomToken(); const second = createRoomToken();
    expect(ROOM_TOKEN_PATTERN.test(first)).toBe(true);
    expect(first).not.toBe(second);
  });
  it('rejects short or malformed room IDs', () => {
    expect(ROOM_TOKEN_PATTERN.test('room1')).toBe(false);
    expect(ROOM_TOKEN_PATTERN.test('0123456789abcdef0123456789abcdef/room')).toBe(false);
  });
  it('clamps room lifetime to a safe temporary range', () => {
    expect(roomLifetimeSeconds(undefined)).toBe(3600);
    expect(roomLifetimeSeconds('1')).toBe(300);
    expect(roomLifetimeSeconds('999999')).toBe(86400);
  });
  it('creates expiring TURN REST credentials without returning the shared secret', async () => {
    const now = 1_735_689_600_000; const secret = 'test-only-shared-secret';
    const expiresAt = now + 3_600_000;
    const credentials = await createTurnRestCredentials(secret, expiresAt, now);
    expect(Number(credentials.username.split(':', 1)[0])).toBe(Math.ceil(expiresAt / 1000));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(credentials.username)));
    expect(credentials.credential).toBe(btoa(String.fromCharCode(...expected)));
    expect(credentials).not.toHaveProperty('secret');
    expect((await createTurnRestCredentials(secret, expiresAt, now)).username).not.toBe(credentials.username);
  });
  it('validates and bounds the WebRTC signaling envelope', () => {
    expect(isValidSignalingMessage('offer', { type: 'offer', sdp: 'v=0\\r\\n' })).toBe(true);
    expect(isValidSignalingMessage('answer', { type: 'offer', sdp: 'v=0' })).toBe(false);
    expect(isValidSignalingMessage('offer', { type: 'offer', sdp: 'x'.repeat(100_001) })).toBe(false);
    expect(isValidSignalingMessage('candidate', { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 })).toBe(true);
    expect(isValidSignalingMessage('candidate', { candidate: 'x'.repeat(4097) })).toBe(false);
    expect(isValidSignalingMessage('candidate', { candidate: 'x', sdpMLineIndex: 99 })).toBe(false);
    expect(isValidSignalingMessage('hangup', undefined)).toBe(true);
    expect(isValidSignalingMessage('hangup', { sdp: 'unexpected payload' })).toBe(false);
  });
});
