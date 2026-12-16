export type ChatAttachment = { name: string; type: string; size: number; data?: string; id?: string };
export type ChatReaction = { emoji: string; by: string[] };
export type ChatMessage = {
  type: 'chat'; id: string; text: string; at: number; from: { id: string; name: string; avatar: string };
  attachment?: ChatAttachment; replyTo?: string; forwarded?: boolean; editedAt?: number; reactions?: ChatReaction[];
  deletedFor?: string[]; deliveredAt?: number; readAt?: number;
};

export const DEFAULT_MAX_ATTACHMENT_SIZE_MB = 25;
export const MAX_ROOM_CHARS = 32_000_000;
export const SAFE_FILE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'text/plain']);
const FILE_EXTENSIONS: Record<string, string[]> = { 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/gif': ['.gif'], 'application/pdf': ['.pdf'], 'text/plain': ['.txt', '.log', '.csv'] };

export function maxAttachmentBytes(value?: string): number {
  const parsed = Number(value);
  const megabytes = Number.isFinite(parsed) && parsed > 0 ? Math.min(25, parsed) : DEFAULT_MAX_ATTACHMENT_SIZE_MB;
  return Math.floor(megabytes * 1024 * 1024);
}

export function cleanDisplayName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Names are rendered as text, but stripping markup/control characters also
  // keeps them safe in titles and notification surfaces.
  // eslint-disable-next-line no-control-regex
  return value.normalize('NFKC').replace(/[<>\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
}

export function uniqueDisplayName(name: string, used: Iterable<string>): string {
  const names = new Set([...used].map((value) => value.toLocaleLowerCase()));
  if (!names.has(name.toLocaleLowerCase())) return name;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tail = ` (${suffix})`;
    const candidate = `${name.slice(0, 24 - tail.length).trimEnd()}${tail}`;
    if (!names.has(candidate.toLocaleLowerCase())) return candidate;
  }
  return `Guest ${crypto.randomUUID().slice(0, 8)}`;
}
// eslint-disable-next-line no-control-regex
export const cleanMessageText = (value: string) => value.normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

export function isSafeAttachment(value: unknown, maxBytes = maxAttachmentBytes()): value is ChatAttachment {
  if (!value || typeof value !== 'object') return false;
  const file = value as Record<string, unknown>;
  if (typeof file.name !== 'string' || typeof file.type !== 'string' || typeof file.size !== 'number') return false;
  if (!Number.isInteger(file.size) || file.size < 1 || file.size > maxBytes || !SAFE_FILE_TYPES.has(file.type)) return false;
  const extension = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
  if (!FILE_EXTENSIONS[file.type]?.includes(extension)) return false;
  if (typeof file.id === 'string' && /^[a-f0-9]{64}$/.test(file.id) && file.data === undefined) return true;
  if (typeof file.data !== 'string') return false;
  const pattern = new RegExp(`^data:${file.type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};base64,([A-Za-z0-9+/]*={0,2})$`);
  const match = file.data.match(pattern); if (!match) return false;
  const body = match[1]; if (!body.length || body.length % 4 !== 0) return false;
  const padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
  if (Math.floor(body.length * 3 / 4) - padding !== file.size) return false;
  const bytes = Uint8Array.from(atob(body.slice(0, 32)), (character) => character.charCodeAt(0));
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (file.type === 'image/png' && !starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return false;
  if (file.type === 'image/jpeg' && !starts(0xff, 0xd8, 0xff)) return false;
  if (file.type === 'image/gif' && !['GIF87a', 'GIF89a'].includes(new TextDecoder().decode(bytes.slice(0, 6)))) return false;
  if (file.type === 'image/webp' && !(new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP')) return false;
  if (file.type === 'application/pdf' && new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') return false;
  return true;
}

export function isSafeFileBytes(name: string, type: string, bytes: Uint8Array, maxBytes: number): boolean {
  if (bytes.length < 1 || bytes.length > maxBytes || !SAFE_FILE_TYPES.has(type)) return false;
  const extension = name.toLowerCase().slice(name.lastIndexOf('.'));
  if (!FILE_EXTENSIONS[type]?.includes(extension)) return false;
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (type === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (type === 'image/jpeg') return starts(0xff, 0xd8, 0xff);
  if (type === 'image/gif') return ['GIF87a', 'GIF89a'].includes(new TextDecoder().decode(bytes.slice(0, 6)));
  if (type === 'image/webp') return new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP';
  if (type === 'application/pdf') return new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-';
  if (type === 'text/plain') return !bytes.slice(0, 8192).some((byte) => byte === 0);
  return false;
}

export function safeAttachmentName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').split('').filter((character) => character.charCodeAt(0) >= 32).join('').slice(0, 100) || 'attachment';
}

export function trimRoomHistory(messages: ChatMessage[]): ChatMessage[] {
  const retained = [...messages];
  let total = retained.reduce((sum, message) => sum + message.text.length + (message.attachment?.data?.length ?? 0), 0);
  while (retained.length > 100 || total > MAX_ROOM_CHARS) {
    const removed = retained.shift(); if (!removed) break;
    total -= removed.text.length + (removed.attachment?.data?.length ?? 0);
  }
  return retained;
}
