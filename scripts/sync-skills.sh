#!/usr/bin/env bash
# Copies the audit skills (one source of truth, maintained by the skills workstream)
# into ./skills for the worker bundle, and records a content hash per skill.
set -euo pipefail
SRC="${1:-/mnt/project-files/audit-skills}"
DEST="$(cd "$(dirname "$0")/.." && pwd)/skills"
rm -rf "$DEST" && mkdir -p "$DEST"
for d in seo-audit aeo-audit geo-audit quality-audit shared; do cp -R "$SRC/$d" "$DEST/$d"; done
find "$DEST" -name '__pycache__' -prune -exec rm -rf {} +
( cd "$DEST" && for d in seo-audit aeo-audit geo-audit quality-audit shared; do
    printf '%s %s\n' "$d" "$(find "$d" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)"
  done ) > "$DEST/VERSIONS"
cat "$DEST/VERSIONS"
