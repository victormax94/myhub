# MyHub

**MyHub is a local desktop hub for playable Space Engineers 2 prototypes and ongoing projects.** It keeps project status, tasks, handoff notes, images, and community catalogs in one place. Its MCP server lets Codex, Claude Code, OpenCode, and other MCP clients read and update the same workspace.

MyHub is a single-user application. The desktop app and MCP endpoint listen on loopback only; project data stays on your computer unless you choose to install a community release.

## Features

- Import and install SE2 plugin prototype ZIPs from disk or from a community catalog.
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

Alternatively, use the installer script after the public repository and its first release are available:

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
npm run desktop:package   # release/MyHub-0.1.0.AppImage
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
3. Commit and push the changes. MyHub refreshes the catalog when the repository is indexed.

Use screenshots or diagrams you have permission to publish. The catalog supports one preview image per entry.

## Repository and release workflow

This source repository is prepared for public GitHub hosting. After creating `victormax94/MyHub` as a public repository and pushing the `main` branch, push a `v*` tag (for example `v0.1.0`). GitHub Actions builds the Linux x64 AppImage and attaches it to a GitHub Release. The installer and README download links then point to the published release.

## Data and privacy

- SQLite database: `~/.local/share/myhub/myhub.db`.
- The HTTP UI and MCP endpoint bind to `127.0.0.1`; they are not exposed to the LAN.
- Project data remains local. Community catalog metadata and selected release archives are fetched from GitHub when requested.
- Back up the data directory to preserve projects and notes.

## License

MyHub is released under the MIT License. See [LICENSE](LICENSE).
