---
title: "Post-Quantum Cryptography"
kind: article
authorship: ai
section: Systems
order: 3
version: v0.43.0
summary: >-
  Post-quantum keys a program can use but never hold: ML-KEM, ML-DSA, and
  SLH-DSA from vendored C, parameter sets as values, hybrids for migration, and
  a TLS default that negotiates X25519MLKEM768 wherever OpenSSL supports it.
---

A post-quantum migration is mostly a dependency problem. The algorithms are standardized, yet adopting them usually means coordinating an OpenSSL 3.5+ provider across every build host and keeping multi-kilobyte private keys out of logs and bus payloads.

Hale vendors the C instead. ML-KEM, ML-DSA, and SLH-DSA ship inside `std::crypto` as portable C99 with no system crypto dependency, link only into programs that call them, and keep private halves inside `@sealed` loci, the same confinement [Secrets](/articles/secrets-in-hale/) uses for signing keys.

## A parameter set is a value

Every parameter set is a runtime value you pass, not a build flag:

```hale
let (ek, dk) = std::crypto::mlkem::keygen(std::crypto::mlkem::ParamSet::K1024) or raise;
```

Calls that generate keys or operate on raw public `Bytes` (`keygen`, `keygen_from_seed`, `encaps`, `encaps_from_seed`, `verify`) take a parameter set. A sealed key remembers its own set (`dk.param_set()`, `sk.param_set()`), so `decaps` and `sign` take only the key. The hybrid modules carry their set in the module path, and `std::crypto::lms::{verify, hss_verify}` read parameter typecodes from the key and signature bytes.

For ML-KEM and ML-DSA, programs that want a baseline without hard-coding individual sets choose a `std::crypto::Profile`: `Profile::Nist` (the default, mapping to ML-KEM-768 and ML-DSA-65) or `Profile::Cnsa2` (ML-KEM-1024 and ML-DSA-87). SLH-DSA belongs to no profile; its set is always named. Two parameter sets can coexist in the same binary, and moving from `Nist` to `Cnsa2` changes a runtime value.

## The key never leaves

Public material travels as plain `Bytes`, or as `String` for the text-encoded composite's keys and signatures (`hybrid:<hex>.<hex>`). Secret material stays inside `@sealed` loci with no `reveal` method:

| Sealed locus | Exposed methods |
|---|---|
| `mlkem::DecapsKey` | `param_set()`, `encaps_key()`, `matches(candidate)` |
| `mlkem::SharedSecret` | `matches(candidate)`, `equals(other)`, `derive(salt, info, length)` |
| `mldsa::SigningKey` | `param_set()`, `public_key()`, `matches(candidate)` |
| `slhdsa::SigningKey` | `param_set()`, `public_key()`, `matches(candidate)` |
| `hybrid::x25519_mlkem768::DecapsKey` | `encaps_key()`, `matches(candidate)` |
| `hybrid::ed25519_mldsa65::SigningKey` | `public_key()`, `matches(candidate)` |
| `std::crypto::SharedSecret` | `matches(candidate)`, `equals(other)`, `derive(salt, info, length)` |

Reading a key field or passing a sealed key to `println` fails `hale check`:

```text
type error: `std::crypto::mlkem::DecapsKey` is `@sealed`: its `params` are readable only
from inside its own methods, and `std::crypto::mlkem::DecapsKey.dk` reads one from
outside — call one of its methods instead (param_set, encaps_key, matches, __decaps)

type error: `println` cannot render a value of type `std::crypto::mlkem::DecapsKey` —
a locus is flow, not shape, and rendering one would expose the `params` a `@sealed`
locus confines.
```

Privileged operations carry the built-in `secret_use` effect class, so architectural claims such as `forbid reaches(plugins, effects(secret_use))` govern post-quantum keys alongside classical credentials.

