# Forma Agent development

## Build and test

On Windows x64, install Node.js 22.12 or later with npm. Run these commands from the project root.

    npm ci
    npm run prepare:assets
    npm run check
    npm test
    npm run test:desktop
    npm run build
    npm run test:installer

The first preparation downloads the pinned MinGit release and verifies SHA-256. The build packages Electron and application dependencies, produces the graphical NSIS installer and portable EXE, and generates the installer block map, HTTPS update manifest, and SHA-256 checksums. Windows PowerShell is used at runtime. Development runs with npm start.

The automated desktop and installer tests need a Windows desktop and an account without another Forma Agent installation. They use temporary profiles and a loopback protocol fixture. Playwright substitutes the selection returned by the native folder dialog so that the remainder of the workflow runs against real files. If FORMA_PREVIOUS_INSTALLER points to a compatible earlier installer, the installer suite checks a real upgrade from that version. Otherwise it verifies installation, HTTPS update metadata and the current-version response. The suite launches the portable EXE and verifies its profile next to the executable. PowerShell 7 generates a one-use certificate for the HTTPS feed test.

npm run test:live uses OPENAI_API_KEY and AGENTROUTER_API_KEY from the environment. It connects directly to OpenAI and uses the installed official Codex CLI for AgentRouter. Model overrides are listed in .env.example. To test config import and a live reply in the UI, set FORMA_AGENTROUTER_TEST_CONFIG to an AgentRouter TOML configuration and run node test/live-agentrouter.js with the path to the packaged EXE. The tests print sanitized results. A successful generation can incur API charges.

## Architecture

- Electron’s main process owns API calls, secure storage, local tools, updates, and the isolated browser window. The sandboxed renderer uses an allowlisted IPC bridge. It receives model output and reports errors using identifiers and the selected dictionary.
- src/main/core.js stores the versioned profile and last usable backup in app userData. API and MCP credentials live in credentials.dat, encrypted by Electron safeStorage on Windows.
- src/main/provider.js supports streaming Responses and Chat Completions, normalizes provider usage, and limits the size of HTTP responses.
- src/main/agent.js prepares context and runs up to three requests in parallel. The shared budget accounts for active reservations. The approval queue presents one action at a time.
- src/main/workflows.js persists goals and workers, delivers reports to a parent chat, and transfers work to a continuation. src/main/codex.js accepts structured API tool proposals through the installed CLI. The spending cap requires a direct API with an output token limit.
- src/main/workspace.js operates on checked workspace-relative paths, protects revisions, and supervises PowerShell and bundled Git. src/main/mcp.js uses the Model Context Protocol SDK and src/main/browser.js uses a separate sandboxed Chromium window.
- locales/ru.json and locales/en.json contain UI text. npm run check verifies key parity, placeholders, and referenced labels and errors. Technical output from Git, PowerShell, remote web pages and MCP servers is shown as returned by those systems.

## GitHub release

1. Push the source to a GitHub repository. Set the package and lockfile version together and tag the revision as v<version>.
2. The Windows release workflow builds and tests the release, uploads a workflow artifact, and creates a **draft** GitHub release on tag builds. Review the checksums and publish the draft when ready.
3. Upload the installer and its .blockmap, portable EXE, latest.yml, and SHA256SUMS.txt together. The workflow embeds the repository’s HTTPS Latest Release download URL. A local build leaves the feed blank unless FORMA_UPDATE_URL is set.
4. For public production distribution, configure Authenticode signing in electron-builder. Set Windows signing credentials in your private build environment. When pinning a publisher for signed updates, include publisherName in app-update.yml.

The MinGit distribution and its component notices are included in the package. Its corresponding upstream source and release links are provided below. Inter’s license accompanies the fonts. Electron packages carry Electron and Chromium notices.

[MinGit release and source](https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.2) · [Git for Windows packaging source](https://github.com/git-for-windows/build-extra) · [Electron](https://github.com/electron/electron) · [Inter](https://github.com/rsms/inter)
