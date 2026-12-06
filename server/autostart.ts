// Starting Tabellar on its own and keeping it running: at login on a Mac,
// through a launchd agent in ~/Library/LaunchAgents, at sign-in on Windows,
// through a shortcut in the Startup folder (no admin rights), and with the
// machine on Linux, through a systemd user service. Either restarts the server if it
// crashes, but not after a clean exit, so `tabellar autostart off` and a
// deliberate stop stay stopped.

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { DEFAULT_HOME, ENV_FILE, HOME, MAC, sibling } from "./config.ts";
import { APP_EXEC, BUNDLE_ID, appRunsThis } from "./macapp.ts";
import { STARTUP_LINK, WIN, makeShortcut } from "./windows.ts";

const LABEL = "com.tabellar.server";
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const UNIT = join(homedir(), ".config", "systemd", "user", "tabellar.service");
const CLI = sibling("tabellar");

// Node by a path that survives an update. Homebrew's own path names the
// version (/opt/homebrew/Cellar/node/25.8.1/bin/node) and is deleted with it;
// the link in its bin folder stays.
export function nodePath(): string {
  for (const link of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
    try {
      if (realpathSync(link) === realpathSync(process.execPath)) return link;
    } catch {
      // not there
    }
  }
  return process.execPath;
}
const DOMAIN = `gui/${userInfo().uid}`;

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function autostartInstalled(): boolean {
  return existsSync(WIN ? STARTUP_LINK : MAC ? PLIST : UNIT);
}

// Windows: Node on the command, minimised; `start` puts the server in a
// hidden process of its own and the console goes.
const windowsShortcut = () => makeShortcut(STARTUP_LINK, process.execPath, [CLI, "start", "--no-open"], fileURLToPath(new URL("../frontend/dist/icon.ico", import.meta.url)));

// Whether what starts on its own is this data folder's.
export function autostartHere(): boolean {
  if (!autostartInstalled()) return false;
  if (WIN) return HOME === DEFAULT_HOME;
  const file = MAC ? PLIST : ENV_FILE;
  const set = (existsSync(file) ? readFileSync(file, "utf8") : "").match(MAC ? /<key>TABELLAR_HOME<\/key><string>(.*?)<\/string>/ : /^TABELLAR_HOME='(.*)'$/m)?.[1];
  return HOME === (set ?? DEFAULT_HOME) || xml(HOME) === set;
}

// What the login item runs: Tabellar.app when it runs this install, so Login
// Items shows Tabellar, else Node on the command.
function programArguments(): string[] {
  return appRunsThis() ? [APP_EXEC, "start", "--no-open"] : [nodePath(), CLI, "start", "--no-open"];
}
const programXml = (args: string[]) => `<key>ProgramArguments</key>\n  <array>\n${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}\n  </array>`;

// A login item made by an install at another path (the installer once put
// Tabellar under npm's folder), or from before Tabellar.app, is pointed at
// what runs this one, its settings kept.
export function repointAutostart(): void {
  if (!autostartInstalled()) return;
  if (WIN) return void windowsShortcut();
  const file = MAC ? PLIST : UNIT;
  const text = readFileSync(file, "utf8");
  let next = text;
  if (MAC) {
    const block = /<key>ProgramArguments<\/key>\s*<array>[\s\S]*?<\/array>/;
    next = text.replace(block, () => programXml(programArguments()));
    if (appRunsThis() && !next.includes("AssociatedBundleIdentifiers")) next = next.replace("<key>EnvironmentVariables</key>", `<key>AssociatedBundleIdentifiers</key><string>${BUNDLE_ID}</string>\n  <key>EnvironmentVariables</key>`);
  } else {
    const old = text.match(/^ExecStart="(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)"/m)?.[1];
    const now = CLI.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%").replace(/\$/g, "$$$$");
    if (old) next = text.replace(old, () => now);
  }
  if (next === text) return;
  writeFileSync(file, next);
  if (MAC) {
    spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], { stdio: "ignore" });
    spawnSync("launchctl", ["bootstrap", DOMAIN, PLIST], { stdio: "ignore" });
  } else spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
}

