# Feature guide

← [Back to README](../README.md) · [Getting started](getting-started.md) · [Configuration](configuration.md) · [Build & release](building.md)

**Contents**
[Code space & the agent](#code-space--the-agent) ·
[FiveM modes](#fivem-modes) ·
[Chat space & assistants](#chat-space--assistants) ·
[Atelier](#atelier) ·
[Panels](#panels) ·
[Models & thinking levels](#models--thinking-levels) ·
[Safety](#safety) ·
[PC control](#pc-control) ·
[Phone access](#phone-access)

---

## Code space & the agent

The **Code** space (`</>` in the title bar) is where the agent works on your server. Describe what you want; it explores, plans, acts and reports.

<img src="images/code-home.png" alt="Code space" width="100%">

### What the agent can do

| Group | Tools |
|---|---|
| **Files** | `list_dir`, `read_file`, `search_files`, `write_file`, `edit_file`, `copy_file`, `open_path`, `read_docs` (your base documentation) |
| **System** | `run_powershell` (through the guard), `start_program`, `download_file`, `extract_archive` |
| **Web** | `web_search`, `fetch_url`, `check_url`, `page_screenshot`, and Chrome UI tests (`webtest` blocks) |
| **Images** | `resize_image`, `set_server_icon` (checks and sets your 96×96 server icon), image generation and editing |
| **FiveM** | `fivem_create_resource`, `fivem_create_prop`, `fivem_ai_prop`, `fivem_check_prop`, `fivem_create_shell`, `fivem_probe_building`, `fivem_open_building`, `fivem_vehicle_analyze`, `fivem_vehicle_import`, `fivem_vehicle_debadge`, `fivem_vehicle_check` |
| **PC** | `screen_list`, `screen_look`, `screen_find`, `screen_click`, mouse and keyboard actions (only when PC control is on) |

### How a run looks

1. You send a request. Attach files or images with **+**, or drop them on the message box.
2. The agent reads what it needs (`server.cfg`, neighbouring resources, your docs) to follow your conventions.
3. Each action shows up as a card with the diff or the command. In **Ask** mode you approve it first; in **Auto** (the default) only critical commands wait for you.
4. Files it creates or edits appear in **Results** (right panel). A bar under the answer lets you **Restore** them all.
5. While it works, you can queue another message, steer it or stop it (`Esc`).
6. Once an action is decided, its card folds into a single line with its `+added −removed` count. Click it to see the diff again.

<img src="images/conversation.png" alt="A finished run: grouped tool calls, folded edits and a formatted answer" width="100%">

### Reading answers

Answers are laid out for reading, not just dumped as text:

- **Markdown**: clear headings, spaced lists, light tables, quotes and `inline code` in a warm accent.
- **Code blocks** are always shown, with their language, a **Copy** button (it says *Copied*), **Save** and, for PowerShell, **Run**. Blocks longer than 16 lines fold behind a fade with *Show the N lines*.
- **Tool calls** sit on a thin timeline (*Read 2 files, listed 1 folder ›*): open it to see each call, its target and its output.

<img src="images/code-blocks.png" alt="Table, highlighted Lua block, quote and checklist" width="100%">

### Reviewing a change

Every edit shows as a real unified diff: line numbers on both sides, added lines in green, removed lines in red, and unchanged lines folded to three lines of context. The header gives the file and the exact `+added −removed` count. You approve, refuse or *always allow* from the card.

<img src="images/diff-review.png" alt="Edit card with a line-numbered diff, waiting for approval" width="100%">

### Plan mode

Pick **Plan** in the permission menu (or type `/plan`) when you want to see the approach before anything changes. The agent explores in read-only, posts its step list and a short summary of the files it will touch, then stops. A bar under the answer lets you:

- **Run this plan**: the agent switches to Auto and carries out the steps, ticking them off as it goes.
- **Run with approval**: same, but in Ask mode, so you approve each edit.
- **Edit the plan**: type what to change and it plans again.

<img src="images/plan-mode.png" alt="Plan mode: the plan is ready, nothing has changed yet" width="100%">

### Slash commands and `@` mentions

Type `/` at the start of a message to open the command menu. Use the arrow keys, then `Enter` or `Tab`.

| Command | What it does |
|---|---|
| `/new`, `/clear` | Start a fresh session |
| `/plan` | Switch to Plan mode |
| `/perm <level>` | Chat, read-only, plan, ask or auto |
| `/model <name>`, `/mode <level>` | Pick the model or the thinking level |
| `/web off\|auto\|on` | Web search for the next messages |
| `/fivem <mode>`, `/3d` | Switch FiveM mode, or 3D AI |
| `/pause` | Pause or resume the current run |
| `/terminal`, `/atelier`, `/files`, `/tools` | Open a panel |
| `/models`, `/settings`, `/report`, `/help` | Model manager, settings, send the log, list commands |

Type `@` anywhere to search your FiveM base and workspace by file name (or by path, if you type a `/`). The chosen file is attached to the message, so the agent reads it without having to look for it. Folders work too.

<img src="images/slash-commands.png" alt="Slash command menu" width="49%"> <img src="images/mentions.png" alt="@ file mentions" width="49%">

### Long conversations

When a conversation no longer fits in the model's context, the oldest messages are **summarised** by your smallest local model instead of being dropped. The summary (requests, decisions, files touched, what's left) stays in the agent's instructions, so it keeps track of earlier work.

<img src="images/code-answer.png" alt="Agent answer in the Code space" width="100%">

### Suggestions to try

- *"Analyse the server events of my `zox_` resources and flag those that don't check source, distance, permission or amount. Fix the worst ones."*
- *"Here's an error from my FXServer console, find the cause in the files and fix it:"* followed by the error.
- *"Check the `load_server_icon` line in my server.cfg and that the image is 96×96."*

## FiveM modes

Click **FiveM** in the message box to show the modes. Each one gives the agent dedicated tools and instructions, and changes the suggestions on the home screen.

<table>
  <tr>
    <td><img src="images/fivem-scripts.png" alt="Scripts mode"><br><b>Scripts</b></td>
    <td><img src="images/fivem-vehicles.png" alt="Vehicles mode"><br><b>Vehicles</b></td>
  </tr>
</table>

### Scripts

Complete ESX / ZOX resources: `fxmanifest.lua`, `config.lua`, client, a server side that validates everything, `sql/install.sql` (run automatically on first start) and the `ensure` line in `server.cfg`.

The agent knows the ZOX APIs (`Zox.menu`, `Zox.notify`, `Zox.callback`, `Zox.rateLimit`, `zox_target`, `zox_economy`, `zox_3dtext`, `zox_phone` apps…) and a list of functions that **don't** exist, so it doesn't invent them. A static checker reviews every file the agent writes (Lua syntax, SQL queries, manifests, client functions used in server scripts and the reverse, ESX functions that don't exist) and the agent must fix what it finds before it reports back.

### Props

Drop a 3D model (`.skp`, `.obj`, `.fbx`, `.stl`, `.glb`, `.ply`, `.dae`, `.blend`). Blender and Sollumz convert it in the background into a streamed prop with collision, placed in your resources folder and added to `server.cfg`. The agent checks for real brand logos and gives you the prop name to spawn it.

### Mapping

Opens a GTA building: the entrances are cut in the model and in the collisions, then the agent builds the interior and gives you the coordinates to teleport there.

### Vehicles

Add-on, single-player DLC (`dlc.rpf`) or replacement. Claudette reads the archive, converts it to a FiveM add-on (sounds and tuning parts included), offers to remove real brand badges, installs it and gives you the spawn name for `/car`.

### Shell

A custom interior (garage, house, flat, lab…) built under the map, far from water, with teleport access from the entry point.

### 3D AI

Text → 3D or image → 3D on your own GPU with Hunyuan3D-2: a detailed shape with a painted texture, as a `.glb` ready for Blender or a prop.

## Chat space & assistants

The **Chat** space (💬) is for everyday help, outside your server.

<img src="images/chat-home.png" alt="Chat space" width="100%">

| Assistant | What it does |
|---|---|
| **Assistant** | General questions, writing, advice, image analysis, exact calculations. |
| **English translation** | Returns only the translation, in one block ready to copy. Ask *"more formal"* or *"shorter"* to refine it. |
| **Discord announcements** | Uses all of Discord's markdown (titles, sub-text, spoilers, masked links), mentions and exact `<t:…:F>` / `<t:…:R>` timestamps computed by the app. |

<img src="images/chat-discord.png" alt="Discord announcement assistant" width="100%">

Each assistant has a **memo** of things to remember about you (your server's role IDs, your translation preferences…). Tick the memo pill in the message box to use it. When you mention a change, the assistant can update its memo itself.

You can **edit** the built-in assistants, **reset** them, or **create your own** with its instructions, icon and memo.

Assistants never calculate or retype text by heart: they call exact tools for maths, dates and text transforms (uppercase, slug, base64…), so an e-mail address or a key is never mistyped.

## Atelier

The **Atelier** (network icon in the title bar) is a live board next to the conversation. The AI draws flowcharts, step lists, notes and full infographics there while it works, and can restyle the board on request. You can export a diagram, or send it to a Discord channel with a webhook.

<img src="images/atelier.png" alt="Atelier panel" width="100%">

## Panels

The title bar opens panels on the right side of the window.

| Panel | What it does |
|---|---|
| **Overview** | Environment, context usage, connectors and the **Results** list. |
| **Terminal** (`Ctrl + \``) | A real PowerShell terminal, starting in your project folder. |
| **Console** | Claudette's live log. A red dot appears when there's an error. |
| **Preview** | A browser to look at web pages and NUI interfaces. |
| **Web & Chrome** | Web search sources and the Chrome automation state. |
| **Files** | Browse the allowed folders and open files. |
| **Tools** | The virtual drive, your managed processes (FXServer, backups…) and the monitored network services. |

<table>
  <tr>
    <td><img src="images/tools.png" alt="Tools panel"><br><b>Tools</b></td>
    <td><img src="images/terminal.png" alt="Terminal"><br><b>Terminal</b></td>
  </tr>
</table>

The left sidebar also has **RP snippets** (ready-made code blocks) and a **Search** across your sessions.

## Models & thinking levels

Under the message box:

- **Model**: **Auto** picks the model for each request. Everyday work (questions, scripts, fixes, announcements) goes to the fastest strong model, usually Qwen 3.6 35B. MoE models are kept for heavy jobs: the Architect and Strict debugging levels, security audits, refactors and very long requests. You can also force one.
- **Thinking level**: Fast, Architect, Expert or Strict debugging. See [Configuration → Thinking levels](configuration.md#thinking-levels).
- **Permissions** (Code space): Chat only, Read-only, Plan, Ask or Auto, for this session.

Large MoE models run through llama.cpp, with the experts in RAM and the dense part on your GPU. Claudette measures your hardware and sets the context and offload for you, then unloads the model after 20 idle minutes.

### Measured speed

Same three requests on every model (RTX 3060 12 GB, 64 GB RAM, model already loaded):

| Model | Tokens/s | Discord announcement | ESX server script |
|---|---|---|---|
| Qwen 3.5 2B | ~103 | 3 s | – |
| Qwen 3.6 35B-A3B (coding) | ~47 | 11 s | 23 s |
| Qwen 3 14B | ~32 | 21 s | 8 s (wrong server-side position check) |
| GLM 4.5 Air 106B (MoE) | ~6 | 55 s | 34 s |
| gpt-oss 120B (MoE) | ~7 | 66 s | 109 s (the most thorough script) |

Qwen 3.6 gives answers close to the MoE models in a fraction of the time, which is why Auto uses it by default.

## Safety

| Layer | What it does |
|---|---|
| **Permissions** | Chat, read-only, plan, ask or auto, set per session. |
| **Guard** | Every command is classified before it runs. Critical ones always need your OK. Patterns that touch System32, HKLM, Windows Defender, the firewall or disk formatting are blocked. Add your own in Settings. |
| **Allowed roots** | The agent only reads and writes inside the folders you list. |
| **Checkpoints** | A copy of each file is saved before it's edited. Restore a whole answer in one click. Snapshots older than 30 days are cleaned up. |
| **Isolated Atelier** | Code the AI writes for the Atelier runs in a sandboxed frame with no network and no access to the app. |

## PC control

Off by default. When you turn it on (right panel or `pc.enabled`), the agent can list your screens, look at them, find elements, click, type and scroll. A small overlay shows what it's doing. Useful to drive tools that have no command line, such as CodeWalker.

## Phone access

Follow and steer Claudette from your phone: conversations, agent runs, approvals, assistants and a view of your PC screen. It goes through a relay **you host**, over HTTPS, protected by a QR code pairing and your PIN. Setup is described in [Configuration → Phone access](configuration.md#phone-access).
