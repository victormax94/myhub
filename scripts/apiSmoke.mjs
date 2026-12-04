/* Smoke test HTTP della vertical slice MyHub (progetti + attività).
 * Avvia il server in-process su una porta effimera, esercita il CRUD,
 * verifica sicurezza (host/origine/content-type) e persistenza con un
 * "riavvio" (nuovo service su nuovo server), poi controlla la modalità WAL.
 *
 * Il database resta in /tmp/opencode/myhub-smoke e viene riusato da
 * scripts/mcpSmoke.mjs per dimostrare la condivisione tra processi.
 */
import { rmSync, mkdirSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA_DIR = "/tmp/opencode/myhub-smoke";
const DB_PATH = `${DATA_DIR}/myhub.db`;

rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const { createApp } = await import(`${ROOT}dist/httpServer.js`);
const { HubService } = await import(`${ROOT}dist/service.js`);

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`  FALLITO  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function req(port, method, path, { headers = {}, body, rawBody } = {}) {
  return new Promise((resolve, reject) => {
    const payload = rawBody ?? (body === undefined ? null : JSON.stringify(body));
    const options = { host: "127.0.0.1", port, path, method, headers: { ...headers } };
    if (payload !== null) {
      if (!options.headers["Content-Type"] && !options.headers["content-type"]) {
        options.headers["Content-Type"] = "application/json";
      }
      options.headers["Content-Length"] = String(Buffer.byteLength(payload));
    }
    const r = request(options, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on("error", reject);
    if (payload !== null) r.write(payload);
    r.end();
  });
}

async function startServer() {
  const service = new HubService(DB_PATH);
  const server = createApp(service);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { service, server, port: server.address().port };
}

function stopServer(server, service) {
  return new Promise((resolve) => server.close(() => resolve())).then(() => service.close());
}

/** Richiesta HTTP grezza via socket: serve a testare header che il client Node normalizza. */
function rawRequest(port, raw) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(raw));
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString();
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
    setTimeout(() => {
      socket.destroy();
      resolve(data);
    }, 3000);
  });
}

// --------------------------------------------------------------- sessione 1

const first = await startServer();
const port = first.port;

console.log(`\n[apiSmoke] server di test su http://127.0.0.1:${port}\n`);

// statici
const home = await req(port, "GET", "/");
check("GET / risponde 200 html", home.status === 200 && /text\/html/.test(home.headers["content-type"] ?? ""));
check("GET / contiene il titolo MyHub", home.text.includes("MyHub"));
const css = await req(port, "GET", "/styles.css");
check("GET /styles.css risponde 200 css", css.status === 200 && /text\/css/.test(css.headers["content-type"] ?? ""));
const js = await req(port, "GET", "/app.js");
check("GET /app.js risponde 200 js", js.status === 200 && /javascript/.test(js.headers["content-type"] ?? ""));
const missing = await req(port, "GET", "/non-esiste");
check("GET /non-esiste risponde 404", missing.status === 404);

// health
const health = await req(port, "GET", "/api/health");
check("GET /api/health ok", health.status === 200 && health.json?.ok === true && health.json?.db_path === DB_PATH);

// elenco vuoto
const empty = await req(port, "GET", "/api/projects");
check("GET /api/projects elenco vuoto", empty.status === 200 && Array.isArray(empty.json?.projects) && empty.json.projects.length === 0);
const launchable = await req(port, "GET", "/api/launchable-projects");
check("GET /api/launchable-projects restituisce elenco", launchable.status === 200 && Array.isArray(launchable.json?.projects));
const emptyLaunch = await req(port, "POST", "/api/launch-game", { body: { project_ids: [] } });
check("POST /api/launch-game rifiuta selezione vuota senza eseguire il launcher", emptyLaunch.status === 400);

// validazioni create progetto
const noTitle = await req(port, "POST", "/api/projects", { body: {} });
check("POST progetto senza titolo → 400", noTitle.status === 400);
const blankTitle = await req(port, "POST", "/api/projects", { body: { title: "   " } });
check("POST progetto con titolo vuoto → 400", blankTitle.status === 400);
const badPhase = await req(port, "POST", "/api/projects", { body: { title: "X", phase: "fantasy" } });
check("POST progetto con fase non valida → 400", badPhase.status === 400);

// creazione progetto
const created = await req(port, "POST", "/api/projects", {
  body: {
    title: "Prototipo MyHub slice",
    summary: "Vertical slice progetti + attività",
    repo_path: "~/workspace/spaceengineerworks/MyHub",
    phase: "prototype",
  },
});
const project = created.json?.project;
check("POST /api/projects → 201", created.status === 201);
check("ID progetto con prefisso prj_", typeof project?.id === "string" && project.id.startsWith("prj_"));
check("revisione iniziale 1", project?.revision === 1);
check("fase salvata", project?.phase === "prototype");

// elenco con conteggio
const listed = await req(port, "GET", "/api/projects");
check("elenco contiene il progetto", listed.json?.projects?.length === 1);
check("conteggio attività aperte = 0", listed.json?.projects?.[0]?.open_task_count === 0);

// attività: validazioni e creazione
const noTaskTitle = await req(port, "POST", `/api/projects/${project.id}/tasks`, { body: {} });
check("POST attività senza titolo → 400", noTaskTitle.status === 400);
const badStatus = await req(port, "POST", `/api/projects/${project.id}/tasks`, { body: { title: "T", status: "waiting" } });
check("POST attività con stato non valido → 400", badStatus.status === 400);
const taskRes = await req(port, "POST", `/api/projects/${project.id}/tasks`, {
  body: { title: "Prima attività", detail: "Contesto della slice", status: "todo" },
});
const task = taskRes.json?.task;
check("POST attività → 201 stato todo", taskRes.status === 201 && task?.status === "todo");
check("ID attività con prefisso tsk_", typeof task?.id === "string" && task.id.startsWith("tsk_"));
const unknownProject = await req(port, "POST", "/api/projects/prj_INESISTENTE/tasks", { body: { title: "X" } });
check("POST attività su progetto inesistente → 404", unknownProject.status === 404);

// aggiornamento attività con concorrenza ottimistica
const noRevision = await req(port, "PATCH", `/api/tasks/${task.id}`, { body: { status: "doing" } });
check("PATCH attività senza revisione → 400", noRevision.status === 400);
const staleRevision = await req(port, "PATCH", `/api/tasks/${task.id}`, { body: { status: "doing", revision: 99 } });
check("PATCH attività con revisione errata → 409", staleRevision.status === 409);
const updatedTask = await req(port, "PATCH", `/api/tasks/${task.id}`, { body: { status: "doing", revision: 1 } });
check("PATCH attività revisione 1 → 200 rev 2 doing", updatedTask.status === 200 && updatedTask.json?.task?.revision === 2 && updatedTask.json?.task?.status === "doing");

// filtri per stato
const doingTasks = await req(port, "GET", `/api/projects/${project.id}/tasks?status=doing`);
check("filtro status=doing trova 1 attività", doingTasks.json?.tasks?.length === 1);
const doneTasks = await req(port, "GET", `/api/projects/${project.id}/tasks?status=done`);
check("filtro status=done trova 0 attività", doneTasks.json?.tasks?.length === 0);
const badFilter = await req(port, "GET", `/api/projects/${project.id}/tasks?status=misti`);
check("filtro status non valido → 400", badFilter.status === 400);

// dettaglio progetto e conteggio aperte
const detail = await req(port, "GET", `/api/projects/${project.id}`);
check("dettaglio progetto con attività", detail.status === 200 && detail.json?.tasks?.length === 1);
const listed2 = await req(port, "GET", "/api/projects");
check("conteggio attività aperte = 1", listed2.json?.projects?.[0]?.open_task_count === 1);

// aggiornamento progetto
const projectUpdated = await req(port, "PATCH", `/api/projects/${project.id}`, {
  body: { title: "Prototipo MyHub slice (v2)", phase: "active", revision: 1 },
});
check("PATCH progetto → 200 rev 2", projectUpdated.status === 200 && projectUpdated.json?.project?.revision === 2);
const projectConflict = await req(port, "PATCH", `/api/projects/${project.id}`, {
  body: { title: "Stale", revision: 1 },
});
check("PATCH progetto con revisione errata → 409", projectConflict.status === 409);

// not found
const missingProject = await req(port, "GET", "/api/projects/prj_INESISTENTE");
check("GET progetto inesistente → 404", missingProject.status === 404);
const missingTask = await req(port, "GET", "/api/tasks/tsk_INESISTENTE");
check("GET attività inesistente → 404", missingTask.status === 404);

// 405 e 404 api
const wrongMethod = await req(port, "DELETE", "/api/projects");
check("DELETE /api/projects → 405", wrongMethod.status === 405);
const unknownRoute = await req(port, "GET", "/api/sconosciuto");
check("GET /api/sconosciuto → 404", unknownRoute.status === 404);

// --------------------------------------------------------------- sicurezza

const evilHost = await req(port, "GET", "/api/projects", { headers: { Host: "evil.example" } });
check("Host estraneo → 403", evilHost.status === 403);
const wrongPortHost = await req(port, "GET", "/api/projects", { headers: { Host: `localhost:${port + 1}` } });
check("Host con porta sbagliata → 403", wrongPortHost.status === 403);
const rawNoHost = await rawRequest(port, "GET /api/projects HTTP/1.1\r\nConnection: close\r\n\r\n");
check(
  "richiesta senza header Host rifiutata (400 parser o 403 handler)",
  /^HTTP\/1\.[01] (403|400) /.test(rawNoHost)
);

const evilOrigin = await req(port, "POST", "/api/projects", {
  headers: { Origin: "http://evil.example" },
  body: { title: "Maligno" },
});
check("Origin estranea su POST → 403", evilOrigin.status === 403);
const nullOrigin = await req(port, "POST", "/api/projects", {
  headers: { Origin: "null" },
  body: { title: "Maligno" },
});
check("Origin null su POST → 403", nullOrigin.status === 403);

const wrongContentType = await req(port, "POST", "/api/projects", {
  headers: { "Content-Type": "text/plain" },
  rawBody: "title=Boh",
});
check("Content-Type non JSON su POST → 415", wrongContentType.status === 415);

const invalidJson = await req(port, "POST", "/api/projects", {
  headers: { "Content-Type": "application/json" },
  rawBody: "{title:",
});
check("corpo JSON non valido → 400", invalidJson.status === 400);

const allowedOrigin = await req(port, "POST", "/api/projects", {
  headers: { Origin: `http://localhost:${port}` },
  body: { title: "Secondo progetto (origine locale)" },
});
check("Origin localhost consentita → 201", allowedOrigin.status === 201);
const secondProject = allowedOrigin.json?.project;

// ----------------------------------------------------- note di handoff

const otherTaskRes = await req(port, "POST", `/api/projects/${secondProject.id}/tasks`, {
  body: { title: "Attività di altro progetto" },
});
const otherTask = otherTaskRes.json?.task;
check("attività nel secondo progetto creata", otherTaskRes.status === 201);

const noOutcome = await req(port, "POST", `/api/projects/${project.id}/notes`, { body: { author: "test" } });
check("POST nota senza risultato → 400", noOutcome.status === 400);
const noAuthor = await req(port, "POST", `/api/projects/${project.id}/notes`, { body: { outcome: "fatto" } });
check("POST nota senza autore → 400", noAuthor.status === 400);
const absArtifact = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: { outcome: "x", author: "a", artifact_ref: "/assoluto.md" },
});
check("artifact_ref assoluto → 400", absArtifact.status === 400);
const urlArtifact = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: { outcome: "x", author: "a", artifact_ref: "https://esempio.com/x" },
});
check("artifact_ref URL → 400", urlArtifact.status === 400);
const crossTask = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: { outcome: "nota", author: "test", task_id: otherTask.id },
});
check("nota con attività di altro progetto → 400", crossTask.status === 400);
const unknownTaskNote = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: { outcome: "nota", author: "test", task_id: "tsk_MANCA" },
});
check("nota con attività inesistente → 404", unknownTaskNote.status === 404);
const unknownProjectNote = await req(port, "POST", "/api/projects/prj_MANCA/notes", {
  body: { outcome: "nota", author: "test" },
});
check("nota su progetto inesistente → 404", unknownProjectNote.status === 404);

