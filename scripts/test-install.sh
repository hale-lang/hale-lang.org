#!/usr/bin/env bash
# test-install.sh — public/install.sh against fake releases served locally.
#
#   scripts/test-install.sh [--bash32]
#
# Needs the release tools, built from a hale checkout:
#   HALE_VERIFY        hale-verify (cargo build --release -p hale-verify)
#   HALE_RELEASE_SIGN  hale-release-sign (… --features sign --bin hale-release-sign)
# or HALE_REPO, a hale checkout to build them in. Also python3 (the server).
#
# A throwaway release key signs a fake toolchain; a copy of install.sh
# carries that key in its key block (each copy made from one that already
# holds a published key, so a populated block is replaced whole, as the
# key-publication change will need), and each case serves a release tree
# over http://127.0.0.1 and runs the installer, under every POSIX shell
# here (dash, bash --posix, busybox sh). --bash32 also runs every case
# under bash 3.2 (macOS's /bin/sh) in the bash:3.2 image, with a static
# hale-verify (HALE_VERIFY_STATIC, or built from HALE_REPO).
#
# The cases:
#   no key        the key block empty: installs on the sha256, and says so
#   good          signed: installs, and names the key that signed it
#   bad           the archive swapped under its signature: refused
#   missing       no .sig: refused
#   opt-out       no .sig, HALE_ALLOW_UNSIGNED_TOOLCHAIN=1: installs, says so
#   sha256        the .sha256 does not match: refused
#   pin           a verifier other than the pinned one: refused
#   verifier-key  the pinned verifier signed by another key: refused
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash32=0
[ "${1:-}" = "--bash32" ] && bash32=1

die() { echo "test-install: $*" >&2; exit 1; }

if [ -z "${HALE_VERIFY:-}" ] || [ -z "${HALE_RELEASE_SIGN:-}" ]; then
  [ -n "${HALE_REPO:-}" ] || die "set HALE_VERIFY and HALE_RELEASE_SIGN, or HALE_REPO (a hale checkout)"
  (cd "$HALE_REPO" && cargo build --release -q -p hale-verify --features sign \
    --bin hale-release-sign --bin hale-verify) >&2
  dir="$(cd "$HALE_REPO" && cargo metadata --format-version 1 --no-deps \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])')/release"
  HALE_VERIFY="$dir/hale-verify"; HALE_RELEASE_SIGN="$dir/hale-release-sign"
fi
command -v python3 >/dev/null || die "python3 is needed to serve the fake releases"

case "$(uname -s)/$(uname -m)" in
  Linux/x86_64)                target=x86_64-unknown-linux-gnu ;;
  Linux/aarch64 | Linux/arm64) target=aarch64-unknown-linux-gnu ;;
  Darwin/arm64)                target=aarch64-apple-darwin ;;
  *) die "no prebuilt target for this host" ;;
esac

t="$(mktemp -d)"
server=""
cleanup() {
  [ -n "$server" ] && kill "$server" 2>/dev/null
  # what the bash 3.2 container installed is root's: hand it back first
  [ "$bash32" = 1 ] && docker run --rm -v "$t:$t" bash:3.2 chown -R "$(id -u):$(id -g)" "$t" >/dev/null 2>&1
  rm -rf "$t"
}
trap cleanup EXIT

sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }
sign() { "$HALE_RELEASE_SIGN" sign "$1" "$2" >/dev/null; }

"$HALE_RELEASE_SIGN" keygen "$t/key" >/dev/null
"$HALE_RELEASE_SIGN" keygen "$t/other" >/dev/null
rel="$t/releases"

# A toolchain archive for <tag>: a `hale` that names its version.
toolchain() {
  local tag="$1" d="$rel/$1" name="hale-$1-$target.tar.gz"
  mkdir -p "$d" "$t/src-$tag"
  printf '#!/bin/sh\necho "hale %s (fake)"\n' "$tag" > "$t/src-$tag/hale"
  chmod +x "$t/src-$tag/hale"
  tar -czf "$d/$name" -C "$t/src-$tag" hale
  (cd "$d" && printf '%s  %s\n' "$(sha "$name")" "$name" > "$name.sha256")
  echo "$d/$name"
}

