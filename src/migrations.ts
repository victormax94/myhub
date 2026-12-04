export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/**
 * Migrazioni applicate in ordine, ognuna dentro una transazione IMMEDIATE.
 * La 001 crea progetti e attività (vertical slice); la 002 aggiunge le
 * note di handoff; la 003 aggiunge la chiave di idempotenza delle note
 * (indice univoco parziale per progetto), usata ad esempio dall'endpoint
 * di avvio del gioco per non duplicare la nota di playtest.
 */
export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: "progetti_e_attivita",
    sql: `
      CREATE TABLE projects (
        id         TEXT PRIMARY KEY,
        title      TEXT NOT NULL,
        summary    TEXT NOT NULL DEFAULT '',
        repo_path  TEXT NOT NULL DEFAULT '',
        phase      TEXT NOT NULL DEFAULT 'idea'
                   CHECK (phase IN ('idea', 'prototype', 'active', 'paused', 'completed', 'archived')),
        revision   INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE tasks (
        id         TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title      TEXT NOT NULL,
        detail     TEXT NOT NULL DEFAULT '',
        status     TEXT NOT NULL DEFAULT 'todo'
                   CHECK (status IN ('todo', 'doing', 'blocked', 'done')),
        revision   INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX idx_tasks_project_status ON tasks(project_id, status);
    `,
  },
  {
    id: 2,
    name: "note_di_handoff",
    sql: `
      CREATE TABLE notes (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id      TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        outcome      TEXT NOT NULL,
        artifact_ref TEXT NOT NULL DEFAULT '',
        next_step    TEXT NOT NULL DEFAULT '',
        author       TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );

      CREATE INDEX idx_notes_project_created ON notes(project_id, created_at);
    `,
  },
  {
    id: 3,
    name: "note_idempotency_key",
    sql: `
      ALTER TABLE notes ADD COLUMN idempotency_key TEXT;

      CREATE UNIQUE INDEX idx_notes_idempotency
        ON notes(project_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `,
  },
];