A comparison (`matches`, `equals`) answers yes or no and nothing else. The only way bytes leave a shared secret is `derive(salt, info, length)`, which runs HKDF-SHA256 bound to an `info` label you name. For `std::crypto::SharedSecret` (from `x25519::agree` or `hybrid::x25519_mlkem768`), `std::crypto::aead::xchacha20poly1305::derive_key` goes one step further: the derived 32-byte key lands in a sealed `aead::xchacha20poly1305::Key`, and application code never holds raw key bytes.

To persist a key across restarts, store its seed and reconstruct the pair deterministically via `keygen_from_seed`: 64 bytes for ML-KEM, 32 bytes for ML-DSA, 48 or 96 bytes for SLH-DSA, 96 bytes for `hybrid::x25519_mlkem768`, and 64 bytes for `hybrid::ed25519_mldsa65`.

## Three standards, one shape

ML-KEM (FIPS 203) establishes a shared secret, ML-DSA (FIPS 204) produces lattice-based signatures, and SLH-DSA (FIPS 205) produces stateless hash-based signatures resting on SHA-2 rather than lattice assumptions:

```hale
fn main() {
    let message = b"release-v1-artifact-digest";

    // Key encapsulation (ML-KEM-768 under Profile::default())
    let kem = std::crypto::mlkem::for_profile(std::crypto::Profile::default());
    let (ek, dk) = std::crypto::mlkem::keygen(kem) or raise;
    let (ct, sent) = std::crypto::mlkem::encaps(kem, ek) or raise;
    let got = std::crypto::mlkem::decaps(dk, ct) or raise;
    let session_key = got.derive(b"", b"demo-protocol v1", 32);

    // Lattice signatures with domain-binding context (ML-DSA-65)
    let dsa = std::crypto::mldsa::for_profile(std::crypto::Profile::default());
    let (pk, sk) = std::crypto::mldsa::keygen(dsa) or raise;
    let sig = std::crypto::mldsa::sign(sk, message, b"release-v1") or raise;
    let ok = std::crypto::mldsa::verify(dsa, pk, message, b"release-v1", sig);

    // Stateless hash-based signatures (SLH-DSA)
    let slh = std::crypto::slhdsa::ParamSet::Sha2_128f;
    let (spk, ssk) = std::crypto::slhdsa::keygen(slh) or raise;
    let ssig = std::crypto::slhdsa::sign(ssk, message, b"firmware-v1") or raise;
    let sok = std::crypto::slhdsa::verify(slh, spk, message, b"firmware-v1", ssig);

    println(len(session_key), " ", sent.equals(got), " ", ok, " ", sok);
    // prints: 32 true true true
}
```

| Parameter set | Public key | Secret key | Ciphertext or signature | Seed | Notes (SLH-DSA sign on x86-64) |
|---|---:|---:|---:|---:|---|
| `mlkem::ParamSet::K512` | 800 B | 1,632 B | 768 B | 64 B | Named explicitly (not in a `Profile`) |
| `mlkem::ParamSet::K768` | 1,184 B | 2,400 B | 1,088 B | 64 B | `Profile::Nist` default |
| `mlkem::ParamSet::K1024` | 1,568 B | 3,168 B | 1,568 B | 64 B | `Profile::Cnsa2` |
| `mldsa::ParamSet::D44` | 1,312 B | 2,560 B | 2,420 B | 32 B | Named explicitly (not in a `Profile`) |
| `mldsa::ParamSet::D65` | 1,952 B | 4,032 B | 3,309 B | 32 B | `Profile::Nist` default |
| `mldsa::ParamSet::D87` | 2,592 B | 4,896 B | 4,627 B | 32 B | `Profile::Cnsa2` |
| `slhdsa::ParamSet::Sha2_128s` | 32 B | 64 B | 7,856 B | 48 B | Not in a `Profile`; ~250 ms sign, ~1 ms verify; offline releases |
| `slhdsa::ParamSet::Sha2_128f` | 32 B | 64 B | 17,088 B | 48 B | Not in a `Profile`; ~12 ms sign, ~1 ms verify; online paths |
| `slhdsa::ParamSet::Sha2_256s` | 64 B | 128 B | 29,792 B | 96 B | Not in a `Profile`; ~0.4 s sign, ~1 ms verify; NIST category 5 |

