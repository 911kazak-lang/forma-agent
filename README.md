<p align="center"><img src="docs/assets/forma-icon.png" width="76" height="76" alt=""></p>
<h1 align="center">Forma Agent</h1>
<p align="center">An open-source Windows workspace for AI goals, parallel workers, and project tools.</p>
<p align="center">
  <a href="https://github.com/911kazak-lang/forma-agent/releases/latest"><strong>Download for Windows x64</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a>
</p>

![Forma Agent showing a completed goal, two worker reports, and an option to continue in a new chat](docs/assets/forma-workspace.png)

Connect Forma to your own model API. Give it a goal, delegate independent work, and pick up a task in a new chat with its progress in view.

## Features

| Workflow | What you can do |
| --- | --- |
| **Goals** | Set an objective and a step limit of up to 12 per run. The agent can continue after an intermediate result. Give it more guidance as it works, pause, stop, or resume. |
| **Parallel workers** | Give each worker a focused assignment in the parent chat’s workspace. Reports return to the parent chat. Open a worker’s own thread for follow-up work that uses its history. |
| **Chat continuation** | Carry a compact checkpoint, goal state, and worker links into a new chat. Reopen the source chat from the checkpoint and resume unfinished work after an app restart. |
| **API connection** | Use a compatible hosted or local Responses or Chat Completions API. Configure the URL and model, validate the connection, and choose a model from the available list when the endpoint supplies one. Enter a key, use an environment variable, or import supported settings from TOML. |
| **Context and usage** | Set a context limit and compress older history locally while keeping the original conversation. Inspect provider-reported input, cached input, and output tokens. Estimate costs from your rates and set a spending cap on direct API connections. |
| **Local profiles** | Keep chats, settings, and usage records on your PC. Windows encrypts API and MCP keys saved in the app. Diagnostics show the app version, workspace status, and encryption availability. Profile recovery can restore the last usable copy. |
| **Desktop editions** | Install with desktop and Start menu shortcuts or run the portable EXE with a profile beside it. The installed edition supports updates from an HTTPS release feed. Interface language and agent reply language can be set independently. |

### Project tools

Use the tools directly in Forma or enable them for a task. When an action requires approval, review its arguments before letting it run.

- **Files** Browse folders, create and edit text files, rename or move items, and send them to the recycle bin. The editor checks disk revisions before saving.
- **PowerShell** Run commands in the workspace, watch output stream in, and stop a command from the terminal panel.
- **Git** Review the status, log, and diffs. Stage changes, commit, work with branches, and fetch, pull, or push with your Git credentials.
- **MCP** Connect stdio, Streamable HTTP, and SSE servers. Inspect tool schemas and invoke tools with JSON arguments.
- **Browser** Open a page in a separate window, read text, interact with fields by selector, and save a screenshot as PNG.

## How it works

1. **Prepare the context.** Forma assembles the prompt, relevant history, and enabled tool descriptions on your PC. When history runs past the context limit, the app shortens older messages locally.
2. **Call the model.** Forma sends the request to the configured API and streams the response. A supported connection can use the installed Codex CLI with an API key.
3. **Apply approved actions.** Forma validates proposed tool calls, shows approvals one at a time, and returns tool results to the model. Goal runs and workers share a limit of three simultaneous requests.
4. **Save progress.** Forma records the response, available token counts, and the state of goals and workers in the local profile. You can return to the task or carry its checkpoint into a new chat.

## Quick start

### 1. Get the Windows build

Open [the latest GitHub release][release]. Use 64-bit Windows. Forma bundles Electron, Node.js, and MinGit and uses Windows PowerShell.

- **Installer.** Download `Forma-Agent-Setup-1.1.0-x64.exe`, run it, choose English in the setup dialog, and start Forma Agent from the Start menu.
- **Portable.** Download `Forma-Agent-Portable-1.1.0-x64.exe`, place it in a writable folder, and run it. Forma creates a `Forma Agent Data` folder next to the EXE.

To verify a download, compare the hash with the matching line in `SHA256SUMS.txt` from the release. Substitute the portable filename to verify that edition.

```powershell
Get-FileHash .\Forma-Agent-Setup-1.1.0-x64.exe -Algorithm SHA256
```

### 2. Connect your API

1. Choose **EN** on the welcome screen and enter your API key. To configure it later, open **Settings → API**.
2. Expand **API settings**. Enter the provider’s API base URL, model name, and protocol. You can also name a Windows environment variable containing your key or import supported values from `config.toml`. For a connection that uses Codex CLI, install the CLI and set its path in the API form if needed.
3. Select **Check connection**, then save. Forma tests the endpoint with a model list or a short response, depending on the connection.

The examples use placeholder settings. [TOML example](examples/api-config.example.toml) · [Endpoint and MCP examples](examples/providers.json)

### 3. Start work

Pick a project folder and send a message in **Agent** or choose **New goal**. Add workers for independent checks. After a goal or worker is finished or paused, **Continue in a new chat** carries the work forward.

For installed-app updates, open **Settings → Updates**. Use `https://github.com/911kazak-lang/forma-agent/releases/latest/download` as the HTTPS feed. [Full user guide](docs/USER.en.md)

## Build from source

On Windows, use Node.js 22.12 or newer with npm. From the project folder, run

```powershell
npm ci
npm run check
npm test
npm start
```

Run `npm run build` to generate the installer, portable EXE, release manifest, block map, and checksums. [Build, test, and release guide](docs/DEVELOPMENT.en.md)

## License

Forma Agent is released under the MIT license. [License](LICENSE)

[release]: https://github.com/911kazak-lang/forma-agent/releases/latest
