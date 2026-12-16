import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { findRoomStorage, inspectRoomStorage } from './do-storage.test-support';
import WebSocket from 'ws';

type Envelope = { type: string; id?: string; text?: string; [key: string]: unknown };
class Peer {
  socket: WebSocket;
  private unexpectedStatus = 0;
  private messages: Envelope[] = [];
  private waiters: Array<{ test: (value: Envelope) => boolean; resolve: (value: Envelope) => void }> = [];
  constructor(url: string, cookie: string) {
    this.socket = new WebSocket(url, { headers: { cookie, origin } });
    this.socket.on('error', () => undefined);
    this.socket.on('unexpected-response', (_request, response) => { this.unexpectedStatus = response.statusCode ?? 0; response.resume(); });
    this.socket.addEventListener('message', (event) => {
      let message: Envelope; try { message = JSON.parse(String(event.data)) as Envelope; } catch { return; }
      const waiter = this.waiters.find((item) => item.test(message));
      if (waiter) { this.waiters = this.waiters.filter((item) => item !== waiter); waiter.resolve(message); } else this.messages.push(message);
    });
  }
  async ready(): Promise<Envelope> { await new Promise<void>((resolveReady, reject) => { const timer = setTimeout(() => reject(new Error(`WebSocket connection timed out (${this.unexpectedStatus || 'no HTTP response'})`)), 5000); this.socket.addEventListener('open', () => { clearTimeout(timer); resolveReady(); }, { once: true }); this.socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`WebSocket connection rejected (${this.unexpectedStatus || 'network error'})`)); }, { once: true }); }); return this.next('welcome'); }
  next(type: string, id?: string, timeout = 3000): Promise<Envelope> {
    const index = this.messages.findIndex((message) => message.type === type && (!id || message.id === id));
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    return new Promise((resolveMessage, reject) => {
      const waiter = { test: (message: Envelope) => message.type === type && (!id || message.id === id), resolve: resolveMessage };
      this.waiters.push(waiter); const timer = setTimeout(() => { this.waiters = this.waiters.filter((entry) => entry !== waiter); reject(new Error(`Timed out waiting for ${type}`)); }, timeout);
      const original = waiter.resolve; waiter.resolve = (message) => { clearTimeout(timer); original(message); };
    });
  }
  send(data: unknown): void { this.socket.send(JSON.stringify(data)); }
  close(): void { this.socket.close(); }
}

