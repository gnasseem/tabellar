#!/bin/sh
# Tabellar's installer, for a Mac or Linux:
#
#   curl -fsSL https://gnasseem.github.io/tabellar/install.sh | sh
#
# Tabellar needs Node 24 or newer. When this machine has none, Node is
# downloaded from nodejs.org, checked against its published checksum, and kept
# in ~/.tabellar-runtime, apart from anything else on the machine. Tabellar's
# latest release comes from GitHub, checked against its SHA256SUMS, into
# ~/.tabellar-runtime/app (from npm only when GitHub cannot be reached),
# `tabellar` is linked into ~/.local/bin, and it starts: the window opens and
# setup goes on there. Nothing needs sudo or npm. `tabellar update` (or
# Settings, General) brings later releases the same way.
set -eu

RUNTIME="$HOME/.tabellar-runtime"
APP="$RUNTIME/app"
BIN="$HOME/.local/bin"
NODE_MAJOR=24
# TABELLAR_RELEASES points elsewhere for a test; it has the same shape as GitHub's.
RELEASES="${TABELLAR_RELEASES:-https://github.com/gnasseem/tabellar/releases}"

say() { printf '%s\n' "$*"; }
fail() { say "Tabellar could not be installed: $*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "this installer is for a Mac or Linux. On Windows, in PowerShell: irm https://gnasseem.github.io/tabellar/install.ps1 | iex" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "this processor ($(uname -m)) has no Node build" ;;
esac
command -v curl >/dev/null || fail "curl is missing"
command -v tar >/dev/null || fail "tar is missing"

mkdir -p "$RUNTIME"
tmp="$(mktemp -d "$RUNTIME/.install-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
sha256() { if command -v shasum >/dev/null; then shasum -a 256 "$1" | cut -d ' ' -f 1; else sha256sum "$1" | cut -d ' ' -f 1; fi; }

# A Node of the right version already here is used as it is.
node_ok() { "$1" -e "process.exit(Number(process.versions.node.split('.')[0]) >= $NODE_MAJOR ? 0 : 1)" 2>/dev/null; }
NODE=""
if [ -x "$RUNTIME/node/bin/node" ] && node_ok "$RUNTIME/node/bin/node"; then
  NODE="$RUNTIME/node/bin/node"
elif command -v node >/dev/null && node_ok "$(command -v node)"; then
  NODE="$(command -v node)"
fi

if [ -z "$NODE" ]; then
  say "Downloading Node $NODE_MAJOR from nodejs.org..."
  dist="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  curl -fsSL "$dist/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || fail "nodejs.org could not be reached"
  file="$(grep -o "node-v[0-9.]*-$os-$arch\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)"
  [ -n "$file" ] || fail "nodejs.org lists no Node $NODE_MAJOR for $os-$arch"
  curl -fSL --progress-bar "$dist/$file" -o "$tmp/$file" || fail "the download of $file failed"
  want="$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d ' ' -f 1)"
  [ "$want" = "$(sha256 "$tmp/$file")" ] || fail "the download of $file does not match its checksum"
  mkdir -p "$tmp/node"
  tar -xzf "$tmp/$file" -C "$tmp/node" --strip-components 1
  rm -rf "$RUNTIME/node"
  mv "$tmp/node" "$RUNTIME/node"
  NODE="$RUNTIME/node/bin/node"
fi

# The latest release: SHA256SUMS names it and holds its checksum. A download
# that does not match stops here; GitHub out of reach falls back to npm.
CLI=""
if curl -fsSL "$RELEASES/latest/download/SHA256SUMS" -o "$tmp/SHA256SUMS" 2>/dev/null; then
  file="$(grep -o 'tabellar-[0-9][0-9.]*\.tar\.gz' "$tmp/SHA256SUMS" | head -n 1)"
  [ -n "$file" ] || fail "the latest release lists no tabellar-<version>.tar.gz"
  version="${file#tabellar-}"
  version="${version%.tar.gz}"
  say "Downloading Tabellar $version from GitHub..."
  curl -fSL --progress-bar "$RELEASES/download/v$version/$file" -o "$tmp/$file" || fail "the download of $file failed"
  want="$(grep " \*\{0,1\}$file\$" "$tmp/SHA256SUMS" | cut -d ' ' -f 1)"
  [ "$want" = "$(sha256 "$tmp/$file")" ] || fail "the download of $file does not match its checksum"
  mkdir "$tmp/app"
  tar -xzf "$tmp/$file" -C "$tmp/app" --strip-components 1
  [ -f "$tmp/app/bin/tabellar.js" ] || fail "$file does not hold Tabellar"
  rm -rf "$APP"
  mv "$tmp/app" "$APP"
  # An earlier install from npm is replaced by this one.
  rm -rf "$RUNTIME/lib/node_modules/tabellar" "$RUNTIME/bin/tabellar"
  CLI="$APP/bin/tabellar.js"
