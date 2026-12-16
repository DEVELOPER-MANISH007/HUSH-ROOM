import { createRoomToken, createTurnRestCredentials, isValidSignalingMessage, ROOM_TOKEN_PATTERN, roomLifetimeSeconds } from './security';
import { ChatAttachment, ChatMessage, cleanDisplayName, cleanMessageText, isSafeAttachment, isSafeFileBytes, maxAttachmentBytes, safeAttachmentName, trimRoomHistory, uniqueDisplayName } from './chat-domain';

export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS: Fetcher;
  ROOM_TTL_SECONDS: string;
  TURN_URLS?: string;
  TURN_SHARED_SECRET?: string;
  MAX_ATTACHMENT_SIZE_MB?: string;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000; includeSubDomains' } });
const idFor = (env: Env, token: string) => env.ROOMS.get(env.ROOMS.idFromName(token));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return Response.redirect(`https://${url.host}${url.pathname}${url.search}`, 308);
    if (url.pathname === '/api/config' && request.method === 'GET') return json({ maxAttachmentBytes: maxAttachmentBytes(env.MAX_ATTACHMENT_SIZE_MB) });
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      if (!trustedOrigin(request, url, true)) return json({ error: 'Origin denied' }, 403);
      const body = await request.json().catch(() => null) as { name?: unknown } | null;
      const name = cleanDisplayName(body?.name);
      if (!name) return json({ error: 'Enter a display name of up to 24 characters.' }, 400);
      const token = createRoomToken();
      const ttl = roomLifetimeSeconds(env.ROOM_TTL_SECONDS);
      const expiresAt = Date.now() + ttl * 1000;
      const result = await idFor(env, token).fetch('https://room.internal/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expiresAt, name }) });
      if (!result.ok) return json({ error: 'Unable to create room' }, 503);
      const owner = await result.json() as { id: string; secret: string };
      return credentialResponse({ token, expiresAt }, 201, token, owner.id, owner.secret, ttl, url.protocol === 'https:');
    }
    const match = url.pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(join|ice|claim))?$/);
    const attachmentRoute = url.pathname.match(/^\/api\/rooms\/([^/]+)\/attachments(?:\/([a-f0-9]{64}))?$/);
    if (attachmentRoute) {
      const token = attachmentRoute[1];
      if (!ROOM_TOKEN_PATTERN.test(token)) return json({ error: 'Room unavailable' }, 404);
      if (!trustedOrigin(request, url, request.method === 'POST')) return json({ error: 'Origin denied' }, 403);
      const limit = maxAttachmentBytes(env.MAX_ATTACHMENT_SIZE_MB);
      const declaredLength = Number(request.headers.get('content-length') ?? 0);
      if (request.method === 'POST' && declaredLength > limit) return json({ error: `Attachment exceeds the ${Math.floor(limit / 1024 / 1024)} MB room limit.` }, 413);
      if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Unsupported attachment operation.' }, 405);
      const headers = new Headers(request.headers);
      headers.set('x-room-max-attachment-bytes', String(limit));
      const path = attachmentRoute[2] ? `/attachments/${attachmentRoute[2]}` : '/attachments';
      return idFor(env, token).fetch(new Request(`https://room.internal${path}`, { method: request.method, headers, body: request.method === 'POST' ? request.body : undefined }));
    }
    if (match) {
      const token = match[1];
      if (!ROOM_TOKEN_PATTERN.test(token)) return json({ error: 'Room unavailable' }, 404);
      const route = match[2];
      if (route === 'claim' && (request.method === 'POST' || request.method === 'GET')) {
        if (!trustedOrigin(request, url, request.method === 'POST')) return json({ error: 'Origin denied' }, 403);
        const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
        const name = body && typeof body === 'object' ? cleanDisplayName((body as { name?: unknown }).name) : '';
        if (request.method === 'POST' && !name) return json({ error: 'Enter a display name of up to 24 characters.' }, 400);
        const headers = new Headers(request.headers); headers.delete('content-length'); headers.set('content-type', 'application/json');
        const internal = await idFor(env, token).fetch(`https://room.internal/claim${request.method === 'GET' ? '?identity=1' : ''}`, { method: 'POST', headers, body: request.method === 'POST' ? JSON.stringify({ name }) : '{}' });
        if (!internal.ok) return internal;
        const identity = await internal.json() as { person: unknown; id: string; secret: string; expiresAt: number };
        const ttl = Math.max(1, Math.floor((identity.expiresAt - Date.now()) / 1000));
        return credentialResponse({ person: identity.person }, 200, token, identity.id, identity.secret, ttl, url.protocol === 'https:');
      }
      if (route === 'ice' && request.method === 'GET') {
        const status = await idFor(env, token).fetch('https://room.internal/status'); if (!status.ok) return status;
        const roomStatus = await status.json() as { expiresAt?: number };
        if (!Number.isFinite(roomStatus.expiresAt)) return json({ error: 'Room expiration is unavailable' }, 503);
        const servers: Array<{ urls: string[]; username?: string; credential?: string }> = [{ urls: ['stun:stun.l.google.com:19302'] }];
        if (env.TURN_URLS && env.TURN_SHARED_SECRET) {
          const credentials = await createTurnRestCredentials(env.TURN_SHARED_SECRET, roomStatus.expiresAt);
          servers.push({ urls: env.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean), ...credentials });
        }
        return json({ iceServers: servers });
      }
      if (!route && request.method === 'DELETE' && !trustedOrigin(request, url, true)) return json({ error: 'Origin denied' }, 403);
      if (route === 'join' && request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
        const origin = request.headers.get('Origin');
        if (!origin || new URL(origin).origin !== url.origin) return json({ error: 'Origin denied' }, 403);
        return idFor(env, token).fetch(new Request('https://room.internal/join', request));
      }
      if (!route && request.method === 'GET') return idFor(env, token).fetch('https://room.internal/status');
      if (!route && request.method === 'DELETE') return idFor(env, token).fetch(new Request('https://room.internal/end', { method: 'POST', headers: request.headers }));
    }
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
    headers.set('x-frame-options', 'DENY');
    headers.set('permissions-policy', 'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self)');
    headers.set('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (url.protocol === 'https:') headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
  },
};

