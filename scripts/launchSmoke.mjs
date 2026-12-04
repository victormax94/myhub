/* Test dell'endpoint di selezione multipla senza avviare Space Engineers 2. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA_DIR = mkdtempSync(join(tmpdir(), "myhub-launch-smoke-"));
const WORKSPACE = join(DATA_DIR, "workspace");
process.env.MYHUB_LAUNCH_ROOT = WORKSPACE;

const { HubService } = await import(`${ROOT}dist/service.js`);
const { launchSelectedProjects, listLaunchableProjects } = await import(`${ROOT}dist/gameLaunch.js`);
const service = new HubService(join(DATA_DIR, "myhub.db"));
let passed = 0;
let failed = 0;
function check(name, condition, detail = "") {
  if (condition) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.error(`  FALLITO  ${name}${detail ? ` — ${detail}` : ""}`); }
}

try {
  mkdirSync(WORKSPACE, { recursive: true });
  function makeProject(name, withDll = true) {
    const repo = join(WORKSPACE, name);
    if (withDll) {
      const deploy = join(repo, "bin", "Deploy");
      mkdirSync(deploy, { recursive: true });
      writeFileSync(join(deploy, `${name}.dll`), "fake plugin bytes");
    } else mkdirSync(repo, { recursive: true });
    return service.createProject({ title: name, repo_path: repo, phase: "prototype" });
  }

  const first = makeProject("PluginOne");
  const second = makeProject("PluginTwo");
  const notBuilt = makeProject("NotBuilt", false);
  const available = await listLaunchableProjects(service);
  check("elenco mostra solo progetti con DLL distribuita", available.length === 2);
  check("rileva entrambi i plugin disponibili", available.some((p) => p.id === first.id) && available.some((p) => p.id === second.id));
  check("esclude i progetti senza DLL", !available.some((p) => p.id === notBuilt.id));

  let script = "";
  const runner = async (value) => { script = value; };
  const launched = await launchSelectedProjects([first.id, second.id, first.id], service, runner);
  check("deduplica gli ID selezionati", launched.length === 2);
  check("costruisce un singolo avvio PowerShell", (script.match(/Start-Process/g) || []).length === 1);
  check("unisce i plugin con il separatore richiesto dal loader", script.includes("$pluginList = $plugins -join ';'") && script.includes("PluginOne.dll") && script.includes("PluginTwo.dll"));
  check("controlla gioco già aperto e percorso dell'eseguibile", script.includes("Get-Process SpaceEngineers2") && script.includes("SpaceEngineers2.exe"));

  let rejectedUnknown = false;
  try { await launchSelectedProjects(["prj_non-esiste"], service, runner); }
  catch (error) { rejectedUnknown = /non trovato/.test(error.message); }
  check("rifiuta ID progetto inesistenti", rejectedUnknown);

  let rejectedUnbuilt = false;
  try { await launchSelectedProjects([notBuilt.id], service, runner); }
  catch (error) { rejectedUnbuilt = /DLL distribuita/.test(error.message); }
  check("rifiuta progetti non distribuiti", rejectedUnbuilt);

  let rejectedEmpty = false;
  try { await launchSelectedProjects([], service, runner); }
  catch (error) { rejectedEmpty = /project_ids/.test(error.message); }
  check("rifiuta selezione vuota", rejectedEmpty);
} finally {
  service.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
}

console.log(`\n[launchSmoke] ${passed} verifiche superate, ${failed} fallite.`);
if (failed > 0) process.exitCode = 1;
