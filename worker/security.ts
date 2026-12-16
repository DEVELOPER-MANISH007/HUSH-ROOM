export const ROOM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,64}$/;
export function createRoomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((value) => value.toString(16).padStart(2, '0')).join('');
}
export function roomLifetimeSeconds(value: string | undefined): number {
  return Math.min(86_400, Math.max(300, Number(value) || 3_600));
}

export async function createTurnRestCredentials(secret: string, expiresAt = Date.now() + 900_000, now = Date.now()): Promise<{ username: string; credential: string }> {
  const expiry = Math.min(expiresAt, now + 86_400_000);
  const username = `${Math.ceil(expiry / 1000)}:${crypto.randomUUID()}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(username)));
  let binary = ''; for (const byte of digest) binary += String.fromCharCode(byte);
  return { username, credential: btoa(binary) };
}

export function isValidSignalingMessage(type: unknown, value: unknown): boolean {
  if (type === 'hangup') return value === undefined || value === null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const signal = value as Record<string, unknown>;
  if (type === 'offer' || type === 'answer') return signal.type === type && typeof signal.sdp === 'string' && signal.sdp.length > 0 && signal.sdp.length <= 100_000;
  if (type !== 'candidate' || typeof signal.candidate !== 'string' || signal.candidate.length > 4096) return false;
  if (signal.sdpMid !== undefined && signal.sdpMid !== null && (typeof signal.sdpMid !== 'string' || signal.sdpMid.length > 256)) return false;
  if (signal.sdpMLineIndex !== undefined && signal.sdpMLineIndex !== null && (!Number.isInteger(signal.sdpMLineIndex) || Number(signal.sdpMLineIndex) < 0 || Number(signal.sdpMLineIndex) > 64)) return false;
  if (signal.usernameFragment !== undefined && signal.usernameFragment !== null && (typeof signal.usernameFragment !== 'string' || signal.usernameFragment.length > 256)) return false;
  return true;
}