// The launch agent's property list.
export function autostartPlist(): string {
  const env: Record<string, string> = {
    // launchd starts with a bare PATH; osascript, security and Ollama live here.
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
  };
  for (const name of ["TABELLAR_HOME", "TABELLAR_PASSPHRASE"]) if (process.env[name]) env[name] = process.env[name]!;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  ${programXml(programArguments())}${appRunsThis() ? `\n  <key>AssociatedBundleIdentifiers</key><string>${BUNDLE_ID}</string>` : ""}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(join(HOME, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(HOME, "server.log"))}</string>
</dict>
</plist>
`;
}

// The systemd unit. What it needs to know is in ENV_FILE.
export function autostartUnit(): string {
  const arg = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
  return `[Unit]
Description=Tabellar
After=network-online.target

[Service]
ExecStart=${arg(process.execPath)} ${arg(CLI)} serve
EnvironmentFile=-%h/.config/tabellar.env
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

// In single quotes, systemd and Node read a value the same way, as it is.
export function environmentFile(env: Record<string, string | undefined>): string {
  return ["TABELLAR_PASSPHRASE", "TABELLAR_HOME", "TZ"]
    .filter((name) => env[name])
    .map((name) => {
      if (/['\r\n]/.test(env[name]!)) throw new Error(`${name} cannot contain a single quote or a line break.`);
      return `${name}='${env[name]}'\n`;
    })
    .join("");
}

function installUnit(): void {
  const run = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
  if (run("show-environment").status !== 0) throw new Error("There is no systemd here to start Tabellar. In a container, let its restart policy keep `tabellar serve` running.");
  mkdirSync(dirname(UNIT), { recursive: true });
  writeFileSync(ENV_FILE, environmentFile(process.env), { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
  writeFileSync(UNIT, autostartUnit());
  run("daemon-reload");
  const r = run("enable", "--now", "tabellar.service");
  if (r.status !== 0) throw new Error(`systemctl could not start Tabellar: ${r.stderr.trim() || r.status}`);
  // Without this a user's services end when they log out.
  if (spawnSync("loginctl", ["enable-linger"]).status !== 0) throw new Error("Tabellar runs, but would stop when you log out. Run: sudo loginctl enable-linger $USER");
}

export function installAutostart(): void {
  if (WIN) {
    if (!windowsShortcut()) throw new Error("Windows did not let Tabellar add itself to the Startup folder.");
    return;
  }
  if (!MAC) return installUnit();
  mkdirSync(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(PLIST, autostartPlist(), { mode: 0o600 });
  chmodSync(PLIST, 0o600);
  spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], { stdio: "ignore" });
  const r = spawnSync("launchctl", ["bootstrap", DOMAIN, PLIST], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`launchctl could not load the login item: ${r.stderr.trim() || r.status}`);
}

// Have the login item run Tabellar now. A process of a Terminal window ends with
// the window; this one does not.
export function startInBackground(): boolean {
  if (WIN) {
    spawn(process.execPath, [CLI, "start", "--no-open"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return true;
  }
  if (!MAC) return spawnSync("systemctl", ["--user", "start", "tabellar.service"], { stdio: "ignore" }).status === 0;
  if (spawnSync("launchctl", ["print", `${DOMAIN}/${LABEL}`], { stdio: "ignore" }).status !== 0) spawnSync("launchctl", ["bootstrap", DOMAIN, PLIST], { stdio: "ignore" });
  return spawnSync("launchctl", ["kickstart", `${DOMAIN}/${LABEL}`], { stdio: "ignore" }).status === 0;
}

// Whether the login item's (or the unit's) process is still alive, which it can
// be for a moment after its server has stopped answering.
export function runningInBackground(): boolean {
  if (WIN) return false;
  if (!MAC) return spawnSync("systemctl", ["--user", "is-active", "--quiet", "tabellar.service"]).status === 0;
  return /^\tstate = running$/m.test(spawnSync("launchctl", ["print", `${DOMAIN}/${LABEL}`], { encoding: "utf8" }).stdout ?? "");
}

// Unloading the agent stops the server it started, which may be the very
// process handling this request, so the unload waits a moment for the reply
// to go out.
export function removeAutostart(): void {
  if (WIN) {
    if (existsSync(STARTUP_LINK)) unlinkSync(STARTUP_LINK);
    return;
  }
  if (!MAC) {
    spawnSync("systemctl", ["--user", "disable", "--now", "tabellar.service"], { stdio: "ignore" });
    if (existsSync(UNIT)) unlinkSync(UNIT);
    return;
  }
  if (existsSync(PLIST)) unlinkSync(PLIST);
  setTimeout(() => spawnSync("launchctl", ["bootout", `${DOMAIN}/${LABEL}`], { stdio: "ignore" }), 500);
}
