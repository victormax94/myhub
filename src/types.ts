/** Stati possibili di un'attività. */
export const TASK_STATUSES = ["todo", "doing", "blocked", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Status labels used by the UI. */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  doing: "In progress",
  blocked: "Blocked",
  done: "Completed",
};

/** Fasi possibili di un progetto. */
export const PROJECT_PHASES = ["idea", "prototype", "active", "paused", "completed", "archived"] as const;
export type ProjectPhase = (typeof PROJECT_PHASES)[number];

/** Phase labels used by the UI. */
export const PROJECT_PHASE_LABELS: Record<ProjectPhase, string> = {
  idea: "Idea",
  prototype: "Prototype",
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  archived: "Archived",
};

export interface Project {
  id: string;
  title: string;
  summary: string;
  repo_path: string;
  phase: ProjectPhase;
  /** Revisione per la concorrenza ottimistica: incrementa a ogni aggiornamento. */
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectSummary extends Project {
  /** Numero di attività non completate. */
  open_task_count: number;
}

/** Progetto verificato localmente come caricabile da Space Engineers 2. */
export interface LaunchableProject extends ProjectSummary {
  plugin_dll: string;
}

export interface Task {
  id: string;
  project_id: string;
  title: string;
  detail: string;
  status: TaskStatus;
  revision: number;
  created_at: string;
  updated_at: string;
}

/** Nota di handoff: voce cronologica e immodificabile della storia del progetto. */
export interface Note {
  id: string;
  project_id: string;
  /** Attività collegata (dello stesso progetto) oppure null. */
  task_id: string | null;
  /** Risultato ottenuto nel segmento di lavoro. */
  outcome: string;
  /** Riferimento all'artifact, relativo al repository del progetto (solo metadato). */
  artifact_ref: string;
  /** Prossimo passo suggerito. */
  next_step: string;
  /** Autore della nota (es. codex, claude, opencode). */
  author: string;
  /**
   * Chiave di idempotenza: due note dello stesso progetto non possono
   * condividere la stessa chiave (indice univoco). null per le note normali.
   */
  idempotency_key: string | null;
  created_at: string;
}

export interface ProjectDetail {
  project: Project;
  tasks: Task[];
  /** Note in ordine cronologico inverso (la più recente prima). */
  notes: Note[];
}

/** Istantanea di handoff: stato corrente, blocchi, ultima nota, prossimo task. */
export interface HandoffReport {
  project: Project;
  generated_at: string;
  task_summary: Record<TaskStatus, number>;
  open_task_count: number;
  blocked_tasks: Task[];
  last_note: Note | null;
  next_task: Task | null;
}

/**
 * Input "grezzi": i valori restano `unknown` perché la validazione avviene
 * nel service, così UI (HTTP) e server MCP condividono le stesse regole e
 * gli stessi messaggi di errore.
 */
export interface ProjectInput {
  title?: unknown;
  summary?: unknown;
  repo_path?: unknown;
  phase?: unknown;
}

export interface TaskInput {
  title?: unknown;
  detail?: unknown;
  status?: unknown;
}

export interface NoteInput {
  outcome?: unknown;
  artifact_ref?: unknown;
  next_step?: unknown;
  author?: unknown;
  task_id?: unknown;
  /** Chiave di idempotenza facoltativa: stessa chiave → stessa nota. */
  idempotency_key?: unknown;
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function isProjectPhase(value: unknown): value is ProjectPhase {
  return typeof value === "string" && (PROJECT_PHASES as readonly string[]).includes(value);
}

/** Campo testuale obbligatorio: stringa non vuota dopo il trim, lunghezza limitata. */
export function parseRequiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    throw new ValidationError(`Field '${field}' is required and must be a string.`);
  }
  const text = value.trim();
  if (text.length === 0) {
    throw new ValidationError(`Field '${field}' must not be empty.`);
  }
  if (text.length > max) {
    throw new ValidationError(`Field '${field}' exceeds ${max} characters.`);
  }
  return text;
}

/** Campo testuale opzionale: assente o null diventa stringa vuota. */
export function parseOptionalText(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ValidationError(`Field '${field}' must be a string.`);
  }
  const text = value.trim();
  if (text.length > max) {
    throw new ValidationError(`Field '${field}' exceeds ${max} characters.`);
  }
  return text;
}

export function parsePhase(value: unknown): ProjectPhase {
  if (isProjectPhase(value)) return value;
  throw new ValidationError(`Field 'phase' must be one of: ${PROJECT_PHASES.join(", ")}.`);
}

export function parseTaskStatus(value: unknown): TaskStatus {
  if (isTaskStatus(value)) return value;
  throw new ValidationError(`Field 'status' must be one of: ${TASK_STATUSES.join(", ")}.`);
}

/** Revisione attesa per la concorrenza ottimistica: intero >= 1. */
export function parseRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(
      "The 'revision' field is required and must be an integer >= 1 (the record's current revision)."
    );
  }
  return value;
}

/** Identificativo di record (es. prj_01ABC…): stringa non vuota. */
export function parseId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > 100) {
    throw new ValidationError(`Field '${field}' is required and must be a valid identifier.`);
  }
  return value.trim();
}

/**
 * Chiave di idempotenza di una nota: stringa facoltativa, composta solo da
 * lettere, cifre, punti, due punti, trattini e trattini bassi. Assente,
 * null o vuota diventano null (nota normale, senza idempotenza).
 */
export function parseIdempotencyKey(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ValidationError("Field 'idempotency_key' must be a string.");
  }
  const text = value.trim();
  if (text === "") return null;
  if (text.length > 200) {
    throw new ValidationError("Field 'idempotency_key' exceeds 200 characters.");
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(text)) {
    throw new ValidationError(
      "The 'idempotency_key' field may contain only letters, digits, periods, colons, hyphens, and underscores."
    );
  }
  return text;
}

/**
 * Riferimento all'artifact: deve essere relativo al repository del
 * progetto. Si rifiutano percorsi assoluti e URL: il campo è un
 * metadato, MyHub non accede al filesystem.
 */
export function parseArtifactRef(value: unknown): string {
  const text = parseOptionalText(value, "artifact_ref", 500);
  if (text === "") return "";
  const isAbsolute =
    text.startsWith("/") ||
    text.startsWith("\\") ||
    /^[a-zA-Z]:[\\/]/.test(text) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text);
  if (isAbsolute) {
    throw new ValidationError(
      "Il campo 'artifact_ref' deve essere un percorso relativo al repository del progetto (non assoluto, non URL)."
    );
  }
  return text;
}
