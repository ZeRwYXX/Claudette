# Configuration

← [Back to README](../README.md) · [Getting started](getting-started.md) · [Feature guide](features.md) · [Build & release](building.md)

Open **Settings** with the gear icon in the title bar or `Ctrl + ,`. Every change is saved to:

```
%APPDATA%\Claudette\settings.json
```

New options added in a later version appear on their own with their default value: your existing settings are never overwritten. The interface is in French, so each section below gives the **French title** you will see in the window.

**Contents**
[Language](#language) ·
[Agent](#agent) ·
[FiveM](#fivem) ·
[Project knowledge](#project-knowledge) ·
[Ollama](#ollama) ·
[Thinking levels](#thinking-levels) ·
[Model chaining](#model-chaining) ·
[System prompt](#system-prompt) ·
[Web search](#web-search) ·
[Chrome automation](#chrome-automation) ·
[Virtual drive](#virtual-drive) ·
[Workspace](#workspace) ·
[Terminal](#terminal) ·
[Security & guard](#security--guard) ·
[Managed processes](#managed-processes) ·
[Monitored services](#monitored-services) ·
[Startup & updates](#startup--updates) ·
[Phone access](#phone-access) ·
[Other keys](#other-keys)

---

## Language

| Key | Default | What it does |
|---|---|---|
| `ui.language` | `en` | Language of the interface and of the AI's answers: `en`, `fr`, `es`, `de`, `it` or `pt`. Changing it in **Settings → Language** reloads the windows (a reply being written is stopped). |

Translations live in `src/i18n/<code>.json`: each file maps the English text to its translation, with `{0}`, `{1}`… for values and `#` for a count. Anything missing from a file simply stays in English, so adding a language is just adding a file and an entry in `src/main/i18n.js`.

## Agent

*Window section: **Agent***

<img src="images/settings-agent.png" alt="Agent settings" width="100%">

| Setting | Key | Default | What it does |
|---|---|---|---|
| Default permissions | `agent.permission` | `auto` | `chat`: answers only. `readonly`: may read and search, never writes. `plan`: read-only, then proposes a step list you run in one click. `ask`: you approve each action. `auto`: edits the workspace without asking; critical commands still need your OK. |
| Max context window | `ollama.contextWindow` | `0` | Tokens kept in the conversation. `0` lets Claudette size it for your GPU. |

> [!TIP]
> New to Claudette? Switch to **ask** for your first sessions to see every action before it runs. The selector under the message box changes it for the current session only.

## FiveM

*Window section: **FiveM***

<img src="images/settings-fivem.png" alt="FiveM settings" width="100%">

| Setting | Key | Default | What it does |
|---|---|---|---|
| Base folder | `fivem.base` | *(empty)* | The folder that contains `server.cfg` and `resources`. Leave it empty if you don't run a server: everything else still works. |
| ZOX resources folder | `fivem.folder` | `[zox]` | Sub-folder of `resources` where new resources, props and shells are created. |
| Blender path | `fivem.blender` | *(auto)* | `blender.exe`. Claudette finds it, or installs Blender and Sollumz for you. |
| SketchUp reader | `fivem.skppy` | *(auto)* | Reader used to import `.skp` files. Bundled. |
| CodeWalker folder | `fivem.codewalkerDir` | *(auto)* | A gen9 CodeWalker build, used to remove real brand badges from vehicles. |
| First shell position | `fivem.underOrigin` | `[2600, 3300, -60]` | Where the first shell is placed under the map (desert, away from water). |

## Project knowledge

*Window section: **Connaissances du projet***

| Setting | Key | Default | What it does |
|---|---|---|---|
| Documentation files | `knowledge.files` | *(none)* | Markdown files read live by the agent (one per line). Point it at your base's README or your own conventions. |

## Ollama

*Window section: **Ollama***

<img src="images/settings-ollama.png" alt="Ollama settings" width="100%">

| Setting | Key | Default | What it does |
|---|---|---|---|
| API address | `ollama.host` | `http://localhost:11434` | Where Ollama listens. |
| Default model | `ollama.defaultModel` | *(set by the wizard)* | Used when the model selector is on a fixed model. **Auto** picks per request. |
| keep_alive | `ollama.keepAlive` | `10m` | How long a model stays in memory after a request. |
| Auto-start | `ollama.autoStart` | `true` | Starts `ollama serve` in the background when a request needs it, and stops it when idle. |
| ollama.exe path | `ollama.exePath` | *(auto)* | Only if Ollama is installed somewhere unusual. |
| Models folder | `ollama.modelsDir` | *(Ollama default)* | Put the models on a bigger disk. The wizard lets you pick it. |

### Big MoE models (llama.cpp)

| Key | Default | What it does |
|---|---|---|
| `moe.auto` | `true` | Lets **Auto** pick an installed MoE model for heavy requests. |
| `moe.ctx` | `0` | Context size. `0` = 32k, reduced on small GPUs. |
| `moe.dir` | *(auto)* | Models folder. Empty = the disk with the most free space. |
| `moe.idleMinutes` | `20` | Unloads the model after this many idle minutes to free RAM. |

### Vision and images

| Key | Default | What it does |
|---|---|---|
| `vision.enabled` / `vision.model` | `true` / `qwen2.5vl:7b` | Reads screenshots and photos you attach. Not needed with Qwen 3.6, which sees images itself. |
| `imagegen.enabled` | `true` | Local image generation (stable-diffusion.cpp) for logos, icons and textures. |
| `imagegen.autoDownload` | `true` | Downloads the image models in the background on first launch. |

## Thinking levels

*Window section: **Niveaux de réflexion***

<img src="images/settings-modes.png" alt="Thinking levels" width="100%">

Four presets, picked from the selector under the message box. Each one sets the temperature, the context, the answer length and an extra instruction. You can edit all of them, and give each its own model.

| Level | French label | Temperature | Context | Max answer | Use it for |
|---|---|---|---|---|---|
| Fast | Rapide | 0.2 | 4k | 1.5k | Quick answers, small fixes |
| Architect | Architecte | 0.55 | 16k | 4k | New systems: plan first, then code |
| Expert | Expert | 0.3 | 16k | 6k | Long, complete code on your own server |
| Strict debugging | Débogage sévère | 0.1 | 16k | 3k | Root cause, ranked issues, minimal fix |

## Model chaining

*Window section: **Chaînage de modèles***

| Key | Default | What it does |
|---|---|---|
| `chain.enabled` | `false` | A small model pre-analyses the request before the main model answers. |
| `chain.draftModel` | `qwen2.5-coder:1.5b` | The small model used for that pre-analysis. |

## System prompt

*Window section: **Prompt système de base***

`baseSystemPrompt` is the base instruction given to the agent on every request: languages and frameworks it should master, code rules, anti-cheat checks, the `powershell` and `webtest` blocks it may produce, and the commands it must never suggest. Edit it to fit your own stack.

## Web search

*Window section: **Recherche web (RAG)***

<img src="images/settings-web.png" alt="Web search settings" width="100%">

| Setting | Key | Default | What it does |
|---|---|---|---|
| Enabled | `web.enabled` | `true` | Global switch for web search. |
| Engine | `web.engine` | `duckduckgo` | `duckduckgo` or `searxng`. |
| SearXNG URL | `web.searxngUrl` | *(empty)* | Your own SearXNG instance. |
| Default mode | `web.chatMode` | `auto` | The **Web** button in the message box: `off`, `auto` (the model decides) or `on`. |
| Region | `web.region` | `fr-fr` | DuckDuckGo region, for example `us-en`. |
| Results per query | `web.maxResults` | `6` | |
| Pages read per answer | `web.maxPages` | `3` | |
| Max characters per page | `web.maxCharsPerPage` | `4000` | |
| HTTP timeout (ms) | `web.timeoutMs` | `12000` | |

## Chrome automation

*Window section: **Chrome / automation***

| Setting | Key | Default | What it does |
|---|---|---|---|
| Enabled | `browser.enabled` | `true` | Lets the agent open pages, take screenshots and run UI tests. Turning it off closes Chrome at once. |
| Headless | `browser.headless` | `true` | Runs without a visible window. |
| Browser | `browser.source` | `local` | `local` uses your Chrome or Edge. `embedded` downloads Chrome for Testing. |
| chrome.exe path | `browser.executablePath` | *(auto)* | |
| Profile folder | `browser.profileDir` | *(app profile)* | A dedicated profile, separate from your personal one. |
| Navigation timeout | `browser.navTimeoutMs` | `30000` | |
| Block downloads | `browser.blockDownloads` | `true` | Pages opened by the agent can't download files. |

## Virtual drive

*Window section: **Lecteur virtuel***

Mounts your server folder as a drive letter so paths stay short and identical everywhere.

| Setting | Key | Default | What it does |
|---|---|---|---|
| Letter | `drive.letter` | `P` | |
| Mode | `drive.mode` | `subst` | `subst` for a local folder, `netuse` for a network share (`\\server\share`). |
| Source | `drive.source` | *(empty)* | The folder or share to mount. |
| Auto-mount | `drive.autoMount` | `false` | Mounts it when Claudette starts. |

## Workspace

*Window section: **Espace de travail***

| Key | Default | What it does |
|---|---|---|
| `workspace.projectRoot` | `P:\` | Starting folder for the file browser and the agent. |
| `workspace.roots` | `["P:\\"]` | The only folders the agent may read and write (one per line). |

## Terminal

*Window section: **Terminal***

| Key | Default | What it does |
|---|---|---|
| `terminal.shell` | `powershell.exe` | Shell used by the integrated terminal. |
| `terminal.startDir` | `P:\` | Folder it opens in. |
| `ui.fontSize` | `14` | Interface font size in pixels. |

## Security & guard

*Window section: **Sécurité & garde-fou***

<img src="images/settings-security.png" alt="Security settings" width="100%">

| Key | Default | What it does |
|---|---|---|
| `security.confirmCritical` | `true` | Critical commands always ask for confirmation, whatever the permission level. |
| `security.allowAgentRun` | `true` | Lets the agent run PowerShell at all. |
| `security.extraBlockedPatterns` | `[]` | Your own forbidden patterns (regex, one per line), on top of the built-in ones. |

The section also has a **Test a command** box: paste a command and see how the guard classifies it before the agent ever tries it.

## Managed processes

*Window section: **Processus gérés***

<img src="images/settings-processes.png" alt="Managed processes" width="100%">

Processes you can start, stop and watch from the **Tools** panel. Two examples ship by default:

```json
{
  "id": "fxserver",
  "name": "FXServer",
  "type": "exe",
  "command": "P:\\server\\FXServer.exe",
  "args": "+exec server.cfg",
  "cwd": "P:\\server-data",
  "autoStart": false,
  "autoRestart": false,
  "stopOnExit": true
}
```

| Field | Meaning |
|---|---|
| `type` | `exe` for a program, `powershell` for a script. |
| `autoStart` | Starts it with Claudette. |
| `autoRestart` | Restarts it if it crashes. |
| `stopOnExit` | Stops it when Claudette closes. |

The second example, **Backup ressources**, zips your `resources` folder into `P:\backups` with a timestamp.

## Monitored services

*Window section: **Services surveillés***

Ports Claudette checks to show what is up: FXServer `30120`, txAdmin `40120`, MariaDB/MySQL `3306` and Ollama `11434` by default. Add your own `{ "name", "host", "port" }` entries.

## Startup & updates

*Window section: **Démarrage & administrateur***

| Setting | Key | Default | What it does |
|---|---|---|---|
| Run as administrator | `runAsAdmin` | `false` | Relaunches Claudette elevated on startup. Needed for some drive and process actions. |
| Automatic updates | `updates.auto` | `true` | Checks this repository's releases on startup. |
| Channel | `updates.channel` | `stable` | `beta` also installs pre-releases. |
| Discord webhook | `discord.webhook` | *(empty)* | Lets you send an Atelier diagram or plan to a Discord channel. |

## Phone access

*Window section: **Accès web (téléphone)***

<img src="images/settings-remote.png" alt="Phone access settings" width="100%">

| Setting | Key | Default | What it does |
|---|---|---|---|
| Enable | `remote.enabled` | `false` | Starts the phone access. |
| Relay address | `remote.relay.url` | *(empty)* | Your own relay, for example `relay.example.com:30000`. Empty = no access from outside your PC. |
| Local port | `remote.port` | `8787` | Port used between Claudette and the relay, on `127.0.0.1` only. |

How the phone access works:

1. Claudette opens an **outgoing** secure connection to your relay. Nothing is opened on your router or your local network.
2. You scan the **QR code** shown in this section once. It pairs your phone; the relay only knows a hash of the key.
3. The phone then asks for your **PIN** code. You can generate a new PIN or disconnect every device from this section.
4. On the phone, use *Install app* (iPhone: *Share → Add to Home Screen*) to get a full-screen app.

> [!IMPORTANT]
> The relay server is not part of this repository. You need to host your own and enter its address here.

## Other keys

| Key | Default | What it does |
|---|---|---|
| `pc.enabled` | `false` | Lets the agent see your screens and use the mouse and keyboard. Also switchable from the right panel. |
| `activeMode` | `rapide` | The thinking level selected at startup. |
