#!/usr/bin/env bash
# ============================================================================
# CronForge Native macOS .pkg Builder (Apple Silicon arm64 & Intel x86_64)
#
# Builds a guided Apple Installer (.pkg) with selectable choices:
#   1. Control Plane (/Applications/CronForge.app with Retina CronForge.icns)
#   2. Remote Agent (/Library/Application Support/CronForge + launchd plist)
#   3. Desktop Alias shortcut (~/Desktop/CronForge)
# ============================================================================
set -euo pipefail

ARCH="arm64"
VERSION=""
STAGE_DIR=""
OUT_PKG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="$2"; shift 2 ;;
    --version) VERSION="${2#v}"; shift 2 ;;
    --stage) STAGE_DIR="$2"; shift 2 ;;
    --out) OUT_PKG="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$VERSION" || -z "$STAGE_DIR" || -z "$OUT_PKG" ]]; then
  echo "Usage: $0 --arch <arm64|x64> --version <x.y.z> --stage <stagedDir> --out <output.pkg>" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [[ "$ARCH" == "arm64" ]]; then
  HOST_ARCH="arm64"
  ARCH_LABEL="Apple Silicon"
else
  HOST_ARCH="x86_64"
  ARCH_LABEL="Intel x86_64"
fi

echo "[macOS PKG] Building CronForge v${VERSION} (${ARCH_LABEL})..."

# 1. Generate Retina CronForge.icns from 1024px brand master PNG
ICON_PNG="$ROOT_DIR/installer/assets/cronforge-icon-1024.png"
ICONSET_DIR="$WORK_DIR/CronForge.iconset"
ICNS_FILE="$WORK_DIR/CronForge.icns"
mkdir -p "$ICONSET_DIR"

for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$ICON_PNG" --out "$ICONSET_DIR/icon_${sz}x${sz}.png" >/dev/null
  double=$((sz * 2))
  sips -z "$double" "$double" "$ICON_PNG" --out "$ICONSET_DIR/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET_DIR" -o "$ICNS_FILE"

# 2. Build /Applications/CronForge.app payload for Control Plane component
CP_ROOT="$WORK_DIR/cp-root"
APP_DIR="$CP_ROOT/Applications/CronForge.app"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$ICNS_FILE" "$APP_DIR/Contents/Resources/CronForge.icns"
cp -R "$STAGE_DIR/." "$APP_DIR/Contents/Resources/"

cat > "$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>it</string>
  <key>CFBundleExecutable</key>
  <string>CronForge</string>
  <key>CFBundleIconFile</key>
  <string>CronForge.icns</string>
  <key>CFBundleIdentifier</key>
  <string>io.cronforge.controlplane</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>CronForge</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

cat > "$APP_DIR/Contents/MacOS/CronForge" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
RES_DIR="$(cd "$(dirname "$0")/../Resources" && pwd)"
DATA_DIR="$HOME/Library/Application Support/CronForge"
mkdir -p "$DATA_DIR"
export CRONFORGE_DB_PATH="$DATA_DIR/cronforge.db"
export CRONFORGE_ENV_FILE="$DATA_DIR/cronforge.env"
export PORT="${PORT:-3000}"

if ! curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/v1/health" >/dev/null 2>&1; then
  nohup "$RES_DIR/start-control-plane.sh" >"$DATA_DIR/control-plane.log" 2>&1 &
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 0.5
    if curl -fsS --max-time 1 "http://127.0.0.1:${PORT}/api/v1/health" >/dev/null 2>&1; then
      break
    fi
  done
fi
open "http://127.0.0.1:${PORT}"
EOF
chmod +x "$APP_DIR/Contents/MacOS/CronForge" "$APP_DIR/Contents/Resources/start-control-plane.sh" "$APP_DIR/Contents/Resources/start-agent.sh"

pkgbuild \
  --root "$CP_ROOT" \
  --identifier "io.cronforge.controlplane" \
  --version "$VERSION" \
  --install-location "/" \
  "$WORK_DIR/control-plane.pkg"