# A verifier release <tag> holding <binary> as hale-verify-<target>, signed by <key>.
verifier_release() {
  local tag="$1" bin="$2" key="$3" d="$rel/$1"
  mkdir -p "$d"
  cp "$bin" "$d/hale-verify-$target"
  sign "$t/$key.pem" "$d/hale-verify-$target"
}

good="$(toolchain v9.9.1)";    sign "$t/key.pem" "$good"
bad="$(toolchain v9.9.2)";     sign "$t/key.pem" "$bad"
printf 'swapped\n' > "$t/swapped" && tar -czf "$bad" -C "$t" swapped      # the archive under its old signature
(cd "$(dirname "$bad")" && printf '%s  %s\n' "$(sha "$bad")" "$(basename "$bad")" > "$bad.sha256")
toolchain v9.9.3 >/dev/null                                                # no .sig
shamis="$(toolchain v9.9.4)";  sign "$t/key.pem" "$shamis"
printf '%064d  %s\n' 0 "$(basename "$shamis")" > "$shamis.sha256"

# <template> with <key>'s public half (none for ""), verifier release <tag>
# and <pin> in its key block, written to <out>. The whole key assignment is
# replaced, however many lines its PEM spans (`release-key.sh site-pins`
# prints it over several), so a template that already carries a key works
# the same as the empty one.
fill_block() {
  local template="$1" out="$2" key="$3" tag="$4" pin="$5"
  awk -v q="'" -v key="$key" -v tag="$tag" -v pin="$pin" -v target="$target" '
    skip { if (index($0, q) > 0) skip = 0; next }
    index($0, "HALE_RELEASE_PUBKEY=" q) == 1 {
      rest = substr($0, length("HALE_RELEASE_PUBKEY=" q) + 1)
      if (index(rest, q) == 0) skip = 1     # the PEM goes on below: drop it too
      if (key == "") { print "HALE_RELEASE_PUBKEY=" q q; next }
      printf "HALE_RELEASE_PUBKEY=%s", q; sep = ""
      while ((getline l < key) > 0) { printf "%s%s", sep, l; sep = "\n" }
      close(key); print q; next
    }
    /^HALE_VERIFY_TAG=/ { print "HALE_VERIFY_TAG=" q tag q; next }
    /^HALE_VERIFY_SHA256_/ {
      n = target; gsub(/-/, "_", n)
      if (index($0, "HALE_VERIFY_SHA256_" n "=") == 1) { print "HALE_VERIFY_SHA256_" n "=" q pin q; next }
    }
    { print }' "$template" > "$out"
  # the block must come out as asked: exactly one key, or none
  local want=0 got
  [ -n "$key" ] && want=1
  got="$(grep -c -- '-----BEGIN PUBLIC KEY-----' "$out" || true)"
  [ "$got" = "$want" ] || die "fill_block left $got keys in $out (wanted $want)"
}

# The installer as it will be once a key is published: install.sh with a
# release key of its own in the block, written as site-pins writes it. Every
# case's installer is made from this, so each replaces a populated,
# multi-line key block, and the no-key case empties it.
"$HALE_RELEASE_SIGN" keygen "$t/published" >/dev/null
fill_block "$here/public/install.sh" "$t/published.sh" "$t/published.pub.pem" v0.0.0-published \
  0000000000000000000000000000000000000000000000000000000000000000
grep -q "^HALE_RELEASE_PUBKEY='-----BEGIN PUBLIC KEY-----\$" "$t/published.sh" \
  || die "the published-key template does not carry its key as site-pins prints it"

# A case's installer: the published template with this case's key block.
installer() { fill_block "$t/published.sh" "$@"; }

