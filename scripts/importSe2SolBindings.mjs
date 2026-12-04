/* Importazione idempotente in MyHub del progetto SE2SolBindings
 * (SOL-R2 Controller Bindings).
 *
 * Il progetto viene riconosciuto dal repo_path: se esiste già non viene
 * duplicato né sovrascritto (titolo, sommario e fase restano quelli
 * presenti); vengono create solo le attività mancanti, riconosciute per
 * titolo. Rieseguire lo script non cambia nulla.
 *
 * Uso: node scripts/importSe2SolBindings.mjs
 * Database: quello risolto da src/config.ts (MYHUB_DB / MYHUB_DATA_DIR,
 * predefinito ~/.local/share/myhub/myhub.db).
 */
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveDbPath } from "../dist/config.js";
import { HubService } from "../dist/service.js";

export const SE2_PROJECT = {
  title: "SOL-R2 Controller Bindings",
  summary:
    "Plugin in-game per configurare i due Thrustmaster SOL-R2: catalogo delle azioni SE2, " +
    "profili XML multipli, cattura binding, conflitti, inversione e deadzone. " +
    "Build distribuita; test nel mondo e verifica fisica dei joystick ancora da completare.",
  repo_path: process.env.SE2SOLBINDINGS_REPO ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../SE2SolBindings"),
  phase: "prototype",
};

export const SE2_TASKS = [
  { title: "Provare in gioco il pannello e i binding SOL-R2", status: "doing" },
  { title: "Rifinire assegnazioni dopo il playtest", status: "todo" },
];

/**
 * Import idempotente su un HubService già aperto (usato anche dai test).
 * Restituisce progetto, se è stato creato ora, le attività create ora e
 * l'elenco finale delle attività del progetto.
 */
export function importSe2SolBindings(service) {
  const existing = service.findProjectByRepoPath(SE2_PROJECT.repo_path);
  const project = existing ?? service.createProject(SE2_PROJECT);
  const current = service.listTasks(project.id);
  const createdTasks = [];
  for (const spec of SE2_TASKS) {
    if (current.some((task) => task.title === spec.title)) continue;
    createdTasks.push(service.createTask(project.id, spec));
  }
  return {
    project,
    project_created: existing === null,
    created_tasks: createdTasks,
    tasks: service.listTasks(project.id),
  };
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const service = new HubService(resolveDbPath());
  try {
    const result = importSe2SolBindings(service);
    if (result.project_created) {
      console.log(`[import] progetto creato: ${result.project.title} (${result.project.id}, fase ${result.project.phase})`);
    } else {
      console.log(`[import] progetto già presente, nessun duplicato: ${result.project.title} (${result.project.id})`);
    }
    for (const task of result.created_tasks) {
      console.log(`[import] attività creata: [${task.status}] ${task.title}`);
    }
    if (result.created_tasks.length === 0) {
      console.log("[import] nessuna attività nuova: il progetto è già a posto");
    }
    console.log(`[import] database: ${service.dbPath}`);
  } finally {
    service.close();
  }
}