else
  NPM="$(dirname "$NODE")/npm"
  [ -x "$NPM" ] || NPM="$(command -v npm || true)"
  [ -n "$NPM" ] || fail "GitHub could not be reached, and there is no npm beside $NODE to install from instead"
  say "GitHub could not be reached. Installing Tabellar from npm..."
  PATH="$(dirname "$NODE"):$PATH" "$NPM" install --global --prefix "$RUNTIME" --no-fund --no-audit --no-update-notifier --loglevel=error tabellar || fail "npm could not install tabellar"
  rm -rf "$APP"
  CLI="$RUNTIME/lib/node_modules/tabellar/bin/tabellar.js"
fi

mkdir -p "$BIN"
# The command runs with this Node whatever else is on the PATH.
cat > "$BIN/tabellar" <<EOF
#!/bin/sh
exec "$NODE" "$CLI" "\$@"
EOF
chmod +x "$BIN/tabellar"

# On a Mac, Tabellar.app in ~/Applications, made here so macOS opens it as it
# is: Launchpad, Spotlight and the Dock find it, and nothing after this needs
# Terminal (updates come from Settings).
if [ "$os" = darwin ] && "$BIN/tabellar" app >/dev/null 2>&1; then
  say "Tabellar is in your Applications folder and in Launchpad."
fi

# ~/.local/bin on the PATH of new terminals: in the shell files there are,
# else in the one the system's shell reads.
case ":$PATH:" in
  *":$BIN:"*) ;;
  *)
    added=""
    for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
      [ -f "$rc" ] || continue
      grep -qs '.local/bin' "$rc" || printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$rc"
      added=1
    done
    if [ -z "$added" ]; then
      if [ "$os" = darwin ]; then rc="$HOME/.zshrc"; else rc="$HOME/.profile"; fi
      printf 'export PATH="$HOME/.local/bin:$PATH"\n' >> "$rc"
    fi
    say "From a new terminal, tabellar works by name. Until then: $BIN/tabellar"
    ;;
esac

# TABELLAR_PLUS=<code>, from the page that gave a Tabellar+ code: the AI is on
# from the first start. A Tabellar too old to take it gets the code shown.
if [ -n "${TABELLAR_PLUS:-}" ]; then
  if "$BIN/tabellar" help 2>/dev/null | grep -q "setup plus"; then
    "$BIN/tabellar" setup plus "$TABELLAR_PLUS" || say "Tabellar+ is not on yet. In Tabellar, open Settings, Plan, and enter $TABELLAR_PLUS"
  else
    say "When Tabellar asks where the model runs, choose Cloud, then Tabellar+, and enter $TABELLAR_PLUS"
  fi
fi

# TABELLAR_INSTALL_ONLY=1 installs without starting, for a script.
[ -z "${TABELLAR_INSTALL_ONLY:-}" ] || { say "Installed. Start it with: tabellar start"; exit 0; }
# Run again over an older Tabellar, this updates it: restart stops the running
# one first, so the new one starts. A version without restart only starts.
cmd=start
"$BIN/tabellar" help 2>/dev/null | grep -q restart && cmd=restart
say "Starting Tabellar. The window opens and setup goes on there."
if [ -t 1 ] && [ -r /dev/tty ]; then exec "$BIN/tabellar" "$cmd" < /dev/tty; else exec "$BIN/tabellar" "$cmd"; fi
