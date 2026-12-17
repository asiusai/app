#!/bin/sh
# Install asius-ssh, the OpenSSH ProxyCommand for remote SSH to an Asius device, on macOS or Linux.
#   curl -fsSL https://dist.asius.ai/asius-ssh/install.sh | sh
# ASIUS_SSH_DIR sets the folder (default ~/.local/bin). tools/publish-asius-ssh.ts publishes the files.
set -eu

base=https://dist.asius.ai/asius-ssh
fail() {
  echo "asius-ssh: $1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "unsupported system $(uname -s). Use macOS or Linux." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported CPU $(uname -m)" ;;
esac
# A shell under Rosetta reports x86_64 on Apple silicon.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
target="$os-$arch"
dir="${ASIUS_SSH_DIR:-$HOME/.local/bin}"

# Download next to the target: /tmp can be too small, and mv then replaces the file in one step.
mkdir -p "$dir"
tmp=$(mktemp -d "$dir/.asius-ssh.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM
version=$(curl -fsSL "$base/latest")
case "$version" in
  *[!0-9a-z-]* | "") fail "invalid version from $base/latest" ;;
esac
curl -fsSL "$base/$version/SHA256SUMS" -o "$tmp/SHA256SUMS"
curl -fL --progress-bar "$base/$version/asius-ssh-$target.gz" -o "$tmp/asius-ssh.gz"
gunzip "$tmp/asius-ssh.gz"
expected=$(awk -v name="asius-ssh-$target" '$2 == name { print $1 }' "$tmp/SHA256SUMS")
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$tmp/asius-ssh" | cut -d' ' -f1)
else
  actual=$(shasum -a 256 "$tmp/asius-ssh" | cut -d' ' -f1)
fi
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "checksum mismatch for asius-ssh-$target"

chmod 755 "$tmp/asius-ssh"
mv "$tmp/asius-ssh" "$dir/asius-ssh"
echo "Installed asius-ssh $version to $dir/asius-ssh"
case ":$PATH:" in
  *":$dir:"*) ;;
  *) echo "Add $dir to PATH, or use the full path in ProxyCommand." ;;
esac
