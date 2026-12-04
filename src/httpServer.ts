import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDbPath, resolvePort } from "./config.js";
import { HubService } from "./service.js";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  isTaskStatus,
  TASK_STATUSES,
} from "./types.js";
import { readVersion } from "./version.js";
import { LauncherUnavailableError, launchSelectedProjects, listLaunchableProjects } from "./gameLaunch.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildMcpServer } from "./mcpServer.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "public");
const MAX_BODY_BYTES = 1_000_000;

/** Errore HTTP con status esplicito, gestito dal router. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

interface StaticFile {
  file: string;
  contentType: string;
}

/** Solo file noti, serviti da public/: niente attraversamento di percorsi. */
const STATIC_FILES: Record<string, StaticFile> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
};

/**
 * Crea il server HTTP della UI, bindato su 127.0.0.1. Il controllo
 * dinamico della porta tramite server.address() permette di usare anche
 * porte effimere nei test.
 */
export function createApp(service: HubService): Server {
  const server = createServer();
  const mcpTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const mcpReady = buildMcpServer(service).connect(mcpTransport);
  server.on("request", (req, res) => {
    if ((req.url ?? "").split("?")[0] === "/mcp") {
      const port = listeningPort(server);
      if (port === null || !isHostAllowed(req.headers.host, port) || !isOriginAllowed(req.headers.origin, port)) {
        sendJson(res, 403, { error: "MyHub MCP accepts local requests only." });
        return;
      }
      void mcpReady.then(() => mcpTransport.handleRequest(req, res)).catch((error) => {
        logError(error);
        if (!res.headersSent) sendJson(res, 500, { error: "MCP request failed." });
      });
      return;
    }
    void handleRequest(service, server, req, res);
  });
  return server;
}

/** Avvia la UI: bind esclusivamente su 127.0.0.1, nessun endpoint di rete. */
export function startHttpServer(): void {
  const dbPath = resolveDbPath();
  const requestedPort = resolvePort();
  const service = new HubService(dbPath);
  const server = createApp(service);

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      process.stderr.write(
        `[myhub] Port ${requestedPort} is already in use. Start MyHub on another port with MYHUB_PORT=<port>.\n`
      );
      process.exit(1);
    }
    throw error;
  });

  server.listen(requestedPort, "127.0.0.1", () => {
    const address = server.address();
    const port = address !== null && typeof address === "object" ? address.port : requestedPort;
    process.stdout.write(`MyHub UI: http://127.0.0.1:${port}\n`);
    process.stdout.write(`Database: ${dbPath}\n`);
  });

  const shutdown = (): void => {
    server.close(() => {
      service.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

async function handleRequest(
  service: HubService,
  server: Server,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    const port = listeningPort(server);
    if (port === null) {
      sendJson(res, 503, { error: "The server is not listening yet." });
      return;
    }
    // Protezione da DNS rebinding: accetto solo host locali con la porta reale.
    if (!isHostAllowed(req.headers.host, port)) {
      sendJson(res, 403, { error: "Host non consentito: MyHub accetta solo richieste locali." });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    } catch {
      sendJson(res, 400, { error: "URL della richiesta non valido." });
      return;
    }
    const path = normalizePath(url.pathname);
    if (path.startsWith("/api/")) {
      await handleApiRequest(service, req, res, url, path, port);
    } else {
      await handleStaticRequest(req, res, path);
    }
  } catch (error) {
    logError(error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: "Errore interno del server." });
    } else {
      res.end();
    }
  }
}

