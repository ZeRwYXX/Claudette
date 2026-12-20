/**
 * updater.js — Écran de démarrage + mises à jour automatiques via les Releases GitHub.
 *
 * Au lancement : fenêtre de démarrage instantanée (logo + barre) → vérification de la dernière Release
 * (https://api.github.com/repos/<REPO>/releases) → si plus récente : téléchargement de l'asset correspondant
 * (empreinte SHA-256 vérifiée), installation (MSI en mode passif, ou remplacement de l'exe portable), relance.
 * Sinon : démarrage d'Ollama, puis l'app. Hors ligne / GitHub injoignable : on démarre normalement, sans attendre.
 */
const { app, BrowserWindow, net } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const settings = require('./settings');
const log = require('./logger').scope('mise-a-jour');

// ---------------------------------------------------------------------------
// Fenêtre de démarrage
// ---------------------------------------------------------------------------
function splash() {
  const icon = [path.join(process.resourcesPath || '', 'icon.png'), path.join(__dirname, '..', '..', 'build', 'icon.png')].find((p) => fs.existsSync(p));
  const w = new BrowserWindow({
    width: 420, height: 300, frame: false, resizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: '#1f1e1d', center: true, show: true, title: 'Claudette', icon,
    webPreferences: { sandbox: true, contextIsolation: true }
  });
  let ready = false;
  const queue = [];
  const run = (js) => { if (w.isDestroyed()) return; if (ready) w.webContents.executeJavaScript(js).catch(() => {}); else queue.push(js); };
  w.webContents.once('did-finish-load', () => { ready = true; for (const js of queue.splice(0)) w.webContents.executeJavaScript(js).catch(() => {}); });
  w.loadFile(path.join(__dirname, '..', 'renderer', 'splash.html'));
  return {
    set: (pct, text) => run(`set(${pct === null || pct === undefined ? 'null' : Math.round(pct)}, ${JSON.stringify(text || '')})`),
    version: (v) => run(`version(${JSON.stringify(v)})`),
    close: () => { if (!w.isDestroyed()) w.close(); },
    win: w
  };
}