function credentialResponse(body: unknown, status: number, token: string, id: string, secret: string, ttl: number, secure: boolean): Response {
  const response = json(body, status);
  response.headers.set('set-cookie', `hushRoom=${id}.${secret}; Path=/api/rooms/${token}; HttpOnly; SameSite=Strict; Max-Age=${ttl}${secure ? '; Secure' : ''}`);
  return response;
}

function trustedOrigin(request: Request, url: URL, required: boolean): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return !required;
  try { return new URL(origin).origin === url.origin; } catch { return false; }
}

function createOpaqueId(): string { return [...crypto.getRandomValues(new Uint8Array(32))].map((value) => value.toString(16).padStart(2, '0')).join(''); }
function initials(name: string): string { return name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join(''); }
function publicParticipant(person: Participant): PublicParticipant {
  return { id: person.id, name: person.name, avatar: person.avatar, initials: person.initials, owner: person.owner, chatMuted: person.chatMuted, microphoneMuted: person.microphoneMuted };
}
function parseCredentials(cookie: string | null): { id: string; secret: string } | null {
  const value = cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('hushRoom='))?.slice('hushRoom='.length);
  const match = value?.match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/);
  return match ? { id: match[1], secret: match[2] } : null;
}
async function hashSecret(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  return [...digest].map((value) => value.toString(16).padStart(2, '0')).join('');
}
async function verifySecret(secret: string, expected: string): Promise<boolean> {
  const actual = await hashSecret(secret);
  if (actual.length !== expected.length) return false;
  let difference = 0; for (let index = 0; index < actual.length; index += 1) difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}
async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

type Participant = { id: string; name: string; avatar: string; initials: string; owner: boolean; chatMuted: boolean; microphoneMuted: boolean; removed: boolean; secretHash: string };
type PublicParticipant = Omit<Participant, 'secretHash' | 'removed'>;
type Message = Omit<ChatMessage, 'from'> & { from: PublicParticipant };
const COLORS = ['#c4f06a', '#9a8cff', '#ff9a79', '#78dbe2', '#f49acf', '#f8ce73'];
const MAX_PACKET_CHARS = 520_000;
const cleanText = cleanMessageText;

export class Room implements DurableObject {
  private readonly state: DurableObjectState;
  private readonly sockets = new Map<WebSocket, Participant>();
  private readonly heartbeats = new Map<WebSocket, number>();
  private messages: Message[] = [];
  private conversationLoaded = false;
  private persistenceTail: Promise<void> = Promise.resolve();
  private createdAt = 0;
  private expiresAt = 0;
  private ended = false;
  private lastLeaveAt = 0;
  private rateLimits = new Map<string, number[]>();
  private attachmentLimits = new Map<string, number[]>();
  private readReceipts = new Map<string, boolean>();
  private roomRateLimit: number[] = [];
  private deletedMessages = new Set<string>();
  private lifecycleTail: Promise<void> = Promise.resolve();
  private participants = new Map<string, Participant>();
  private participantsLoaded = false;
  private ownerId = '';

  constructor(state: DurableObjectState) { this.state = state; }