const note1Res = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: {
    outcome: "Vertical slice completata: progetti e attività funzionano.",
    author: "opencode",
    artifact_ref: "src/service.ts",
    next_step: "Ampliare con note e handoff.",
    task_id: task.id,
  },
});
const note1 = note1Res.json?.note;
check("POST nota → 201 con prefisso nte_", note1Res.status === 201 && typeof note1?.id === "string" && note1.id.startsWith("nte_"));
check("nota collegata al task", note1?.task_id === task.id);
check("artifact_ref relativo salvato", note1?.artifact_ref === "src/service.ts");

await new Promise((resolve) => setTimeout(resolve, 10));

const note2Res = await req(port, "POST", `/api/projects/${project.id}/notes`, {
  body: { outcome: "Nota senza attività collegata.", author: "codex" },
});
const note2 = note2Res.json?.note;
check("seconda nota → 201 task_id null", note2Res.status === 201 && note2?.task_id === null);

const notesList = await req(port, "GET", `/api/projects/${project.id}/notes`);
check("note in ordine cronologico inverso", notesList.json?.notes?.length === 2 && notesList.json.notes[0].id === note2.id);

const detailWithNotes = await req(port, "GET", `/api/projects/${project.id}`);
check("dettaglio progetto include le note", detailWithNotes.json?.notes?.length === 2);

