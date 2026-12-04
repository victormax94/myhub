# Contributing to MyHub

Thanks for helping improve MyHub. Contributions are reviewed and merged through pull requests.

## Before you start

- For a substantial change, open an issue first to discuss the approach.
- Check existing issues and pull requests to avoid duplicate work.
- Keep changes focused and explain the user problem they solve.

## Pull request workflow

1. Fork the repository and create a topic branch from `main`.
2. Install dependencies with `npm ci` and make your changes.
3. Run `npm test` and report the result in your pull request. For UI changes, include screenshots when useful.
4. Push your branch to your fork and open a pull request against `victormax94/myhub:main`.
5. Address review feedback in follow-up commits on the same branch. Do not push directly to `main`.

Pull requests need maintainer review and passing validation before merge. Maintainers may ask for changes or close work that is outside MyHub's scope.

## Project conventions

- Keep MyHub general-purpose; do not add personal project data, local paths, private files, game binaries, or user databases.
- Do not commit generated output, dependencies, secrets, or executable prototype packages.
- Preserve the loopback-only behavior of the desktop UI and MCP service unless a change is discussed and reviewed as a security-sensitive design change.
- Update documentation when changing user-facing behavior, setup, MCP tools, or catalog formats.
- Keep dependencies and changes minimal, and follow the existing TypeScript and JavaScript style.

## Local checks

```sh
npm ci
npm test
```

To package the Linux desktop app locally, run `npm run desktop:package` on Linux x64.
