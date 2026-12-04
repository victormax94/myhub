/* Smoke test del server MCP MyHub su STDIO.
 * Usa il client ufficiale dell'SDK TypeScript (@modelcontextprotocol/sdk):
 * la connessione esegue l'handshake initialize e valida il protocollo.
 * Il server viene avviato come processo figlio con MYHUB_DATA_DIR puntato
 * alla stessa directory usata da apiSmoke.mjs: si dimostra così che UI e
 * server MCP condividono lo stesso database SQLite.
 */
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA_DIR = "/tmp/opencode/myhub-smoke";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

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

function parseToolText(result) {
  const block = result?.content?.[0];
  if (block?.type !== "text") return null;
  try {
    return JSON.parse(block.text);
  } catch {
    return null;
  }
}

const client = new Client({ name: "myhub-smoke", version: "0.1.0" });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [`${ROOT}dist/cli.js`, "mcp"],
  cwd: ROOT,
  env: { ...process.env, MYHUB_DATA_DIR: DATA_DIR },
});

await client.connect(transport);
console.log("\n[mcpSmoke] connesso al server MCP MyHub via STDIO (handshake initialize ok)\n");

// ------------------------------------------------------------ elenco tool

const { tools } = await client.listTools();
const names = tools.map((tool) => tool.name).sort();
const expected = [
  "add_note",
  "create_project",
  "create_task",
  "get_project",
  "get_task",
  "handoff",
  "list_projects",
  "list_tasks",
  "update_project",
  "update_task",
];
check("tools/list espone i 10 strumenti attesi", JSON.stringify(names) === JSON.stringify(expected), `ricevuti: ${names.join(", ")}`);
check("ogni tool ha descrizione e schema di input", tools.every((tool) => typeof tool.description === "string" && tool.inputSchema !== undefined));

// ----------------------------------------------- database condiviso (HTTP → MCP)

const listed = parseToolText(await client.callTool({ name: "list_projects", arguments: {} }));
check("list_projects vede i progetti creati via HTTP (database condiviso)", Array.isArray(listed) && listed.length === 2, JSON.stringify(listed).slice(0, 120));
const httpProject = Array.isArray(listed) ? listed.find((p) => p.title === "Prototipo MyHub slice (v2)") : null;
check("il progetto della UI è visibile all'MCP con conteggio attività", httpProject?.open_task_count === 2);

// ------------------------------------------------------------ progetti via MCP

const created = parseToolText(
  await client.callTool({
    name: "create_project",
    arguments: {
      title: "Progetto da agente MCP",
      summary: "Creato tramite il protocollo MCP",
      phase: "prototype",
    },
  })
);
check("create_project → id prj_ e revisione 1", typeof created?.id === "string" && created.id.startsWith("prj_") && created.revision === 1);

const stale = await client.callTool({ name: "update_project", arguments: { id: created.id, revision: 42, title: "Stale" } });
check("update_project con revisione errata → isError", stale?.isError === true && /Revision conflict/.test(stale?.content?.[0]?.text ?? ""));

const updated = parseToolText(
  await client.callTool({ name: "update_project", arguments: { id: created.id, revision: 1, title: "Progetto da agente MCP (v2)", phase: "active" } })
);
check("update_project con revisione corretta → revisione 2", updated?.revision === 2 && updated?.phase === "active");

const missing = await client.callTool({ name: "get_project", arguments: { id: "prj_MANCA" } });
check("get_project inesistente → isError", missing?.isError === true);

// -------------------------------------------------------------- attività

const task = parseToolText(
  await client.callTool({
    name: "create_task",
    arguments: { project_id: created.id, title: "Verificare protocollo MCP", detail: "Handshake e chiamate tool", status: "todo" },
  })
);
check("create_task → id tsk_ stato todo", typeof task?.id === "string" && task.id.startsWith("tsk_") && task.status === "todo");

const taskUpdated = parseToolText(
  await client.callTool({ name: "update_task", arguments: { id: task.id, revision: 1, status: "doing" } })
);
check("update_task → stato doing revisione 2", taskUpdated?.status === "doing" && taskUpdated?.revision === 2);

const filtered = parseToolText(await client.callTool({ name: "list_tasks", arguments: { project_id: created.id, status: "doing" } }));
check("list_tasks con filtro stato", Array.isArray(filtered) && filtered.length === 1 && filtered[0].id === task.id);

