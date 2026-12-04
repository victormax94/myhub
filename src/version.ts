import { readFileSync } from "node:fs";

/** Versione letta da package.json (due livelli sopra i file compilati in dist/). */
export function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
