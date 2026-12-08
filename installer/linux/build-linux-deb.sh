#!/usr/bin/env bash
# ============================================================================
# CronForge Linux .deb & .tar.gz Builder (Zero Prerequisites)
# ============================================================================
set -euo pipefail

VERSION=""
ARCH="amd64"
STAGE_DIR=""
OUT_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="${2#v}"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --stage) STAGE_DIR="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$VERSION" || -z "$STAGE_DIR" || -z "$OUT_DIR" ]]; then
  echo "Usage: $0 --version <x.y.z> --arch <amd64|arm64> --stage <stagedDir> --out-dir <outDir>" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

PKG_ROOT="$WORK_DIR/cronforge_${VERSION}_${ARCH}"
mkdir -p \
  "$PKG_ROOT/DEBIAN" \
  "$PKG_ROOT/opt/cronforge" \
  "$PKG_ROOT/usr/bin" \
  "$PKG_ROOT/usr/share/applications" \
  "$PKG_ROOT/usr/share/icons/hicolor/512x512/apps" \
  "$PKG_ROOT/lib/systemd/system" \
  "$PKG_ROOT/etc/cronforge"

cp -R "$STAGE_DIR/." "$PKG_ROOT/opt/cronforge/"
cp "$SCRIPT_DIR/cronforge.desktop" "$PKG_ROOT/usr/share/applications/cronforge.desktop"
cp "$ROOT_DIR/installer/assets/cronforge-icon-512.png" "$PKG_ROOT/usr/share/icons/hicolor/512x512/apps/cronforge.png"
cp "$SCRIPT_DIR/cronforge-control-plane.service" "$PKG_ROOT/lib/systemd/system/"
cp "$SCRIPT_DIR/cronforge-agent.service" "$PKG_ROOT/lib/systemd/system/"

cat > "$PKG_ROOT/usr/bin/cronforge-launch" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
PORT="${PORT:-3000}"
if ! curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/v1/health" >/dev/null 2>&1; then
  nohup /opt/cronforge/start-control-plane.sh >/tmp/cronforge-control-plane.log 2>&1 &
  sleep 2
fi
xdg-open "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
EOF
chmod +x "$PKG_ROOT/usr/bin/cronforge-launch"

cat > "$PKG_ROOT/DEBIAN/control" <<EOF
Package: cronforge
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Maintainer: CronForge Automation <ops@cronforge.io>
Description: CronForge Enterprise Control Plane & On-Prem Agent
 Self-contained automation platform with bundled private Node.js 26 runtime,
 zero-Python native connectors (Files/Zip, SFTP, SMTP Email), and native Rust runner.
EOF

cat > "$PKG_ROOT/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
EOF
chmod 0755 "$PKG_ROOT/DEBIAN/postinst"

mkdir -p "$OUT_DIR"
DEB_PATH="$OUT_DIR/cronforge_${VERSION}_${ARCH}.deb"
TAR_PATH="$OUT_DIR/cronforge-v${VERSION}-linux-${ARCH}.tar.gz"

dpkg-deb --build "$PKG_ROOT" "$DEB_PATH"
tar -C "$(dirname "$STAGE_DIR")" -czf "$TAR_PATH" "$(basename "$STAGE_DIR")"

echo "[Linux DEB] Created: $DEB_PATH and $TAR_PATH"