  private serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const predecessor = this.lifecycleTail;
    let release!: () => void;
    this.lifecycleTail = new Promise<void>((resolve) => { release = resolve; });
    return predecessor.then(async () => {
      try { return await operation(); }
      finally { release(); }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/create' && request.method === 'POST') {
      if (this.createdAt) return json({ error: 'Room exists' }, 409);
      const body = await request.json() as { expiresAt: number; name: string };
      const name = cleanDisplayName(body.name);
      if (!name || !Number.isFinite(body.expiresAt)) return json({ error: 'Invalid room details' }, 400);
      this.createdAt = Date.now(); this.expiresAt = body.expiresAt;
      this.ownerId = createOpaqueId();
      const secret = createOpaqueId();
      const owner: Participant = { id: this.ownerId, name, avatar: COLORS[Math.floor(Math.random() * COLORS.length)], initials: initials(name), owner: true, chatMuted: false, microphoneMuted: false, removed: false, secretHash: await hashSecret(secret) };
      this.participants.set(owner.id, owner); this.participantsLoaded = true;
      await this.state.storage.transaction(async (storage) => {
        await storage.put('meta', { createdAt: this.createdAt, expiresAt: this.expiresAt });
        await storage.put('owner', { id: owner.id });
        await storage.put(`participant:${owner.id}`, owner);
        await storage.setAlarm(this.expiresAt);
      });
      return json({ id: owner.id, secret }, 201);
    }
    if (path === '/claim') return this.serializeLifecycle(() => this.claim(request));
    if (path === '/attachments' && request.method === 'POST') return this.serializeLifecycle(() => this.uploadAttachment(request));
    if (path.startsWith('/attachments/') && request.method === 'GET') return this.serializeLifecycle(() => this.downloadAttachment(request, path.slice('/attachments/'.length)));
    if (path === '/status') return this.serializeLifecycle(() => this.status());
    if (path === '/end') return this.serializeLifecycle(async () => {
      await this.loadParticipants();
      const credentials = parseCredentials(request.headers.get('cookie'));
      const owner = credentials ? this.participants.get(credentials.id) : undefined;
      if (!owner?.owner || owner.id !== this.ownerId || !(await verifySecret(credentials!.secret, owner.secretHash))) return json({ error: 'Only the room owner can end this room.' }, 403);
      await this.terminate(); return json({ ok: true });
    });
    if (path === '/join') return this.serializeLifecycle(() => this.join(request));
    return json({ error: 'Not found' }, 404);
  }

  private async status(): Promise<Response> {
    const meta = await this.state.storage.get<{ createdAt: number; expiresAt: number }>('meta');
    if (meta) { this.createdAt = meta.createdAt; this.expiresAt = meta.expiresAt; }
    if (!meta || this.ended) return json({ error: this.ended ? 'ended' : 'expired' }, this.ended ? 410 : 404);
    await this.detectLostSessions();
    const lastLeave = await this.state.storage.get<number>('lastLeaveAt') ?? this.lastLeaveAt;
    if (lastLeave && this.sockets.size === 0 && Date.now() - lastLeave >= 15_000) { await this.terminate(); return json({ error: 'expired' }, 404); }
    if (Date.now() >= this.expiresAt) { await this.terminate(); return json({ error: 'expired' }, 404); }
    await this.ensureAlarm(meta);
    return json({ active: true, participants: this.sockets.size, expiresAt: this.expiresAt });
  }

  private async claim(request: Request): Promise<Response> {
    const meta = await this.state.storage.get<{ createdAt: number; expiresAt: number }>('meta');
    if (!meta || this.ended || Date.now() >= meta.expiresAt) return json({ error: 'expired' }, 410);
    await this.loadParticipants();
    const credentials = parseCredentials(request.headers.get('cookie'));
    const existing = credentials ? this.participants.get(credentials.id) : undefined;
    if (existing) {
      if (existing.removed || !(await verifySecret(credentials!.secret, existing.secretHash))) return json({ error: 'This participant has been removed from the room.' }, 403);
      return json({ person: publicParticipant(existing), id: credentials!.id, secret: credentials!.secret, expiresAt: meta.expiresAt });
    }
    const guestId = await this.state.storage.get<string>('guestId');
    if (this.participants.size >= 2 || guestId) return json({ error: 'This room already has its two participants.' }, 409);
    if (new URL(request.url).searchParams.has('identity')) return json({ error: 'Name required' }, 401);
    const body = await request.json().catch(() => null) as { name?: unknown } | null;
    const requestedName = cleanDisplayName(body?.name);
    if (!requestedName) return json({ error: 'Enter a display name of up to 24 characters.' }, 400);
    const name = uniqueDisplayName(requestedName, [...this.participants.values()].map((participant) => participant.name));
    const id = createOpaqueId(); const secret = createOpaqueId();
    const participant: Participant = { id, name, avatar: COLORS[Math.floor(Math.random() * COLORS.length)], initials: initials(name), owner: false, chatMuted: false, microphoneMuted: false, removed: false, secretHash: await hashSecret(secret) };
    this.participants.set(id, participant);
    await this.state.storage.transaction(async (storage) => { await storage.put(`participant:${id}`, participant); await storage.put('guestId', id); });
    return json({ person: publicParticipant(participant), id, secret, expiresAt: meta.expiresAt });
  }

