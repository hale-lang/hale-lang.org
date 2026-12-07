#!/bin/sh
# Hale installer — https://hale-lang.org
#
#   curl -fsSL https://hale-lang.org/install.sh | sh
#
# Downloads the latest prebuilt release from GitHub, verifies it (its
# sha256, and its signature once the key block below holds a key), and
# installs to ~/.hale (override with HALE_INSTALL).
# Pin a version with HALE_VERSION=<tag>, a tag from
# https://github.com/hale-lang/hale/releases.
#
# Nightly builds of main: HALE_VERSION=nightly installs the newest,
# HALE_VERSION=nightly-2026-11-21 that day's. A nightly's version
# (v0.37.1-nightly.20261121+<commit>, as `hale --version` prints it)
# installs from its nightly too. Without HALE_VERSION, the latest
# release (a v* tag), never a nightly.
#
# Prebuilt targets: x86_64/aarch64 Linux (glibc), Apple Silicon macOS.
# Anything else (Intel macs, musl, BSD): build from source —
# https://github.com/hale-lang/hale#building-from-source
#
# Signatures. Once there is a release key (HALE_RELEASE_PUBKEY below),
# every release asset is signed with ML-DSA-65 (FIPS 204) by it, under
# the context `hale release v1`: `<asset>.sig` beside it. The chain of
# trust:
#
#   1. this script, over HTTPS from hale-lang.org, carries the release
#      key (HALE_RELEASE_PUBKEY below, also served at
#      https://hale-lang.org/release/pubkey) and the sha256 of the
#      verifier for each target (HALE_VERIFY_SHA256_*);
#   2. the verifier, `hale-verify` from release HALE_VERIFY_TAG (a tiny
#      binary every release ships), is downloaded and held to
#      that pinned sha256 before it runs, and its own `.sig` must verify
#      against the key in this script; nothing fetched beside the
#      toolchain decides which verifier or which key is used;
#   3. the verifier checks the toolchain archive's `.sig` against the
#      key in this script; the archive is unpacked only when it verifies.
#
# Every refusal is a hard stop that names what did not match. The key this
# script carries, and its fingerprint, are published at
# https://hale-lang.org/keys. While the block below is empty there is no
# key, and a download is checked against its sha256 alone.
#
# Once the block holds a key, a release published before releases were
# signed (it carries no `.sig`) installs only with
# HALE_ALLOW_UNSIGNED_TOOLCHAIN=1, checked against its sha256 alone, and
# says so; a `.sig` that does not verify is refused whatever that says.
set -eu

# ---- the release key and the verifier (hale repository: release/pubkey,
# `scripts/release-key.sh site-pins <tag>` prints this block) ------------
# EMPTY until the release key exists: until then install.sh checks a
# download against its sha256 alone, as it always has, and says so.
HALE_RELEASE_PUBKEY=''
HALE_VERIFY_TAG=''
HALE_VERIFY_SHA256_x86_64_unknown_linux_gnu=''
HALE_VERIFY_SHA256_aarch64_unknown_linux_gnu=''
HALE_VERIFY_SHA256_aarch64_apple_darwin=''
# ---- end of the release key block ----------------------------------------

REPO="hale-lang/hale"
# Where release assets are downloaded from (a mirror, or a test's file://
# tree): whatever it serves must still verify against the key above,
# once the block holds one (until then, against its .sha256).
RELEASES="${HALE_RELEASES_URL:-https://github.com/$REPO/releases/download}"
INSTALL_DIR="${HALE_INSTALL:-$HOME/.hale}"

say()  { printf '%s\n' "$*"; }
fail() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v tar  >/dev/null 2>&1 || fail "tar is required"

os="$(uname -s)"
arch="$(uname -m)"
case "$os/$arch" in
  Linux/x86_64)                 target="x86_64-unknown-linux-gnu" ;;
  Linux/aarch64 | Linux/arm64)  target="aarch64-unknown-linux-gnu" ;;
  Darwin/arm64)                 target="aarch64-apple-darwin" ;;
  Darwin/x86_64) fail "no prebuilt binary for Intel macs yet — build from source: https://github.com/$REPO#building-from-source" ;;
  *)             fail "no prebuilt binary for $os/$arch — build from source: https://github.com/$REPO#building-from-source" ;;
esac

# The newest release tag matching the extended regex $1, newest first as
# the API lists them; pre-releases included (every pre-1.0 tag is one,
# and so is every nightly).
newest_tag() {
  curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=100" \
    | grep '"tag_name"' | sed 's/.*"tag_name"[^"]*"\([^"]*\)".*/\1/' \
    | grep -E "$1" | head -n 1
}

case "${HALE_VERSION:-}" in
  "")
    version="$(newest_tag '^v[0-9]')"
    [ -n "$version" ] || fail "could not determine the latest release tag"
    ;;
  nightly)
    version="$(newest_tag '^nightly-[0-9]{4}-[0-9]{2}-[0-9]{2}(\.[0-9]+)?$')"
    [ -n "$version" ] || fail "could not find a nightly build"
    ;;
  v*-nightly.* | [0-9]*-nightly.*)
    # a nightly's version, as `hale --version` and a lock name it:
    # 0.37.1-nightly.20261121+8fd8d68 is nightly-2026-11-21, and the
    # day's second (…-nightly.20261121.2+…) nightly-2026-11-21.2
    version="$(printf '%s' "$HALE_VERSION" \
      | sed -n 's/^v\{0,1\}[^-]*-nightly\.\([0-9]\{4\}\)\([0-9]\{2\}\)\([0-9]\{2\}\)\(\.[0-9][0-9]*\)\{0,1\}\(+.*\)\{0,1\}$/nightly-\1-\2-\3\4/p')"
    [ -n "$version" ] || fail "not a nightly version: $HALE_VERSION"
    ;;
  *)
    version="$HALE_VERSION"
    ;;
