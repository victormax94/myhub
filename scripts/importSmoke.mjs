/* Verifica che il progetto SOL-R2 venga importato in MyHub senza duplicati. */
import { rmSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA_DIR = "/tmp/myhub-import-smoke";
const DB_PATH = `${DATA_DIR}/myhub.db`;
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const { HubService } = await import(`${ROOT}dist/service.js`);
const { importSe2SolBindings, SE2_PROJECT, SE2_TASKS } = await import(`${ROOT}scripts/importSe2SolBindings.mjs`);
let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.error(`  FALLITO  ${name}`); }
}

const service = new HubService(DB_PATH);
try {
  const first = importSe2SolBindings(service);
  const second = importSe2SolBindings(service);
  check("primo import: crea il progetto SOL-R2", first.project_created && first.project.repo_path === SE2_PROJECT.repo_path);
  check("primo import: crea le attività previste", first.created_tasks.length === SE2_TASKS.length);
  check("import ripetuto: non duplica il progetto", !second.project_created && second.project.id === first.project.id);
  check("import ripetuto: non duplica le attività", second.created_tasks.length === 0 && second.tasks.length === SE2_TASKS.length);
  service.close();
  const reopened = new HubService(DB_PATH);
  try {
    check("progetto e attività persistono al riavvio", reopened.findProjectByRepoPath(SE2_PROJECT.repo_path)?.id === first.project.id && reopened.listTasks(first.project.id).length === SE2_TASKS.length);
  } finally { reopened.close(); }
} finally {
  try { service.close(); } catch { }
}

console.log(failed === 0 ? `\n[importSmoke] ${passed} controlli superati` : `\n[importSmoke] ${failed} controlli falliti su ${passed + failed}`);
if (failed > 0) process.exitCode = 1;
