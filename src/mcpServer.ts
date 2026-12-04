import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { resolveDbPath } from "./config.js";
import { HubService } from "./service.js";
import { ConflictError, NotFoundError, PROJECT_PHASES, TASK_STATUSES, ValidationError } from "./types.js";
import { readVersion } from "./version.js";

/**
 * Server MCP MyHub su STDIO. Ogni client (Codex, Claude Code, OpenCode)
 * avvia il proprio processo: il database risiede in una directory dati
 * assoluta condivisa, quindi tutte le istanze vedono gli stessi dati.
 *
 * Nota: su stdout viaggia solo il protocollo MCP; i log vanno su stderr.
 */

const projectIdSchema = z.string().min(1).describe("Project ID, format prj_…");
const taskIdSchema = z.string().min(1).describe("Task ID, format tsk_…");
const revisionSchema = z
  .number()
  .int()
  .min(1)
  .describe("Revisione attuale del record (concorrenza ottimistica): leggila con get_project/get_task");
const phaseSchema = z
  .enum(PROJECT_PHASES)
  .describe("Project phase: idea | prototype | active | paused | completed | archived");
const statusSchema = z.enum(TASK_STATUSES).describe("Task status: todo | doing | blocked | done");

function toolResult(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Esegue l'operazione del service e converte gli errori di dominio in risultati MCP (isError). */
function runTool(action: () => unknown): CallToolResult {
  try {
    return toolResult(action());
  } catch (error) {
    if (error instanceof ValidationError || error instanceof NotFoundError || error instanceof ConflictError) {
      return toolError(error.message);
    }
    throw error;
  }
}

export function buildMcpServer(service: HubService): McpServer {
  const server = new McpServer({ name: "myhub", version: readVersion() });

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "List all projects with title, summary, phase, repository path, revision, and count of open (incomplete) tasks.",
      inputSchema: {},
    },
    () => runTool(() => service.listProjects())
  );

  server.registerTool(
    "get_project",
    {
      title: "Project details",
      description: "Return a project with all tasks and handoff notes (newest first).",
      inputSchema: { id: projectIdSchema },
    },
    ({ id }) => {
      const detail = service.getProjectDetail(id);
      if (detail === null) {
        throw new NotFoundError(`Project '${id}' was not found.`);
      }
      return runTool(() => detail);
    }
  );

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description: "Create a project and return it with a stable ID and initial revision 1.",
      inputSchema: {
        title: z.string().min(1).max(200).describe("Project title"),
        summary: z.string().max(4000).optional().describe("Sommario breve del lavoro"),
        repo_path: z
          .string()
          .max(500)
          .optional()
          .describe("Percorso del repository (solo metadato informativo)"),
        phase: phaseSchema.optional().describe("Fase iniziale (predefinita: idea)"),
      },
    },
    (args) => runTool(() => service.createProject(args))
  );

  server.registerTool(
    "update_project",
    {
      title: "Update project",
      description:
        "Update the provided project fields. Requires the current revision; reload and retry after a conflict.",
      inputSchema: {
        id: projectIdSchema,
        revision: revisionSchema,
        title: z.string().min(1).max(200).optional().describe("New title"),
        summary: z.string().max(4000).optional().describe("New summary"),
        repo_path: z.string().max(500).optional().describe("New repository path"),
        phase: phaseSchema.optional().describe("New phase"),
      },
    },
    (args) => runTool(() => service.updateProject(args.id, args, args.revision))
  );

  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description: "List a project's tasks, optionally filtered by status.",
      inputSchema: {
        project_id: projectIdSchema,
        status: statusSchema.optional().describe("Filtra per stato"),
      },
    },
    (args) => runTool(() => service.listTasks(args.project_id, args.status))
  );

  server.registerTool(
    "get_task",
    {
      title: "Task details",
      description: "Return a task and its project.",
      inputSchema: { id: taskIdSchema },
    },
    ({ id }) => {
      const task = service.getTask(id);
      if (task === null) {
        throw new NotFoundError(`Task '${id}' was not found.`);
      }
      return runTool(() => task);
    }
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description: "Add a task to a project and return it.",
      inputSchema: {
        project_id: projectIdSchema,
        title: z.string().min(1).max(300).describe("Task title"),
        detail: z.string().max(8000).optional().describe("Dettagli o contesto"),
        status: statusSchema.optional().describe("Initial status (default: todo)"),
      },
    },
    (args) => runTool(() => service.createTask(args.project_id, args))
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Update the provided task fields (such as status). Requires the current revision; reload and retry after a conflict.",
      inputSchema: {
        id: taskIdSchema,
        revision: revisionSchema,
        title: z.string().min(1).max(300).optional().describe("New title"),
        detail: z.string().max(8000).optional().describe("Nuovi dettagli"),
        status: statusSchema.optional().describe("New status"),
      },
    },
    (args) => runTool(() => service.updateTask(args.id, args, args.revision))
  );

  server.registerTool(
    "add_note",
    {
      title: "Add handoff note",
      description:
        "Aggiunge una nota alla cronologia di handoff del progetto: risultato ottenuto, eventuale riferimento all'artifact (percorso relativo al repository), prossimo passo e autore. " +
        "The optional task_id must belong to this project. Notes are immutable history entries.",
      inputSchema: {
        project_id: projectIdSchema,
        outcome: z.string().min(1).max(8000).describe("Outcome of this work session"),
        author: z
          .string()
          .min(1)
          .max(100)
          .describe("Note author, ad esempio codex, claude, opencode o un nome"),
        artifact_ref: z
          .string()
          .max(500)
          .optional()
          .describe("Artifact reference: repository-relative path (metadata only)"),
        next_step: z.string().max(4000).optional().describe("Suggested next step for the next contributor"),
        task_id: taskIdSchema.optional().describe("Related task in the same project"),
        idempotency_key: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Idempotency key (letters, digits, . : _ -): if a note with this key already exists in this project, " +
              "viene restituita quella senza crearne una nuova. Utile per le operazioni ripetibili."
          ),
      },
    },
    (args) => runTool(() => service.addNote(args.project_id, args))
  );

  server.registerTool(
    "handoff",
    {
      title: "Project handoff",
      description:
        "Project handoff snapshot: current phase and task counts, blockers, latest handoff note, and next task.",
      inputSchema: { project_id: projectIdSchema },
    },
    ({ project_id }) => runTool(() => service.handoff(project_id))
  );

  return server;
}

/** Avvia il server MCP su STDIO e resta in ascolto fino alla chiusura dello stdin del client. */
export async function startMcpServer(): Promise<void> {
  const service = new HubService(resolveDbPath());
  process.stderr.write(`[myhub] server MCP avviato su stdio; database: ${service.dbPath}\n`);
  const server = buildMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
}