esac

tarball="hale-$version-$target.tar.gz"
url="$RELEASES/$version/$tarball"

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

say "Downloading hale $version ($target)..."
curl -fL --progress-bar -o "$workdir/$tarball" "$url" \
  || fail "download failed: $url"
curl -fsSL -o "$workdir/$tarball.sha256" "$url.sha256" \
  || fail "checksum download failed: $url.sha256"

command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 \
  || fail "need sha256sum or shasum to verify the download"
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

say "Verifying checksum..."
expected="$(awk 'NR == 1 { print $1 }' "$workdir/$tarball.sha256")"
actual="$(sha256_of "$workdir/$tarball")"
[ -n "$expected" ] && [ "$actual" = "$expected" ] \
  || fail "the sha256 of $tarball is ${actual:-unknown}, but $tarball.sha256 says ${expected:-nothing} — refusing to install"

if [ -z "$HALE_RELEASE_PUBKEY" ]; then
  say "Note: this installer carries no release key yet; the download was checked against its sha256 alone."
else
  say "Verifying signature..."
  case "$target" in
    x86_64-unknown-linux-gnu)  pin="$HALE_VERIFY_SHA256_x86_64_unknown_linux_gnu" ;;
    aarch64-unknown-linux-gnu) pin="$HALE_VERIFY_SHA256_aarch64_unknown_linux_gnu" ;;
    aarch64-apple-darwin)      pin="$HALE_VERIFY_SHA256_aarch64_apple_darwin" ;;
    *)                         pin="" ;;
  esac
  [ -n "$pin" ] && [ -n "$HALE_VERIFY_TAG" ] \
    || fail "this installer pins no verifier for $target — refusing to install unverified"
  verifier="$workdir/hale-verify"
  curl -fsSL -o "$verifier" "$RELEASES/$HALE_VERIFY_TAG/hale-verify-$target" \
    || fail "verifier download failed: $RELEASES/$HALE_VERIFY_TAG/hale-verify-$target"
  actual="$(sha256_of "$verifier")"
  [ "$actual" = "$pin" ] \
    || fail "hale-verify-$target from $HALE_VERIFY_TAG has sha256 $actual, but this installer pins $pin — refusing to install"
  chmod +x "$verifier"
  printf '%s\n' "$HALE_RELEASE_PUBKEY" > "$workdir/pubkey"
  # the verifier carries the release key's signature too: the key in this
  # script must be the one that signed it
  curl -fsSL -o "$verifier.sig" "$RELEASES/$HALE_VERIFY_TAG/hale-verify-$target.sig" \
    || fail "hale-verify-$target from $HALE_VERIFY_TAG has no signature (hale-verify-$target.sig) — refusing to install"
  said="$("$verifier" "$workdir/pubkey" "$verifier" "$verifier.sig" 2>&1)" \
    || fail "hale-verify-$target from $HALE_VERIFY_TAG is not signed by this installer's release key: $said — refusing to install"
  if curl -fsSL -o "$workdir/$tarball.sig" "$url.sig" 2>/dev/null; then
    said="$("$verifier" "$workdir/pubkey" "$workdir/$tarball" "$workdir/$tarball.sig" 2>&1)" \
      || fail "the signature of $tarball does not verify against the release key: $said — refusing to install"
    say "$said"
  elif [ "${HALE_ALLOW_UNSIGNED_TOOLCHAIN:-}" = "1" ]; then
    say "WARNING: $version carries no signature; installing it checked against its sha256 alone (HALE_ALLOW_UNSIGNED_TOOLCHAIN=1)."
  else
    fail "$version has no signature ($tarball.sig) — refusing to install. A release published before releases were signed installs with HALE_ALLOW_UNSIGNED_TOOLCHAIN=1, checked against its sha256 alone."
  fi
fi

# The tarball is flat: hale, libhale_ts_shim.a (must stay beside the
# binary — codegen probes for it when linking std::io), licenses.
mkdir -p "$INSTALL_DIR/bin"
tar -xzf "$workdir/$tarball" -C "$INSTALL_DIR/bin"
chmod +x "$INSTALL_DIR/bin/hale"

say ""
say "hale $version installed to $INSTALL_DIR/bin/hale"

case ":${PATH}:" in
  *":$INSTALL_DIR/bin:"*) ;;
  *)
    say ""
    say "Add it to your PATH:"
    say ""
    say "  export PATH=\"$INSTALL_DIR/bin:\$PATH\""
    say ""
    say "(append that line to your shell profile to make it stick)"
    ;;
esac

say ""
say 'Try it:  printf '\''fn main() { println("hale, world"); }'\'' > hello.hl && hale run hello.hl'
