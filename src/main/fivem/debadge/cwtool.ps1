# cwtool.ps1 — Outil CodeWalker de Claudette pour le retrait des marques (Windows PowerShell 5.1, pas pwsh 7).
# Reprend la méthode de cwlib.ps1 / debadge.ps1 / full_scan.ps1 :
#   - CodeWalker compilé depuis les sources officielles (gère le format gen9 « Enhanced ») ;
#   - RpfManager.IsGen9 réglé AVANT chaque Load ET chaque Save selon la version du fichier
#     (.ytd : 13 classique / 5 gen9 ; .yft / .ydr : 162 classique / 171 gen9), ressauvegarde dans le MÊME format ;
#   - textures des .ytd ET textures intégrées aux .yft / .ydr (Drawable, DrawableArray, DrawableCloth, PhysicsLOD1) ;
#   - en-tête autre que RSC7 (ex. « RS7 » + nombre incohérent) = fichier chiffré : signalé, jamais touché.
# Commandes (résultat JSON écrit dans -Result) :
#   check                                   : DLL chargeables + IsGen9 présent
#   scan    -File f -Out dossier            : liste des textures + aperçus PNG + planches numérotées
#   export  -File f -D d -I i -Out x.dds    : texture → fichier DDS
#   apply   -File f -Plan plan.json -Out f2 : remplacements (plat 32x32 A8R8G8B8 ou DDS fourni), sauvegarde, relecture
param(
  [Parameter(Mandatory = $true)][string]$Cmd,
  [Parameter(Mandatory = $true)][string]$CwDir,
  [Parameter(Mandatory = $true)][string]$Result,
  [string]$File = '', [string]$Out = '', [string]$Plan = '', [int]$D = -1, [int]$I = -1, [int]$Start = 0
)
$ErrorActionPreference = 'Stop'
function Write-Result($obj) { [IO.File]::WriteAllText($Result, ($obj | ConvertTo-Json -Depth 8 -Compress), (New-Object Text.UTF8Encoding $false)) }
try {
  foreach ($dll in 'System.Runtime.CompilerServices.Unsafe', 'System.Buffers', 'System.Numerics.Vectors', 'System.Memory', 'SharpDX', 'SharpDX.Mathematics', 'CodeWalker.Core') {
    $p = Join-Path $CwDir "$dll.dll"
    if (Test-Path -LiteralPath $p) { Add-Type -Path $p }
  }
  Add-Type -AssemblyName System.Drawing
  $rm = [CodeWalker.GameFiles.RpfManager]
  $hasGen9 = ($rm.GetProperty('IsGen9') -ne $null) -or ($rm.GetField('IsGen9') -ne $null)

  function Get-Head([string]$path) {
    $b = New-Object byte[] 8; $s = [IO.File]::OpenRead($path); [void]$s.Read($b, 0, 8); $s.Close()
    return @{ magic = [Text.Encoding]::ASCII.GetString($b, 0, 4); version = [BitConverter]::ToInt32($b, 4) }
  }
  function Get-Gen9([string]$path) {
    $h = Get-Head $path; $ext = [IO.Path]::GetExtension($path).ToLower()
    if ($h.magic -ne 'RSC7') { throw "ENCRYPTED: en-tête « $($h.magic) » ($($h.version)) : fichier chiffré ou non standard, impossible à modifier" }
    if ($ext -eq '.ytd') { if ($h.version -eq 5) { return $true } elseif ($h.version -eq 13) { return $false } }
    else { if ($h.version -eq 171) { return $true } elseif ($h.version -eq 162 -or $h.version -eq 165) { return $false } }
    throw "UNKNOWN: version de ressource $($h.version) inconnue pour $ext"
  }
  function Set-Gen9([bool]$g) {
    if ($g -and -not $hasGen9) { throw 'Cette CodeWalker ne gère pas le format gen9 (Enhanced) : utilise une version compilée depuis les sources récentes' }
    if ($hasGen9) { [CodeWalker.GameFiles.RpfManager]::IsGen9 = $g }
  }
  # Toutes les textures d'un fichier : .ytd (dictionnaire) ou .yft / .ydr (textures intégrées au modèle)
  function Open-CwFile([string]$path, [bool]$gen9) {
    Set-Gen9 $gen9
    $bytes = [IO.File]::ReadAllBytes($path)
    $ext = [IO.Path]::GetExtension($path).ToLower()
    $dicts = New-Object System.Collections.ArrayList
    switch ($ext) {
      '.ytd' { $f = New-Object CodeWalker.GameFiles.YtdFile; $f.Load($bytes); if ($f.TextureDict) { [void]$dicts.Add($f.TextureDict) } }
      '.yft' {
        $f = New-Object CodeWalker.GameFiles.YftFile; $f.Load($bytes)
        $fr = $f.Fragment; $draws = @()
        if ($fr) {
          $draws += $fr.Drawable, $fr.DrawableCloth
          if ($fr.DrawableArray -and $fr.DrawableArray.data_items) { $draws += $fr.DrawableArray.data_items }
          if ($fr.PhysicsLODGroup -and $fr.PhysicsLODGroup.PhysicsLOD1 -and $fr.PhysicsLODGroup.PhysicsLOD1.Children -and $fr.PhysicsLODGroup.PhysicsLOD1.Children.data_items) {
            foreach ($c in $fr.PhysicsLODGroup.PhysicsLOD1.Children.data_items) { $draws += $c.Drawable1, $c.Drawable2 }
          }
        }
        foreach ($dw in $draws) { if ($dw -and $dw.ShaderGroup -and $dw.ShaderGroup.TextureDictionary -and -not $dicts.Contains($dw.ShaderGroup.TextureDictionary)) { [void]$dicts.Add($dw.ShaderGroup.TextureDictionary) } }
      }
      '.ydr' { $f = New-Object CodeWalker.GameFiles.YdrFile; $f.Load($bytes); if ($f.Drawable -and $f.Drawable.ShaderGroup -and $f.Drawable.ShaderGroup.TextureDictionary) { [void]$dicts.Add($f.Drawable.ShaderGroup.TextureDictionary) } }
      default { throw "extension non gérée : $ext" }
    }
    return @{ file = $f; dicts = $dicts; ext = $ext }
  }
  function Texture-Bitmap($tex) {
    $px = [CodeWalker.Utils.DDSIO]::GetPixels($tex, 0)
    if (-not $px) { return $null }
    $w, $h = [int]$tex.Width, [int]$tex.Height
    $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $data = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, $w, $h), 'WriteOnly', $bmp.PixelFormat)
    [Runtime.InteropServices.Marshal]::Copy([byte[]]$px, [int]0, [IntPtr]$data.Scan0, [int][Math]::Min($px.Length, $data.Stride * $h))
    $bmp.UnlockBits($data)
    return $bmp
  }
  # DDS non compressé A8R8G8B8, chaîne de mips complète, couleur unie (B,G,R,A)
  function New-FlatDds([byte]$b, [byte]$g, [byte]$r, [byte]$a, [int]$size = 32) {
    $mips = [int][Math]::Log($size, 2) + 1
    $ms = New-Object IO.MemoryStream; $bw = New-Object IO.BinaryWriter $ms
    $bw.Write([Text.Encoding]::ASCII.GetBytes('DDS ')); $bw.Write([int]124)
    $bw.Write([int]0x2100F); $bw.Write([int]$size); $bw.Write([int]$size); $bw.Write([int]($size * 4)); $bw.Write([int]0); $bw.Write([int]$mips)
    for ($k = 0; $k -lt 11; $k++) { $bw.Write([int]0) }
    $bw.Write([int]32); $bw.Write([int]0x41); $bw.Write([int]0); $bw.Write([int]32)
    $bw.Write([int]0x00FF0000); $bw.Write([int]0x0000FF00); $bw.Write([int]0x000000FF); $bw.Write([int]0xFF000000)
    $bw.Write([int]0x401008); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
    for ($m = 0; $m -lt $mips; $m++) { $s = [Math]::Max(1, $size -shr $m); for ($p = 0; $p -lt $s * $s; $p++) { $bw.Write($b); $bw.Write($g); $bw.Write($r); $bw.Write($a) } }
    $bw.Flush(); return $ms.ToArray()
  }
  $Flat = @{}
  function Get-Flat([string]$kind) {
    if (-not $Flat.ContainsKey($kind)) {
      switch ($kind) {
        'normal' { $Flat[$kind] = New-FlatDds 255 128 128 255 }   # (128,128,255) : relief plat
        'ao' { $Flat[$kind] = New-FlatDds 255 255 255 255 }       # blanc : pas d'ombre
        'spec' { $Flat[$kind] = New-FlatDds 0 0 0 255 }           # noir : pas de reflet
        default { $Flat[$kind] = New-FlatDds 0 0 0 0 }            # transparent : le logo disparaît
      }
    }
    return $Flat[$kind]
  }
  function Save-CwFile($o, [bool]$gen9) {
    Set-Gen9 $gen9
    return $o.file.Save()
  }

  switch ($Cmd) {
    'check' { Write-Result @{ ok = $true; gen9 = $hasGen9; core = (Get-Item (Join-Path $CwDir 'CodeWalker.Core.dll')).LastWriteTime.ToString('s') } }

    'scan' {
      $gen9 = Get-Gen9 $File
      $o = Open-CwFile $File $gen9
      New-Item -ItemType Directory -Force $Out | Out-Null
      $items = New-Object System.Collections.ArrayList
      $n = $Start
      for ($di = 0; $di -lt $o.dicts.Count; $di++) {
        $list = $o.dicts[$di].Textures.data_items
        for ($ti = 0; $ti -lt $list.Count; $ti++) {
          $t = $list[$ti]
          $png = ''
          if ($t.Width -ge 16 -and $t.Height -ge 16) {
            $bmp = $null; try { $bmp = Texture-Bitmap $t } catch {}
            if ($bmp) {
              $sc = [Math]::Min(1.0, 768.0 / [Math]::Max($t.Width, $t.Height))
              $w2 = [int][Math]::Max(1, $t.Width * $sc); $h2 = [int][Math]::Max(1, $t.Height * $sc)
              $small = New-Object System.Drawing.Bitmap $w2, $h2
              $g = [System.Drawing.Graphics]::FromImage($small)
              # damier sous les zones transparentes (un logo sur fond transparent reste visible)
              $g.Clear([System.Drawing.Color]::FromArgb(255, 110, 110, 110))
              $g.DrawImage($bmp, 0, 0, $w2, $h2); $g.Dispose(); $bmp.Dispose()
              $png = Join-Path $Out ("t{0}.png" -f $n)
              $small.Save($png, [System.Drawing.Imaging.ImageFormat]::Png); $small.Dispose()
            }
          }
          [void]$items.Add(@{ n = $n; d = $di; i = $ti; name = "$($t.Name)"; hash = [uint32]$t.NameHash; w = [int]$t.Width; h = [int]$t.Height; format = "$($t.Format)"; levels = [int]$t.Levels; png = $png })
          $n++
        }
      }
      Write-Result @{ ok = $true; gen9 = $gen9; ext = $o.ext; dicts = $o.dicts.Count; textures = $items; next = $n }
    }

    'export' {
      $gen9 = Get-Gen9 $File
      $o = Open-CwFile $File $gen9
      $t = $o.dicts[$D].Textures.data_items[$I]
      $dds = [CodeWalker.Utils.DDSIO]::GetDDSFile($t)
      [IO.File]::WriteAllBytes($Out, $dds)
      Write-Result @{ ok = $true; name = "$($t.Name)"; w = [int]$t.Width; h = [int]$t.Height; format = "$($t.Format)"; levels = [int]$t.Levels; bytes = $dds.Length }
    }

    'apply' {
      $gen9 = Get-Gen9 $File
      $o = Open-CwFile $File $gen9
      # PowerShell 5.1 : ConvertFrom-Json dans un pipeline renvoie le tableau comme UN seul élément → appel direct
      $items = ConvertFrom-Json ([IO.File]::ReadAllText($Plan, [Text.Encoding]::UTF8))
      $items = @($items)  # (pas « $plan » : PowerShell ignore la casse, ce serait le paramètre [string] $Plan)
      $done = New-Object System.Collections.ArrayList
      $expect = @{}
      $counts = @{}
      for ($di = 0; $di -lt $o.dicts.Count; $di++) { $counts[$di] = $o.dicts[$di].Textures.data_items.Count }
      foreach ($di in @($items | ForEach-Object { [int]$_.d } | Sort-Object -Unique)) {
        $dict = $o.dicts[$di]
        $old = $dict.Textures.data_items
        $list = New-Object 'System.Collections.Generic.List[CodeWalker.GameFiles.Texture]'
        for ($ti = 0; $ti -lt $old.Count; $ti++) {
          $t = $old[$ti]
          $p = $items | Where-Object { [int]$_.d -eq $di -and [int]$_.i -eq $ti } | Select-Object -First 1
          if (-not $p -or "$($t.Name)" -ne "$($p.name)") { $list.Add($t); continue }
          if ($p.mode -eq 'dds') { $bytes = [IO.File]::ReadAllBytes($p.dds) } else { $bytes = Get-Flat "$($p.kind)" }
          $nt = [CodeWalker.Utils.DDSIO]::GetTexture($bytes)
          $nt.Name = $t.Name; $nt.NameHash = $t.NameHash
          $list.Add($nt)
          $expect["$di|$ti"] = @{ name = "$($t.Name)"; w = [int]$nt.Width; h = [int]$nt.Height }
          [void]$done.Add(@{ d = $di; i = $ti; name = "$($t.Name)"; before = "$($t.Width)x$($t.Height) $($t.Format)"; after = "$($nt.Width)x$($nt.Height) $($nt.Format)"; mode = "$($p.mode)"; kind = "$($p.kind)" })
        }
        $dict.BuildFromTextureList($list)
      }
      $bytes = Save-CwFile $o $gen9
      [IO.File]::WriteAllBytes($Out, $bytes)
      # relecture du fichier écrit, dans le même format : même nombre de textures, tailles attendues
      $chk = Open-CwFile $Out $gen9
      if ($chk.dicts.Count -ne $o.dicts.Count) { throw "relecture : $($chk.dicts.Count) dictionnaires au lieu de $($o.dicts.Count)" }
      for ($di = 0; $di -lt $chk.dicts.Count; $di++) {
        $c = $chk.dicts[$di].Textures.data_items
        if ($c.Count -ne $counts[$di]) { throw "relecture : dictionnaire $di = $($c.Count) textures au lieu de $($counts[$di])" }
        for ($ti = 0; $ti -lt $c.Count; $ti++) {
          if ($c[$ti].Width -le 0) { throw "relecture : $($c[$ti].Name) lue en 0x0 (format gen9 mal géré)" }
          $e = $expect["$di|$ti"]
          if ($e -and ($c[$ti].Width -ne $e.w -or $c[$ti].Height -ne $e.h)) { throw "relecture : $($e.name) fait $($c[$ti].Width)x$($c[$ti].Height) au lieu de $($e.w)x$($e.h)" }
        }
      }
      Write-Result @{ ok = $true; gen9 = $gen9; replaced = $done; bytes = $bytes.Length }
    }
    'sheet' {
      # planche numérotée (4 x 3) des aperçus listés dans -Plan : [{ n, png, name }]
      $list = ConvertFrom-Json ([IO.File]::ReadAllText($Plan, [Text.Encoding]::UTF8))
      $list = @($list)
      $cell = 300; $cols = 4; $rows = [Math]::Ceiling($list.Count / $cols)
      $sheet = New-Object System.Drawing.Bitmap ($cols * $cell), ($rows * ($cell + 26))
      $g = [System.Drawing.Graphics]::FromImage($sheet); $g.Clear([System.Drawing.Color]::FromArgb(255, 40, 40, 40))
      $font = New-Object System.Drawing.Font 'Arial', 13, ([System.Drawing.FontStyle]::Bold)
      for ($k = 0; $k -lt $list.Count; $k++) {
        $it = $list[$k]; $x = ($k % $cols) * $cell; $y = [Math]::Floor($k / $cols) * ($cell + 26)
        if ($it.png -and (Test-Path -LiteralPath $it.png)) {
          $im = [System.Drawing.Image]::FromFile($it.png)
          $sc = [Math]::Min(($cell - 6) / $im.Width, ($cell - 6) / $im.Height)
          $g.DrawImage($im, $x + 3, $y + 3, [int][Math]::Max(1, $im.Width * $sc), [int][Math]::Max(1, $im.Height * $sc)); $im.Dispose()
        }
        $g.FillRectangle([System.Drawing.Brushes]::Black, $x, $y + $cell, $cell, 26)
        $g.DrawString(("#{0}" -f $it.n), $font, [System.Drawing.Brushes]::Yellow, $x + 4, $y + $cell + 2)
      }
      $g.Dispose(); $sheet.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png); $sheet.Dispose()
      Write-Result @{ ok = $true; count = $list.Count }
    }
    default { throw "commande inconnue : $Cmd" }
  }
} catch {
  $msg = $_.Exception.Message
  if ($_.Exception.InnerException) { $msg += " / " + $_.Exception.InnerException.Message }
  Write-Result @{ ok = $false; error = $msg; encrypted = ($msg -like 'ENCRYPTED:*') }
  exit 1
}
