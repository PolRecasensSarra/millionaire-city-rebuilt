#!/usr/bin/env bash
# Prepares the web edition from a clean checkout on Cloudflare's build servers (Linux x64).
# Cloudflare settings: root directory apps/web, build command "npm run cloud-build", default deploy command.
# Patching the Flash client needs Java, which their build image does not list, so a pinned copy is fetched.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

JRE_URL="https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.6%2B7/OpenJDK21U-jre_x64_linux_hotspot_21.0.6_7.tar.gz"
JRE_SHA256="7fc9d6837da5fa1f12e0f41901fd70a73154914b8c8ecbbcad2d44176a989937"

if ! command -v java >/dev/null; then
  jre="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$jre/jre.tar.gz" "$JRE_URL"
  echo "$JRE_SHA256  $jre/jre.tar.gz" | sha256sum -c -
  tar -xzf "$jre/jre.tar.gz" -C "$jre" --strip-components=1
  export PATH="$jre/bin:$PATH"
fi

# Cloudflare installs from apps/web, which leaves out the other workspaces the build needs.
npm ci --workspaces --include-workspace-root
npm run prepare-client
npm run build -w @mcity/shared
npm run build -w @mcity/server
npm run assets -w @mcity/web
npm run typecheck -w @mcity/web
npm test -w @mcity/web
