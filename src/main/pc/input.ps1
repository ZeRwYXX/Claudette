# ZOX DevStudio - pilote souris / clavier (processus persistant, une commande JSON par ligne sur stdin)
# Coordonnees en pixels PHYSIQUES de l'ecran virtuel (processus DPI-aware).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ZoxInput {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
[ZoxInput]::SetProcessDPIAware() | Out-Null

function Btn($b) {
  switch ($b) { 'right' { return @(0x0008, 0x0010) } 'middle' { return @(0x0020, 0x0040) } default { return @(0x0002, 0x0004) } }
}

[Console]::Out.WriteLine('READY')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $c = $null
  try {
    $c = $line | ConvertFrom-Json
    switch ($c.op) {
      'move'   { [ZoxInput]::SetCursorPos([int]$c.x, [int]$c.y) | Out-Null }
      'click'  {
        [ZoxInput]::SetCursorPos([int]$c.x, [int]$c.y) | Out-Null
        Start-Sleep -Milliseconds 40
        $f = Btn $c.button
        $n = 1; if ($c.double) { $n = 2 }
        for ($i = 0; $i -lt $n; $i++) {
          [ZoxInput]::mouse_event($f[0], 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30
          [ZoxInput]::mouse_event($f[1], 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
        }
      }
      'drag'   {
        [ZoxInput]::SetCursorPos([int]$c.x, [int]$c.y) | Out-Null; Start-Sleep -Milliseconds 40
        [ZoxInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        for ($i = 1; $i -le 20; $i++) {
          $x = [int]($c.x + ($c.x2 - $c.x) * $i / 20); $y = [int]($c.y + ($c.y2 - $c.y) * $i / 20)
          [ZoxInput]::SetCursorPos($x, $y) | Out-Null; Start-Sleep -Milliseconds 15
        }
        [ZoxInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      }
      'scroll' { [ZoxInput]::mouse_event(0x0800, 0, 0, [int]($c.amount * 120), [UIntPtr]::Zero) }
      'type'   { [System.Windows.Forms.SendKeys]::SendWait([string]$c.text) }
      'keys'   {
        if ($c.win) { [ZoxInput]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero) }
        if ($c.text) { [System.Windows.Forms.SendKeys]::SendWait([string]$c.text) }
        if ($c.win) { [ZoxInput]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero) }
      }
      'pos'    { $p = New-Object ZoxInput+POINT; [ZoxInput]::GetCursorPos([ref]$p) | Out-Null; [Console]::Out.WriteLine("POS $($c.id) $($p.X) $($p.Y)"); continue }
    }
    [Console]::Out.WriteLine("OK $($c.id)")
  } catch {
    $id = ''; if ($c) { $id = $c.id }
    [Console]::Out.WriteLine("ERR $id $($_.Exception.Message)")
  }
}
