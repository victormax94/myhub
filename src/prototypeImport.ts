import { constants, createWriteStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import type { HubService } from "./service.js";
import type { Project } from "./types.js";
import { resolveDataDir } from "./config.js";

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 400 * 1024 * 1024;
const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_ENTRIES = 10_000;

export interface ImportedPrototype {
  project: Project;
  plugin_dll: string;
  already_imported: boolean;
}

/** Installs a trusted-by-the-user prototype ZIP in MyHub's managed folder and registers it. */
export async function importPrototypeArchive(archivePath: string, service: HubService): Promise<ImportedPrototype> {
  const archive = resolve(archivePath);
  const archiveInfo = await stat(archive).catch(() => null);
  if (!archiveInfo?.isFile() || archiveInfo.size > MAX_ARCHIVE_BYTES) {
    throw new Error("The selected file is not a valid ZIP or exceeds 250 MB.");
  }

  const installRoot = join(resolveDataDir(), "prototypes");
  await mkdir(installRoot, { recursive: true });
  const stageRoot = await mkdtemp(join(installRoot, ".import-"));
  let finalRoot: string | null = null;
  try {
    await extractZipSafely(archive, stageRoot);
    const dlls = await findFiles(stageRoot, (path) => extname(path).toLowerCase() === ".dll");
    const mainDlls = dlls.filter((path) => !["0harmony.dll", "harmony.dll"].includes(basename(path).toLowerCase()));
    if (mainDlls.length !== 1) {
      throw new Error(mainDlls.length === 0
        ? "Lo ZIP non contiene una DLL plugin. Usa il pacchetto creato da prototype-engineers."
        : "The ZIP contains multiple candidate plugin DLLs. Import a package with a single main plugin.");
    }

    const sourceDll = mainDlls[0]!;
    const pluginStem = basename(sourceDll, extname(sourceDll));
    if (!/^[\p{L}\p{N}._ -]{1,100}$/u.test(pluginStem) || pluginStem === "." || pluginStem === "..") {
      throw new Error("The plugin DLL name is invalid.");
    }
    const titleAndSummary = await readPackageDescription(stageRoot, pluginStem);
    finalRoot = join(installRoot, pluginStem);
    const deployRoot = join(stageRoot, "bin", "Deploy");
    await mkdir(deployRoot, { recursive: true });
    const dependencyRoot = dirname(sourceDll);
    for (const name of await readdir(dependencyRoot)) {
      const source = join(dependencyRoot, name);
      if (resolve(source) === resolve(join(deployRoot, name))) continue;
      const info = await stat(source).catch(() => null);
      if (info?.isFile()) await copyFile(source, join(deployRoot, name));
    }
    const stagedDll = join(deployRoot, `${pluginStem}.dll`);
    await access(stagedDll, constants.R_OK);

    const previous = join(installRoot, `.previous-${pluginStem}-${Date.now()}`);
    const hadPrevious = await stat(finalRoot).then(() => true).catch(() => false);
    if (hadPrevious) await rename(finalRoot, previous);
    try {
      await rename(stageRoot, finalRoot);
    } catch (error) {
      if (hadPrevious) await rename(previous, finalRoot).catch(() => undefined);
      throw error;
    }
    if (hadPrevious) await rm(previous, { recursive: true, force: true });

    const projectPath = finalRoot;
    const existing = service.findProjectByRepoPath(projectPath);
    const project = existing
      ? existing.title === titleAndSummary.title && existing.summary === titleAndSummary.summary && existing.phase === "prototype"
        ? existing
        : service.updateProject(existing.id, {
          title: titleAndSummary.title,
          summary: titleAndSummary.summary,
          phase: "prototype",
        }, existing.revision)
      : service.createProject({
          title: titleAndSummary.title,
          summary: titleAndSummary.summary,
          repo_path: projectPath,
          phase: "prototype",
        });
    return { project, plugin_dll: join(projectPath, "bin", "Deploy", `${pluginStem}.dll`), already_imported: existing !== null };
  } catch (error) {
    await rm(stageRoot, { recursive: true, force: true });
    throw error;
  }
}

async function extractZipSafely(archive: string, destination: string): Promise<void> {
  const zip = await openZip(archive);
  if (zip.entryCount > MAX_ENTRIES) {
    zip.close();
    throw new Error(`Il pacchetto contiene troppi file (limite ${MAX_ENTRIES}).`);
  }
  let expanded = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (!name || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
        throw new Error("Il pacchetto contiene un percorso non sicuro.");
      }
      const parts = name.split("/").filter((part) => part !== "" && part !== ".");
      if (parts.some((part) => part === ".." || part.includes("\0"))) {
        throw new Error("Il pacchetto contiene un percorso non sicuro.");
      }
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (mode === 0xa000) throw new Error("Il pacchetto contiene un collegamento simbolico non consentito.");
      const isDirectory = name.endsWith("/") || mode === 0x4000;
      if (entry.uncompressedSize > MAX_ENTRY_BYTES) throw new Error("Un file nel pacchetto supera 128 MB.");
      expanded += entry.uncompressedSize;
      if (expanded > MAX_EXPANDED_BYTES) throw new Error("Il pacchetto estratto supererebbe 400 MB.");
      const target = resolve(destination, ...parts);
      const relativeTarget = relative(destination, target);
      if (relativeTarget === ".." || relativeTarget.startsWith(`..${sep}`) || isAbsolute(relativeTarget)) {
        throw new Error("Il pacchetto tenta di uscire dalla cartella di importazione.");
      }
      if (isDirectory) {
        await mkdir(target, { recursive: true });
      } else {
        await mkdir(dirname(target), { recursive: true });
        const stream = await openEntryStream(zip, entry);
        const output = createWriteStream(target, { flags: "wx" });
        await pipeline(stream, output);
      }
    }
  } finally {
    zip.close();
  }
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) reject(new Error(`Impossibile leggere lo ZIP: ${error?.message ?? "archivio non valido"}`));
      else resolvePromise(zip);
    });
  });
}

function openEntryStream(zip: ZipFile, entry: Entry) {
  return new Promise<import("node:stream").Readable>((resolvePromise, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error("File ZIP non leggibile."));
      else resolvePromise(stream);
    });
  });
}

async function findFiles(root: string, matches: (path: string) => boolean): Promise<string[]> {
  const found: string[] = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && matches(path)) found.push(path);
    }
  }
  return found;
}

async function readPackageDescription(root: string, fallbackTitle: string): Promise<{ title: string; summary: string }> {
  const readmes = await findFiles(root, (path) => /^readme\.md$/i.test(basename(path)));
  if (readmes.length === 0) return { title: fallbackTitle, summary: "Prototipo SE2 importato da pacchetto ZIP." };
  const source = await readFile(readmes[0]!, "utf8").catch(() => "");
  const lines = source.split(/\r?\n/).map((line) => line.trim());
  const title = lines.find((line) => /^#\s+\S/.test(line))?.replace(/^#+\s*/, "").slice(0, 200) || fallbackTitle;
  const summaryLine = lines.find((line) => line.length > 30 && !line.startsWith("#") && !line.startsWith("```") && !line.startsWith("|") && !line.startsWith("- "));
  const summary = (summaryLine || "Prototipo SE2 importato da pacchetto ZIP.").slice(0, 1000);
  return { title, summary };
}