let worker: ChildProcess | undefined; let origin = ''; let integrationPort = 0; let workerStartupOutput = '';
const ownerCookies = new Map<string, string>(); const guestCookies = new Map<string, string>();
async function freePort(): Promise<number> { const server = createServer(); await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen)); const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; await new Promise<void>((resolveClose) => server.close(() => resolveClose())); return port; }
async function room(): Promise<{ token: string; expiresAt: number }> {
  const response = await fetch(`${origin}/api/rooms`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Owner' }) }); expect(response.status).toBe(201);
  const value = await response.json() as { token: string; expiresAt: number }; ownerCookies.set(value.token, response.headers.get('set-cookie')!.split(';', 1)[0]);
  const guest = await fetch(`${origin}/api/rooms/${value.token}/claim`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Owner' }) }); expect(guest.status).toBe(200); guestCookies.set(value.token, guest.headers.get('set-cookie')!.split(';', 1)[0]);
  return value;
}
function connect(token: string, session?: string): Peer {
  const cookie = session ? guestCookies.get(token) : ownerCookies.get(token);
  return new Peer(`ws://127.0.0.1:${integrationPort}/api/rooms/${token}/join`, cookie ?? 'hushRoom=invalid');
}
async function pollReady(): Promise<void> { for (let attempt = 0; attempt < 120; attempt += 1) { if (worker?.exitCode !== null && worker?.exitCode !== undefined) throw new Error(`Local Worker exited with code ${worker.exitCode}: ${workerStartupOutput}`); try { const response = await fetch(origin); if (response.ok) return; } catch { /* worker is booting */ } await new Promise((resolveWait) => setTimeout(resolveWait, 250)); } throw new Error(`Local Worker did not become ready within 30 seconds: ${workerStartupOutput}`); }

beforeAll(async () => {
  integrationPort = await freePort(); origin = `http://127.0.0.1:${integrationPort}`;
  worker = spawn(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'), 'dev', '--local', '--port', String(integrationPort)], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: resolve('.wrangler-config'), WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'error' } });
  worker.stdout?.on('data', (chunk: Buffer) => { workerStartupOutput = `${workerStartupOutput}${chunk.toString()}`.slice(-4000); }); worker.stderr?.on('data', (chunk: Buffer) => { workerStartupOutput = `${workerStartupOutput}${chunk.toString()}`.slice(-4000); });
  await pollReady();
}, 30_000);
afterAll(() => { worker?.kill(); });

describe('local Durable Object chat integration', () => {
  it('isolates rooms and synchronizes message actions, receipts, attachments and room cleanup', async () => {
    const originlessCreate = await fetch(`${origin}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'No Origin' }) });
    expect(originlessCreate.status).toBe(403);
    const firstRoom = await room(); const peerA = connect(firstRoom.token); await peerA.ready();
    const peerBSession = 'roompeerb0123456789012345'; const peerB = connect(firstRoom.token, peerBSession); await peerB.ready();
    const firstStore = findRoomStorage(firstRoom.expiresAt); expect(firstStore?.keys).toContain('owner'); expect(firstStore?.keys).toContain('guestId'); expect(firstStore?.keys.some((key) => key.startsWith('participant:'))).toBe(true);
    expect(firstStore?.meta && Object.keys(firstStore.meta).sort()).toEqual(['createdAt', 'expiresAt']);
    expect(firstStore?.metadataKeys).toContain('1'); expect(firstStore?.globalAlarmCount).toBe(1);
    const third = await fetch(`${origin}/api/rooms/${firstRoom.token}/claim`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Third' }) });
    expect(third.status).toBe(409);
    expect((await (await fetch(`${origin}/api/rooms/${firstRoom.token}`)).json() as { participants: number }).participants).toBe(2);

    const id = crypto.randomUUID(); peerA.send({ type: 'chat', id, text: '<b>Temporary hello</b>' });
    const firstMessage = await peerB.next('chat', id); expect(firstMessage.text).toBe('<b>Temporary hello</b>'); expect(Math.abs(Date.now() - Number(firstMessage.at))).toBeLessThan(2_000);
    expect((await peerA.next('chat', id)).id).toBe(id);
    expect((await peerA.next('message-status', id)).status).toBe('sent');
    peerA.send({ type: 'chat', id, text: 'Temporary hello' }); expect((await peerA.next('message-status', id)).status).toBe('sent');
    await expect(peerB.next('chat', id, 250)).rejects.toThrow('Timed out waiting for chat');
    peerB.send({ type: 'delivered', id }); expect((await peerA.next('message-status', id)).status).toBe('delivered');
    peerB.send({ type: 'read', ids: [id] }); expect((await peerA.next('message-status', id)).status).toBe('seen');
    peerA.send({ type: 'edit', id, text: 'Edited while active' }); expect((await peerB.next('message-edit', id)).text).toBe('Edited while active');
    peerB.send({ type: 'react', id, emoji: '✨' }); expect((await peerA.next('message-reactions', id)).reactions).toEqual([{ emoji: '✨', by: expect.any(Array) }]);
    peerA.send({ type: 'offer', data: { type: 'offer', sdp: 'v=0\\r\\n' } }); expect(await peerB.next('offer')).toMatchObject({ data: { type: 'offer', sdp: 'v=0\\r\\n' } });
    peerA.send({ type: 'offer', data: { type: 'answer', sdp: 'wrong description type' } }); await expect(peerB.next('offer', undefined, 250)).rejects.toThrow('Timed out waiting for offer');
    const replyId = crypto.randomUUID(); peerB.send({ type: 'chat', id: replyId, text: 'A reply', replyTo: id }); expect((await peerA.next('chat', replyId)).replyTo).toBe(id);
    peerB.send({ type: 'forward', id }); const forwarded = await peerA.next('chat'); expect(forwarded.forwarded).toBe(true);
    const fileId = crypto.randomUUID(); peerA.send({ type: 'chat', id: fileId, text: '', attachment: { name: 'tiny.png', type: 'image/png', size: 8, data: 'data:image/png;base64,iVBORw0KGgo=' } }); expect((await peerB.next('chat', fileId)).attachment).toMatchObject({ name: 'tiny.png', size: 8 });
    peerB.send({ type: 'delete', id: fileId, scope: 'me' }); expect(await peerB.next('message-delete', fileId)).toMatchObject({ scope: 'me' });
    const documentId = crypto.randomUUID(); peerB.send({ type: 'chat', id: documentId, text: '', attachment: { name: 'note.txt', type: 'text/plain', size: 5, data: 'data:text/plain;base64,aGVsbG8=' } }); expect((await peerA.next('chat', documentId)).attachment).toMatchObject({ name: 'note.txt', size: 5, data: 'data:text/plain;base64,aGVsbG8=' });
    peerA.send({ type: 'delete', id, scope: 'everyone' }); expect(await peerB.next('message-delete', id)).toMatchObject({ scope: 'everyone' });
    peerB.close(); await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    const peerBAfterReconnect = connect(firstRoom.token, peerBSession); const resumed = await peerBAfterReconnect.ready();
    expect(new Set((resumed.messages as Array<{ id: string }>).map((message) => message.id)).size).toBe((resumed.messages as Array<{ id: string }>).length);
    expect((resumed.messages as Array<{ id: string }>).some((message) => message.id === id)).toBe(false);
    expect((resumed.messages as Array<{ id: string }>).some((message) => message.id === replyId)).toBe(true);

    const secondRoom = await room(); const isolated = connect(secondRoom.token); const welcome = await isolated.ready(); expect(welcome.messages).toEqual([]);
    const originSession = 'reconnect012345678901234567';
    const replacement = connect(secondRoom.token, originSession); await replacement.ready();
    const replaced = connect(secondRoom.token, originSession); await replaced.ready();
    expect((await (await fetch(`${origin}/api/rooms/${secondRoom.token}`)).json() as { participants: number }).participants).toBe(2);

    peerBAfterReconnect.close(); await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    expect((await (await fetch(`${origin}/api/rooms/${firstRoom.token}`)).json() as { participants: number }).participants).toBe(1);
    peerA.close(); isolated.close(); replacement.close(); replaced.close();
    await new Promise((resolveWait) => setTimeout(resolveWait, 15_500));
    const expired = await fetch(`${origin}/api/rooms/${firstRoom.token}`); expect([404, 410]).toContain(expired.status);
    expect(inspectRoomStorage(firstStore!).keys).toEqual([]); expect(inspectRoomStorage(firstStore!).metadataKeys).not.toContain('1'); expect(inspectRoomStorage(firstStore!).globalAlarmCount).toBe(0);
    const oldSocket = connect(firstRoom.token); await expect(oldSocket.ready()).rejects.toThrow(/410/);

    const endedRoom = await room(); const endingSession = 'endingparticipant01234567890'; const endingPeer = connect(endedRoom.token, endingSession); await endingPeer.ready(); const otherEndingPeer = connect(endedRoom.token); await otherEndingPeer.ready(); const endedStore = findRoomStorage(endedRoom.expiresAt); expect(endedStore?.keys).toContain('owner'); expect(endedStore?.keys).toContain('guestId');
    const transientId = crypto.randomUUID(); endingPeer.send({ type: 'chat', id: transientId, text: 'temporary room message', attachment: { name: 'transient.png', type: 'image/png', size: 8, data: 'data:image/png;base64,iVBORw0KGgo=' } }); expect((await otherEndingPeer.next('chat', transientId)).attachment).toMatchObject({ name: 'transient.png' });
    const endResponse = await fetch(`${origin}/api/rooms/${endedRoom.token}`, { method: 'DELETE', headers: { origin, cookie: ownerCookies.get(endedRoom.token)! } }); expect(endResponse.ok).toBe(true);
    expect(await endingPeer.next('ended')).toBeTruthy(); expect(await otherEndingPeer.next('ended')).toBeTruthy();
    expect([404, 410]).toContain((await fetch(`${origin}/api/rooms/${endedRoom.token}`)).status);
    expect(inspectRoomStorage(endedStore!).keys).toEqual([]); expect(inspectRoomStorage(endedStore!).metadataKeys).not.toContain('1'); expect(inspectRoomStorage(endedStore!).globalAlarmCount).toBe(0);
    const afterEnd = connect(endedRoom.token, endingSession); await expect(afterEnd.ready()).rejects.toThrow(/410/);
    endingPeer.close(); otherEndingPeer.close();
  }, 45_000);

  it('allows a last participant to reconnect during grace and handles concurrent session replacement', async () => {
    const graceRoom = await room(); const session = 'graceparticipant0123456789012'; const first = connect(graceRoom.token, session); await first.ready();
    const messageId = crypto.randomUUID(); first.send({ type: 'chat', id: messageId, text: 'kept only in the active room' }); await first.next('chat', messageId);
    const initialStore = findRoomStorage(graceRoom.expiresAt); expect(initialStore?.keys).toContain('conversation:index');
    first.close();
    let participantCount = 1;
    for (let attempt = 0; attempt < 30 && participantCount > 0; attempt += 1) { await new Promise((resolveWait) => setTimeout(resolveWait, 100)); const response = await fetch(`${origin}/api/rooms/${graceRoom.token}`); participantCount = response.ok ? (await response.json() as { participants: number }).participants : 0; }
    expect(participantCount).toBe(0);
    const waitingStore = findRoomStorage(graceRoom.expiresAt); expect(waitingStore?.keys).toContain('conversation:index'); expect(waitingStore?.keys).toContain('lastLeaveAt'); expect(waitingStore?.globalAlarmCount).toBe(1);
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    const resumed = connect(graceRoom.token, session); const welcome = await resumed.ready(); expect((welcome.messages as Array<{ id: string }>).map((message) => message.id)).toContain(messageId);
    const overlapping = connect(graceRoom.token, session); await overlapping.ready();
    expect((await (await fetch(`${origin}/api/rooms/${graceRoom.token}`)).json() as { participants: number }).participants).toBe(1);
    expect(findRoomStorage(graceRoom.expiresAt)?.keys).toContain('conversation:index');
    const simultaneousA = connect(graceRoom.token, session); const simultaneousB = connect(graceRoom.token, session);
    const simultaneousResults = await Promise.allSettled([simultaneousA.ready(), simultaneousB.ready()]);
    expect(simultaneousResults.some((result) => result.status === 'fulfilled')).toBe(true);
    expect((await (await fetch(`${origin}/api/rooms/${graceRoom.token}`)).json() as { participants: number }).participants).toBe(1);
    const canonical = connect(graceRoom.token, session); const finalWelcome = await canonical.ready();
    const activeMessages = finalWelcome.messages as Array<{ id: string }>;
    expect(activeMessages.filter((message) => message.id === messageId)).toHaveLength(1);
    canonical.send({ type: 'chat', id: messageId, text: 'retry the same message id' });
    expect((await canonical.next('message-status', messageId)).status).toBe('sent');
    await expect(canonical.next('chat', messageId, 250)).rejects.toThrow('Timed out waiting for chat');
    resumed.close(); overlapping.close(); simultaneousA.close(); simultaneousB.close(); canonical.close();
    let expired = false;
    for (let attempt = 0; attempt < 40 && !expired; attempt += 1) { await new Promise((resolveWait) => setTimeout(resolveWait, 500)); expired = [404, 410].includes((await fetch(`${origin}/api/rooms/${graceRoom.token}`)).status); }
    expect(expired).toBe(true); expect(inspectRoomStorage(initialStore!).keys).toEqual([]); expect(inspectRoomStorage(initialStore!).globalAlarmCount).toBe(0);
  }, 35_000);

  it('reconnects the last participant after 3, 10, and 14 seconds without duplicate history', async () => {
    const graceRoom = await room(); const session = 'boundaryparticipant012345678901'; let storeOwner = connect(graceRoom.token, session); await storeOwner.ready();
    const bytes = Buffer.alloc(350_000, 97);
    const uploaded = await fetch(`${origin}/api/rooms/${graceRoom.token}/attachments`, { method: 'POST', headers: { origin, cookie: guestCookies.get(graceRoom.token)!, 'x-file-name': encodeURIComponent('temporary.txt'), 'x-file-type': 'text/plain', 'content-type': 'application/octet-stream' }, body: bytes });
    expect(uploaded.status).toBe(200); const attachment = await uploaded.json() as { id: string; name: string; type: string; size: number };
    const messageId = crypto.randomUUID(); storeOwner.send({ type: 'chat', id: messageId, text: 'single retained message', attachment }); await storeOwner.next('chat', messageId);
    const store = findRoomStorage(graceRoom.expiresAt); expect(store?.keys).toContain('conversation:index'); expect(store?.keys.filter((key) => key.startsWith(`attachment:${attachment.id}:chunk:`)).length).toBeGreaterThan(1);
    for (const pauseSeconds of [3, 10, 14]) {
      storeOwner.close();
      let participants = 1;
      for (let attempt = 0; attempt < 30 && participants > 0; attempt += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        const status = await fetch(`${origin}/api/rooms/${graceRoom.token}`);
        participants = status.ok ? (await status.json() as { participants: number }).participants : 0;
      }
      expect(participants).toBe(0);
      expect(inspectRoomStorage(store!).keys).toContain('lastLeaveAt');
      await new Promise((resolveWait) => setTimeout(resolveWait, pauseSeconds * 1000));
      storeOwner = connect(graceRoom.token, session);
      const welcome = await storeOwner.ready();
      const messages = welcome.messages as Array<{ id: string }>;
      expect(messages.filter((message) => message.id === messageId)).toHaveLength(1);
      expect((messages.find((message) => message.id === messageId) as { attachment?: { size: number; id: string } }).attachment).toMatchObject({ size: 350_000, id: attachment.id });
      expect((await (await fetch(`${origin}/api/rooms/${graceRoom.token}`)).json() as { participants: number }).participants).toBe(1);
    }
    storeOwner.close();
    let expired = false;
    for (let attempt = 0; attempt < 35 && !expired; attempt += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      expired = [404, 410].includes((await fetch(`${origin}/api/rooms/${graceRoom.token}`)).status);
    }
    expect(expired).toBe(true);
    let cleaned = inspectRoomStorage(store!);
    for (let attempt = 0; attempt < 20 && cleaned.keys.length; attempt += 1) { await new Promise((resolveWait) => setTimeout(resolveWait, 100)); cleaned = inspectRoomStorage(store!); }
    expect(cleaned.keys).toEqual([]);
    expect(cleaned.globalAlarmCount).toBe(0);
  }, 55_000);

  it('enforces owner moderation, persists restrictions, and revokes removed room credentials', async () => {
    const currentRoom = await room(); const owner = connect(currentRoom.token); const ownerWelcome = await owner.ready();
    const guest = connect(currentRoom.token, 'guestmoderation012345678901'); const guestWelcome = await guest.ready();
    expect((ownerWelcome.self as { owner: boolean }).owner).toBe(true);
    expect((guestWelcome.self as { name: string }).name).toBe('Owner (2)');
    const ownerId = (ownerWelcome.self as { id: string }).id; const guestId = (guestWelcome.self as { id: string }).id;

    guest.send({ type: 'moderate', action: 'chat-mute', participantId: ownerId, muted: true });
    expect(await guest.next('error')).toMatchObject({ code: 'forbidden' });
    owner.send({ type: 'moderate', action: 'chat-mute', participantId: guestId, muted: true });
    expect((await guest.next('moderation')).participant).toMatchObject({ id: guestId, chatMuted: true });
    guest.send({ type: 'chat', id: crypto.randomUUID(), text: 'should be rejected' });
    expect(await guest.next('error')).toMatchObject({ code: 'chat-muted' });
    await expect(owner.next('chat', undefined, 250)).rejects.toThrow('Timed out waiting for chat');
    expect((await fetch(`${origin}/api/rooms/${currentRoom.token}/claim`, { method: 'GET', headers: { cookie: guestCookies.get(currentRoom.token)! } })).status).toBe(200);
    owner.send({ type: 'moderate', action: 'chat-mute', participantId: guestId, muted: false });
    expect((await guest.next('moderation')).participant).toMatchObject({ chatMuted: false });
    owner.send({ type: 'moderate', action: 'microphone-mute', participantId: guestId, muted: true });
    expect((await guest.next('moderation')).participant).toMatchObject({ microphoneMuted: true });
    owner.send({ type: 'moderate', action: 'microphone-mute', participantId: guestId, muted: false });
    expect((await guest.next('moderation')).participant).toMatchObject({ microphoneMuted: false });

    const guestClose = new Promise<void>((resolveClose) => guest.socket.addEventListener('close', () => resolveClose(), { once: true }));
    owner.send({ type: 'moderate', action: 'remove', participantId: guestId });
    expect(await guest.next('removed')).toMatchObject({ type: 'removed' });
    await guestClose;
    const rejected = new Peer(`ws://127.0.0.1:${integrationPort}/api/rooms/${currentRoom.token}/join`, guestCookies.get(currentRoom.token)!);
    await expect(rejected.ready()).rejects.toThrow(/403/);
    expect((await fetch(`${origin}/api/rooms/${currentRoom.token}/claim`, { method: 'POST', headers: { origin, cookie: guestCookies.get(currentRoom.token)!, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Owner' }) })).status).toBe(403);
    expect((await fetch(`${origin}/api/rooms/${currentRoom.token}`, { method: 'DELETE', headers: { origin } })).status).toBe(403);
    expect((await fetch(`${origin}/api/rooms/${currentRoom.token}`, { method: 'DELETE', headers: { origin: 'https://attacker.invalid', cookie: ownerCookies.get(currentRoom.token)! } })).status).toBe(403);
    const storage = findRoomStorage(currentRoom.expiresAt)!; expect(storage.keys).toContain('owner');
    const end = await fetch(`${origin}/api/rooms/${currentRoom.token}`, { method: 'DELETE', headers: { origin, cookie: ownerCookies.get(currentRoom.token)! } }); expect(end.ok).toBe(true);
    expect(inspectRoomStorage(storage).keys).toEqual([]); expect(inspectRoomStorage(storage).globalAlarmCount).toBe(0);
    owner.close(); guest.close(); rejected.close();
  }, 20_000);

  it('closes silent sockets on heartbeat timeout and destroys the empty room after grace', async () => {
    const silentRoom = await room(); const silentPeer = connect(silentRoom.token); await silentPeer.ready(); const silentStore = findRoomStorage(silentRoom.expiresAt); expect(silentStore?.keys).toContain('owner'); expect(silentStore?.keys).toContain('guestId');
    let participants = 1;
    for (let attempt = 0; attempt < 22 && participants > 0; attempt += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
      const status = await fetch(`${origin}/api/rooms/${silentRoom.token}`);
      if (!status.ok) break;
      participants = (await status.json() as { participants: number }).participants;
    }
    expect(participants).toBe(0);
    let expired = false;
    for (let attempt = 0; attempt < 10 && !expired; attempt += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
      expired = [404, 410].includes((await fetch(`${origin}/api/rooms/${silentRoom.token}`)).status);
    }
    expect(expired).toBe(true); expect(inspectRoomStorage(silentStore!).keys).toEqual([]); expect(inspectRoomStorage(silentStore!).globalAlarmCount).toBe(0);
  }, 60_000);
});
