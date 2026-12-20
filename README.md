<p align="center">
  <img src="docs/assets/banner.svg" alt="Claudette, your local AI coding agent" width="100%">
</p>

<p align="center">
  <a href="https://github.com/ZeRwYXX/Claudette/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ZeRwYXX/Claudette?style=for-the-badge&color=d97757&labelColor=1a1918"></a>
  <a href="https://github.com/ZeRwYXX/Claudette/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/ZeRwYXX/Claudette/total?style=for-the-badge&color=d97757&labelColor=1a1918"></a>
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-d97757?style=for-the-badge&labelColor=1a1918">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-d97757?style=for-the-badge&labelColor=1a1918"></a>
</p>

<p align="center">
  <b>A local AI agent that actually works on your files.</b><br>
  It reads your project, plans, edits and fixes code, runs commands and checks the result.<br>
  Everything runs on your own GPU. <i>Optimised for FiveM.</i>
</p>

<p align="center">
  <a href="#-download">Download</a> ·
  <a href="#-features">Features</a> ·
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/features.md">Feature guide</a> ·
  <a href="docs/building.md">Build &amp; release</a>
</p>

<br>

<p align="center">
  <img src="docs/images/code-answer.png" alt="Claudette's coding agent at work" width="100%">
</p>

---

## ✦ Why Claudette

Most AI chat tools give you a snippet and leave the rest to you. Claudette is an **agent**: it opens your `server.cfg`, searches your resources, edits the files, runs PowerShell, checks the result and tells you what it changed. It runs **locally** through Ollama and llama.cpp, so your code never goes to a cloud service.

Use it like any coding agent, on any project: scripts, web apps, tools, config files.

**Optimised for FiveM.** On top of that, it ships with a FiveM toolkit: it knows **ESX Legacy**, ox_lib and the **ZOX** library, checks Lua for client/server mix-ups, and has dedicated modes for props, interiors, shells and vehicles. If you don't run a FiveM server, simply leave FiveM mode off.

| | |
|---|---|
| 🧠 **Local models** | Qwen 3.6, Qwen 3, Qwen 2.5-VL and big MoE models (GLM 4.5 Air, gpt-oss 120B) tuned to your GPU and RAM. |
| 🛠️ **Real agent** | Reads, searches, edits and creates files, runs commands, browses the web and drives Chrome for UI tests. |
| 🎮 **Optimised for FiveM** | Full resources, props from SketchUp/OBJ/FBX, GTA building interiors, custom shells, add-on vehicles. |
| 🛡️ **Guard rails** | Five permission levels including a Plan mode, a command guard that blocks dangerous patterns, and a checkpoint for every edit. |
| 🖥️ **Control center** | Terminal, file browser, process manager for FXServer and backups, network checks, virtual drive. |
| 📱 **Phone access** | Pair your phone with a QR code and a PIN, and follow or approve the agent from anywhere. |
| 🌍 **Six languages** | English by default, plus Français, Español, Deutsch, Italiano and Português. The AI answers in the language you pick. |

---

## ⬇ Download