# 3. Build Remote Agent + launchd component
AGENT_ROOT="$WORK_DIR/agent-root"
AGENT_DEST="$AGENT_ROOT/Library/Application Support/CronForge/agent-runtime"
PLIST_DIR="$AGENT_ROOT/Library/LaunchDaemons"
mkdir -p "$AGENT_DEST" "$PLIST_DIR"
cp -R "$STAGE_DIR/." "$AGENT_DEST/"

cat > "$PLIST_DIR/io.cronforge.agent.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.cronforge.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Library/Application Support/CronForge/agent-runtime/start-agent.sh</string>
  </array>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>/Library/Logs/CronForge-agent.log</string>
  <key>StandardErrorPath</key>
  <string>/Library/Logs/CronForge-agent.err.log</string>
</dict>
</plist>
EOF

pkgbuild \
  --root "$AGENT_ROOT" \
  --identifier "io.cronforge.agent" \
  --version "$VERSION" \
  --install-location "/" \
  "$WORK_DIR/remote-agent.pkg"

# 4. Build optional Desktop shortcut component (postinstall creates symlink on active user's Desktop)
DESKTOP_SCRIPTS="$WORK_DIR/desktop-scripts"
mkdir -p "$DESKTOP_SCRIPTS"
cat > "$DESKTOP_SCRIPTS/postinstall" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
CONSOLE_USER="$(stat -f%Su /dev/console || true)"
if [[ -n "$CONSOLE_USER" && "$CONSOLE_USER" != "root" && -d "/Users/$CONSOLE_USER/Desktop" && -d "/Applications/CronForge.app" ]]; then
  ln -sfn "/Applications/CronForge.app" "/Users/$CONSOLE_USER/Desktop/CronForge.app"
  chown -h "$CONSOLE_USER" "/Users/$CONSOLE_USER/Desktop/CronForge.app" || true
fi
exit 0
EOF
chmod +x "$DESKTOP_SCRIPTS/postinstall"

pkgbuild \
  --nopayload \
  --scripts "$DESKTOP_SCRIPTS" \
  --identifier "io.cronforge.desktop" \
  --version "$VERSION" \
  "$WORK_DIR/desktop-shortcut.pkg"

# 5. Prepare localized Welcome/Conclusion HTML & distribution.xml
RES_HTML="$WORK_DIR/resources"
mkdir -p "$RES_HTML"

cat > "$RES_HTML/welcome.html" <<EOF
<!doctype html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; color: #0f172a; line-height: 1.5;">
  <h2>Benvenuto in CronForge ${VERSION} (${ARCH_LABEL})</h2>
  <p>Questa procedura guidata installa <strong>CronForge</strong> senza alcun prerequisito (runtime isolato, connettori nativi File/Zip, SFTP, Email SMTP e motore nativo inclusi).</p>
  <p>Nel passaggio <em>Tipo di installazione &gt; Personalizza</em> puoi scegliere liberamente se installare il Control Plane nella cartella Applicazioni, il Remote Agent e il collegamento sulla Scrivania.</p>
</body>
</html>
EOF

cat > "$RES_HTML/conclusion.html" <<EOF
<!doctype html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; color: #0f172a; line-height: 1.5;">
  <h2>Installazione CronForge completata</h2>
  <p>Apri <strong>CronForge</strong> dalla cartella <strong>Applicazioni</strong> (o dalla Scrivania) per avviare la console web locale.</p>
  <p>Per collegare un Remote Agent a un Control Plane centrale, apri <code>Sicurezza &gt; Installer &amp; Release</code> e genera un token di enrollment monouso.</p>
</body>
</html>
EOF

sed \
  -e "s/__VERSION__/${VERSION}/g" \
  -e "s/__ARCH_LABEL__/${ARCH_LABEL}/g" \
  -e "s/__HOST_ARCH__/${HOST_ARCH}/g" \
  "$SCRIPT_DIR/distribution.xml.tmpl" > "$WORK_DIR/distribution.xml"

mkdir -p "$(dirname "$OUT_PKG")"
productbuild \
  --distribution "$WORK_DIR/distribution.xml" \
  --package-path "$WORK_DIR" \
  --resources "$RES_HTML" \
  "$OUT_PKG"

echo "[macOS PKG] Created installer: $OUT_PKG"