// ---------------------------------------------------------------------------
// Mises à jour
// ---------------------------------------------------------------------------
const vnum = (v) => String(v || '0').split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
const newer = (a, b) => { const x = vnum(a); const y = vnum(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

// Dépôt GitHub qui publie les versions (Releases) : un tag vX.Y.Z par version, avec les assets
// Claudette-Setup-X.Y.Z.exe, Claudette-Installateur-X.Y.Z.msi et Claudette-Portable-X.Y.Z.exe.
const REPO = 'ZeRwYXX/Claudette';
const GH_HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

/**
 * Dernière version publiée sur GitHub, au format attendu par run() :
 * { version, beta, files: { setup|msi2|portable: { name, url, size, sha256 } } }.
 * Canal bêta : les pré-versions (prerelease) sont prises en compte.
 */
async function latestRelease(beta) {
  const list = await fetchJson(`https://api.github.com/repos/${REPO}/releases?per_page=15`, 5000, GH_HEADERS);
  if (!Array.isArray(list)) return null;
  const rel = list.find((r) => !r.draft && (beta || !r.prerelease));
  if (!rel) return null;
  const files = {};
  for (const a of rel.assets || []) {
    const k = /portable.*\.exe$/i.test(a.name) ? 'portable' : /setup.*\.exe$/i.test(a.name) ? 'setup' : /\.msi$/i.test(a.name) ? 'msi2' : null;
    if (!k || files[k]) continue;
    files[k] = { name: a.name, url: a.browser_download_url, size: a.size, sha256: String(a.digest || '').replace(/^sha256:/i, '') || undefined };
  }
  return { version: String(rel.tag_name || '').replace(/^v/i, ''), beta: !!rel.prerelease, notes: rel.body || '', files };
}

/** Type d'installation : exe portable (remplacé sur place), installateur « Setup » (NSIS) ou paquet MSI. */
function kind() {
  if (!app.isPackaged) return null; // mode développement : pas de mise à jour
  if (process.env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  // installée par l'assistant « Claudette-Setup » : son désinstalleur est à côté de l'exe → mise à jour par le Setup
  if (fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall Claudette.exe'))) return 'setup';
  return 'msi';
}

async function fetchJson(url, ms, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await net.fetch(url, { signal: ctrl.signal, cache: 'no-store', headers });
    if (!r.ok) return null;
    return await r.json();
  } finally { clearTimeout(t); }
}

async function download(url, dest, expected, onProgress) {
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(dest);
  let got = 0;
  let total = expected.size || 0;
  let last = 0;
  // connexion coupée en route (certains réseaux limitent la durée) : on reprend là où on s'était arrêté
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await net.fetch(url, { cache: 'no-store', headers: got ? { Range: `bytes=${got}-` } : {} });
      if (got && r.status !== 206) throw new Error(`resume refused (${r.status})`);
      if (!r.ok) throw Object.assign(new Error(`download: error ${r.status}`), { fatal: r.status === 404 });
      if (!got) total = Number(r.headers.get('content-length')) || total;
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        got += buf.length;
        hash.update(buf);
        if (!out.write(buf)) await new Promise((res) => out.once('drain', res));
        if (Date.now() - last > 120) { last = Date.now(); onProgress(total ? (got / total) * 100 : null, got, total); }
      }
      if (!total || got >= total) break;
      throw new Error('connection interrupted');
    } catch (e) {
      if (e.fatal || attempt >= 25) { out.destroy(); try { fs.unlinkSync(dest); } catch { /* */ } throw e; }
      log.warn(`Download interrupted at ${(got / 1048576).toFixed(1)} MB (${e.message}): resuming…`);
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
  const digest = hash.digest('hex');
  if (expected.sha256 && digest !== expected.sha256) { try { fs.unlinkSync(dest); } catch { /* */ } throw new Error('corrupted file (different checksum): update cancelled'); }
}

/** Fichiers de suivi des mises à jour (partagés avec le script d'installation). */
const LOCAL_DIR = () => path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Claudette');
const BOOT_FILE = () => path.join(LOCAL_DIR(), 'boot.json');
const SKIP_FILE = () => path.join(LOCAL_DIR(), 'update-skip.json');

/** Démarrage : la version qui démarre s'annonce (ok = false), puis markBootOk() une fois la fenêtre affichée. */
function markBoot(ok = false) {
  try {
    fs.mkdirSync(LOCAL_DIR(), { recursive: true });
    fs.writeFileSync(BOOT_FILE(), JSON.stringify({ version: app.getVersion(), ok, at: Date.now() }));
  } catch { /* */ }
}
const markBootOk = () => markBoot(true);

/**
 * Script PowerShell (WPF) : même écran que le démarrage de Claudette pendant que la mise à jour s'installe en silence.
 *  1) attend la fermeture de Claudette ; 2) SAUVEGARDE la version actuelle (dossier d'installation ou exe portable) ;
 *  3) installe (msiexec /qn, ou copie de l'exe portable) ; 4) relance Claudette et VÉRIFIE qu'elle démarre vraiment
 *  (boot.json) ; 5) sinon : RETOUR AUTOMATIQUE à la version précédente, version fautive ignorée ensuite.
 */
function installerScript({ kind: k, file, exe, target, pid, version, oldVersion, log: logFile }) {
  const s = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
  // textes de la fenêtre, dans la langue de l'interface ; {0}, {1}… deviennent des variables PowerShell
  const T = require('./i18n').t;
  const ps = (text, ...vars) => text.split(/\{(\d)\}/).map((part, i) => (i % 2 ? vars[Number(part)] : s(part))).filter((x) => x !== "''").join(' + ') || "''";
  const xa = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  let files = 0;
  try {
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name)); else files++; } };
    if (k === 'msi' || k === 'setup') walk(path.dirname(exe));
  } catch { files = 0; }
  return `
$ErrorActionPreference = 'SilentlyContinue'
$kind = ${s(k)}; $file = ${s(file)}; $exe = ${s(exe)}; $target = ${s(target)}; $log = ${s(logFile)}; $parent = ${Number(pid) || 0}; $total = ${Math.max(files, 50)}
$newVer = ${s(version)}; $oldVer = ${s(oldVersion)}; $bootFile = ${s(BOOT_FILE())}; $skipFile = ${s(SKIP_FILE())}
$dir = Split-Path -Parent $exe; $backup = $dir + '.previous'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Width="420" Height="300" WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="NoResize"
  WindowStartupLocation="CenterScreen" Topmost="True" ShowInTaskbar="True" Title="Claudette">
  <Border CornerRadius="14" Background="#1f1e1d" BorderBrush="#33322f" BorderThickness="1">
    <Grid>
      <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
        <Border Width="40" Height="40" CornerRadius="10" Background="#d97757" Margin="0,0,0,24" RenderTransformOrigin="0.5,0.5">
          <Border.RenderTransform><RotateTransform Angle="45"/></Border.RenderTransform>
        </Border>
        <TextBlock Text="Claudette" FontFamily="Georgia" FontSize="30" Foreground="#f0eee9" HorizontalAlignment="Center"/>
        <Grid Width="240" Height="4" Margin="0,26,0,12">
          <Border CornerRadius="2" Background="#33322f"/>
          <Border x:Name="bar" CornerRadius="2" Background="#d97757" HorizontalAlignment="Left" Width="0"/>
        </Grid>
        <TextBlock x:Name="st" Text="${xa(T('Installing the update…'))}" Foreground="#a29e95" FontSize="13" FontFamily="Segoe UI" HorizontalAlignment="Center" TextAlignment="Center" TextWrapping="Wrap" MaxWidth="360"/>
      </StackPanel>
      <TextBlock x:Name="ver" Text="" Foreground="#6e6b64" FontSize="11" FontFamily="Segoe UI" HorizontalAlignment="Center" VerticalAlignment="Bottom" Margin="0,0,0,12"/>
    </Grid>
  </Border>
</Window>
'@
$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
$bar = $win.FindName('bar'); $st = $win.FindName('st'); $win.FindName('ver').Text = 'version ' + $newVer
$win.Add_MouseLeftButtonDown({ $win.DragMove() })
$state = @{ step = 'wait'; p = $null; pos = 0; copied = 0; pct = 2; t0 = Get-Date; done = $null; gone = $null; tries = 0 }
function Set-Bar($pct) { $bar.Width = 240 * [Math]::Max(0, [Math]::Min(100, $pct)) / 100 }
function Read-Boot { try { return (Get-Content -LiteralPath $bootFile -Raw | ConvertFrom-Json) } catch { return $null } }
function Running { return [bool](Get-Process -Name 'Claudette' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -eq $exe -or $_.Path -eq $target) }) }
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(200)
$timer.Add_Tick({
  switch ($state.step) {
    'wait' {
      # 1) Claudette bien fermée (fichiers libérés)
      if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue) -or ((Get-Date) - $state.t0).TotalSeconds -gt 20) {
        Start-Sleep -Milliseconds 400
        $st.Text = ${ps(T('Backing up the current version…'))}
        if ($kind -ne 'portable') {
          $state.p = Start-Process robocopy.exe -ArgumentList @(('"' + $dir + '"'), ('"' + $backup + '"'), '/MIR', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') -PassThru -WindowStyle Hidden
        } else {
          Copy-Item -LiteralPath $target -Destination ($target + '.previous') -Force
          $state.p = $null
        }
        $state.step = 'backup'
      }
    }
    'backup' {
      if ($state.p -and -not $state.p.HasExited) { if ($state.pct -lt 6) { $state.pct += 0.05; Set-Bar $state.pct }; return }
      # 2) installation
      if ($kind -eq 'msi') {
        $state.p = Start-Process msiexec.exe -ArgumentList @('/i', ('"' + $file + '"'), '/qn', '/norestart', '/l*v', ('"' + $log + '"')) -PassThru -WindowStyle Hidden
        $state.step = 'install'
      } elseif ($kind -eq 'setup') {
        # installateur NSIS en mode silencieux : même dossier, mêmes raccourcis
        $state.p = Start-Process -FilePath $file -ArgumentList '/S' -PassThru -WindowStyle Hidden
        $state.step = 'install'
      } else { $state.step = 'copy'; $state.t0 = Get-Date }
    }
    'copy' {
      # exe portable : copié dès qu'il n'est plus verrouillé
      try { Copy-Item -LiteralPath $file -Destination $target -Force -ErrorAction Stop; Set-Bar 100; $st.Text = ${ps(T('Restarting Claudette…'))}; $state.done = 'ok'; $state.step = 'end'; $state.t0 = Get-Date }
      catch { $state.pct = [Math]::Min(90, $state.pct + 1); Set-Bar $state.pct; if (((Get-Date) - $state.t0).TotalSeconds -gt 90) { $st.Text = ${ps(T('Update failed: restarting the current version'))}; $state.done = 'fail'; $state.step = 'end'; $state.t0 = Get-Date } }
    }
    'install' {
      # progression : fichiers copiés d'après le journal de msiexec (lecture incrémentale)
      try {
        $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
        if ($fs.Length -gt $state.pos) {
          $fs.Seek($state.pos, 'Begin') | Out-Null
          $buf = New-Object byte[] ($fs.Length - $state.pos); $n = $fs.Read($buf, 0, $buf.Length); $state.pos += $n
          $a = ([regex]::Matches([Text.Encoding]::Default.GetString($buf, 0, $n), 'FileCopy\\(')).Count
          $u = ([regex]::Matches([Text.Encoding]::Unicode.GetString($buf, 0, $n - ($n % 2)), 'FileCopy\\(')).Count
          $state.copied += [Math]::Max($a, $u)
        }
        $fs.Close()
      } catch { }
      $tgt = [Math]::Min(96, 6 + 90 * $state.copied / $total)
      if ($tgt -gt $state.pct) { $state.pct = $tgt } elseif ($state.pct -lt $(if ($kind -eq 'setup') { 92 } else { 60 })) { $state.pct += $(if ($kind -eq 'setup') { 0.2 } else { 0.08 }) }
      Set-Bar $state.pct
      $st.Text = ${ps(T('Installing the update… {0} %'), '[int]$state.pct')}
      if ($state.p.HasExited) {
        $code = $state.p.ExitCode
        if ($code -eq 0 -or $code -eq 3010) { Set-Bar 100; $st.Text = ${ps(T('Restarting Claudette…'))}; $state.done = 'ok' }
        else { $st.Text = ${ps(T('Update failed (code {0}): restarting the current version'), '$code')}; $state.done = 'fail' }
        $state.step = 'end'; $state.t0 = Get-Date
      }
    }
    'end' {
      if (((Get-Date) - $state.t0).TotalMilliseconds -gt ($(if ($state.done -eq 'ok') { 600 } else { 3500 }))) {
        $launch = $(if ($kind -ne 'portable') { $exe } else { $target })
        Start-Process -FilePath $launch
        if ($state.done -ne 'ok') { $timer.Stop(); Start-Sleep -Milliseconds 1500; $win.Close(); return }
        # 3) vérification : la nouvelle version doit vraiment s'ouvrir (boot.json ok), sinon retour arrière
        Start-Sleep -Milliseconds 1200
        # fenêtre rendue invisible (Hide() terminerait le script : ShowDialog rendrait la main)
        $win.Opacity = 0; $win.ShowInTaskbar = $false; $win.Topmost = $false; $win.IsHitTestVisible = $false
        $state.step = 'verify'; $state.t0 = Get-Date; $state.gone = $null
      }
    }
    'verify' {
      $b = Read-Boot
      if ($b -and $b.version -eq $newVer -and $b.ok) { $timer.Stop(); $win.Close(); return }
      $el = ((Get-Date) - $state.t0).TotalSeconds
      $alive = Running
      if (-not $alive) { if (-not $state.gone) { $state.gone = Get-Date } } else { $state.gone = $null }
      $crashed = $state.gone -and ((Get-Date) - $state.gone).TotalSeconds -gt 8 -and $el -gt 6
      if ($crashed -or $el -gt 150) {
        # 4) RETOUR À LA VERSION PRÉCÉDENTE
        $win.Opacity = 1; $win.ShowInTaskbar = $true; $win.Topmost = $true; $win.IsHitTestVisible = $true; Set-Bar 100
        $st.Text = ${ps(T('Version {0} doesn\'t start properly: going back to version {1}…'), '$newVer', '$oldVer')}
        $state.step = 'rollback'; $state.t0 = Get-Date
      }
    }
    'rollback' {
      if (((Get-Date) - $state.t0).TotalMilliseconds -lt 1500) { return }
      Get-Process -Name 'Claudette' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -eq $exe -or $_.Path -eq $target) } | Stop-Process -Force
      Start-Sleep -Milliseconds 800
      if ($kind -ne 'portable') {
        if (Test-Path -LiteralPath $backup) { $p = Start-Process robocopy.exe -ArgumentList @(('"' + $backup + '"'), ('"' + $dir + '"'), '/MIR', '/R:2', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') -PassThru -WindowStyle Hidden -Wait }
      } else {
        if (Test-Path -LiteralPath ($target + '.previous')) { Copy-Item -LiteralPath ($target + '.previous') -Destination $target -Force }
      }
      # la version fautive ne sera plus réinstallée (jusqu'à une version plus récente)
      Set-Content -LiteralPath $skipFile -Value ('{"version":"' + $newVer + '","at":"' + (Get-Date -Format o) + '"}') -Encoding UTF8
      $st.Text = ${ps(T('Back on version {0}. Update {1} is skipped.'), '$oldVer', '$newVer')}
      Start-Process -FilePath $(if ($kind -ne 'portable') { $exe } else { $target })
      $state.step = 'done'; $state.t0 = Get-Date
    }
    'done' {
      if (((Get-Date) - $state.t0).TotalSeconds -gt 4) { $timer.Stop(); $win.Close() }
    }
  }
})
$win.Add_ContentRendered({ Set-Content -LiteralPath ($log + '.ready') -Value '1' })
# l'installation ne dépend pas de l'affichage : même si la fenêtre ne s'ouvrait pas, la mise à jour se fait
$timer.Start()
$win.ShowDialog() | Out-Null
Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
`;
}