Grab the latest version from the **[Releases page](https://github.com/ZeRwYXX/Claudette/releases/latest)**.

| File | Use it when |
|---|---|
| `Claudette-Setup-x.y.z.exe` | You want a normal install with a Start menu entry. **Recommended.** |
| `Claudette-Installateur-x.y.z.msi` | You deploy with MSI tools or prefer a silent install. |
| `Claudette-Portable-x.y.z.exe` | You want to run it from a folder or a USB stick, with no install. |

Claudette updates itself from this repository's releases. See [how auto-updates work](docs/building.md#how-auto-updates-work).

> [!NOTE]
> The interface is in French. This documentation is in English and shows the French labels where you need them.

---

## ✦ Features

### A coding agent for your projects

Ask in plain words. The agent explores your base, plans, edits the files and reports what changed in the **Results** panel. Every edit gets a checkpoint you can roll back.

- **Plan mode**: the agent proposes a step list first, you run it in one click.
- **A reading-first interface**: warm dark theme, real Markdown, highlighted code blocks with copy and fold, and line-numbered diffs for every edit.
- **`/` commands** for everything (model, permissions, web, FiveM mode, panels) and **`@` mentions** to attach any file of your base.
- **Long sessions** keep their memory: old messages are summarised, not dropped.

<p align="center"><img src="docs/images/code-home.png" alt="Code space home with suggestions" width="100%"></p>

### Optimised for FiveM

One click switches the agent into a specialised mode, each with its own tools and instructions.

| Mode | What it does |
|---|---|
| **Scripts** | Complete resources: `fxmanifest.lua`, config, client, secured server, SQL, and the `ensure` line in `server.cfg`. |
| **Props** | A 3D model (`.skp`, `.obj`, `.fbx`, `.stl`, `.glb`, `.blend`…) becomes a streamed prop with collision. |
| **Mapping** | Opens a GTA building (cuts the entrances in the model and collisions) and builds its interior. |
| **Vehicles** | Add-on, single-player DLC (`dlc.rpf`) or replacement, converted for FiveM, with real brand logos removed. |
| **Shell** | A custom interior placed under the map (garage, house, lab…), reached by teleport. |
| **3D AI** | Text or image to a textured `.glb`, generated on your GPU with Hunyuan3D-2. |

<table>
  <tr>
    <td><img src="docs/images/fivem-scripts.png" alt="FiveM Scripts mode"></td>
    <td><img src="docs/images/fivem-vehicles.png" alt="FiveM Vehicles mode"></td>
  </tr>
</table>

### Chat assistants

The **Chat** space holds everyday assistants, each with its own instructions and a memo of things to remember about you. You can edit them or create your own.

- **Assistant**: general questions, writing, image analysis, exact calculations.
- **English translation**: returns only the translation, ready to copy.
- **Discord announcements**: full Discord markdown, mentions and exact `<t:…>` timestamps.

<p align="center"><img src="docs/images/chat-discord.png" alt="Discord announcement assistant" width="100%"></p>

### Atelier, terminal and tools

The **Atelier** draws live diagrams and infographics while the AI works. Next to it you get a real terminal, a file browser, and a tools panel for the virtual drive, your server processes and network checks.

<table>
  <tr>
    <td><img src="docs/images/tools.png" alt="Tools panel"></td>
    <td><img src="docs/images/terminal.png" alt="Integrated terminal"></td>
  </tr>
</table>

### Your language

The interface and the AI's answers follow the language you pick in **Settings → Language**: English (default), French, Spanish, German, Italian or Portuguese. The windows reload straight away, and the agent writes its replies in that language.

👉 Every feature is described in the **[feature guide](docs/features.md)**.

---

## ⚡ Quick start

1. **Install [Ollama](https://ollama.com/download)** (Claudette offers to do it for you if it's missing).
2. **Run the installer** from the [latest release](https://github.com/ZeRwYXX/Claudette/releases/latest).
3. **Pick your models** in the first-run wizard. It recommends the right ones for your PC.
4. **Point Claudette at your FiveM base**, the folder that contains `server.cfg`. You can skip this if you don't run a server.
5. **Ask for something**: *"Create a carwash resource with a configurable price, server-side payment checks and a notification."*

<p align="center"><img src="docs/images/setup-wizard.png" alt="First-run model wizard" width="85%"></p>

Full walkthrough: **[Getting started](docs/getting-started.md)**.

### Which model for your PC

Claudette runs on Windows 10 and 11 (64-bit). The wizard reads your RAM and GPU and ticks the right model for you:

| Model | Best for | RAM | Download |
|---|---|---|---|
| **Qwen 3.6 35B** | The most capable: code, agent, sites, assistants, sees images | 32 GB | 22 GB |
| **Qwen 3 14B** | Balanced, for a mid-range PC | 16 GB | 9.3 GB |
| **Qwen 3 8B** | Light, for small configurations | 8 GB | 5.2 GB |
| **Qwen 2.5-VL 7B** | Reading screenshots and photos (not needed with Qwen 3.6) | 8 GB | 6 GB |
| **MoE models** | GLM 4.5 Air 106B, gpt-oss 120B: experts in RAM, dense part on the GPU | 64 GB | 50–60 GB |

---

## ⚙ Configuration

Everything lives in **Settings** (`Ctrl + ,`): agent permissions, your FiveM base, Ollama and models, thinking levels, web search, Chrome automation, the virtual drive, processes, network services and phone access.

<p align="center"><img src="docs/images/settings-agent.png" alt="Settings window" width="85%"></p>

The full reference, section by section and key by key, is in **[docs/configuration.md](docs/configuration.md)**.

---

## 🏗 How it works

<p align="center"><img src="docs/assets/architecture.svg" alt="Claudette architecture" width="100%"></p>

Claudette is an Electron app. The interface only talks to the main process, which runs the agent loop and owns every system action. Each action goes through the **guard** and your permission level before it runs.

---

## 🧑‍💻 Run from source

```powershell
git clone https://github.com/ZeRwYXX/Claudette.git
cd Claudette
npm install
npm start
```

To build the installers and publish a release, see **[docs/building.md](docs/building.md)**.

```
src/
├── main/        Electron main process: agent, Ollama, FiveM toolkit, PC control, web, updater
│   ├── fivem/   resources, props, shells, mapping, vehicles (+ Blender Python scripts)
│   ├── pc/      screens, mouse and keyboard control
│   ├── remote/  phone access (local web server + relay tunnel)
│   └── web/     search, fetch, GitHub, Chrome automation
├── renderer/    desktop interface (HTML, CSS, vanilla JS)
└── remote/      phone web app (PWA)
resources/defaults/   default settings and bundled tools
```

---

## ❤ Credits

<table>
  <tr>
    <td width="140" align="center"><img src="https://github.com/ZeRwYXX.png?size=120" width="96" alt="zerwyx"><br><b>zerwyx</b></td>
    <td>
      <b>Creator and developer of Claudette.</b><br>
      Design, the agent, the FiveM toolkit, the interface and everything in between.<br>
      <a href="https://github.com/ZeRwYXX">GitHub @ZeRwYXX</a>
    </td>
  </tr>
  <tr>
    <td width="140" align="center"><img src="https://img.shields.io/badge/ZOX-library-d97757?style=for-the-badge&labelColor=1a1918" alt="ZOX library"></td>
    <td>
      <b>The library Claudette is built on.</b><br>
      Claudette speaks ZOX natively: <code>zox_lib</code> menus, notifications and callbacks, <code>zox_target</code>, <code>zox_economy</code>, <code>zox_phone</code> apps and the rest of the suite.
    </td>
  </tr>
</table>

Claudette also stands on the shoulders of great open-source projects:
[Electron](https://www.electronjs.org/) ·
[Ollama](https://ollama.com/) ·
[llama.cpp](https://github.com/ggml-org/llama.cpp) ·
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) ·
[Hunyuan3D-2](https://github.com/Tencent-Hunyuan/Hunyuan3D-2) ·
[Blender](https://www.blender.org/) ·
[Sollumz](https://github.com/Sollumz/Sollumz) ·
[CodeWalker](https://github.com/dexyfex/CodeWalker) ·
[Puppeteer](https://pptr.dev/) ·
[three.js](https://threejs.org/) ·
[marked](https://marked.js.org/) ·
[highlight.js](https://highlightjs.org/)

---

## 📄 License

Claudette is released under the **[MIT License](LICENSE)**. © 2026 zerwyx.

Bundled third-party components keep their own licenses.

<p align="center"><sub>Made with care by <b>zerwyx</b> · built on <b>ZOX</b></sub></p>