const gotTask = parseToolText(await client.callTool({ name: "get_task", arguments: { id: task.id } }));
check("get_task restituisce l'attività", gotTask?.id === task.id && gotTask?.project_id === created.id);

// ------------------------------------------------------ validazione input

const invalidStatus = await client.callTool({
  name: "create_task",
  arguments: { project_id: created.id, title: "Boh", status: "waiting" },
});
check("create_task con stato non valido → isError", invalidStatus?.isError === true);

// ----------------------------------------------------------------- note

const otherProjectTask = parseToolText(await client.callTool({ name: "list_tasks", arguments: { project_id: httpProject.id } }));
const foreignTask = otherProjectTask?.[0]?.id;

const crossNote = await client.callTool({
  name: "add_note",
  arguments: { project_id: created.id, outcome: "nota", author: "smoke", task_id: foreignTask },
});
check("add_note con attività di altro progetto → isError", crossNote?.isError === true && /same project/.test(crossNote?.content?.[0]?.text ?? ""));

const note = parseToolText(
  await client.callTool({
    name: "add_note",
    arguments: {
      project_id: created.id,
      outcome: "Server MCP verificato: handshake, elenco tool e chiamate funzionano.",
      author: "opencode",
      artifact_ref: "scripts/mcpSmoke.mjs",
      next_step: "Documentare la configurazione dei client.",
      task_id: task.id,
    },
  })
);
check("add_note → id nte_ con task collegato", typeof note?.id === "string" && note.id.startsWith("nte_") && note.task_id === task.id);

const absNote = await client.callTool({
  name: "add_note",
  arguments: { project_id: created.id, outcome: "x", author: "smoke", artifact_ref: "/assoluto" },
});
check("add_note con artifact_ref assoluto → isError", absNote?.isError === true);

// --------------------------------------------------------------- handoff

const report = parseToolText(await client.callTool({ name: "handoff", arguments: { project_id: created.id } }));
check("handoff: riepilogo per stato", report?.task_summary?.doing === 1 && report?.task_summary?.todo === 0);
check("handoff: blocchi vuoti", Array.isArray(report?.blocked_tasks) && report.blocked_tasks.length === 0);
check("handoff: ultima nota presente", report?.last_note?.id === note.id && report.last_note.author === "opencode");
check("handoff: prossimo task = quello in corso", report?.next_task?.id === task.id);
check("handoff: progetto incluso", report?.project?.id === created.id);

const detail = parseToolText(await client.callTool({ name: "get_project", arguments: { id: created.id } }));
check("get_project include attività e note", detail?.tasks?.length === 1 && detail?.notes?.length === 1);

// ------------------------------------------- idempotenza delle note (MCP)

const notesBefore = detail?.notes?.length ?? 0;
const idem1 = parseToolText(
  await client.callTool({
    name: "add_note",
    arguments: { project_id: created.id, outcome: "Nota idempotente", author: "smoke", idempotency_key: "smoke-idem" },
  })
);
const idem2 = parseToolText(
  await client.callTool({
    name: "add_note",
    arguments: { project_id: created.id, outcome: "Nota idempotente (ripetuta)", author: "smoke", idempotency_key: "smoke-idem" },
  })
);
check("add_note con idempotency_key ripetuta restituisce la stessa nota", idem1?.id === idem2?.id && idem1?.outcome === "Nota idempotente");
const detailIdem = parseToolText(await client.callTool({ name: "get_project", arguments: { id: created.id } }));
check("la nota idempotente appare una sola volta", detailIdem?.notes?.length === notesBefore + 1);

const badKey = await client.callTool({
  name: "add_note",
  arguments: { project_id: created.id, outcome: "x", author: "smoke", idempotency_key: "chiave non valida!" },
});
check("add_note con idempotency_key non valida → isError", badKey?.isError === true);

// ------------------------------------------------- strumento inesistente

const unknownTool = await client.callTool({ name: "strumento_inesistente", arguments: {} });
check(
  "chiamata a strumento inesistente → risultato isError",
  unknownTool?.isError === true && /strumento_inesistente/.test(unknownTool?.content?.[0]?.text ?? "")
);

await client.close();

console.log(
  failed === 0
    ? `\n[mcpSmoke] tutti i ${passed} controlli superati`
    : `\n[mcpSmoke] ${failed} controlli falliti su ${passed + failed}`
);
process.exit(failed === 0 ? 0 : 1);
