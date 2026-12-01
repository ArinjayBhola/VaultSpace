import type { Entity, EntityRepository } from '../contracts';
import { localDatabase } from './connection';
export const localRepository: EntityRepository = {
  get<T extends Entity>(kind: string, id: string): T | undefined {
    const row = localDatabase()
      .prepare('SELECT value FROM entities WHERE kind=? AND id=?')
      .get([kind, id]);
    return row ? (JSON.parse(String(row.value)) as T) : undefined;
  },
  list<T extends Entity>(kind: string): T[] {
    return localDatabase()
      .prepare('SELECT value FROM entities WHERE kind=?')
      .all([kind])
      .map((row) => JSON.parse(String(row.value)) as T);
  },
  put(kind, value) {
    localDatabase()
      .prepare(
        'INSERT INTO entities(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value',
      )
      .run([kind, value.id, JSON.stringify(value)]);
  },
  remove(kind, id) {
    localDatabase()
      .prepare('DELETE FROM entities WHERE kind=? AND id=?')
      .run([kind, id]);
  },
  transaction(work) {
    const database = localDatabase();
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  },
};