run_cases() {   # <verifier binary> <shell command…>: one line per case
  local vbin="$1"; shift
  local pin; pin="$(sha "$vbin")"
  rm -rf "$rel/vt-good" "$rel/vt-other" "$rel/vt-tampered"
  verifier_release vt-good "$vbin" key
  verifier_release vt-other "$vbin" other
  cp "$vbin" "$t/tampered" && printf 'x' >> "$t/tampered"
  verifier_release vt-tampered "$t/tampered" key

  installer "$t/nokey.sh" "" "" ""
  installer "$t/keyed.sh" "$t/key.pub.pem" vt-good "$pin"
  installer "$t/pinned-other.sh" "$t/key.pub.pem" vt-tampered "$pin"
  installer "$t/verifier-key.sh" "$t/key.pub.pem" vt-other "$pin"

  # name | script | version | extra env | want exit (0 installs, 1 refuses) | output that must appear
  local cases=(
    "no key|nokey.sh|v9.9.1||0|checked against its sha256 alone"
    "good|keyed.sh|v9.9.1||0|signed by the release key"
    "bad|keyed.sh|v9.9.2||1|does not verify against the release key"
    "missing|keyed.sh|v9.9.3||1|has no signature"
    "opt-out|keyed.sh|v9.9.3|HALE_ALLOW_UNSIGNED_TOOLCHAIN=1|0|carries no signature"
    "sha256|keyed.sh|v9.9.4||1|tar.gz.sha256 says 0000"
    "pin|pinned-other.sh|v9.9.1||1|but this installer pins"
    "verifier-key|verifier-key.sh|v9.9.1||1|is not signed by this installer's release key"
  )
  local c name script version extra want expect dest out code
  for c in "${cases[@]}"; do
    IFS='|' read -r name script version extra want expect <<< "$c"
    dest="$t/install-$RANDOM$RANDOM"
    set +e
    out="$(env $extra HALE_VERSION="$version" HALE_INSTALL="$dest" HALE_RELEASES_URL="http://127.0.0.1:$port" \
      PATH="$PATH" "$@" "$t/$script" 2>&1)"
    code=$?
    set -e
    local ok=1
    { [ "$want" = 0 ] && [ "$code" = 0 ]; } || { [ "$want" = 1 ] && [ "$code" != 0 ]; } || ok=0
    case "$out" in *"$expect"*) ;; *) ok=0 ;; esac
    if [ "$want" = 0 ]; then [ -x "$dest/bin/hale" ] || ok=0; else [ ! -e "$dest/bin/hale" ] || ok=0; fi
    if [ "$ok" = 1 ]; then
      echo "  ok    $name"
    else
      echo "  FAIL  $name (exit $code, wanted $([ "$want" = 0 ] && echo 0 || echo non-zero)); it said:"
      printf '%s\n' "$out" | sed 's/^/        /'
      failed=1
    fi
  done
}

# The fake releases, over http on the loopback (an ephemeral port).
python3 -u -m http.server --bind 127.0.0.1 --directory "$rel" 0 > "$t/server.log" 2>&1 &
server=$!
port=""
for _ in $(seq 50); do
  port="$(sed -n 's/.*port \([0-9][0-9]*\).*/\1/p' "$t/server.log" | head -n 1)"
  [ -n "$port" ] && break
  sleep 0.1
done
[ -n "$port" ] || die "the release server did not start: $(cat "$t/server.log")"

failed=0
shells=()
command -v dash >/dev/null && shells+=("dash")
shells+=("bash --posix")
command -v busybox >/dev/null && shells+=("busybox sh")
for sh in "${shells[@]}"; do
  echo "$sh:"
  # shellcheck disable=SC2086
  run_cases "$HALE_VERIFY" $sh
done

if [ "$bash32" = 1 ]; then
  # bash 3.2, as macOS runs `sh`: in its image (Alpine, so a static verifier,
  # and curl added), on the host's network to reach the server
  vstatic="${HALE_VERIFY_STATIC:-}"
  if [ -z "$vstatic" ]; then
    [ -n "${HALE_REPO:-}" ] || die "--bash32 needs HALE_VERIFY_STATIC or HALE_REPO"
    (cd "$HALE_REPO" && RUSTFLAGS="-C target-feature=+crt-static" cargo build --release -q -p hale-verify \
      --bin hale-verify --target "$target" --target-dir "$t/static") >&2
    vstatic="$t/static/$target/release/hale-verify"
  fi
  echo "bash 3.2 (docker bash:3.2):"
  docker image inspect bash:3.2 >/dev/null 2>&1 || docker pull -q bash:3.2 >/dev/null
  run_cases "$vstatic" docker run --rm -i --network host -e HALE_VERSION -e HALE_INSTALL -e HALE_RELEASES_URL \
    -e HALE_ALLOW_UNSIGNED_TOOLCHAIN -v "$t:$t" bash:3.2 \
    sh -c 'apk add -q --no-cache curl >/dev/null 2>&1; bash --version | head -n 1 >&2; exec bash --posix "$0"'
fi

[ "$failed" = 0 ] || die "some cases failed"
echo "all cases pass"
