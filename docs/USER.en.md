# Forma Agent for Windows

## Installation

1. Download **Forma-Agent-Setup-Version-x64.exe** and compare its SHA-256 checksum with **SHA256SUMS.txt**. Run Get-FileHash -Algorithm SHA256 in PowerShell with the path to your download.
2. Run the installer, choose Russian or English for the wizard, and confirm the installation folder. The wizard creates desktop and Start menu shortcuts. You can install for your current account without administrator privileges. Windows may show a publisher prompt for releases without an Authenticode signature.
3. The app opens in Russian on first launch and shows the detected Windows language. Use **RU / EN** in the header or **Settings → Preferences**. Changes apply immediately and are saved.
4. Enter your API key and open the workspace. You can also set up your connection later under **Settings → API**.

The package includes Electron, Node.js, and MinGit. Commands use Windows PowerShell, which ships with Windows. The application runs without developer tools. Packages support 64-bit Windows and are tested on Windows 11.

Put **Forma-Agent-Portable-Version-x64.exe** in a writable folder. It stores its profile in **Forma Agent Data** next to the EXE. The original Windows account can decrypt stored keys. Enter keys again if you move the profile to another machine. Replace the EXE to update the portable edition.

## API

Open **API settings** to change the URL, model, or protocol. Enter your key or specify the name of an environment variable. Leave the key blank if the server allows requests without authentication. **Import configuration** reads settings from a config.toml file. Windows encrypts keys you enter manually.

**Check connection** requests the model list or a short reply, depending on your connection.

## Goals, workers, and continuation

- **New goal** runs up to 12 steps per run. The agent continues after intermediate results and pauses when it reaches the limit or needs input. You can add guidance, pause or stop an active goal.
- **New worker** handles a separate assignment in the parent workspace and returns its report automatically. Open the worker chat to give it another assignment using its existing history. With tools enabled, the parent agent can propose starting a worker for you to approve. Up to three API requests can run simultaneously.
- **Continue in a new chat** transfers a compact context, the goal, and its worker conversations. The earlier chat remains in history. Let active work finish or pause it before moving it.
- Unfinished goals and assignments remain available after restarting the app. Select **Resume** to continue with your configured API.

## Tasks, context, and costs

- Create a task in **Agent** and send a request. Use the right panel to override the response language or select **Interface language** for future replies. Enable **Tools** to let the model propose file, Git, terminal, browser and MCP actions.
- Open a project folder before starting a project task. The current empty task picks up the folder. If the conversation already started, open a different folder and create a new task to switch projects.
- Review proposed tool arguments before choosing **Allow once**. The model sees a declined tool action as a tool result.
- The app shortens older messages as the context approaches its limit. **Compress history** previews an excerpt and enables forced compression for subsequent calls. The task keeps the full conversation.
- Enter input, output and optional cached rates in USD per million tokens. The report uses token counts returned by the provider. The budget uses a conservative estimate before each request. Unreported past costs prevent reliable enforcement of the lifetime limit. The input rate is also used for cached input when the cached rate is blank.

## Tools

| Area | Operations |
| --- | --- |
| Files | Browse folders, create files and folders, edit UTF-8 files up to 1 MiB, rename or move a file, or send it to the Recycle Bin. Ctrl+S saves the editor. Reopen files that changed on disk. |
| Terminal | Run Windows PowerShell in the project folder, see output as it arrives, and stop commands. Each command runs in a new process. |
| Git | Status, history, diffs, staging, commits, branches, fetch, pull, and push. Configure the Git remote and access for network operations. |
| MCP | Local stdio processes, Streamable HTTP, and SSE. List tools, inspect input schemas, and supply JSON arguments. For a JavaScript server, use node and a JSON array containing the script path. Third-party tools can need their own dependencies or credentials. |
| Browser | Open an HTTP(S) page in a separate window. Read text, click elements, fill fields by CSS selector, and save PNG screenshots. |

## Troubleshooting

- **Provider refused the connection.** Check the key, model, URL and protocol. HTTP 401 with a client rejection message indicates the provider restricts this client. Use a provider-authorized connection method or another source, such as a local OpenAI-compatible model server.
- **Profile damaged or keys unavailable.** The app recovers the last usable backup if available and renames the damaged file. **Settings → Diagnostics and recovery** shows versions and encryption availability. The report contains versions and error codes. Resetting deletes stored keys and restores defaults while retaining tasks and billing history.
- **Updates.** In the installed edition, open **Settings → Updates** and save the HTTPS directory hosting latest.yml, the installer and its .blockmap. For GitHub Releases, use https://github.com/OWNER/REPOSITORY/releases/latest/download. Check for an update, download it and install it. If no feed is configured, run the new installer manually.
- **Uninstall.** Use **Windows Settings → Apps → Installed apps → Forma Agent → Uninstall**. Windows removes the app and shortcuts. To also remove user data afterward, delete **%APPDATA%\Forma Agent** or the portable **Forma Agent Data** folder.

[OpenAI API](https://platform.openai.com/docs/api-reference/responses) · [AgentRouter](https://agentrouter.org/docs/codex.html) · [MCP](https://modelcontextprotocol.io/)
