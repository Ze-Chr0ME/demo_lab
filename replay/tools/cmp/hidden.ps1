# Runs a program on a separate, never-shown Windows desktop ("dustlab") and waits for it.
# Nothing appears on the user's screens or taskbar, and focus is never taken.
# usage: powershell -NoProfile -ExecutionPolicy Bypass -File hidden.ps1 <exe> [args...]
# The child inherits this process's environment and current directory. Exit code is passed through.
param([Parameter(Mandatory = $true)][string]$Exe, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class HiddenDesk {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SI { public int cb; public string r; public string desk; public string title; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr hp, ht; public int pid, tid; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktop(string name, IntPtr d, IntPtr dm, int f, uint access, IntPtr sa);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref SI si, out PI pi);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  public static int Run(string cmdline, string dir) {
    // Keep the desktop handle open for the child's lifetime (GENERIC_ALL).
    IntPtr d = CreateDesktop("dustlab", IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (d == IntPtr.Zero) throw new Exception("CreateDesktop failed " + Marshal.GetLastWin32Error());
    var si = new SI(); si.cb = Marshal.SizeOf(si); si.desk = "dustlab";
    PI pi;
    if (!CreateProcess(null, new StringBuilder(cmdline), IntPtr.Zero, IntPtr.Zero, false, 0x400 /*UNICODE_ENVIRONMENT*/, IntPtr.Zero, dir, ref si, out pi))
      throw new Exception("CreateProcess failed " + Marshal.GetLastWin32Error());
    WaitForSingleObject(pi.hp, 0xFFFFFFFF);
    uint code; GetExitCodeProcess(pi.hp, out code); return (int)code;
  }
}
"@
function Quote([string]$a) { if ($a -match '[\s"]' -or $a -eq '') { '"' + ($a -replace '"', '\"') + '"' } else { $a } }
$cmd = (@($Exe) + $Rest | ForEach-Object { Quote $_ }) -join ' '
exit [HiddenDesk]::Run($cmd, (Get-Location).Path)
