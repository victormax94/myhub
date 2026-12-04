import { startHttpServer } from "./httpServer.js";
import { startMcpServer } from "./mcpServer.js";
import { readVersion } from "./version.js";
import { HubService } from "./service.js";
import { resolveDbPath } from "./config.js";
import { importPrototypeArchive } from "./prototypeImport.js";

const USAGE = `MyHub — local hub for prototypes and ongoing projects

Usage:
  node dist/cli.js [comando]

Commands:
  ui          start the dashboard at http://127.0.0.1:8765 (default)
  mcp         start the MCP server over STDIO (per Codex, Claude Code, OpenCode)
  import-prototype <zip>  import a plugin package and register it in the database
  --help      show this help
  --version   show the version

Environment variables:
  MYHUB_DATA_DIR  absolute data directory (default: ~/.local/share/myhub)
  MYHUB_DB        absolute database path (default: <data dir>/myhub.db)
  MYHUB_PORT      UI port (default: 8765)`;

const command = process.argv[2] ?? "ui";

switch (command) {
  case "ui":
    startHttpServer();
    break;
  case "mcp":
    await startMcpServer();
    break;
  case "import-prototype": {
    const archive = process.argv[3];
    if (!archive) {
      process.stderr.write("Specify the path to a .zip package.\n");
      process.exitCode = 2;
      break;
    }
    const service = new HubService(resolveDbPath());
    try {
      const imported = await importPrototypeArchive(archive, service);
      process.stdout.write(`${JSON.stringify(imported)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    } finally {
      service.close();
    }
    break;
  }
  case "--help":
  case "-h":
    process.stdout.write(`${USAGE}\n`);
    break;
  case "--version":
  case "-v":
    process.stdout.write(`myhub ${readVersion()}\n`);
    break;
  default:
    process.stderr.write(`Unknown command: '${command}'\n\n${USAGE}\n`);
    process.exit(1);
}
