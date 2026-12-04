# MyHub

**MyHub is a local desktop hub for playable Space Engineers 2 prototypes and ongoing projects.** It keeps project status, tasks, handoff notes, images, and community catalogs in one place. Its MCP server lets Codex, Claude Code, OpenCode, and other MCP clients read and update the same workspace.

MyHub is designed to work alongside the [`prototype-engineers` skill](https://github.com/KeenSoftwareHouse/Se2PrototypeHubandSkill/blob/main/prototype-engineers/SKILL.md), the Space Engineers 2 prototyping skill provided by Keen Software House. The skill takes an idea through research, C# plugin implementation, build, in-game iteration, and packaging. MyHub provides the persistent library around that workflow: import the skill's packaged prototype, keep its description and development status, track follow-up tasks and playtest notes, and make it easy to find again later.

AI tools connected through MyHub's MCP endpoint can list prototypes, inspect their status and history, add tasks or handoff notes, and resume work from the same project record. Community repositories can publish a `myhub-community.json` catalog so their prototypes can be indexed, previewed, and imported from MyHub as well. This makes MyHub a searchable catalog and continuity layer for prototypes produced with the skill; it does not run or replace the skill itself.

MyHub is a single-user application. The desktop app and MCP endpoint listen on loopback only; project data stays on your computer unless you choose to install a community release.

## Features

- Import and install SE2 plugin prototype ZIPs from disk or from a community catalog.
- Keep prototypes created with the [`prototype-engineers` skill](https://github.com/KeenSoftwareHouse/Se2PrototypeHubandSkill/blob/main/prototype-engineers/SKILL.md) indexed with descriptions, progress, tasks, and playtest handoffs.
- Launch several compatible SE2 prototypes together from one selection.
- Track project phase, tasks, progress, and agent handoff notes.
- Connect MCP clients directly to the running desktop app.
- Index community prototypes from public GitHub repositories with previews and release downloads.
- Keep images in community catalogs alongside their prototype descriptions.
- Store application data in `~/.local/share/myhub` on Linux.

## Install on Linux

Download the latest Linux x64 AppImage from the [MyHub Releases page](https://github.com/victormax94/MyHub/releases/latest), then:

```sh
chmod +x MyHub-*.AppImage
./MyHub-*.AppImage
```

Alternatively, install the latest release directly:

```sh
curl -fsSL https://raw.githubusercontent.com/victormax94/MyHub/main/install.sh | sh
```

The script downloads the latest AppImage into `~/.local/bin` and marks it executable. AppImages require FUSE 2 on some distributions. You can also download the file in a browser and run it directly.

## Build from source

Requirements: Node.js 20+, npm, and (for packaging) Linux x64.

```sh
npm ci
npm run build
npm start                 # browser UI at http://127.0.0.1:8765
npm run desktop           # Electron desktop app
npm run desktop:package   # creates release/MyHub-<version>.AppImage
```

MyHub includes a Node runtime in its desktop package. It creates its SQLite database and image directory on first launch. The desktop app can import a local prototype ZIP using **Import prototype**. Imported plugins are executable code: only install packages from sources you trust.

## Connect an MCP client from MyHub

Open the desktop app and choose **MCP setup**. The app serves Streamable HTTP MCP at:

```text
http://127.0.0.1:8765/mcp
```

The desktop app must remain open while the MCP client is connected. Add the endpoint to your client:

### Codex

```sh
codex mcp add myhub --url http://127.0.0.1:8765/mcp
```

### Claude Code

```sh
claude mcp add --transport http myhub http://127.0.0.1:8765/mcp
```

### OpenCode

Add to `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "myhub": {
      "type": "remote",
      "url": "http://127.0.0.1:8765/mcp"
    }
  }
}
```

Reload the client after configuration. The legacy STDIO server remains available with `node dist/cli.js mcp` for setups that prefer process-based MCP.

## What the integrated MCP server is for

The MCP server gives AI clients a shared, persistent view of your MyHub project records. When you switch between Codex, Claude Code, and OpenCode, each connected client can pick up the same project context instead of relying on a chat transcript being copied between tools.

Typical workflows include:

- **Find the right prototype before making changes.** Ask an agent to list projects and inspect a prototype's phase, repository path, tasks, and recent handoff notes.
- **Plan and track implementation work.** Have the agent add tasks for a feature or playtest, update task status as work progresses, or update the project phase. Updates use record revisions to detect edits made by another client; on a conflict, the agent should reload the project or task and retry with its current revision.
- **Resume work in another client or later session.** Ask for the project's handoff snapshot. It summarizes phase, task counts, blockers, the latest note, and the next task. The next agent can read the full project and continue from that context.
- **Record playtest results and decisions.** After a game session, ask the agent to add a handoff note with the outcome, relevant artifact path, next step, author, and optionally the related task. Notes form an append-only history.
- **Coordinate several AI tools without duplicating project state.** An agent can record progress through MCP; another connected client can then read those updates from the same local MyHub database.

For example, you can ask an MCP-connected agent:

> Find my cockpit HUD prototype. Summarize its current status and blockers, then add a task to review the next playtest.

After testing, you can ask:

> Record the playtest outcome in the prototype's handoff notes, mark the ground-controls task complete, and tell me the next open task.

The MCP tools manage project metadata, tasks, and notes. They do not launch the game, install community packages, or browse arbitrary files; use the desktop app for prototype import, community catalogs, and game launch. MyHub must be running for its local HTTP MCP endpoint to be available.

The server exposes these tools:

| Tool | Purpose |
| --- | --- |
| `list_projects`, `get_project` | Find prototypes and inspect project details, tasks, and notes. |
| `create_project`, `update_project` | Register a project or update its title, summary, repository path, or phase. |
| `list_tasks`, `get_task`, `create_task`, `update_task` | Review and maintain project tasks and their status. |
| `add_note` | Append a handoff or playtest note to the project's history. |
| `handoff` | Get a compact snapshot with blockers, recent notes, and the next task. |

## Community catalogs

Open **Community**, enter a public GitHub repository as `owner/repository`, and select **Index repository**. MyHub reads `myhub-community.json` from the default `main` or `master` branch. Entries can include a preview image and a ZIP URL from a GitHub Release. Use **Download and import** to install an entry in the desktop app.

Example `myhub-community.json`:

```json
{
  "schema_version": 1,
  "name": "SE2 Community Prototypes",
  "prototypes": [
    {
      "title": "Example cockpit HUD",
      "summary": "A small in-game HUD experiment.",
      "version": "0.1.0",
      "image": "https://raw.githubusercontent.com/OWNER/REPOSITORY/main/images/cockpit-hud.png",
      "url": "https://github.com/OWNER/REPOSITORY/releases/download/v0.1.0/ExampleHud.zip"
    }
  ]
}
```

Images are ordinary PNG, JPEG, GIF, or WebP files committed to the catalog repository. Link to them using `raw.githubusercontent.com`. Keep release downloads as ZIP assets at GitHub release URLs. The catalog is metadata; MyHub validates entries and uses its existing safe ZIP importer for installation.

## Add images to a community prototype

1. Add image files to your repository, for example `images/preview.png`.
2. Add the raw GitHub image URL to that prototype's `image` field in `myhub-community.json`.
3. Submit the changes in a pull request. After it is merged, MyHub refreshes the catalog when the repository is indexed.

Use screenshots or diagrams you have permission to publish. The catalog supports one preview image per entry.

## Repository and release workflow

This source repository is prepared for public GitHub hosting. Community changes are accepted through pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Maintainers can push a version tag such as `v0.1.0` to trigger the included GitHub Actions workflow. It builds the Linux x64 AppImage and attaches versioned and stable download assets to a GitHub Release. The installer fetches the latest stable AppImage.

## Data and privacy

- SQLite database: `~/.local/share/myhub/myhub.db`.
- The HTTP UI and MCP endpoint bind to `127.0.0.1`; they are not exposed to the LAN.
- Project data remains local. Community catalog metadata and selected release archives are fetched from GitHub when requested.
- Back up the data directory to preserve projects and notes.

## License

MyHub is released under the MIT License. See [LICENSE](LICENSE).