/** Lance l'installation APRÈS la fermeture de l'app (script caché, avec sauvegarde et retour arrière), puis relance Claudette. */
function installAndRestart(k, file, version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claudette-update-'));
  const q = (s) => String(s).replace(/"/g, '');
  const ps1 = path.join(dir, 'update.ps1');
  fs.writeFileSync(ps1, '﻿' + installerScript({
    kind: k, file, exe: process.execPath, target: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    pid: process.pid, version: version || '', oldVersion: app.getVersion(), log: path.join(dir, 'install.log')
  }), 'utf8');
  // Lancement SANS AUCUNE console visible : « cmd /c start powershell -WindowStyle Hidden » ouvrait une fenêtre
  // PowerShell vide sous Windows 11 (Windows Terminal, terminal par défaut, ignore -WindowStyle Hidden).
  // wscript.exe n'a pas de console ; il lance PowerShell avec la fenêtre 0 (cachée) : aucune console n'est créée,
  // et il survit à la fermeture de Claudette (détaché). La fenêtre de progression WPF du script reste, elle, visible.
  const vbs = path.join(dir, 'update.vbs');
  const cmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "${q(ps1)}"`;
  fs.writeFileSync(vbs, `CreateObject("WScript.Shell").Run "${cmd.replace(/"/g, '""')}", 0, False\r\n`, 'utf8');
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  const viaCmd = (why) => {
    // Windows Script Host absent / désactivé (rare) : ancien lancement (console possible, mais mise à jour assurée)
    log.warn(`wscript unavailable (${why}): starting through cmd`);
    spawn('cmd.exe', ['/d', '/s', '/c', `start "" /min ${cmd}`], { detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  };
  if (!fs.existsSync(wscript)) viaCmd('wscript.exe not found');
  else {
    const p = spawn(wscript, ['//B', '//Nologo', vbs], { detached: true, windowsHide: true, stdio: 'ignore' });
    p.on('error', (e) => viaCmd(e.message));
    p.unref();
  }
  log.info(`Installing the update (${k}, backup + automatic rollback): ${file}`);
  return path.join(dir, 'install.log.ready');
}


/**
 * Vérifie et applique la mise à jour. Renvoie 'installing' si l'app doit se fermer, sinon 'ok'.
 * @param {(pct:number|null, text:string)=>void} status
 */
async function run(status) {
  const k = kind();
  if (!k || settings.get().updates?.auto === false) return 'ok';
  status(null, 'Checking for updates…');
  let latest = null;
  // canal bêta (Paramètres) : les pré-versions GitHub sont aussi proposées
  try { latest = await latestRelease(settings.get().updates?.channel === 'beta'); } catch (e) { log.warn(`Check failed: ${e.message}`); }
  if (latest?.beta) log.info(`Beta channel: version ${latest.version}`);
  // version annulée automatiquement après un démarrage raté : plus jamais réinstallée
  try {
    const skip = JSON.parse(fs.readFileSync(SKIP_FILE(), 'utf8').replace(/^﻿/, ''));
    if (latest?.version && skip.version === latest.version) { log.warn(`Version ${latest.version} skipped (it didn't start: rolled back)`); return 'ok'; }
  } catch { /* aucune version ignorée */ }
  if (!latest || !latest.version || !newer(latest.version, app.getVersion())) {
    if (latest?.version) log.info(`Up to date (version ${app.getVersion()}, latest published ${latest.version})`);
    return 'ok';
  }
  const f = k === 'msi' ? latest.files?.msi2 : latest.files?.[k];
  if (!f?.name) { log.warn(`Version ${latest.version} published without a ${k} file`); return 'ok'; }
  log.info(`Update available: ${app.getVersion()} → ${latest.version} (${k})`);
  const dest = path.join(os.tmpdir(), `claudette-${latest.version}-${f.name.replace(/[^\w.-]+/g, '_')}`);
  try {
    await download(f.url, dest, f, (pct, got, total) => {
      status(pct, `Downloading version ${latest.version}… ${total ? `${(got / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} Mo` : ''}`);
    });
  } catch (e) {
    log.warn(`Update: ${e.message}`);
    status(null, `Update failed: ${e.message}`);
    await new Promise((r) => setTimeout(r, 1800));
    return 'ok';
  }
  status(100, `Installing version ${latest.version}…`);
  const ready = installAndRestart(k, dest, latest.version);
  // l'écran d'installation met ~2 s à s'ouvrir : on garde celui-ci jusque-là (passage sans coupure)
  for (let i = 0; i < 40 && ready && !fs.existsSync(ready); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, ready ? 150 : 700));
  return 'installing';
}

/**
 * Raccourci « Claudette » sur le Bureau (version installée par le MSI) : l'installateur ne le crée pas toujours
 * (Bureau redirigé vers OneDrive, mise à jour silencieuse…). Vérifié une fois par version installée ;
 * s'il manque, on le recrée vers l'exe installé.
 */
function ensureDesktopShortcut() {
  try {
    if (kind() !== 'msi') return;
    const { shell } = require('electron');
    const s = settings.get();
    if (s.desktopShortcut?.version === app.getVersion()) return;
    const lnk = path.join(app.getPath('desktop'), 'Claudette.lnk');
    let ok = false;
    try { ok = fs.existsSync(lnk) && fs.existsSync(shell.readShortcutLink(lnk).target); } catch { ok = false; }
    if (!ok) {
      ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', {
        target: process.execPath, cwd: path.dirname(process.execPath), icon: process.execPath, iconIndex: 0,
        description: 'Claudette', appUserModelId: 'fr.zox.devstudio'
      });
      log.info(ok ? `Desktop shortcut created: ${lnk}` : 'Desktop shortcut: couldn\'t create it');
    }
    settings.set({ desktopShortcut: { version: app.getVersion() } });
  } catch (e) { log.warn(`Desktop shortcut: ${e.message}`); }
}

module.exports = { splash, run, newer, latestRelease, download, ensureDesktopShortcut, markBoot, markBootOk };
