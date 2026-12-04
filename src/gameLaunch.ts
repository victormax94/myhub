import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { isAbsolute, join, relative, sep } from "node:path";
import { ValidationError, type LaunchableProject, type ProjectSummary } from "./types.js";
import type { HubService } from "./service.js";

/** Projects are executable code: only DLLs beneath this explicitly scoped workspace are loadable. */
export async function listLaunchableProjects(service: HubService): Promise<LaunchableProject[]> {
  const roots = await launchRoots();
  const result: LaunchableProject[] = [];
  for (const project of service.listProjects()) {
    const candidate = await getPluginDll(project, roots.length ? roots : undefined);
    if (candidate) result.push({ ...project, plugin_dll: candidate });
  }
  return result;
}

export async function getPluginDll(project: ProjectSummary, workspaceRoot?: string | string[]): Promise<string | null> {
  if (!project.repo_path || !isAbsolute(project.repo_path)) return null;
  const roots = typeof workspaceRoot === "string"
    ? [await realpath(workspaceRoot).catch(() => null)]
    : workspaceRoot ?? await launchRoots();
  const restricted = workspaceRoot !== undefined || process.env.MYHUB_LAUNCH_ROOTS !== undefined || process.env.MYHUB_LAUNCH_ROOT !== undefined;
  const repo = await realpath(project.repo_path).catch(() => null);
  if (repo === null || (restricted && !roots.some((root) => root !== null && root !== repo && isWithin(root, repo)))) return null;
  const dll = join(repo, "bin", "Deploy", `${repo.split(sep).at(-1)}.dll`);
  try {
    await access(dll, constants.R_OK);
    const resolvedDll = await realpath(dll);
    return isWithin(repo, resolvedDll) ? resolvedDll : null;
  } catch {
    return null;
  }
}

