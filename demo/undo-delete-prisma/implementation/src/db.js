import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import prismaClient from '../generated/client/index.js';

const { PrismaClient } = prismaClient;

// openDb() → throwaway database; openDb(dir) → persisted in dir.
export async function openDb(dataDir) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'records-db-'));
  const db = new PrismaClient({ datasources: { db: { url: `file:${path.join(dir, 'app.db')}` } } });
  await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS records (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, owner_id TEXT NOT NULL, deleted_at DATETIME)');
  return { db, close: () => db.$disconnect() };
}