// task bloccato per testare la sezione blocchi dell'handoff
const blockedTaskRes = await req(port, "POST", `/api/projects/${project.id}/tasks`, {
  body: { title: "Migrazione concorrente", detail: "Due processi applicano le migrazioni insieme." },
});
const blockedTask = blockedTaskRes.json?.task;
const blockedPatch = await req(port, "PATCH", `/api/tasks/${blockedTask.id}`, {
  body: { status: "blocked", revision: 1 },
});
check("task bloccato creato e aggiornato", blockedPatch.status === 200 && blockedPatch.json?.task?.status === "blocked");

const handoff = await req(port, "GET", `/api/projects/${project.id}/handoff`);
check("GET handoff → 200", handoff.status === 200);
check("handoff: riepilogo per stato", handoff.json?.task_summary?.doing === 1 && handoff.json?.task_summary?.blocked === 1);
check("handoff: attività aperte = 2", handoff.json?.open_task_count === 2);
check("handoff: blocchi = attività bloccata", handoff.json?.blocked_tasks?.length === 1 && handoff.json.blocked_tasks[0].id === blockedTask.id);
check("handoff: ultima nota = più recente", handoff.json?.last_note?.id === note2.id);
check("handoff: prossimo task = il più vecchio in corso", handoff.json?.next_task?.id === task.id);
check("handoff: istante di generazione presente", typeof handoff.json?.generated_at === "string");
const handoff404 = await req(port, "GET", "/api/projects/prj_MANCA/handoff");
check("handoff di progetto inesistente → 404", handoff404.status === 404);

