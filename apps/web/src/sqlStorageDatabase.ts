import type { SaveDatabase } from "../../server/src/schema.js";

/** Exposes Durable Object SQL storage through the small better-sqlite3 surface SaveRepository uses. */
export function createSqlStorageDatabase(
  storage: DurableObjectStorage,
  createBackup: (reason: string) => string
): SaveDatabase {
  return {
    db: {
      prepare: (sql) => ({
        get: (...params) => storage.sql.exec(sql, ...params).toArray()[0],
        run: (...params) => {
          storage.sql.exec(sql, ...params);
        }
      }),
      transaction:
        (fn) =>
        (...args) =>
          storage.transactionSync(() => fn(...args))
    },
    createBackup
  };
}
