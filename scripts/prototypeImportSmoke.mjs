/* Import ZIP end-to-end: extracts safely, deploys the DLL, registers once. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEMP = mkdtempSync(join(tmpdir(), "myhub-prototype-import-"));
const DATA = join(TEMP, "data");
const source = join(TEMP, "source");
const archive = join(TEMP, "SE2TestPackage.zip");
process.env.MYHUB_DATA_DIR = DATA;
mkdirSync(join(source, "plugin"), { recursive: true });
writeFileSync(join(source, "plugin", "SE2TestPlugin.dll"), "plugin fake binary");
writeFileSync(join(source, "plugin", "0Harmony.dll"), "harmony fake binary");
writeFileSync(join(source, "plugin", "keys.json"), "{}\n");
writeFileSync(join(source, "README.md"), "# Test Flight Prototype\n\nA small Space Engineers 2 prototype package for import testing.\n");
execFileSync("zip", ["-qr", archive, "."], { cwd: source });

let passed = 0;
let failed = 0;
function check(name, condition, detail = "") {
  if (condition) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.error(`  FALLITO  ${name}${detail ? ` — ${detail}` : ""}`); }
}

const { HubService } = await import(`${ROOT}dist/service.js`);
const { importPrototypeArchive } = await import(`${ROOT}dist/prototypeImport.js`);
const { listLaunchableProjects } = await import(`${ROOT}dist/gameLaunch.js`);
const service = new HubService(join(DATA, "myhub.db"));
try {
  const first = await importPrototypeArchive(archive, service);
  check("importa il pacchetto e crea un progetto prototype", first.project.title === "Test Flight Prototype" && first.project.phase === "prototype");
  check("installa la DLL nel percorso deploy atteso", first.plugin_dll.endsWith("/bin/Deploy/SE2TestPlugin.dll"));
  check("copia DLL dipendenze e file di configurazione", ["SE2TestPlugin.dll", "0Harmony.dll", "keys.json"].every((name) => {
    return existsSync(join(first.project.repo_path, "bin", "Deploy", name));
  }));
  const second = await importPrototypeArchive(archive, service);
  check("reimporta senza duplicare o incrementare la revisione", second.already_imported && second.project.id === first.project.id && second.project.revision === first.project.revision);
  const launchables = await listLaunchableProjects(service);
  check("il prototipo installato appare tra quelli avviabili", launchables.some((project) => project.id === first.project.id && project.plugin_dll === first.plugin_dll));
  check("il database contiene un solo progetto importato", service.findProjectByRepoPath(first.project.repo_path)?.id === first.project.id && service.listProjects().length === 1);

  const maliciousSource = join(TEMP, "malicious");
  mkdirSync(maliciousSource, { recursive: true });
  writeFileSync(join(maliciousSource, "README.md"), "safe");
  symlinkSync(join(maliciousSource, "README.md"), join(maliciousSource, "Plugin.dll"));
  const maliciousZip = join(TEMP, "malicious.zip");
  execFileSync("zip", ["-qyr", maliciousZip, "."], { cwd: maliciousSource });
  let rejectedSymlink = false;
  try { await importPrototypeArchive(maliciousZip, service); }
  catch (error) { rejectedSymlink = /collegamento simbolico/.test(error.message); }
  check("rifiuta archivi ZIP con collegamenti simbolici", rejectedSymlink);
  check("un archivio rifiutato non altera i progetti", service.listProjects().length === 1);

  const cli = spawnSync(process.execPath, [join(ROOT, "dist", "cli.js"), "import-prototype", archive], {
    encoding: "utf8",
    env: { ...process.env, MYHUB_DATA_DIR: DATA },
  });
  let cliResult = null;
  try { cliResult = JSON.parse(cli.stdout.trim()); } catch { /* reported by assertion */ }
  check("CLI desktop importa usando lo stesso database", cli.status === 0 && cliResult?.project?.id === first.project.id && cliResult?.already_imported === true, cli.stderr);
} finally {
  service.close();
  rmSync(TEMP, { recursive: true, force: true });
}

console.log(`\n[prototypeImportSmoke] ${passed} controlli superati, ${failed} falliti.`);
if (failed > 0) process.exitCode = 1;
