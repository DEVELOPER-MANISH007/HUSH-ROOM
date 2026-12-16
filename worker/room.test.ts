import { describe, expect, it } from 'vitest';
import { Room } from './index';

class FakeDurableStorage {
  records = new Map<string, unknown>();
  alarmAt: number | null = null;
  async get<T>(key: string): Promise<T | undefined> { return this.records.get(key) as T | undefined; }
  async list<T>(options: { prefix?: string } = {}): Promise<Map<string, T>> { return new Map([...this.records].filter(([key]) => key.startsWith(options.prefix ?? '')).map(([key, value]) => [key, value as T])); }
  async getAlarm(): Promise<number | null> { return this.alarmAt; }
  async put<T>(key: string, value: T): Promise<void> { this.records.set(key, value); }
  async delete(key: string): Promise<boolean> { return this.records.delete(key); }
  async deleteAll(): Promise<void> { this.records.clear(); }
  async transaction<T>(callback: (storage: FakeDurableStorage) => Promise<T>): Promise<T> { return callback(this); }
  async setAlarm(timestamp: number): Promise<void> { this.alarmAt = timestamp; }
  async deleteAlarm(): Promise<void> { this.alarmAt = null; }
}

describe('room expiration alarm storage cleanup', () => {
  it('removes all persisted lifecycle keys and alarm metadata for an expired room', async () => {
    const storage = new FakeDurableStorage();
    const room = new Room({ storage } as unknown as DurableObjectState);
    await room.fetch(new Request('https://room.internal/create', { method: 'POST', body: JSON.stringify({ expiresAt: Date.now() - 1, name: 'Owner' }) }));
    await storage.put('hasJoined', true);
    await storage.put('lastLeaveAt', Date.now());
    expect([...storage.records.keys()].sort()).toContain('meta');
    await room.alarm();
    expect(storage.records.size).toBe(0);
    expect(storage.alarmAt).toBeNull();
    expect([404, 410]).toContain((await room.fetch(new Request('https://room.internal/status'))).status);
  });
  it('repairs an active room that has a persisted lifecycle row but no scheduled alarm', async () => {
    const storage = new FakeDurableStorage(); const expiresAt = Date.now() + 60_000;
    const room = new Room({ storage } as unknown as DurableObjectState);
    await room.fetch(new Request('https://room.internal/create', { method: 'POST', body: JSON.stringify({ expiresAt, name: 'Owner' }) }));
    await storage.deleteAlarm();
    expect((await room.fetch(new Request('https://room.internal/status'))).status).toBe(200);
    expect(storage.alarmAt).not.toBeNull(); expect(storage.alarmAt).toBeLessThanOrEqual(expiresAt);
  });
});
