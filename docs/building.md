# Build & release

← [Back to README](../README.md) · [Getting started](getting-started.md) · [Configuration](configuration.md) · [Feature guide](features.md)

---

## Requirements

- Windows 10 or 11, 64-bit
- [Node.js](https://nodejs.org/) 18 or newer
- [Git](https://git-scm.com/)
- [GitHub CLI](https://cli.github.com/) (`gh`) to publish releases

## Run from source

```powershell
git clone https://github.com/ZeRwYXX/Claudette.git
cd Claudette
npm install
npm start
```

`npm start` runs Electron on the sources directly. Auto-updates are turned off in this mode.

## Build the installers

```powershell
npm run dist
```

electron-builder writes three files to `dist/`:

| Target | File |
|---|---|
| NSIS installer | `Claudette-Setup-<version>.exe` |
| MSI package | `Claudette-Installateur-<version>.msi` |
| Portable | `Claudette-Portable-<version>.exe` |

The build configuration lives in the `build` section of `package.json`:

- `appId` is `fr.zox.devstudio`. **Don't change it**: Windows uses it to recognise existing installs, and a new value would install side by side instead of updating.
- `resources/defaults` is copied next to the app. It holds the default `settings.json` and the bundled SketchUp reader.
- `onnxruntime-web` is unpacked from the asar archive because it loads `.wasm` files at runtime.

## Publish a release

1. Bump `version` in `package.json` (for example `1.0.26`).
2. Build:

   ```powershell
   npm run dist
   ```

3. Commit, tag and push:

   ```powershell
   git commit -am "Claudette 1.0.26"
   git push
   ```

4. Create the release with the three files:

   ```powershell
   gh release create v1.0.26 dist\Claudette-Setup-1.0.26.exe dist\Claudette-Installateur-1.0.26.msi dist\Claudette-Portable-1.0.26.exe --title "Claudette 1.0.26" --notes "What changed"
   ```

   Add `--prerelease` to ship it to the **beta** channel only.

Keep the file names: the updater finds the right asset by name (`Setup…exe`, `…msi`, `Portable…exe`).

## How auto-updates work

<img src="assets/update-flow.svg" alt="Auto-update flow" width="100%">

1. On startup, the splash screen asks the GitHub API for the latest releases of `ZeRwYXX/Claudette`.
2. If the newest tag (stable, or beta when that channel is on) is higher than the running version, Claudette picks the asset that matches how it was installed: Setup, MSI or Portable.
3. The file is downloaded with resume support, then its SHA-256 is checked against the digest GitHub computes for every asset.
4. A small installer script backs up the current version, installs the new one silently and relaunches Claudette.
5. The new version must report a successful start. If it doesn't, the script rolls back to the backup and skips that version from then on.

Offline, or GitHub unreachable: Claudette starts normally without waiting.

To publish from a fork, change `REPO` at the top of `src/main/updater.js`.

## Project layout

```
.
├── build/               app icon used by electron-builder
├── docs/                this documentation (images and diagrams in docs/images and docs/assets)
├── resources/defaults/  default settings.json and bundled tools, copied next to the app
└── src/
    ├── main/            Electron main process
    │   ├── agent.js       agent loop and generic tools
    │   ├── assistants.js  Chat space assistants
    │   ├── ollama.js      Ollama client and model routing
    │   ├── moe.js         big MoE models through llama.cpp
    │   ├── guard.js       command guard
    │   ├── checkpoints.js file snapshots before each edit
    │   ├── updater.js     splash screen and GitHub auto-updates
    │   ├── fivem/         resources, props, shells, mapping, vehicles, Blender scripts
    │   ├── pc/            screens, mouse, keyboard
    │   ├── remote/        phone access: local web server and relay tunnel
    │   └── web/           search, fetch, GitHub, Chrome automation
    ├── renderer/        desktop interface
    └── remote/          phone web app
```
