import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const DEFAULT_PORT = 8765;

/**
 * Directory dati utente, sempre assoluta, condivisa da UI e server MCP:
 *  1. MYHUB_DATA_DIR se impostata (deve essere assoluta);
 *  2. $XDG_DATA_HOME/myhub se XDG_DATA_HOME è assoluta;
 *  3. ~/.local/share/myhub.
 */
export function resolveDataDir(): string {
  const override = process.env.MYHUB_DATA_DIR;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new Error(`MYHUB_DATA_DIR deve essere un percorso assoluto, ricevuto: '${override}'.`);
    }
    return override;
  }
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg !== undefined && xdg !== "" && isAbsolute(xdg)) {
    return join(xdg, "myhub");
  }
  const home = process.env.HOME ?? homedir();
  if (!home) {
    throw new Error("Impossibile determinare la home dell'utente: imposta HOME o MYHUB_DATA_DIR.");
  }
  return join(home, ".local", "share", "myhub");
}

/** Percorso assoluto del database SQLite condiviso da tutti i processi MyHub. */
export function resolveDbPath(): string {
  const override = process.env.MYHUB_DB;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new Error(`MYHUB_DB deve essere un percorso assoluto, ricevuto: '${override}'.`);
    }
    return override;
  }
  return join(resolveDataDir(), "myhub.db");
}

/** Porta della UI: MYHUB_PORT (0 = porta effimera, utile nei test) o 8765. */
export function resolvePort(): number {
  const raw = process.env.MYHUB_PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`MYHUB_PORT non valida: '${raw}'.`);
  }
  return port;
}
