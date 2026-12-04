const path = require("node:path");
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");

const PORT = Number(process.env.MYHUB_PORT || 8765);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PRELOAD_PATH = path.join(__dirname, "preload.cjs");
let mainWindow;
let serverChild;
let nodePath;
let appRoot;
let ownsServer = false;

if (process.env.WSL_DISTRO_NAME) app.commandLine.appendSwitch("disable-gpu");

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(startDesktop).catch((error) => {
    dialog.showErrorBox("MyHub failed to start", error.message || String(error));
    app.quit();
  });
}

async function startDesktop() {
  console.log("[myhub-desktop] inizializzazione");
  app.setName("MyHub");
  appRoot = app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked") : path.join(__dirname, "..");
  nodePath = app.isPackaged ? path.join(process.resourcesPath, "node") : findNodeRuntime(appRoot);
  await startOrReuseServer();

  ipcMain.handle("myhub:import-prototype", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Carica un prototipo SE2",
      properties: ["openFile"],
      filters: [{ name: "Pacchetti plugin Space Engineers 2", extensions: ["zip"] }],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    return runMyHubCli(["import-prototype", result.filePaths[0]]);
  });
  ipcMain.handle("myhub:import-community", async (_event, url) => {
    if (typeof url !== "string") throw new Error("Community download URL is invalid.");
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || !parsed.pathname.includes("/releases/download/")) {
      throw new Error("Only GitHub release archive downloads are supported.");
    }
    const response = await fetch(parsed, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Download failed (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 250 * 1024 * 1024) throw new Error("The archive exceeds the 250 MB limit.");
    const tempPath = path.join(app.getPath("temp"), `myhub-community-${Date.now()}.zip`);
    require("node:fs").writeFileSync(tempPath, bytes, { flag: "wx" });
    try { return await runMyHubCli(["import-prototype", tempPath]); }
    finally { require("node:fs").rmSync(tempPath, { force: true }); }
  });

  await createWindow();
  console.log("[myhub-desktop] finestra caricata");
}

async function startOrReuseServer() {
  if (!nodePath || !existsSync(nodePath)) throw new Error("Runtime Node.js incluso o richiesto per MyHub non trovato.");
  if (await isCompatibleMyHubRunning()) {
    console.log(`[myhub-desktop] riutilizzo server attivo su ${BASE_URL}`);
    return;
  }
  const cliPath = path.join(appRoot, "dist", "cli.js");
  const env = { ...process.env, MYHUB_PORT: String(PORT) };
  delete env.ELECTRON_RUN_AS_NODE;
  serverChild = spawn(nodePath, [cliPath, "ui"], { cwd: appRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  serverChild.stdout.setEncoding("utf8").on("data", (text) => console.log(`[myhub-server] ${text.trimEnd()}`));
  serverChild.stderr.setEncoding("utf8").on("data", (text) => console.error(`[myhub-server] ${text.trimEnd()}`));

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
    if (health?.ok) {
      const metadata = await health.json();
      if (metadata.name !== "myhub") throw new Error(`Port ${PORT} is occupied by a service other than MyHub.`);
      const launchables = await fetch(`${BASE_URL}/api/launchable-projects`).catch(() => null);
      if (!launchables?.ok) throw new Error("The running MyHub service must be updated before opening desktop mode.");
      ownsServer = serverChild.exitCode === null;
      console.log(`[myhub-desktop] server disponibile su ${BASE_URL} (gestito da questa app: ${ownsServer})`);
      return;
    }
    if (serverChild.exitCode !== null) {
      throw new Error(`The MyHub server exited with code ${serverChild.exitCode}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Il server MyHub non ha risposto entro 10 secondi.");
}

async function isCompatibleMyHubRunning() {
  const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
  if (!health?.ok) return false;
  const metadata = await health.json();
  if (metadata.name !== "myhub") throw new Error(`Port ${PORT} is occupied by a service other than MyHub.`);
  const launchables = await fetch(`${BASE_URL}/api/launchable-projects`).catch(() => null);
  if (!launchables?.ok) throw new Error("MyHub is already running but must be updated before opening desktop mode.");
  return true;
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
    title: "MyHub",
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${BASE_URL}/`)) event.preventDefault();
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  await mainWindow.loadURL(BASE_URL);
  if (process.env.MYHUB_DESKTOP_DEVTOOLS === "1") mainWindow.webContents.openDevTools({ mode: "detach" });
}

app.on("before-quit", () => {
  ipcMain.removeHandler("myhub:import-prototype");
  ipcMain.removeHandler("myhub:import-community");
  if (ownsServer && serverChild && serverChild.exitCode === null) serverChild.kill("SIGTERM");
});

app.on("window-all-closed", () => app.quit());

function findNodeRuntime(root) {
  const candidates = [
    path.join(root, "node_modules", "node", "bin", process.platform === "win32" ? "node.exe" : "node"),
    process.env.MYHUB_NODE,
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found) return found;
  throw new Error("Node.js non trovato. In sviluppo esegui npm install, oppure imposta MYHUB_NODE.");
}

function runMyHubCli(args) {
  const cliPath = path.join(appRoot, "dist", "cli.js");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawn(nodePath, [cliPath, ...args], { cwd: appRoot, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(stderr.trim() || `Importazione terminata con codice ${code}.`));
      try { resolve(JSON.parse(stdout.trim())); }
      catch { reject(new Error("Il server MyHub ha restituito una risposta di importazione non valida.")); }
    });
  });
}