export function buildPowerShellLaunchScript(pluginPaths: string[]): string {
  const encodedPaths = pluginPaths.map(powershellLiteral).join(";");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$plugins = @(${encodedPaths})`,
    "foreach ($plugin in $plugins) { if (-not (Test-Path -LiteralPath $plugin -PathType Leaf)) { throw \"DLL del plugin non trovata: '$plugin'.\" } }",
    "if (Get-Process SpaceEngineers2 -ErrorAction SilentlyContinue) { throw 'Space Engineers 2 is already running. Close it before launching the selected plugins.' }",
    "$gameExe = $env:MYHUB_GAME_EXE",
    "if (-not $gameExe) {",
    "  $steam = @((Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue).SteamPath, $env:ProgramFiles + '\\Steam', 'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam') | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1",
    "  if (-not $steam) { throw 'Steam non trovato. Imposta MYHUB_GAME_EXE con il percorso di SpaceEngineers2.exe.' }",
    "  $libraries = @($steam)",
    "  $vdf = Join-Path $steam 'steamapps\\libraryfolders.vdf'",
    "  if (Test-Path $vdf) { foreach ($line in Get-Content $vdf) { if ($line -match '\"path\"\\s+\"([^\"]+)\"') { $libraries += $Matches[1] } } }",
    "  foreach ($library in ($libraries | Select-Object -Unique)) {",
    "    $manifest = Join-Path $library 'steamapps\\appmanifest_1133870.acf'",
    "    if (Test-Path $manifest) {",
    "      $content = Get-Content $manifest -Raw",
    "      if ($content -match '\"installdir\"\\s+\"([^\"]+)\"') { $candidate = Join-Path $library ('steamapps\\common\\' + $Matches[1] + '\\Game2\\SpaceEngineers2.exe'); if (Test-Path $candidate) { $gameExe = $candidate; break } }",
    "    }",
    "  }",
    "}",
    "if (-not (Test-Path -LiteralPath $gameExe -PathType Leaf)) { throw \"SpaceEngineers2.exe non trovato: '$gameExe'. Imposta MYHUB_GAME_EXE.\" }",
    "$gameDir = Split-Path -Parent $gameExe",
    "$pluginList = $plugins -join ';'",
    "$pluginArgument = '-plugins:' + [char]34 + $pluginList + [char]34",
    "Start-Process -FilePath $gameExe -WorkingDirectory $gameDir -ArgumentList $pluginArgument",
  ].join("\n");
}

export async function launchPluginPaths(pluginPaths: string[], runner: LaunchRunner = runPowerShell): Promise<void> {
  if (pluginPaths.length === 0) throw new ValidationError("Seleziona almeno un progetto con il plugin distribuito.");
  const paths = await Promise.all(pluginPaths.map(async (path) => {
    const absolute = await realpath(path).catch(() => null);
    if (absolute === null) throw new ValidationError(`DLL del plugin non trovata: '${path}'. Compila e distribuisci il progetto prima di avviare.`);
    return toWindowsPath(absolute);
  }));
  await runner(buildPowerShellLaunchScript(paths));
}

export async function launchSelectedProjects(
  ids: unknown,
  service: HubService,
  runner: LaunchRunner = runPowerShell
): Promise<string[]> {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 32 || ids.some((id) => typeof id !== "string")) {
    throw new ValidationError("'project_ids' deve contenere da 1 a 32 identificativi di progetto.");
  }
  const uniqueIds = [...new Set(ids as string[])];
  const projects = service.listProjects();
  const roots = await launchRoots();
  const launchRootsOption = roots.length ? roots : undefined;
  const dlls: string[] = [];
  for (const id of uniqueIds) {
    const project = projects.find((item) => item.id === id);
    if (!project) throw new ValidationError(`Progetto '${id}' non trovato.`);
    const dll = await getPluginDll(project, launchRootsOption);
    if (!dll) throw new ValidationError(`Il progetto '${project.title}' non ha una DLL distribuita valida in bin/Deploy.`);
    dlls.push(dll);
  }
  await launchPluginPaths(dlls, runner);
  return uniqueIds;
}

async function launchRoots(): Promise<string[]> {
  const configured = process.env.MYHUB_LAUNCH_ROOTS;
  if (configured !== undefined) {
    return (await Promise.all(configured.split(";").filter(Boolean).map((root) => realpath(root).catch(() => null))))
      .filter((root): root is string => root !== null);
  }
  const roots = process.env.MYHUB_LAUNCH_ROOT
    ? [process.env.MYHUB_LAUNCH_ROOT]
    : [];
  const resolved = await Promise.all(roots.map((root) => realpath(root).catch(() => null)));
  return resolved.filter((root): root is string => root !== null);
}

export type LaunchRunner = (script: string) => Promise<void>;

export class LauncherUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LauncherUnavailableError";
  }
}

function runPowerShell(script: string): Promise<void> {
  const powershell = process.env.MYHUB_POWERSHELL || (process.platform === "win32" ? "powershell.exe" : "powershell.exe");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolvePromise, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(powerShellUnavailable(powershell, error));
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", (error) => reject(powerShellUnavailable(powershell, error)));
    child.once("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error((stderr || stdout).trim() || `PowerShell exited with code ${code}.`));
    });
  });
}

function powerShellUnavailable(command: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new LauncherUnavailableError(`MyHub non riesce a raggiungere Windows PowerShell ('${command}'). Avvia MyHub su Windows/WSL con interop attivo oppure imposta MYHUB_POWERSHELL. ${detail}`);
}

function toWindowsPath(path: string): string {
  if (process.platform === "win32") return path;
  const converted = spawnSync("wslpath", ["-w", path], { encoding: "utf8", windowsHide: true });
  if (converted.status === 0 && converted.stdout.trim()) return converted.stdout.trim();
  // Windows PowerShell can resolve this UNC form for WSL-backed files.
  const distro = process.env.WSL_DISTRO_NAME;
  if (distro) return `\\\\wsl.localhost\\${distro}\\${path.replace(/^\/+/, "").replaceAll("/", "\\")}`;
  return path;
}

function isWithin(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function powershellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
