import { openDb, type Db, type Row } from "./db.js";
import { newId } from "./ids.js";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  isTaskStatus,
  parseArtifactRef,
  parseId,
  parseIdempotencyKey,
  parseOptionalText,
  parsePhase,
  parseRevision,
  parseRequiredText,
  parseTaskStatus,
  type HandoffReport,
  type Note,
  type NoteInput,
  type Project,
  type ProjectDetail,
  type ProjectInput,
  type ProjectSummary,
  type Task,
  type TaskInput,
  type TaskStatus,
} from "./types.js";

const PROJECT_TITLE_MAX = 200;
const PROJECT_SUMMARY_MAX = 4000;
const REPO_PATH_MAX = 500;
const TASK_TITLE_MAX = 300;
const TASK_DETAIL_MAX = 8000;
const NOTE_OUTCOME_MAX = 8000;
const NOTE_NEXT_STEP_MAX = 4000;
const NOTE_AUTHOR_MAX = 100;

function rowToProject(row: Row): Project {
  return {
    id: String(row.id),
    title: String(row.title),
    summary: String(row.summary ?? ""),
    repo_path: String(row.repo_path ?? ""),
    phase: parsePhase(row.phase),
    revision: Number(row.revision ?? 1),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function rowToProjectSummary(row: Row): ProjectSummary {
  return { ...rowToProject(row), open_task_count: Number(row.open_task_count ?? 0) };
}

function rowToTask(row: Row): Task {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    title: String(row.title),
    detail: String(row.detail ?? ""),
    status: parseTaskStatus(row.status),
    revision: Number(row.revision ?? 1),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function rowToNote(row: Row): Note {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    task_id: row.task_id === null || row.task_id === undefined ? null : String(row.task_id),
    outcome: String(row.outcome),
    artifact_ref: String(row.artifact_ref ?? ""),
    next_step: String(row.next_step ?? ""),
    author: String(row.author),
    idempotency_key:
      row.idempotency_key === null || row.idempotency_key === undefined ? null : String(row.idempotency_key),
    created_at: String(row.created_at),
  };
}

/**
 * Unico service/repository del dominio MyHub: lo usano sia la UI HTTP sia
 * il server MCP, quindi regole di validazione, transazioni e concorrenza
 * ottimistica sono identiche per tutti i client.
 */
export class HubService {
  private readonly db: Db;

  constructor(dbPath: string) {
    this.db = openDb(dbPath);
  }

  get dbPath(): string {
    return this.db.path;
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------- progetti

  listProjects(): ProjectSummary[] {
    const rows = this.db.all(`
      SELECT p.*,
             (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'done') AS open_task_count
        FROM projects p
       ORDER BY p.created_at ASC, p.id ASC
    `);
    return rows.map(rowToProjectSummary);
  }

  getProject(id: string): Project | null {
    const projectId = parseId(id, "id");
    const row = this.db.get("SELECT * FROM projects WHERE id = ?", projectId);
    return row === undefined ? null : rowToProject(row);
  }

  getProjectDetail(id: string): ProjectDetail | null {
    const projectId = parseId(id, "id");
    return this.db.readTransaction(() => {
      const project = this.getProject(projectId);
      if (project === null) return null;
      return { project, tasks: this.listTaskRows(project.id), notes: this.listNoteRows(project.id) };
    });
  }

  /** Primo progetto (il più vecchio) con il repo_path indicato, per import idempotenti. */
  findProjectByRepoPath(repoPath: string): Project | null {
    const path = parseRequiredText(repoPath, "repo_path", REPO_PATH_MAX);
    const row = this.db.get(
      "SELECT * FROM projects WHERE repo_path = ? ORDER BY created_at ASC, id ASC LIMIT 1",
      path
    );
    return row === undefined ? null : rowToProject(row);
  }

  createProject(input: ProjectInput): Project {
    const title = parseRequiredText(input.title, "title", PROJECT_TITLE_MAX);
    const summary = parseOptionalText(input.summary, "summary", PROJECT_SUMMARY_MAX);
    const repoPath = parseOptionalText(input.repo_path, "repo_path", REPO_PATH_MAX);
    const phase = input.phase === undefined ? "idea" : parsePhase(input.phase);
    const id = newId("prj");
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO projects (id, title, summary, repo_path, phase, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        id,
        title,
        summary,
        repoPath,
        phase,
        now,
        now
      );
    });
    return this.getProjectOrThrow(id);
  }

  updateProject(id: string, input: ProjectInput, expectedRevision: unknown): Project {
    const projectId = parseId(id, "id");
    const revision = parseRevision(expectedRevision);
    const fields = {
      title: input.title !== undefined ? parseRequiredText(input.title, "title", PROJECT_TITLE_MAX) : undefined,
      summary: input.summary !== undefined ? parseOptionalText(input.summary, "summary", PROJECT_SUMMARY_MAX) : undefined,
      repo_path: input.repo_path !== undefined ? parseOptionalText(input.repo_path, "repo_path", REPO_PATH_MAX) : undefined,
      phase: input.phase !== undefined ? parsePhase(input.phase) : undefined,
    };
    return this.db.transaction(() => {
      const row = this.db.get("SELECT * FROM projects WHERE id = ?", projectId);
      if (row === undefined) {
        throw new NotFoundError(`Project '${projectId}' was not found.`);
      }
      const current = rowToProject(row);
      if (current.revision !== revision) {
        throw new ConflictError(
          `Revision conflict on project '${projectId}': expected ${current.revision}, received ${revision}. ` +
            "This record was changed by another process. Reload it and try again."
        );
      }
      const next = {
        title: fields.title ?? current.title,
        summary: fields.summary ?? current.summary,
        repo_path: fields.repo_path ?? current.repo_path,
        phase: fields.phase ?? current.phase,
      };
      const now = new Date().toISOString();
      this.db.run(
        `UPDATE projects
            SET title = ?, summary = ?, repo_path = ?, phase = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND revision = ?`,
        next.title,
        next.summary,
        next.repo_path,
        next.phase,
        now,
        projectId,
        revision
      );
      return this.getProjectOrThrow(projectId);
    });
  }

  // -------------------------------------------------------------- attività

  listTasks(projectId: string, status?: TaskStatus): Task[] {
    const id = parseId(projectId, "project_id");
    this.getProjectOrThrow(id);
    return this.listTaskRows(id, status);
  }

  getTask(id: string): Task | null {
    const taskId = parseId(id, "id");
    const row = this.db.get("SELECT * FROM tasks WHERE id = ?", taskId);
    return row === undefined ? null : rowToTask(row);
  }

  createTask(projectId: string, input: TaskInput): Task {
    const id = parseId(projectId, "project_id");
    const title = parseRequiredText(input.title, "title", TASK_TITLE_MAX);
    const detail = parseOptionalText(input.detail, "detail", TASK_DETAIL_MAX);
    const status = input.status === undefined ? "todo" : parseTaskStatus(input.status);
    const taskId = newId("tsk");
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.getProjectOrThrow(id);
      this.db.run(
        `INSERT INTO tasks (id, project_id, title, detail, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        taskId,
        id,
        title,
        detail,
        status,
        now,
        now
      );
    });
    return this.getTaskOrThrow(taskId);
  }

  updateTask(id: string, input: TaskInput, expectedRevision: unknown): Task {
    const taskId = parseId(id, "id");
    const revision = parseRevision(expectedRevision);
    const fields = {
      title: input.title !== undefined ? parseRequiredText(input.title, "title", TASK_TITLE_MAX) : undefined,
      detail: input.detail !== undefined ? parseOptionalText(input.detail, "detail", TASK_DETAIL_MAX) : undefined,
      status: input.status !== undefined ? parseTaskStatus(input.status) : undefined,
    };
    return this.db.transaction(() => {
      const row = this.db.get("SELECT * FROM tasks WHERE id = ?", taskId);
      if (row === undefined) {
        throw new NotFoundError(`Task '${taskId}' was not found.`);
      }
      const current = rowToTask(row);
      if (current.revision !== revision) {
        throw new ConflictError(
          `Revision conflict on task '${taskId}': expected ${current.revision}, received ${revision}. ` +
            "This record was changed by another process. Reload it and try again."
        );
      }
      const next = {
        title: fields.title ?? current.title,
        detail: fields.detail ?? current.detail,
        status: fields.status ?? current.status,
      };
      const now = new Date().toISOString();
      this.db.run(
        `UPDATE tasks
            SET title = ?, detail = ?, status = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND revision = ?`,
        next.title,
        next.detail,
        next.status,
        now,
        taskId,
        revision
      );
      return this.getTaskOrThrow(taskId);
    });
  }

  // ---------------------------------------------------------------- note

  /**
   * Aggiunge una nota di handoff alla cronologia del progetto. Se la nota
   * indica un task_id, l'attività deve appartenere allo stesso progetto.
   *
   * Con `idempotency_key`: se esiste già una nota con la stessa chiave
   * nello stesso progetto, viene restituita quella (nessun duplicato) —
   * vale anche in gara fra processi grazie all'indice univoco parziale.
   */
  addNote(projectId: string, input: NoteInput): Note {
    const id = parseId(projectId, "project_id");
    const outcome = parseRequiredText(input.outcome, "outcome", NOTE_OUTCOME_MAX);
    const artifactRef = parseArtifactRef(input.artifact_ref);
    const nextStep = parseOptionalText(input.next_step, "next_step", NOTE_NEXT_STEP_MAX);
    const author = parseRequiredText(input.author, "author", NOTE_AUTHOR_MAX);
    const idempotencyKey = parseIdempotencyKey(input.idempotency_key);
    const taskProvided = input.task_id !== undefined && input.task_id !== null && input.task_id !== "";
    const taskId = taskProvided ? parseId(input.task_id, "task_id") : null;
    const noteId = newId("nte");
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      if (this.db.get("SELECT id FROM projects WHERE id = ?", id) === undefined) {
        throw new NotFoundError(`Project '${id}' was not found.`);
      }
      if (taskId !== null) {
        const taskRow = this.db.get("SELECT project_id FROM tasks WHERE id = ?", taskId);
        if (taskRow === undefined) {
          throw new NotFoundError(`Task '${taskId}' was not found.`);
        }
        if (String(taskRow.project_id) !== id) {
          throw new ValidationError(
            `Task '${taskId}' does not belong to project '${id}': a note can only reference a task in the same project.`
          );
        }
      }
      if (idempotencyKey !== null) {
        const existing = this.db.get(
          "SELECT * FROM notes WHERE project_id = ? AND idempotency_key = ?",
          id,
          idempotencyKey
        );
        if (existing !== undefined) {
          return rowToNote(existing);
        }
      }
      this.db.run(
        `INSERT INTO notes (id, project_id, task_id, outcome, artifact_ref, next_step, author, idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        noteId,
        id,
        taskId,
        outcome,
        artifactRef,
        nextStep,
        author,
        idempotencyKey,
        now
      );
      if (idempotencyKey !== null) {
        // Un altro processo potrebbe aver inserito la stessa chiave nel
        // frattempo: l'indice univoco ha ignorato il nostro INSERT.
        const winner = this.db.get(
          "SELECT * FROM notes WHERE project_id = ? AND idempotency_key = ?",
          id,
          idempotencyKey
        );
        if (winner !== undefined) {
          return rowToNote(winner);
        }
      }
      return this.getNoteOrThrow(noteId);
    });
  }

  /** Nota con la chiave di idempotenza indicata, oppure null. */
  findNoteByIdempotencyKey(projectId: string, key: string): Note | null {
    const id = parseId(projectId, "project_id");
    const parsed = parseIdempotencyKey(key);
    if (parsed === null) {
      throw new ValidationError("The idempotency key is required and must be a valid string.");
    }
    const row = this.db.get("SELECT * FROM notes WHERE project_id = ? AND idempotency_key = ?", id, parsed);
    return row === undefined ? null : rowToNote(row);
  }

  /** Note in ordine cronologico inverso (la più recente prima). */
  listNotes(projectId: string): Note[] {
    const id = parseId(projectId, "project_id");
    this.getProjectOrThrow(id);
    return this.listNoteRows(id);
  }

  /**
   * Istantanea di handoff: fase e conteggi per stato, attività bloccate,
   * ultima nota e prossimo task (il più vecchio "in corso", altrimenti il
   * più vecchio "da fare").
   */
  handoff(projectId: string): HandoffReport | null {
    const id = parseId(projectId, "project_id");
    return this.db.readTransaction(() => {
      const row = this.db.get("SELECT * FROM projects WHERE id = ?", id);
      if (row === undefined) return null;
      const project = rowToProject(row);

      const taskSummary: Record<TaskStatus, number> = { todo: 0, doing: 0, blocked: 0, done: 0 };
      for (const summaryRow of this.db.all("SELECT status, COUNT(*) AS n FROM tasks WHERE project_id = ? GROUP BY status", id)) {
        const status = String(summaryRow.status);
        if (isTaskStatus(status)) {
          taskSummary[status] = Number(summaryRow.n);
        }
      }
      const openTaskCount = taskSummary.todo + taskSummary.doing + taskSummary.blocked;
      const blockedTasks = this.listTaskRows(id, "blocked");
      const lastNoteRow = this.db.get(
        "SELECT * FROM notes WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
        id
      );
      const lastNote = lastNoteRow === undefined ? null : rowToNote(lastNoteRow);
      let nextTaskRow = this.db.get(
        "SELECT * FROM tasks WHERE project_id = ? AND status = 'doing' ORDER BY created_at ASC, id ASC LIMIT 1",
        id
      );
      if (nextTaskRow === undefined) {
        nextTaskRow = this.db.get(
          "SELECT * FROM tasks WHERE project_id = ? AND status = 'todo' ORDER BY created_at ASC, id ASC LIMIT 1",
          id
        );
      }
      const nextTask = nextTaskRow === undefined ? null : rowToTask(nextTaskRow);

      return {
        project,
        generated_at: new Date().toISOString(),
        task_summary: taskSummary,
        open_task_count: openTaskCount,
        blocked_tasks: blockedTasks,
        last_note: lastNote,
        next_task: nextTask,
      };
    });
  }

  // ------------------------------------------------------------- interni

  private listTaskRows(projectId: string, status?: TaskStatus): Task[] {
    const rows =
      status === undefined
        ? this.db.all("SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId)
        : this.db.all(
            "SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY created_at ASC, id ASC",
            projectId,
            status
          );
    return rows.map(rowToTask);
  }

  private listNoteRows(projectId: string): Note[] {
    const rows = this.db.all(
      "SELECT * FROM notes WHERE project_id = ? ORDER BY created_at DESC, id DESC",
      projectId
    );
    return rows.map(rowToNote);
  }

  private getNoteOrThrow(id: string): Note {
    const row = this.db.get("SELECT * FROM notes WHERE id = ?", id);
    if (row === undefined) {
      throw new NotFoundError(`Nota '${id}' non trovata.`);
    }
    return rowToNote(row);
  }

  private getProjectOrThrow(id: string): Project {
    const project = this.getProject(id);
    if (project === null) {
      throw new NotFoundError(`Project '${id}' was not found.`);
    }
    return project;
  }

  private getTaskOrThrow(id: string): Task {
    const task = this.getTask(id);
    if (task === null) {
      throw new NotFoundError(`Task '${id}' was not found.`);
    }
    return task;
  }
}
