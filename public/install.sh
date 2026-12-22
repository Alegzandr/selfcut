#!/bin/sh
# SelfCut Companion for macOS and Linux:
#
#   curl -fsSL https://selfcut.alegzandr.com/install.sh | sh
#
# Downloads the latest release for this machine, checks it against the published
# checksums and installs it for the current user, without administrator rights.
# The Companion keeps itself up to date from there, and removes itself with
# `selfcut-companion uninstall`.

set -eu

releases="https://github.com/Alegzandr/selfcut/releases/download"
api="https://api.github.com/repos/Alegzandr/selfcut/releases?per_page=30"

fail() {
  echo "SelfCut Companion was not installed: $1" >&2
  exit 1
}

has() {
  command -v "$1" >/dev/null 2>&1
}

# The address, then the file to write. HTTPS only, redirections included.
fetch() {
  if has curl; then
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 -o "$2" "$1"
  elif has wget; then
    # Not every wget can promise that a redirection stays on HTTPS. The
    # checksums and the addresses come from GitHub, which only redirects there.
    wget -q -O "$2" "$1"
  else
    fail "curl or wget is needed to download it"
  fi
}

sha256() {
  if has sha256sum; then
    sha256sum "$1"
  elif has shasum; then
    shasum -a 256 "$1"
  else
    fail "sha256sum or shasum is needed to check the download"
  fi | cut -d ' ' -f 1
}

# The tag of the highest version among the releases GitHub lists, whose order is
# not that of the versions. Not every machine has a tool that reads JSON, but in
# a release the tag comes before what says whether it is meant for everyone. In
# a text, a quote has a backslash in front, so no description passes for either.
newest() {
  # shellcheck disable=SC2020 # Three characters, each to a line break.
  tr ',{}' '\n\n\n' | awk '
    function weigh(  part) {
      if (tag !~ /^companion-v(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$/) return
      split(substr(tag, 12), part, ".")
      if (best == "" || part[1] + 0 > a || (part[1] + 0 == a && (part[2] + 0 > b ||
          (part[2] + 0 == b && part[3] + 0 > c)))) {
        best = tag; a = part[1] + 0; b = part[2] + 0; c = part[3] + 0
      }
    }
    /^[ \t\[]*"tag_name"[ \t]*:/ { weigh(); split($0, field, "\""); tag = field[4] }
    /^[ \t]*"(draft|prerelease)"[ \t]*:[ \t]*true/ { tag = "" }
    END { weigh(); print best }'
}

# All in a function called on the last line: a download of this script that is
# cut short runs nothing at all.
main() {
  machine=$(uname -m)
  case "$(uname -s)" in
    Darwin)
      system=macos
      # A shell under Rosetta says Intel on Apple silicon.
      if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
        machine=arm64
      fi
      ;;
    Linux) system=linux ;;
    *) fail "there is no build for $(uname -s). On Windows, use install.ps1" ;;
  esac
  case "$machine" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "there is no build for $machine processors" ;;
  esac
  asset="selfcut-companion-$system-$arch"

  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  trap 'exit 1' HUP INT TERM

  fetch "$api" "$dir/releases.json" || fail "GitHub cannot be reached"
  tag=$(newest <"$dir/releases.json")
  [ -n "$tag" ] || fail "there is no release yet"

  echo "Downloading SelfCut Companion ${tag#companion-v}..."
  fetch "$releases/$tag/SHA256SUMS" "$dir/SHA256SUMS" || fail "the download failed"
  fetch "$releases/$tag/$asset" "$dir/$asset" || fail "the download failed"

  expected=$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1; exit }' "$dir/SHA256SUMS")
  [ -n "$expected" ] || fail "the release has no checksum for $asset"
  [ "$(sha256 "$dir/$asset")" = "$expected" ] || fail "the download does not match its checksum"

  chmod 755 "$dir/$asset"
  "$dir/$asset" install || fail "the installation failed"
}

main