  private async loadParticipants(): Promise<void> {
    if (this.participantsLoaded) return;
    const stored = await this.state.storage.list<Participant>({ prefix: 'participant:' });
    this.participants = new Map([...stored.values()].map((participant) => [participant.id, participant]));
    this.ownerId = (await this.state.storage.get<{ id: string }>('owner'))?.id ?? '';
    this.participantsLoaded = true;
  }

  private async authorizedParticipant(request: Request): Promise<Participant | null> {
    await this.loadParticipants();
    const credentials = parseCredentials(request.headers.get('cookie'));
    if (!credentials) return null;
    const participant = this.participants.get(credentials.id);
    if (!participant || participant.removed || !(await verifySecret(credentials.secret, participant.secretHash))) return null;
    return participant;
  }

  private async uploadAttachment(request: Request): Promise<Response> {
    const meta = await this.state.storage.get<{ expiresAt: number }>('meta');
    if (!meta || this.ended || Date.now() >= meta.expiresAt) return json({ error: 'This room has expired.' }, 410);
    if (!(await this.authorizedParticipant(request))) return json({ error: 'Join this room before uploading.' }, 403);
    const maxBytes = Number(request.headers.get('x-room-max-attachment-bytes')) || maxAttachmentBytes();
    const nameHeader = request.headers.get('x-file-name') ?? '';
    let name: string; try { name = decodeURIComponent(nameHeader); } catch { return json({ error: 'Invalid attachment name.' }, 400); }
    const safeName = safeAttachmentName(name);
    const type = request.headers.get('x-file-type') ?? '';
    const bytes = await readBoundedBytes(request, maxBytes);
    if (bytes === null) return json({ error: `Attachment exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB room limit.` }, 413);
    if (!isSafeFileBytes(safeName, type, bytes, maxBytes)) return json({ error: `This file type or extension is unsupported, or the file exceeds ${Math.floor(maxBytes / 1024 / 1024)} MB.` }, bytes.length > maxBytes ? 413 : 415);
    const participant = await this.authorizedParticipant(request);
    if (!participant) return json({ error: 'Join this room before uploading.' }, 403);
    const recent = (this.attachmentLimits.get(participant.id) ?? []).filter((time) => Date.now() - time < 60_000);
    if (recent.length >= 10) return json({ error: 'Too many files uploaded in a short time. Please wait a minute.' }, 429);
    recent.push(Date.now()); this.attachmentLimits.set(participant.id, recent);
    const existingFiles = await this.state.storage.list<{ size?: number }>({ prefix: 'attachment:' });
    const storedBytes = [...existingFiles].filter(([key]) => key.endsWith(':meta')).reduce((sum, [, file]) => sum + (file.size ?? 0), 0);
    if (storedBytes + bytes.length > maxBytes * 2) return json({ error: `This room has reached its temporary attachment storage limit (${Math.floor(maxBytes * 2 / 1024 / 1024)} MB).` }, 413);
    const id = createOpaqueId(); const chunkSize = 48 * 1024; const chunkCount = Math.ceil(bytes.length / chunkSize);
    await this.state.storage.transaction(async (storage) => {
      await storage.put(`attachment:${id}:meta`, { id, name: safeName, type, size: bytes.length, chunkCount, uploadedAt: Date.now(), uploadedBy: participant.id });
      for (let index = 0; index < chunkCount; index += 1) await storage.put(`attachment:${id}:chunk:${index}`, bytes.slice(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize)));
    });
    const alarm = await this.state.storage.getAlarm();
    await this.state.storage.setAlarm(Math.min(alarm ?? meta.expiresAt, Date.now() + 10_000));
    return json({ id, name: safeName, type, size: bytes.length });
  }

  private async downloadAttachment(request: Request, id: string): Promise<Response> {
    const meta = await this.state.storage.get<{ expiresAt: number }>('meta');
    if (!meta || this.ended || Date.now() >= meta.expiresAt) return json({ error: 'This room has expired.' }, 410);
    if (!(await this.authorizedParticipant(request))) return json({ error: 'Join this room before downloading.' }, 403);
    const attachment = await this.state.storage.get<{ name: string; type: string; size: number; chunkCount: number }>(`attachment:${id}:meta`);
    if (!attachment) return json({ error: 'Attachment unavailable.' }, 404);
    const chunks: Uint8Array[] = []; let total = 0;
    for (let index = 0; index < attachment.chunkCount; index += 1) {
      const chunk = await this.state.storage.get<Uint8Array>(`attachment:${id}:chunk:${index}`);
      if (!chunk) return json({ error: 'Attachment data is incomplete.' }, 410);
      chunks.push(chunk); total += chunk.byteLength;
    }
    if (total !== attachment.size) return json({ error: 'Attachment data is incomplete.' }, 410);
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const asciiName = attachment.name.replace(/[^A-Za-z0-9._-]/g, '_');
    const disposition = attachment.type.startsWith('image/') ? 'inline' : 'attachment';
    return new Response(bytes, { headers: { 'content-type': attachment.type, 'content-length': String(bytes.length), 'content-disposition': `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  }

  private async join(request: Request): Promise<Response> {
    const meta = await this.state.storage.get<{ createdAt: number; expiresAt: number }>('meta');
    if (meta) { this.createdAt = meta.createdAt; this.expiresAt = meta.expiresAt; }
    if (meta && Date.now() >= this.expiresAt) { await this.terminate(); return json({ error: 'expired' }, 410); }
    if (!meta || this.ended) return json({ error: this.ended ? 'ended' : 'expired' }, 410);
    await this.loadConversation(); await this.loadParticipants();
    await this.detectLostSessions();
    if (this.lastLeaveAt && Date.now() - this.lastLeaveAt >= 15_000 && this.sockets.size === 0) { await this.terminate(); return json({ error: 'expired' }, 410); }
    await this.ensureAlarm(meta);
    const credentials = parseCredentials(request.headers.get('cookie'));
    const person = credentials ? this.participants.get(credentials.id) : undefined;
    if (!credentials || !person || person.removed || !(await verifySecret(credentials.secret, person.secretHash))) return json({ error: 'This participant is not authorized to join this room.' }, 403);
    const existing = [...this.sockets.values()].find((p) => p.id === person.id);
    if (!existing && this.sockets.size >= 2) return json({ error: 'full' }, 409);
    const pair = new WebSocketPair(); const client = pair[0]; const server = pair[1];
    server.accept();
    for (const [oldSocket, oldPerson] of this.sockets) if (oldPerson.id === person.id) { this.sockets.delete(oldSocket); this.heartbeats.delete(oldSocket); try { oldSocket.close(1000, 'Session resumed'); } catch { /* already closed */ } }
    this.sockets.set(server, person); this.heartbeats.set(server, Date.now()); this.lastLeaveAt = 0; await this.state.storage.put('hasJoined', true); await this.state.storage.delete('lastLeaveAt');
    await this.state.storage.setAlarm(Math.min(this.expiresAt, Date.now() + 10_000));
    server.addEventListener('message', (event) => { void this.serializeLifecycle(() => this.receive(server, event.data)).catch(() => { try { server.send(JSON.stringify({ type: 'error', message: 'Temporary room storage is unavailable. Please retry.' })); } catch { /* socket closed */ } }); });
    server.addEventListener('close', () => { void this.leave(server); });
    server.addEventListener('error', () => { void this.leave(server); });
    server.send(JSON.stringify({ type: 'welcome', self: publicParticipant(person), participants: [...this.participants.values()].filter((participant) => !participant.removed).map((participant) => ({ ...publicParticipant(participant), online: [...this.sockets.values()].some((active) => active.id === participant.id) })), messages: this.messages.filter((message) => !(message.deletedFor ?? []).includes(person.id)), deletedIds: [...this.deletedMessages], expiresAt: this.expiresAt }));
    this.broadcast({ type: 'presence', participants: [...this.sockets.values()].map(publicParticipant), joined: person.id });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async receive(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const person = this.sockets.get(ws); if (!person || typeof raw !== 'string' || raw.length > MAX_PACKET_CHARS) return;
    let data: Record<string, unknown>;
    try { data = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
    const now = Date.now();
    if (data.type === 'moderate') { await this.moderate(ws, person, data); return; }
    if (person.chatMuted && ['chat', 'edit', 'react', 'forward'].includes(String(data.type))) {
      ws.send(JSON.stringify({ type: 'error', code: 'chat-muted', message: 'The room owner has paused your chat permissions.' })); return;
    }
    // Delivery, read, and heartbeat packets are generated by normal viewing and
    // must not consume the user's message/action allowance.
    const rateLimited = ['chat', 'edit', 'delete', 'react', 'forward', 'typing', 'offer', 'answer', 'candidate', 'hangup'].includes(String(data.type));
    if (rateLimited) {
      const times = (this.rateLimits.get(person.id) ?? []).filter((t) => now - t < 10_000); this.roomRateLimit = this.roomRateLimit.filter((t) => now - t < 10_000);
      if (times.length >= 30 || this.roomRateLimit.length >= 100) { ws.send(JSON.stringify({ type: 'error', message: 'You are sending messages too quickly.' })); return; }
      this.roomRateLimit.push(now); times.push(now); this.rateLimits.set(person.id, times);
    }
    if (data.type === 'chat' && typeof data.id === 'string' && /^[A-Za-z0-9-]{12,64}$/.test(data.id) && typeof data.text === 'string') {
      const duplicate = this.messages.find((message) => message.id === data.id);
      if (this.deletedMessages.has(data.id)) { ws.send(JSON.stringify({ type: 'message-delete', id: data.id, scope: 'everyone' })); return; }
      if (duplicate) { if (duplicate.from.id === person.id) ws.send(JSON.stringify({ type: 'message-status', id: duplicate.id, status: 'sent', at: duplicate.at })); return; }
      const text = cleanText(data.text); if ((!text && !data.attachment) || text.length > 4000) return;
      let attachment: ChatAttachment | undefined;
      if (data.attachment && typeof data.attachment === 'object') {
        const file = data.attachment as Record<string, unknown>;
        if (!isSafeAttachment(file, maxAttachmentBytes())) { ws.send(JSON.stringify({ type: 'error', message: 'This attachment is invalid or exceeds the room limit.' })); return; }
        if (typeof file.id === 'string') {
          const stored = await this.state.storage.get<{ name: string; type: string; size: number; uploadedBy: string }>(`attachment:${file.id}:meta`);
          if (!stored || stored.uploadedBy !== person.id || stored.name !== file.name || stored.type !== file.type || stored.size !== file.size) { ws.send(JSON.stringify({ type: 'error', message: 'This temporary upload is unavailable. Upload the file again.' })); return; }
        } else if (file.size > 300_000) { ws.send(JSON.stringify({ type: 'error', message: 'Larger files must finish uploading before you send them.' })); return; }
        attachment = { ...file, name: safeAttachmentName(file.name) };
      }
      const replyTo = typeof data.replyTo === 'string' && this.messages.some((message) => message.id === data.replyTo && !(message.deletedFor ?? []).includes(person.id)) ? data.replyTo : undefined;
      const message: Message = { type: 'chat', id: data.id, text, at: now, from: publicParticipant(person), attachment, replyTo };
      this.messages.push(message); this.trimHistory(); await this.persistConversation(); this.broadcast(message);
      ws.send(JSON.stringify({ type: 'message-status', id: message.id, status: 'sent', at: now }));
    } else if (data.type === 'delivered' && typeof data.id === 'string') {
      const message = this.messages.find((item) => item.id === data.id && item.from.id !== person.id); if (message && !message.deliveredAt) { message.deliveredAt = now; await this.persistConversation(); this.broadcast({ type: 'message-status', id: message.id, status: 'delivered', at: now }); }
    } else if (data.type === 'read' && Array.isArray(data.ids) && this.readReceipts.get(person.id) !== false) {
      let changed = false; for (const id of data.ids.slice(0, 200)) { const message = this.messages.find((item) => item.id === id && item.from.id !== person.id); if (message && !message.readAt) { message.readAt = now; changed = true; this.broadcast({ type: 'message-status', id: message.id, status: 'seen', at: now }); } } if (changed) await this.persistConversation();
    } else if (data.type === 'read-receipts' && typeof data.enabled === 'boolean') this.readReceipts.set(person.id, data.enabled);
    else if (data.type === 'edit' && typeof data.id === 'string' && typeof data.text === 'string') {
      const message = this.messages.find((item) => item.id === data.id && item.from.id === person.id); const text = cleanText(data.text);
      if (message && text.length > 0 && text.length <= 4000) { message.text = text; message.editedAt = now; await this.persistConversation(); this.broadcast({ type: 'message-edit', id: message.id, text, editedAt: now }); }
    } else if (data.type === 'delete' && typeof data.id === 'string' && (data.scope === 'everyone' || data.scope === 'me')) {
      const index = this.messages.findIndex((item) => item.id === data.id); const message = this.messages[index];
      if (message && data.scope === 'everyone') { this.messages.splice(index, 1); this.deletedMessages.add(message.id); await this.persistConversation(); this.broadcast({ type: 'message-delete', id: message.id, scope: 'everyone' }); }
      else if (message && !message.deletedFor?.includes(person.id)) { message.deletedFor = [...(message.deletedFor ?? []), person.id]; await this.persistConversation(); ws.send(JSON.stringify({ type: 'message-delete', id: message.id, scope: 'me' })); }
    } else if (data.type === 'react' && typeof data.id === 'string' && typeof data.emoji === 'string' && ['👍','❤️','😂','😮','😢','🙏','✨','👀'].includes(data.emoji)) {
      const message = this.messages.find((item) => item.id === data.id && !(item.deletedFor ?? []).includes(person.id));
      if (message) { const reactions = message.reactions ?? []; const reaction = reactions.find((item) => item.emoji === data.emoji); if (reaction?.by.includes(person.id)) reaction.by = reaction.by.filter((id) => id !== person.id); else if (reaction) reaction.by.push(person.id); else reactions.push({ emoji: data.emoji, by: [person.id] }); message.reactions = reactions.filter((item) => item.by.length); await this.persistConversation(); this.broadcast({ type: 'message-reactions', id: message.id, reactions: message.reactions }); }
    } else if (data.type === 'forward' && typeof data.id === 'string') {
      const original = this.messages.find((item) => item.id === data.id && !(item.deletedFor ?? []).includes(person.id));
      if (original) { const copy: Message = { ...original, id: crypto.randomUUID(), at: now, from: publicParticipant(person), forwarded: true, replyTo: undefined, reactions: [], deletedFor: [], deliveredAt: undefined, readAt: undefined }; this.messages.push(copy); this.trimHistory(); await this.persistConversation(); this.broadcast(copy); ws.send(JSON.stringify({ type: 'message-status', id: copy.id, status: 'sent', at: now })); }
    } else if (data.type === 'typing' && typeof data.active === 'boolean') this.broadcast({ type: 'typing', from: person.id, active: data.active }, ws);
    else if (isValidSignalingMessage(data.type, data.data)) {
      const payload = JSON.stringify(data.type === 'hangup' ? { type: data.type } : { type: data.type, data: data.data });
      for (const peer of this.sockets.keys()) if (peer !== ws) peer.send(payload);
    } else if (data.type === 'heartbeat') { this.heartbeats.set(ws, now); ws.send(JSON.stringify({ type: 'heartbeat', at: now })); }
  }

  private async moderate(ws: WebSocket, person: Participant, data: Record<string, unknown>): Promise<void> {
    if (!person.owner || person.id !== this.ownerId) { ws.send(JSON.stringify({ type: 'error', code: 'forbidden', message: 'Only the room owner can manage participants.' })); return; }
    const targetId = typeof data.participantId === 'string' ? data.participantId : '';
    const target = this.participants.get(targetId);
    if (!target || target.owner || target.removed) { ws.send(JSON.stringify({ type: 'error', code: 'invalid-target', message: 'That participant cannot be managed.' })); return; }
    if (data.action === 'remove') {
      target.removed = true;
      await this.state.storage.put(`participant:${target.id}`, target);
      for (const [socket, active] of this.sockets) if (active.id === target.id) {
        try { socket.send(JSON.stringify({ type: 'removed', message: 'The room owner removed you from this room.' })); socket.close(4003, 'Removed by owner'); } catch { /* already closed */ }
        this.sockets.delete(socket); this.heartbeats.delete(socket);
      }
      this.broadcast({ type: 'presence', participants: [...this.sockets.values()].map(publicParticipant), left: target.id });
      this.broadcast({ type: 'moderation', participant: publicParticipant(target) });
      ws.send(JSON.stringify({ type: 'moderation-result', action: 'remove', participantId: target.id }));
      return;
    }
    if (data.action === 'chat-mute' && typeof data.muted === 'boolean') target.chatMuted = data.muted;
    else if (data.action === 'microphone-mute' && typeof data.muted === 'boolean') target.microphoneMuted = data.muted;
    else { ws.send(JSON.stringify({ type: 'error', code: 'invalid-action', message: 'That moderation action is not supported.' })); return; }
    await this.state.storage.put(`participant:${target.id}`, target);
    this.broadcast({ type: 'moderation', participant: publicParticipant(target) });
    ws.send(JSON.stringify({ type: 'moderation-result', action: data.action, participantId: target.id, muted: data.muted }));
  }

  private trimHistory(): void {
    this.messages = trimRoomHistory(this.messages) as Message[];
  }

  private async loadConversation(): Promise<void> {
    if (this.conversationLoaded) return;
    const index = await this.state.storage.get<{ count?: number }>('conversation:index');
    let serialized = '';
    for (let chunk = 0; chunk < (index?.count ?? 0); chunk += 1) {
      const value = await this.state.storage.get<string>(`conversation:chunk:${chunk}`);
      if (typeof value !== 'string') throw new Error('Temporary conversation data is incomplete');
      serialized += value;
    }
    const stored = serialized ? JSON.parse(serialized) as { messages?: Message[]; deletedMessages?: string[] } : undefined;
    this.messages = Array.isArray(stored?.messages) ? stored.messages : [];
    this.deletedMessages = new Set(Array.isArray(stored?.deletedMessages) ? stored.deletedMessages : []);
    this.conversationLoaded = true;
  }

  private persistConversation(): Promise<void> {
    const serialized = JSON.stringify({ messages: this.messages, deletedMessages: [...this.deletedMessages] });
    const chunks: string[] = [];
    for (let offset = 0; offset < serialized.length; offset += 16_000) chunks.push(serialized.slice(offset, offset + 16_000));
    this.persistenceTail = this.persistenceTail.then(() => this.state.storage.transaction(async (transaction) => {
      const existing = await transaction.list<string>({ prefix: 'conversation:chunk:' });
      for (let index = 0; index < chunks.length; index += 1) await transaction.put(`conversation:chunk:${index}`, chunks[index]);
      for (const key of existing.keys()) {
        const oldIndex = Number(key.slice('conversation:chunk:'.length));
        if (Number.isInteger(oldIndex) && oldIndex >= chunks.length) await transaction.delete(key);
      }
      await transaction.put('conversation:index', { count: chunks.length });
    }));
    return this.persistenceTail;
  }

  private broadcast(value: unknown, except?: WebSocket): void {
    const message = JSON.stringify(value);
    for (const ws of this.sockets.keys()) if (ws !== except) { try { ws.send(message); } catch { void this.leave(ws); } }
  }
  private async leave(ws: WebSocket): Promise<void> {
    await this.serializeLifecycle(() => this.leaveUnlocked(ws));
  }
  private async leaveUnlocked(ws: WebSocket): Promise<void> {
    const person = this.sockets.get(ws); if (!person) return;
    this.sockets.delete(ws); this.heartbeats.delete(ws); this.rateLimits.delete(person.id); this.readReceipts.delete(person.id);
    this.broadcast({ type: 'presence', participants: [...this.sockets.values()].map(publicParticipant), left: person.id });
    if (this.sockets.size === 0) { this.lastLeaveAt = Date.now(); await this.state.storage.put('lastLeaveAt', this.lastLeaveAt); await this.state.storage.setAlarm(this.lastLeaveAt + 15_000); }
  }
  async alarm(): Promise<void> {
    await this.serializeLifecycle(() => this.runAlarm());
  }
  private async runAlarm(): Promise<void> {
    const meta = await this.state.storage.get<{ expiresAt: number }>('meta');
    if (this.ended) return;
    const now = Date.now();
    await this.detectLostSessions(now);
    await this.loadConversation();
    await this.cleanupOrphanAttachments(now);
    if (meta && now >= meta.expiresAt) { await this.terminate(); return; }
    for (const [ws, lastHeartbeat] of this.heartbeats) if (now - lastHeartbeat >= 30_000) { try { ws.close(4000, 'Heartbeat timeout'); } catch { /* already closed */ } await this.leaveUnlocked(ws); }
    const lastLeave = await this.state.storage.get<number>('lastLeaveAt') ?? this.lastLeaveAt;
    if (this.sockets.size === 0 && lastLeave && now - lastLeave >= 15_000) { await this.terminate(); return; }
    if (meta) {
      const deadlines = [meta.expiresAt];
      if (this.sockets.size) deadlines.push(now + 10_000);
      if (lastLeave) deadlines.push(lastLeave + 15_000);
      await this.state.storage.setAlarm(Math.min(...deadlines));
    }
  }

  private async cleanupOrphanAttachments(now: number): Promise<void> {
    const referenced = new Set(this.messages.map((message) => message.attachment?.id).filter((id): id is string => Boolean(id)));
    const files = await this.state.storage.list<{ id: string; uploadedAt: number; chunkCount: number }>({ prefix: 'attachment:' });
    for (const [key, attachment] of files) {
      if (!key.endsWith(':meta') || referenced.has(attachment.id) || now - attachment.uploadedAt < 60_000) continue;
      await this.state.storage.transaction(async (storage) => {
        for (let index = 0; index < attachment.chunkCount; index += 1) await storage.delete(`attachment:${attachment.id}:chunk:${index}`);
        await storage.delete(key);
      });
    }
  }
  private async detectLostSessions(now = Date.now()): Promise<void> {
    const storedLeave = await this.state.storage.get<number>('lastLeaveAt');
    if (storedLeave) this.lastLeaveAt = storedLeave;
    const hasJoined = await this.state.storage.get<boolean>('hasJoined');
    if (hasJoined && this.sockets.size === 0 && !storedLeave && !this.lastLeaveAt) {
      this.lastLeaveAt = now; await this.state.storage.put('lastLeaveAt', now);
      const meta = await this.state.storage.get<{ expiresAt: number }>('meta');
      await this.state.storage.setAlarm(Math.min(meta?.expiresAt ?? now + 15_000, now + 15_000));
    }
  }
  private async ensureAlarm(meta: { createdAt?: number; expiresAt: number }): Promise<void> {
    if (await this.state.storage.getAlarm() !== null) return;
    const now = Date.now(); const deadlines = [meta.expiresAt];
    if (this.sockets.size) deadlines.push(now + 10_000);
    const lastLeave = await this.state.storage.get<number>('lastLeaveAt') ?? this.lastLeaveAt;
    if (lastLeave) deadlines.push(lastLeave + 15_000);
    await this.state.storage.setAlarm(Math.min(...deadlines));
  }
  private async terminate(): Promise<void> {
    if (this.ended) return; this.ended = true; this.messages = []; this.deletedMessages.clear(); this.rateLimits.clear(); this.roomRateLimit = []; this.readReceipts.clear();
    this.broadcast({ type: 'ended' });
    for (const ws of this.sockets.keys()) { try { ws.close(1000, 'Room ended'); } catch { /* already closed */ } }
    this.sockets.clear(); this.heartbeats.clear(); this.participants.clear(); this.ownerId = ''; this.attachmentLimits.clear(); await this.persistenceTail; await this.state.storage.deleteAlarm(); await this.state.storage.deleteAll();
  }
}

