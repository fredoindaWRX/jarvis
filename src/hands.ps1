# Jarvis's hands and eyes on the mouse (Windows user32).
#   -Mode hands : reads one command per line on stdin, answers "OK ..." or "ERR ..." per line.
#       pos | move X Y | click X Y left|right|double | scroll X Y NOTCHES (positive = down) | key ctrl+shift+s | type <base64 of UTF-8 text>
#   -Mode clicks: prints "CLICK X Y" / "RCLICK X Y" whenever the user presses a mouse button (used while Jarvis is being shown a task).
# Coordinates are physical screen pixels.
param([string]$Mode = 'hands')

function Say([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }

$source = @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class JarvisHands {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct U { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public U u; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);

  public static void Init() {
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch { SetProcessDPIAware(); }
  }
  static void Send(INPUT i) { SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  static void Mouse(uint flags, uint data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; Send(i); }
  static void Key(ushort vk, bool up, bool ext) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = (up ? 2u : 0u) | (ext ? 1u : 0u); Send(i); }
  static void Uni(char c, bool up) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wScan = c; i.u.ki.dwFlags = 4u | (up ? 2u : 0u); Send(i); }

  public static string Pos() { POINT p; GetCursorPos(out p); return p.X + " " + p.Y; }
  public static void Move(int x, int y) { SetCursorPos(x, y); }
  public static void Click(int x, int y, string kind) {
    SetCursorPos(x, y); Thread.Sleep(80);
    if (kind == "right") { Mouse(0x8, 0); Thread.Sleep(40); Mouse(0x10, 0); return; }
    Mouse(0x2, 0); Thread.Sleep(40); Mouse(0x4, 0);
    if (kind == "double") { Thread.Sleep(90); Mouse(0x2, 0); Thread.Sleep(40); Mouse(0x4, 0); }
  }
  public static void Scroll(int x, int y, int notches) {
    SetCursorPos(x, y); Thread.Sleep(60);
    Mouse(0x800, unchecked((uint)(-notches * 120)));
  }
  public static void Type(string s) {
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { Key(0x0D, false, false); Key(0x0D, true, false); }
      else if (c == '\t') { Key(0x09, false, false); Key(0x09, true, false); }
      else { Uni(c, false); Uni(c, true); }
      Thread.Sleep(8);
    }
  }
  public static void Combo(ushort[] vks, bool[] ext) {
    for (int i = 0; i < vks.Length; i++) { Key(vks[i], false, ext[i]); Thread.Sleep(25); }
    for (int i = vks.Length - 1; i >= 0; i--) { Key(vks[i], true, ext[i]); Thread.Sleep(25); }
  }
}
'@

try {
  Add-Type -TypeDefinition $source
  [JarvisHands]::Init()
} catch {
  Say ("ERR " + $_.Exception.Message)
  exit 1
}

if ($Mode -eq 'clicks') {
  Say 'READY'
  $left = $false; $right = $false
  while ($true) {
    $l = ([JarvisHands]::GetAsyncKeyState(1) -band 0x8000) -ne 0
    $r = ([JarvisHands]::GetAsyncKeyState(2) -band 0x8000) -ne 0
    if ($l -and -not $left) { Say ('CLICK ' + [JarvisHands]::Pos()) }
    if ($r -and -not $right) { Say ('RCLICK ' + [JarvisHands]::Pos()) }
    $left = $l; $right = $r
    Start-Sleep -Milliseconds 20
  }
}

# name -> virtual key code; the second list holds the keys Windows calls "extended"
$keys = @{
  ctrl = 0x11; control = 0x11; shift = 0x10; alt = 0x12; win = 0x5B; windows = 0x5B
  enter = 0x0D; return = 0x0D; tab = 0x09; esc = 0x1B; escape = 0x1B; space = 0x20; backspace = 0x08
  delete = 0x2E; del = 0x2E; insert = 0x2D; home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22
  up = 0x26; down = 0x28; left = 0x25; right = 0x27; printscreen = 0x2C; capslock = 0x14
  minus = 0xBD; plus = 0xBB; equals = 0xBB; comma = 0xBC; period = 0xBE; slash = 0xBF
}
1..12 | ForEach-Object { $keys["f$_"] = 0x6F + $_ }
$extended = @(0x5B, 0x2E, 0x2D, 0x24, 0x23, 0x21, 0x22, 0x26, 0x28, 0x25, 0x27)

Say 'READY'
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $p = $line.Trim() -split '\s+'
    switch ($p[0]) {
      'pos' { Say ('OK ' + [JarvisHands]::Pos()) }
      'move' { [JarvisHands]::Move([int]$p[1], [int]$p[2]); Say 'OK' }
      'click' { [JarvisHands]::Click([int]$p[1], [int]$p[2], $p[3]); Say 'OK' }
      'scroll' { [JarvisHands]::Scroll([int]$p[1], [int]$p[2], [int]$p[3]); Say 'OK' }
      'type' {
        [JarvisHands]::Type([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1])))
        Say 'OK'
      }
      'key' {
        $vks = @(); $ext = @()
        foreach ($name in ($p[1].ToLower() -split '\+')) {
          if ($keys.ContainsKey($name)) { $vk = $keys[$name] }
          elseif ($name.Length -eq 1 -and $name -match '[a-z0-9]') { $vk = [int][char]$name.ToUpper() }
          else { throw "unknown key '$name'" }
          $vks += [uint16]$vk; $ext += ($extended -contains $vk)
        }
        [JarvisHands]::Combo([uint16[]]$vks, [bool[]]$ext)
        Say 'OK'
      }
      default { Say 'ERR unknown command' }
    }
  } catch {
    Say ('ERR ' + $_.Exception.Message)
  }
}