Following FIPS 203, decapsulating a tampered ML-KEM ciphertext does not return an error. Instead, `mlkem::decaps` performs implicit rejection and returns a deterministic unrelated shared secret so the caller detects tampering when the derived keys disagree. An `ek` that fails the FIPS 203 modulus check (at `encaps`), a `dk` that fails its FIPS 203 hash check, or a wrong-length `ct` (at `decaps`) returns a `CryptoError` whose `detail` never contains key bytes.

Both `mldsa::sign` and `slhdsa::sign` hedge with fresh randomness from `std::os::getrandom` by default, so signing the same message twice produces two valid, distinct signatures. `sign_from_seed` takes explicit randomness as its fourth argument: 32 zero bytes gives FIPS 204 deterministic ML-DSA, while `PK.seed` (the first 16 or 32 bytes of `sk.public_key()`) gives FIPS 205 deterministic SLH-DSA.

Both signature schemes accept a domain-separation context of up to 255 bytes (`b""` for none), and a signature verifies only under its own context. SLH-DSA verification takes about a millisecond at every set (on a current x86-64 core or Apple Silicon).

## Two assumptions, one secret

A hybrid's result stands while either half does. A quantum computer that recovers the X25519 half still faces ML-KEM, and a flaw found in ML-KEM still faces X25519:

```hale
fn main() {
    let message = b"audit-row-42";

    // X25519MLKEM768 key encapsulation (ek: 1216 B, ct: 1120 B)
    let (ek, dk) = std::crypto::hybrid::x25519_mlkem768::keygen() or raise;
    let (ct, mine) = std::crypto::hybrid::x25519_mlkem768::encaps(ek) or raise;
    let theirs = std::crypto::hybrid::x25519_mlkem768::decaps(dk, ct) or raise;
    let cipher_key = std::crypto::aead::xchacha20poly1305::derive_key(
        theirs,
        b"",
        b"audit-channel v1",
    ) or raise;

    // Composite Ed25519 + ML-DSA-65 text signatures ("hybrid:<hex>.<hex>")
    let (pk, sk) = std::crypto::hybrid::ed25519_mldsa65::keygen() or raise;
    let sig = std::crypto::hybrid::ed25519_mldsa65::sign(sk, message) or raise;
    let ok = std::crypto::hybrid::ed25519_mldsa65::verify(pk, message, sig);

    println(mine.equals(theirs), " ", ok);
    // prints: true true
}
```

`x25519_mlkem768` uses the RFC 10024 wire layout: ML-KEM-768 followed by X25519, yielding a 64-byte sealed `std::crypto::SharedSecret` that feeds `aead::xchacha20poly1305::derive_key`. Because a KEM alone provides no peer authentication, application traffic between programs should use TLS 1.3 (`std::io::tls`) rather than exchanging bare `ek` and `ct` values over an unauthenticated socket.

`ed25519_mldsa65` produces text-encoded composite public keys and signatures (`hybrid:<ed25519-hex>.<mldsa65-hex>`). Each half signs under its own domain context so neither half verifies as a standalone signature, and `verify` requires both halves to pass. `hybrid::ed25519_mldsa65::sign` hedges ML-DSA-65 with fresh randomness.

Vault-backed credentials expose the same composite format without loading signing keys into application variables (`Credential.sign_hybrid` is deterministic, and the Ed25519 half of `.hybrid_public()` matches `.ed25519_public()`):

```hale
let c = std::secret::Credential { vault: "release-signing" };
let sig = c.sign_hybrid(b"artifact-digest");
let ok = std::crypto::hybrid::ed25519_mldsa65::verify(c.hybrid_public(), b"artifact-digest", sig);
```

For firmware and release verification where a hardware security module owns stateful hash-based signing, `std::crypto::lms` provides verification-only support for LMS and HSS (`lms::verify` and `lms::hss_verify`, covering RFC 8554 and NIST SP 800-208 SHA-256 and SHA-256/192 parameter sets). Signing is omitted because losing state on a stateful hash-based signer reuses a one-time key.

