import { describe, expect, it } from 'vitest';
import { createTurnRestCredentials } from './security';

describe('room-scoped TURN REST credentials', () => {
  it('expires credentials with the room and signs the generated username', async () => {
    const now = 1_700_000_000_000;
    const expiresAt = now + 3_600_000;
    const secret = 'test-only-secret';
    const credentials = await createTurnRestCredentials(secret, expiresAt, now);
    expect(credentials.username.startsWith(`${Math.ceil(expiresAt / 1000)}:`)).toBe(true);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['verify']);
    const decoded = Uint8Array.from(atob(credentials.credential), (character) => character.charCodeAt(0));
    expect(await crypto.subtle.verify('HMAC', key, decoded, new TextEncoder().encode(credentials.username))).toBe(true);
  });

  it('caps credential lifetime at 24 hours', async () => {
    const now = 1_700_000_000_000;
    const credentials = await createTurnRestCredentials('test-only-secret', now + 48 * 60 * 60 * 1000, now);
    expect(credentials.username.startsWith(`${Math.ceil((now + 86_400_000) / 1000)}:`)).toBe(true);
  });
});