async function handleApiRequest(
  service: HubService,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  port: number
): Promise<void> {
  try {
    const method = (req.method ?? "GET").toUpperCase();
    const mutating = method !== "GET" && method !== "HEAD";
    if (mutating) {
      // Le richieste mutative accettano solo origini della UI locale.
      if (!isOriginAllowed(req.headers.origin, port)) {
        sendJson(res, 403, { error: "Origine non consentita: le richieste modifiche arrivano solo dalla UI locale." });
        return;
      }
      if (!isFetchSiteAllowed(req.headers["sec-fetch-site"])) {
        sendJson(res, 403, { error: "Richiesta cross-site rifiutata." });
        return;
      }
      // Solo i metodi con corpo: blocca anche i POST da form HTML (CSRF).
      const carriesBody = method === "POST" || method === "PATCH" || method === "PUT";
      if (carriesBody) {
        const contentType = req.headers["content-type"];
        if (typeof contentType !== "string" || !/^application\/json\b/i.test(contentType.trim())) {
          sendJson(res, 415, { error: "Le richieste modifiche richiedono Content-Type: application/json." });
          return;
        }
      }
    }

    const segments = path.split("/").filter(Boolean).map(safeDecodeSegment);

    if (segments.length === 2 && segments[1] === "health") {
      if (method !== "GET") return methodNotAllowed(res, "GET");
      return sendJson(res, 200, { ok: true, name: "myhub", version: readVersion(), db_path: service.dbPath });
    }

    if (segments.length === 2 && segments[1] === "community") {
      if (method !== "GET") return methodNotAllowed(res, "GET");
      const repository = url.searchParams.get("repo") ?? "";
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
        return sendJson(res, 400, { error: "Enter a public GitHub repository as owner/name." });
      }
      const [owner, repo] = repository.split("/");
      let response: Response | undefined;
      for (const branch of ["main", "master"]) {
        response = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/myhub-community.json`, {
          headers: { "User-Agent": "MyHub-community-index/1.0", Accept: "application/json" },
          signal: AbortSignal.timeout(10000),
        }).catch(() => undefined);
        if (response?.ok) break;
      }
      if (!response?.ok) return sendJson(res, 404, { error: "Community manifest not found on the main or master branch." });
      const manifest: unknown = await response.json();
      if (!isCommunityManifest(manifest)) return sendJson(res, 422, { error: "Invalid MyHub community manifest." });
      return sendJson(res, 200, { repository, manifest });
    }

    if (segments.length === 2 && segments[1] === "launchable-projects") {
      if (method !== "GET") return methodNotAllowed(res, "GET");
      return sendJson(res, 200, { projects: await listLaunchableProjects(service) });
    }

    if (segments.length === 2 && segments[1] === "launch-game") {
      if (method !== "POST") return methodNotAllowed(res, "POST");
      const body = await readJsonBody(req);
      let projectIds: string[];
      try {
        projectIds = await launchSelectedProjects(body.project_ids, service);
      } catch (error) {
        if (error instanceof LauncherUnavailableError) {
          return sendJson(res, 503, { error: error.message });
        }
        throw error;
      }
      return sendJson(res, 202, { ok: true, project_ids: projectIds, message: "Avvio di Space Engineers 2 richiesto." });
    }

    if (segments.length === 2 && segments[1] === "projects") {
      if (method === "GET") return sendJson(res, 200, { projects: service.listProjects() });
      if (method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { project: service.createProject(body) });
      }
      return methodNotAllowed(res, "GET, POST");
    }

    if (segments.length === 3 && segments[1] === "projects") {
      const id = segments[2] ?? "";
      if (method === "GET") {
        const detail = service.getProjectDetail(id);
        if (detail === null) return sendJson(res, 404, { error: `Project '${id}' was not found.` });
        return sendJson(res, 200, detail);
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { project: service.updateProject(id, body, body.revision) });
      }
      return methodNotAllowed(res, "GET, PATCH");
    }

    if (segments.length === 4 && segments[1] === "projects" && segments[3] === "tasks") {
      const projectId = segments[2] ?? "";
      if (method === "GET") {
        const status = url.searchParams.get("status");
        if (status !== null && !isTaskStatus(status)) {
          return sendJson(res, 400, { error: `Stato non valido: '${status}'. Valori ammessi: ${TASK_STATUSES.join(", ")}.` });
        }
        return sendJson(res, 200, { tasks: service.listTasks(projectId, status ?? undefined) });
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { task: service.createTask(projectId, body) });
      }
      return methodNotAllowed(res, "GET, POST");
    }

    if (segments.length === 4 && segments[1] === "projects" && segments[3] === "notes") {
      const projectId = segments[2] ?? "";
      if (method === "GET") {
        return sendJson(res, 200, { notes: service.listNotes(projectId) });
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { note: service.addNote(projectId, body) });
      }
      return methodNotAllowed(res, "GET, POST");
    }

    if (segments.length === 4 && segments[1] === "projects" && segments[3] === "handoff") {
      const projectId = segments[2] ?? "";
      if (method === "GET") {
        const report = service.handoff(projectId);
        if (report === null) return sendJson(res, 404, { error: `Project '${projectId}' was not found.` });
        return sendJson(res, 200, report);
      }
      return methodNotAllowed(res, "GET");
    }

    if (segments.length === 3 && segments[1] === "tasks") {
      const id = segments[2] ?? "";
      if (method === "GET") {
        const task = service.getTask(id);
        if (task === null) return sendJson(res, 404, { error: `Task '${id}' was not found.` });
        return sendJson(res, 200, { task });
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { task: service.updateTask(id, body, body.revision) });
      }
      return methodNotAllowed(res, "GET, PATCH");
    }

    return sendJson(res, 404, { error: "Endpoint non trovato." });
  } catch (error) {
    sendServiceError(res, error);
  }
}

async function handleStaticRequest(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    methodNotAllowed(res, "GET, HEAD");
    return;
  }
  const entry = STATIC_FILES[path];
  if (entry === undefined) {
    sendJson(res, 404, { error: "Risorsa non trovata." });
    return;
  }
  let content: Buffer;
  try {
    content = await readFile(join(PUBLIC_DIR, entry.file));
  } catch {
    sendJson(res, 500, { error: "Impossibile leggere la risorsa statica." });
    return;
  }
  const headers: Record<string, string> = {
    "Content-Type": entry.contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (entry.file === "index.html") {
    headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data: https://raw.githubusercontent.com https://github.com; connect-src 'self'";
  }
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : content);
}

function isCommunityManifest(value: unknown): value is { name?: string; prototypes: Array<{ title: string; summary?: string; version?: string; url?: string; image?: string }> } {
  if (value === null || typeof value !== "object") return false;
  const prototypes = (value as { prototypes?: unknown }).prototypes;
  return Array.isArray(prototypes) && prototypes.length <= 500 && prototypes.every((item) => {
    if (item === null || typeof item !== "object") return false;
    const entry = item as Record<string, unknown>;
    return typeof entry.title === "string" && entry.title.length <= 200 &&
      (entry.summary === undefined || (typeof entry.summary === "string" && entry.summary.length <= 4000)) &&
      (entry.version === undefined || typeof entry.version === "string") &&
      (entry.url === undefined || (typeof entry.url === "string" && /^https:\/\/(github\.com|githubusercontent\.com)\//i.test(entry.url))) &&
      (entry.image === undefined || (typeof entry.image === "string" && /^https:\/\/(raw\.githubusercontent\.com|github\.com)\//i.test(entry.image)));
  });
}

// ------------------------------------------------------------------ sicurezza

function listeningPort(server: Server): number | null {
  const address = server.address();
  return address !== null && typeof address === "object" ? address.port : null;
}

function isHostAllowed(host: string | undefined, port: number): boolean {
  if (typeof host !== "string") return false;
  const normalized = host.toLowerCase();
  return (
    normalized === `localhost:${port}` ||
    normalized === `127.0.0.1:${port}` ||
    normalized === `[::1]:${port}`
  );
}

function isOriginAllowed(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true; // client non browser (curl, agenti MCP)
  return (
    origin === `http://localhost:${port}` ||
    origin === `http://127.0.0.1:${port}` ||
    origin === `http://[::1]:${port}`
  );
}

function isFetchSiteAllowed(value: string | string[] | undefined): boolean {
  if (value === undefined) return true;
  const site = Array.isArray(value) ? value[0] : value;
  if (site === undefined) return true;
  return site === "same-origin" || site === "same-site" || site === "none";
}

// ---------------------------------------------------------------------- corpo

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, "Corpo della richiesta troppo grande (limite 1 MB).");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

// -------------------------------------------------------------------- risposte

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, {
    "Content-Type": "application/json; charset=utf-8",
    Allow: allow,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify({ error: `Metodo non consentito. Consentiti: ${allow}.` }));
}

function sendServiceError(res: ServerResponse, error: unknown): void {
  if (error instanceof ValidationError) {
    sendJson(res, 400, { error: error.message });
  } else if (error instanceof NotFoundError) {
    sendJson(res, 404, { error: error.message });
  } else if (error instanceof ConflictError) {
    sendJson(res, 409, { error: error.message });
  } else if (error instanceof HttpError) {
    sendJson(res, error.status, { error: error.message });
  } else {
    logError(error);
    sendJson(res, 500, { error: "Errore interno del server." });
  }
}

function logError(error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.stderr.write(`[myhub] ${message}\n`);
}

// ---------------------------------------------------------------------- utils

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
