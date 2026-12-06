// What Windows does where a Mac has a command of its own, through PowerShell,
// which every Windows has: the key that unlocks the secrets file, kept with
// DPAPI; notifications; the tray icon; keeping the PC awake; shortcuts in the
// Start menu and the Startup folder; opening a link. Text from mail never
// goes into a script: it is passed in environment variables or on stdin.
//
// Where PowerShell runs in Constrained Language Mode (some companies), .NET is
// out of reach: there is no tray icon, toast or keep-awake, and the secrets
// passphrase comes from TABELLAR_PASSPHRASE instead.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const WIN = process.platform === "win32";

const POWERSHELL = "powershell.exe";
const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");
const ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"];

// Runs a script and returns its output, or null when it failed.
export function powershell(script: string, opts: { input?: string; env?: Record<string, string> } = {}): string | null {
  const r = spawnSync(POWERSHELL, [...ARGS, encoded(script)], { input: opts.input, env: { ...process.env, ...opts.env }, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

// A script that keeps running beside the server, ended with it.
export function powershellChild(script: string, env: Record<string, string> = {}): ChildProcess {
  const c = spawn(POWERSHELL, [...ARGS, encoded(script)], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  c.on("error", () => {});
  c.stdin!.on("error", () => {});
  return c;
}

// ── The secrets passphrase ──────────────────────────────────────────────────

// A random passphrase for the secrets file, kept in HOME/secrets.key with
// DPAPI for the current user, so only this Windows account can read it and
// nobody has to type one.
export function dpapiPassphrase(home: string): string | null {
  const file = join(home, "secrets.key");
  const unprotect = `Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))`;
  if (existsSync(file)) {
    const out = powershell(unprotect, { input: readFileSync(file, "utf8") });
    return out ? Buffer.from(out, "base64").toString("utf8") : null;
  }
  const phrase = randomBytes(32).toString("base64url");
  const sealed = powershell(
    `Add-Type -AssemblyName System.Security
$b = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd().Trim())
[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))`,
    { input: phrase },
  );
  if (!sealed) return null;
  writeFileSync(file, sealed, { mode: 0o600 });
  return phrase;
}

// ── Notifications ───────────────────────────────────────────────────────────

// A toast, shown as coming from PowerShell: an app needs an installed package
// identity to show its own name.
const TOAST = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText04)
$x = $t.GetElementsByTagName('text')
$x.Item(0).AppendChild($t.CreateTextNode($env:TB_TITLE)) | Out-Null
$x.Item(1).AppendChild($t.CreateTextNode($env:TB_SUBTITLE)) | Out-Null
$x.Item(2).AppendChild($t.CreateTextNode($env:TB_BODY)) | Out-Null
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($t))`;

export function toast(title: string, subtitle: string, body: string): void {
  const c = spawn(POWERSHELL, [...ARGS, encoded(TOAST)], { env: { ...process.env, TB_TITLE: title, TB_SUBTITLE: subtitle, TB_BODY: body }, stdio: "ignore", windowsHide: true });
  c.on("error", () => {});
}

// ── The tray icon ───────────────────────────────────────────────────────────

// The same protocol as the Mac's menu bar item (menubar.ts): a line of JSON on
// stdin with what to show, the chosen item's name on stdout, gone when stdin
// closes. Written in C#, compiled by PowerShell when it starts.
const TRAY_CS = `
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public static class TabellarTray {
  static NotifyIcon icon;
  static readonly ConcurrentQueue<string> lines = new ConcurrentQueue<string>();
  static readonly Stream output = Console.OpenStandardOutput();

  static void Say(string s) {
    byte[] b = Encoding.UTF8.GetBytes(s + "\\n");
    output.Write(b, 0, b.Length);
    output.Flush();
  }

  public static void Run(string iconPath) {
    icon = new NotifyIcon();
    icon.Icon = File.Exists(iconPath) ? new Icon(iconPath, 16, 16) : SystemIcons.Application;
    icon.Text = "Tabellar";
    icon.Visible = true;
    icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Say("open"); };
    var reader = new Thread(() => {
      var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      string line;
      while ((line = input.ReadLine()) != null) lines.Enqueue(line);
      lines.Enqueue(null);
    });
    reader.IsBackground = true;
    reader.Start();
    var timer = new System.Windows.Forms.Timer();
    timer.Interval = 250;
    timer.Tick += (s, e) => {
      string line;
      while (lines.TryDequeue(out line)) {
        if (line == null) { icon.Visible = false; Application.Exit(); return; }
        if (line.Length > 0) Show(line);
      }
    };
    timer.Start();
    Application.Run();
  }

  static void Show(string json) {
    var s = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
    int need = s.ContainsKey("need") && s["need"] != null ? Convert.ToInt32(s["need"]) : 0;
    bool paused = s.ContainsKey("paused") && s["paused"] is bool && (bool)s["paused"];
    var code = s.ContainsKey("code") ? s["code"] as Dictionary<string, object> : null;
    string status = need == 0 ? "Nothing needs you" : need == 1 ? "1 email needs you" : need + " emails need you";
    string tip = "Tabellar: " + status + (paused ? ", paused" : "");
    icon.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
    var menu = new ContextMenuStrip();
    var top = menu.Items.Add(status, null, (o, e) => Say("open"));
    top.Enabled = need > 0;
    if (code != null && code.ContainsKey("code")) menu.Items.Add("Copy code " + code["code"] + " from " + (code.ContainsKey("who") ? code["who"] : ""), null, (o, e) => Say("copy"));
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add("Open Tabellar", null, (o, e) => Say("open"));
    menu.Items.Add(paused ? "Resume" : "Pause", null, (o, e) => Say("pause"));
    var old = icon.ContextMenuStrip;
    icon.ContextMenuStrip = menu;
    if (old != null) old.Dispose();
  }
}
`;

export function trayChild(iconPath: string): ChildProcess {
  return powershellChild(
    `Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Web.Extensions -TypeDefinition $env:TB_CS
[TabellarTray]::Run($env:TB_ICON)`,
    { TB_CS: TRAY_CS, TB_ICON: iconPath },
  );
}

// ── Keeping awake ───────────────────────────────────────────────────────────

// While plugged in, the PC does not sleep (the display still may); on battery
// it may. Ends when Tabellar does.
export function keepAwakeChild(): ChildProcess {
  return powershellChild(
    `Add-Type -AssemblyName System.Windows.Forms
Add-Type -Name Power -Namespace Tabellar -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
$parent = [int]$env:TB_PARENT
while (Get-Process -Id $parent -ErrorAction SilentlyContinue) {
  $plugged = [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq 'Online'
  [Tabellar.Power]::SetThreadExecutionState($(if ($plugged) { 0x80000001 } else { 0x80000000 })) | Out-Null
  Start-Sleep -Seconds 60
}`,
    { TB_PARENT: String(process.pid) },
  );
}

// ── Shortcuts and links ─────────────────────────────────────────────────────

const appData = () => process.env.APPDATA || join(homedir(), "AppData", "Roaming");
export const STARTUP_LINK = join(appData(), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Tabellar.lnk");

// A shortcut that runs a program minimised, so its console is not in the way.
export function makeShortcut(path: string, target: string, args: string[], icon?: string): boolean {
  const quoted = args.map((a) => `"${a}"`).join(" ");
  return (
    powershell(
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:TB_PATH)
$s.TargetPath = $env:TB_TARGET
$s.Arguments = $env:TB_ARGS
$s.WindowStyle = 7
if ($env:TB_ICON) { $s.IconLocation = $env:TB_ICON }
$s.Save()`,
      { env: { TB_PATH: path, TB_TARGET: target, TB_ARGS: quoted, TB_ICON: icon ?? "" } },
    ) !== null
  );
}

// A file into the Recycle Bin.
export function recycle(path: string): boolean {
  return powershell(`Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:TB_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')`, { env: { TB_PATH: path } }) !== null;
}

// Whether a file is signed with a valid Authenticode signature whose
// certificate names the publisher.
export function signedBy(path: string, publisher: string): boolean {
  const out = powershell(`$s = Get-AuthenticodeSignature -LiteralPath $env:TB_PATH
"$($s.Status)|$($s.SignerCertificate.Subject)"`, { env: { TB_PATH: path } });
  const [status, subject = ""] = (out ?? "").split("|");
  return status === "Valid" && subject.includes(publisher);
}

// The default browser, without a shell in between.
export function openLink(url: string): void {
  const c = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { stdio: "ignore", detached: true, windowsHide: true });
  c.on("error", () => {});
  c.unref();
}
