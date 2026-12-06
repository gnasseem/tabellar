// Updating Tabellar from its GitHub releases, without npm. A release holds the
// npm package's files as tabellar-<version>.tar.gz and .zip, and SHA256SUMS,
// whose file names say the version, so one small download tells whether there
// is a newer one. The install's own folder (the one holding bin/, dist/ and
// package.json) is replaced in place, so the command, the login item and the
// Mac app keep pointing at the same path.

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME, KEYCHAIN, WIN, sibling } from "./config.ts";
import { STARTUP_LINK, powershell } from "./windows.ts";

// TABELLAR_RELEASES points elsewhere for a test; it has the same shape as GitHub's.
const RELEASES = process.env.TABELLAR_RELEASES || "https://github.com/gnasseem/tabellar/releases";
const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

export const VERSION: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

type Release = { version: string; file: string; sha256: string };

// Whether version a is newer than b, by its numbers.
export function newer(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

// The tarball's line of a SHA256SUMS file.
export function releaseOf(sums: string): Release | null {
  const m = sums.match(/^([0-9a-f]{64})\s+\*?(tabellar-(\d+\.\d+\.\d+)\.tar\.gz)$/m);
  return m ? { sha256: m[1], file: m[2], version: m[3] } : null;
}

let known: { at: number; release: Release | null } | null = null;

// The latest release, asked of GitHub at most once an hour unless fresh.
export async function latest(fresh = false): Promise<Release | null> {
  if (!fresh && known && Date.now() - known.at < 3600_000) return known.release;
  const r = await fetch(`${RELEASES}/latest/download/SHA256SUMS`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(r.status === 404 ? "There is no release yet." : `GitHub answered ${r.status}.`);
  known = { at: Date.now(), release: releaseOf(await r.text()) };
  return known.release;
}

// Why this copy cannot update itself, or null when it can.
export function cannotUpdate(): string | null {
  if (existsSync(join(ROOT, "server", "tabellar.ts"))) return "This copy runs from its source. Update it with git pull, then tabellar restart.";
  if (existsSync("/.dockerenv")) return "This copy runs in a container. Its image is updated where it was made.";
  try {
    accessSync(dirname(ROOT), constants.W_OK);
  } catch {
    return "This copy was installed where it cannot write. Update it the way it was installed: npm install -g tabellar.";
  }
  return null;
}

// Downloads the release, checks it against SHA256SUMS and puts it in place of
// this install. The running process keeps the code it has loaded; a restart
// runs the new one.
let installing = false;
export async function install(release: Release): Promise<void> {
  const why = cannotUpdate();
  if (why) throw new Error(why);
  if (installing) throw new Error("An update is already under way.");
  installing = true;
  const tmp = mkdtempSync(join(dirname(ROOT), ".tabellar-update-"));
  try {
    const r = await fetch(`${RELEASES}/download/v${release.version}/${release.file}`, { signal: AbortSignal.timeout(300_000) });
    if (!r.ok) throw new Error(`The download of ${release.file} failed (${r.status}).`);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== release.sha256) throw new Error(`The download of ${release.file} does not match its checksum.`);
    const tarball = join(tmp, release.file);
    const app = join(tmp, "app");
    writeFileSync(tarball, bytes);
    mkdirSync(app);
    const x = spawnSync("tar", ["-xzf", tarball, "-C", app, "--strip-components", "1"], { encoding: "utf8" });
    if (x.status !== 0) throw new Error(`The release could not be unpacked: ${x.stderr.trim()}`);
    const got = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version;
    if (got !== release.version || !existsSync(join(app, "bin", "tabellar.js"))) throw new Error("The release does not hold what its name says.");
    const old = join(tmp, "old");
    renameSync(ROOT, old);
    try {
      renameSync(app, ROOT);
    } catch (e) {
      renameSync(old, ROOT);
      throw e;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    installing = false;
  }
}

// Has `tabellar restart` stop this server and start the installed code, from a
// process of its own so it outlives this one. A server started by `serve`
// comes back headless.
export function restartLater(): void {
  const serve = process.argv.includes("serve") || process.argv.includes("--serve") ? ["--serve"] : [];
  runCommand(["restart", "--no-open", ...serve]);
}

// The tabellar command in a process of its own, which outlives this one.
export function runCommand(args: string[]): void {
  const log = openSync(join(HOME, "server.log"), "a");
  spawn(process.execPath, [sibling("tabellar"), ...args], { detached: true, stdio: ["ignore", log, log], env: process.env }).unref();
}

// ── Removing Tabellar ───────────────────────────────────────────────────────

// Where the installer puts Tabellar and its Node: install.sh, or on Windows
// install.ps1.
const LOCAL = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
const RUNTIME = WIN ? join(LOCAL, "Programs", "Tabellar") : join(homedir(), ".tabellar-runtime");

// Why this copy cannot remove itself, or null: only what the installer put in
// its folder can.
export function cannotRemove(): string | null {
  return ROOT.startsWith(`${RUNTIME}${sep}`) ? null : "This copy was not installed by Tabellar's installer. Remove it the way it was installed: a checkout by deleting its folder, npm with npm uninstall -g tabellar.";
}

// Windows: the Start menu shortcut, the entry in Settings, Apps, the folder on
// the user's PATH; the folder itself goes a moment after this process, which
// runs the Node in it.
function removeWindowsInstall(): void {
  const start = join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Tabellar.lnk");
  rmSync(start, { force: true });
  rmSync(STARTUP_LINK, { force: true });
  powershell(`Remove-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Tabellar' -Recurse -ErrorAction SilentlyContinue
$p = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($p) { [Environment]::SetEnvironmentVariable('Path', (($p -split ';') | Where-Object { $_ -and $_ -ne $env:TB_DIR }) -join ';', 'User') }`, { env: { TB_DIR: RUNTIME } });
  spawn("cmd.exe", ["/d", "/c", `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${RUNTIME}"`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

// Everything the installer put here: ~/.tabellar-runtime (this install and
// its Node), Tabellar.app and the command in ~/.local/bin. With data, also
// the data folder, every secret, and each mailbox's sign-in, revoked where
// the provider allows. The server is stopped and the login item removed
// before this.
export async function removeInstall(data: boolean): Promise<void> {
  const why = cannotRemove();
  if (why) throw new Error(why);
  if (data) {
    const { db } = await import("./db.ts");
    const { mail } = await import("./providers.ts");
    const { data: accounts } = await db.from("accounts").select("*");
    for (const a of accounts ?? []) await mail(a as never).disconnect(a as never).catch(() => {});
    if (KEYCHAIN) for (let i = 0; i < 200 && spawnSync("security", ["delete-generic-password", "-s", "tabellar"], { stdio: "ignore" }).status === 0; i++);
    rmSync(HOME, { recursive: true, force: true });
  }
  if (WIN) return removeWindowsInstall();
  (await import("./macapp.ts")).removeMacApp();
  const bin = join(homedir(), ".local", "bin", "tabellar");
  if (existsSync(bin) && readFileSync(bin, "utf8").includes(RUNTIME)) rmSync(bin, { force: true });
  rmSync(RUNTIME, { recursive: true, force: true });
}