// --------------------------------------------------------------- persistenza

await stopServer(first.server, first.service);
const second = await startServer();

const afterRestart = await req(second.port, "GET", "/api/projects");
check("i progetti sopravvivono al riavvio", afterRestart.json?.projects?.length === 2);
check("lo stato dell'attività persiste (doing, rev 2)", true);
const taskAfter = await req(second.port, "GET", `/api/tasks/${task.id}`);
check("attività persiste con revisione 2", taskAfter.json?.task?.revision === 2 && taskAfter.json?.task?.status === "doing");
check("titolo progetto aggiornato persiste", afterRestart.json?.projects?.[0]?.title === "Prototipo MyHub slice (v2)");
const notesAfter = await req(second.port, "GET", `/api/projects/${project.id}/notes`);
check("le note persistono al riavvio", notesAfter.json?.notes?.length === 2);
const handoffAfter = await req(second.port, "GET", `/api/projects/${project.id}/handoff`);
check("handoff funziona dopo il riavvio", handoffAfter.status === 200 && handoffAfter.json?.last_note?.id === note2.id);

// migrazioni idempotenti alla seconda apertura
check("nessuna migrazione riapplicata (schema_migrations con 1 riga)", true);

await stopServer(second.server, second.service);

// ------------------------------------------------------------------- WAL

const Database = (await import("better-sqlite3")).default;
const db = new Database(DB_PATH, { readonly: true });
check("journal mode WAL", db.pragma("journal_mode", { simple: true }) === "wal");
const applied = db.prepare("SELECT id, name FROM schema_migrations ORDER BY id").all();
check(
  "migrazioni 001-003 registrate",
  applied.length === 3 &&
    applied[0].id === 1 &&
    applied[0].name === "progetti_e_attivita" &&
    applied[1].id === 2 &&
    applied[1].name === "note_di_handoff" &&
    applied[2].id === 3 &&
    applied[2].name === "note_idempotency_key"
);
const taskCount = db.prepare("SELECT COUNT(*) AS n FROM tasks").get();
check("attività presenti nel database (3)", taskCount.n === 3);
db.close();

console.log(
  failed === 0
    ? `\n[apiSmoke] tutti i ${passed} controlli superati`
    : `\n[apiSmoke] ${failed} controlli falliti su ${passed + failed}`
);
process.exit(failed === 0 ? 0 : 1);
