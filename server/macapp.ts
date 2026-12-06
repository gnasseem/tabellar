// Tabellar.app in ~/Applications, made on the Mac itself, so it carries no
// quarantine flag and macOS opens it without notarization or an Apple
// Developer account. It is a script that runs the installed Node on this
// install's command: opened from Finder, Launchpad or the Dock it opens the
// window of the running Tabellar or starts it; with arguments it is the
// command, which is how the login item starts it, so Login Items shows
// Tabellar and its icon. Ad-hoc signed. LSUIElement, since the menu bar item
// is Tabellar's presence. Made only for an install from a release, never for
// a checkout.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HOME, HOME, MAC, sibling } from "./config.ts";
import { nodePath } from "./autostart.ts";

export const BUNDLE_ID = "com.tabellar.app";
export const APP = join(homedir(), "Applications", "Tabellar.app");
export const APP_EXEC = join(APP, "Contents", "MacOS", "Tabellar");
const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const CLI = sibling("tabellar");

// An install from a release or npm, which has dist/ and no server/ sources.
export const releaseInstall = () => !existsSync(join(ROOT, "server", "tabellar.ts"));

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function script(): string {
  const log = join(HOME, "server.log");
  return `#!/bin/sh
# Tabellar.app: with no arguments (Finder, Launchpad, the Dock), the window of
# the running Tabellar, or Tabellar started; with arguments, the tabellar
# command, as the login item runs it.
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
${HOME === DEFAULT_HOME ? "" : `export TABELLAR_HOME=${sh(HOME)}\n`}NODE=${sh(nodePath())}
CLI=${sh(CLI)}
[ "$#" -gt 0 ] && exec "$NODE" "$CLI" "$@"
"$NODE" "$CLI" open >/dev/null 2>&1 && exit 0
mkdir -p ${sh(HOME)}
exec "$NODE" "$CLI" start >> ${sh(log)} 2>&1
`;
}

function plist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>Tabellar</string>
  <key>CFBundleDisplayName</key><string>Tabellar</string>
  <key>CFBundleExecutable</key><string>Tabellar</string>
  <key>CFBundleIconFile</key><string>Tabellar</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${xml(version)}</string>
  <key>CFBundleVersion</key><string>${xml(version)}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
}

// Whether ~/Applications/Tabellar.app runs this install.
export function appRunsThis(): boolean {
  try {
    return readFileSync(APP_EXEC, "utf8").includes(`CLI=${sh(CLI)}\n`);
  } catch {
    return false;
  }
}

// Makes the app, or brings it up to date with this install. Returns whether
// it is there.
export function makeMacApp(): boolean {
  if (!MAC || !releaseInstall()) return false;
  const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;
  const info = join(APP, "Contents", "Info.plist");
  const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;
  if (same(APP_EXEC, script()) && same(info, plist(version))) return true;
  const icon = join(ROOT, "frontend", "dist", "icon.icns");
  // Made beside it and moved in whole, so Finder never sees half an app.
  const next = `${APP}.new`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(join(next, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(next, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(next, "Contents", "Info.plist"), plist(version));
  writeFileSync(join(next, "Contents", "MacOS", "Tabellar"), script());
  chmodSync(join(next, "Contents", "MacOS", "Tabellar"), 0o755);
  if (existsSync(icon)) writeFileSync(join(next, "Contents", "Resources", "Tabellar.icns"), readFileSync(icon));
  spawnSync("codesign", ["--force", "--sign", "-", next], { stdio: "ignore" });
  rmSync(APP, { recursive: true, force: true });
  renameSync(next, APP);
  // Launchpad and Spotlight learn of it now rather than at their next scan.
  spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", APP], { stdio: "ignore" });
  return true;
}

export function removeMacApp(): void {
  if (appRunsThis()) rmSync(APP, { recursive: true, force: true });
}