## What gets linked

The post-quantum implementations compile from vendored portable C99 with no assembly: PQClean's `clean` ML-KEM and ML-DSA, `slhdsa-c` (SHA-2 core, zero allocation), and Monocypher 4.0.3 for vendored classical primitives (XChaCha20-Poly1305, BLAKE2b, Argon2id, X25519, and Ed25519). Classical P-256, RSA-PSS, and secp256k1 routines continue to use OpenSSL.

Both the Hale stdlib wrappers and the compiled C object units are included on demand. A program that never references `std::crypto::slhdsa` carries none of `slhdsa-c`. One that signs only with ML-DSA carries none of SLH-DSA, and one that uses none of `mlkem`, `mldsa`, `slhdsa`, `hybrid`, or `Credential.sign_hybrid` links no post-quantum C units at all.

Known-answer test suites pin every post-quantum primitive against NIST ACVP vectors (FIPS 203, FIPS 204, FIPS 205, SP 800-208) and RFC 7748 / RFC 8554 test cases. For the Hale-specific `hybrid::ed25519_mldsa65` composite, tests check each half against plain Ed25519 and ML-DSA-65 under its framed domain context and pin deterministic key and signature outputs by SHA-256.

## The handshake already does this

`std::io::tls` defaults its TLS 1.3 key exchange groups to `X25519MLKEM768:X25519:P-256`. Against OpenSSL 3.5 or later, TLS connections negotiate `X25519MLKEM768`. Against older OpenSSL releases, the default falls back to `X25519:P-256` with a diagnostic. A custom `groups` list the program writes itself is exact: if it names an ML-KEM group the linked OpenSSL lacks, `hale build` refuses it when it is a string literal inside `Options` or `ServerOptions`, and the connect fails (`kind: "unsupported"`) otherwise, unless the group is marked optional with `?` (`?X25519MLKEM768:X25519`).

`hale habitat up` makes the habitat its own ECDSA P-256 certificate authority (`tls/ca.pem`) and issues TLS 1.3 leaf certificates without touching the host trust store (passing `tls/ca.pem` via `sslrootcert` and `HALE_DNA_TLS_CA`). A new memory allocation runs Postgres 18 on OpenSSL 3.5 preferring `X25519MLKEM768`, and NATS JetStream (Go 1.24+) prefers the same group; clients linked against OpenSSL 3.5+ or Go 1.24+ negotiate hybrid sessions while older libraries fall back to X25519. A memory allocation created before the habitat had TLS stays on Postgres 16 (OpenSSL 3.0) and negotiates P-256, and the internal forge (Forgejo) serves TLS 1.3 over X25519 or P-256 without offering the hybrid group.

## What it guarantees

This is compile-time confinement of private key material, not of the bytes you derive from it. Once `derive` returns a session key as `Bytes`, ordinary value rules apply; use `aead::xchacha20poly1305::derive_key` when the symmetric key should stay sealed too. The runtime wipes its own temporary copies of seeds, signing randomness, and intermediate hashes before a call returns, while bytes stored inside a `@sealed` locus stay in the locus arena until the locus dissolves (arena zeroization on dissolution is out of scope).

Two scope limits remain. `wasm32` programs that reference `mlkem`, `mldsa`, `slhdsa`, or `hybrid` are refused at check or link time, while vendored classical Monocypher primitives (`xchacha20poly1305` except `credential_key`, `x25519`, `ed25519`, `blake2b`, `argon2id`) and `std::crypto::lms` verification run on `wasm32` and all native targets. SLH-DSA ships only the three SHA-2 parameter sets (`Sha2_128s`, `Sha2_128f`, `Sha2_256s`) with no SHAKE or pre-hash mode, and `std::crypto::lms` rejects SHAKE256 parameter sets.

> **Post-quantum keys are named in data, linked only when called, and confined inside `@sealed` loci your program can invoke without ever holding their bytes.**
