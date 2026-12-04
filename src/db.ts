import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MIGRATIONS } from "./migrations.js";

export type SqlParam = string | number | null;

export interface Row {
  [column: string]: unknown;
}

/** Tempo massimo di attesa del lock di scrittura (ms) quando altri processi scrivono. */
const BUSY_TIMEOUT_MS = 5000;

/**
 * Incapsulamento minimo del driver SQLite: WAL per condividere il database
 * tra più processi (UI + server MCP dei vari client), busy_timeout per
 * attendere il lock invece di fallire, foreign keys attive.
 */
export interface Db {
  readonly path: string;
  exec(sql: string): void;
  get(sql: string, ...params: SqlParam[]): Row | undefined;
  all(sql: string, ...params: SqlParam[]): Row[];
  /** Ritorna il numero di righe modificate. */
  run(sql: string, ...params: SqlParam[]): number;
  /** Transazione di scrittura: BEGIN IMMEDIATE … COMMIT/ROLLBACK. */
  transaction<T>(fn: () => T): T;
  /** Transazione di lettura coerente tra più SELECT. */
  readTransaction<T>(fn: () => T): T;
  close(): void;
}

export function openDb(dbPath: string): Db {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);

  const wrapped: Db = {
    path: dbPath,
    exec: (sql) => db.exec(sql),
    get: (sql, ...params) => db.prepare(sql).get(...params) as Row | undefined,
    all: (sql, ...params) => db.prepare(sql).all(...params) as Row[],
    run: (sql, ...params) => Number(db.prepare(sql).run(...params).changes),
    transaction: (fn) => runInTransaction(db, "BEGIN IMMEDIATE", fn),
    readTransaction: (fn) => runInTransaction(db, "BEGIN", fn),
    close: () => db.close(),
  };

  applyMigrations(wrapped);
  return wrapped;
}

function runInTransaction<T>(db: Database.Database, begin: string, fn: () => T): T {
  db.exec(begin);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // rollback già avvenuto: la connessione resta utilizzabile
    }
    throw error;
  }
}

function applyMigrations(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
  for (const migration of MIGRATIONS) {
    if (db.get("SELECT id FROM schema_migrations WHERE id = ?", migration.id) !== undefined) continue;
    db.transaction(() => {
      // Ricontrollo dentro la transazione: un altro processo potrebbe averla applicata.
      if (db.get("SELECT id FROM schema_migrations WHERE id = ?", migration.id) !== undefined) return;
      db.exec(migration.sql);
      db.run(
        "INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)",
        migration.id,
        migration.name,
        new Date().toISOString()
      );
    });
  }
}
