import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';

export type RoomStorageSnapshot = {
  file: string;
  actorId: string;
  keys: string[];
  metadataKeys: string[];
  globalAlarmCount: number;
  meta?: { createdAt: number; expiresAt: number };
};

const storageDirectory = resolve('.wrangler/state/v3/do/hush-private-rooms-Room');
const tableNames = (db: DatabaseSync) => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => String(row.name)));

function inspectFile(file: string, actorId: string): RoomStorageSnapshot {
  if (!existsSync(file)) return { file, actorId, keys: [], metadataKeys: [], globalAlarmCount: 0 };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = tableNames(db);
    const kvRows = tables.has('_cf_KV') ? db.prepare('SELECT key,value FROM _cf_KV ORDER BY key').all() : [];
    const metadataStatement = tables.has('_cf_METADATA') ? db.prepare('SELECT key FROM _cf_METADATA ORDER BY key') : undefined;
    metadataStatement?.setReadBigInts(true);
    const metadataRows = metadataStatement?.all() ?? [];
    const rawMeta = kvRows.find((row) => row.key === 'meta')?.value;
    const meta = rawMeta ? deserialize(Buffer.from(rawMeta as Uint8Array)) as RoomStorageSnapshot['meta'] : undefined;
    let globalAlarmCount = 0;
    const globalFile = join(storageDirectory, 'metadata.sqlite');
    if (existsSync(globalFile)) {
      const global = new DatabaseSync(globalFile, { readOnly: true });
      try {
        if (tableNames(global).has('_cf_ALARM')) globalAlarmCount = Number(global.prepare('SELECT COUNT(*) AS count FROM _cf_ALARM WHERE actor_id = ?').get(actorId)?.count ?? 0);
      } finally { global.close(); }
    }
    return { file, actorId, keys: kvRows.map((row) => String(row.key)), metadataKeys: metadataRows.map((row) => String(row.key)), globalAlarmCount, ...(meta ? { meta } : {}) };
  } finally { db.close(); }
}

export function findRoomStorage(expiresAt: number): RoomStorageSnapshot | undefined {
  if (!existsSync(storageDirectory)) return undefined;
  for (const name of readdirSync(storageDirectory).filter((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite')) {
    const file = join(storageDirectory, name);
    const snapshot = inspectFile(file, name.slice(0, -'.sqlite'.length));
    if (snapshot.meta?.expiresAt === expiresAt) return snapshot;
  }
  return undefined;
}

export function inspectRoomStorage(snapshot: Pick<RoomStorageSnapshot, 'file' | 'actorId'>): RoomStorageSnapshot {
  return inspectFile(snapshot.file, snapshot.actorId);
}
