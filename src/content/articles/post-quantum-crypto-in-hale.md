---
title: "Post-Quantum Cryptography"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  NIST post-quantum algorithms (ML-KEM, ML-DSA, SLH-DSA), LMS/HSS verification,
  classical and post-quantum hybrids, sealed key confinement, and X25519MLKEM768
  TLS 1.3 in Hale's standard library and Habitat infrastructure.
---

Classical public-key algorithms (RSA, ECDSA, Ed25519, X25519) break under a sufficiently capable quantum computer. Migrating systems code to post-quantum primitives usually means pulling in native C libraries, coordinating OpenSSL provider versions across build hosts, and keeping larger private keys out of logs, bus payloads, and untrusted components.

Hale ships NIST's post-quantum algorithms directly in `std::crypto`. They compile from vendored portable C with no system crypto dependency, link only when called, and hold private material inside `@sealed` loci.

## Algorithm agility in data

`std::crypto` names every algorithm choice and parameter set in data rather than selecting one through a compiler flag. Calls that generate keys or operate on raw public `Bytes` (`keygen`, `keygen_from_seed`, `encaps`, `encaps_from_seed`, `verify`) take a parameter set value: `std::crypto::mlkem::ParamSet::{K512, K768, K1024}`, `std::crypto::mldsa::ParamSet::{D44, D65, D87}`, or `std::crypto::slhdsa::ParamSet::{Sha2_128s, Sha2_128f, Sha2_256s}`. Operations on sealed keys (`mlkem::decaps`, `mldsa::sign`, `slhdsa::sign`) read the parameter set stored inside the key (`dk.param_set()`, `sk.param_set()`). Hybrid modules fix their set in the module path, and `std::crypto::lms::{verify, hss_verify}` read parameter typecodes directly from the key and signature bytes.

Programs that want a baseline without hard-coding individual sets choose a `std::crypto::Profile`: `Profile::Nist` (the default, mapping to ML-KEM-768 and ML-DSA-65) or `Profile::Cnsa2` (ML-KEM-1024 and ML-DSA-87). Two parameter sets can coexist in the same binary, and moving from `Nist` to `Cnsa2` changes a runtime value.

## Sealed keys by construction

Public material travels as plain `Bytes`, or as `String` for text-encoded composite signatures (`hybrid:<hex>.<hex>`). Secret material stays inside `@sealed` loci that expose no `reveal` method:

| Sealed locus | Exposed methods |
|---|---|
| `mlkem::DecapsKey` | `param_set()`, `encaps_key()`, `matches(candidate)` |
| `mlkem::SharedSecret` | `matches(candidate)`, `equals(other)`, `derive(salt, info, length)` |
| `mldsa::SigningKey` | `param_set()`, `public_key()`, `matches(candidate)` |
| `slhdsa::SigningKey` | `param_set()`, `public_key()`, `matches(candidate)` |
| `hybrid::x25519_mlkem768::DecapsKey` | `encaps_key()`, `matches(candidate)` |
| `hybrid::ed25519_mldsa65::SigningKey` | `public_key()`, `matches(candidate)` |
| `std::crypto::SharedSecret` | `matches(candidate)`, `equals(other)`, `derive(salt, info, length)` |

No caller outside a sealed locus can read its key fields, publish them on a bus topic, or format them into a log line. Privileged operations carry the built-in `secret_use` effect class, so architectural claims such as `forbid reaches(plugins, effects(secret_use))` govern post-quantum keys automatically (see [Secrets](/articles/secrets-in-hale/)).

Constant-time comparison (`matches`, `equals`) returns only a `Bool` verdict. Key bytes leave `mlkem::SharedSecret` and `std::crypto::SharedSecret` only through HKDF-SHA256 derivation via `derive(salt, info, length)`. For `std::crypto::SharedSecret` (returned by `x25519::agree` and `hybrid::x25519_mlkem768::{encaps, decaps}`), `std::crypto::aead::xchacha20poly1305::derive_key` derives a 32-byte key directly into a sealed `aead::xchacha20poly1305::Key` without exposing raw bytes to application code.

To persist a key across restarts, store its seed and reconstruct the pair deterministically via `keygen_from_seed`: 64 bytes for ML-KEM, 32 bytes for ML-DSA, 48 or 96 bytes for SLH-DSA, and 64 bytes for `hybrid::ed25519_mldsa65`.

## ML-KEM, ML-DSA, and SLH-DSA

ML-KEM (FIPS 203) establishes a shared secret, ML-DSA (FIPS 204) produces lattice-based signatures, and SLH-DSA (FIPS 205) produces stateless hash-based signatures relying solely on SHA-2 rather than lattice assumptions:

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
}
```

| Parameter set | Public key | Secret key | Ciphertext or signature | Seed | Notes |
|---|---:|---:|---:|---:|---|
| `mlkem::ParamSet::K512` | 800 B | 1,632 B | 768 B | 64 B | Named explicitly (not in a `Profile`) |
| `mlkem::ParamSet::K768` | 1,184 B | 2,400 B | 1,088 B | 64 B | `Profile::Nist` default |
| `mlkem::ParamSet::K1024` | 1,568 B | 3,168 B | 1,568 B | 64 B | `Profile::Cnsa2` |
| `mldsa::ParamSet::D44` | 1,312 B | 2,560 B | 2,420 B | 32 B | Named explicitly (not in a `Profile`) |
| `mldsa::ParamSet::D65` | 1,952 B | 4,032 B | 3,309 B | 32 B | `Profile::Nist` default |
| `mldsa::ParamSet::D87` | 2,592 B | 4,896 B | 4,627 B | 32 B | `Profile::Cnsa2` |
| `slhdsa::ParamSet::Sha2_128s` | 32 B | 64 B | 7,856 B | 48 B | ~250 ms sign; offline releases |
| `slhdsa::ParamSet::Sha2_128f` | 32 B | 64 B | 17,088 B | 48 B | ~12 ms sign; online paths |
| `slhdsa::ParamSet::Sha2_256s` | 64 B | 128 B | 29,792 B | 96 B | ~0.4 s sign; NIST category 5 |

Following FIPS 203, decapsulating a tampered ML-KEM ciphertext does not return an error. Instead, `mlkem::decaps` performs implicit rejection and returns a deterministic unrelated shared secret so the caller detects tampering when the derived keys disagree. Malformed keys, modulus-check failures, and wrong lengths return `CryptoError` whose `detail` never contains key bytes.

Both `mldsa::sign` and `slhdsa::sign` hedge with fresh randomness from `std::os::getrandom` by default, so signing the same message twice produces two valid, distinct signatures. `sign_from_seed` takes explicit randomness as its fourth argument: 32 zero bytes gives FIPS 204 deterministic ML-DSA, while `PK.seed` (the first 16 or 32 bytes of `sk.public_key()`) gives FIPS 205 deterministic SLH-DSA. Both schemes take a domain-separation context of up to 255 bytes, and a signature verifies only under its own context. Verification for SLH-DSA takes under a millisecond across all three sets.

## Hybrids and LMS/HSS verification

During a migration period, hybrid schemes pair a classical primitive with a post-quantum one so security holds as long as either assumption remains unbroken:

```hale
fn main() {
    let message = b"audit-row-42";

    // RFC 10024 X25519MLKEM768 key encapsulation (ek: 1216 B, ct: 1120 B)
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
}
```

`x25519_mlkem768` uses the RFC 10024 wire layout: ML-KEM-768 followed by X25519, yielding a 64-byte sealed `std::crypto::SharedSecret` that can be handed straight to `aead::xchacha20poly1305::derive_key`. Because a KEM alone provides no peer authentication, application traffic between programs should use TLS 1.3 (`std::io::tls`) rather than exchanging bare `ek` and `ct` values over an unauthenticated socket.

`ed25519_mldsa65` produces text-encoded composite public keys and signatures (`hybrid:<ed25519-hex>.<mldsa65-hex>`). Each half signs under its own domain context so neither half verifies as a standalone signature, and `verify` requires both halves to pass. `hybrid::ed25519_mldsa65::sign` hedges ML-DSA-65 with fresh randomness. Vault-backed credentials expose the same composite format through `std::secret::Credential { vault: "..." }.sign_hybrid(message)` (deterministic) and `.hybrid_public()` (whose Ed25519 half matches `.ed25519_public()`), keeping signing keys out of application variables.

For firmware and release verification where a hardware security module owns stateful hash-based signing, `std::crypto::lms` provides verification-only support for LMS and HSS (`lms::verify` and `lms::hss_verify`, covering RFC 8554 and NIST SP 800-208 SHA-256 and SHA-256/192 parameter sets). Signing is intentionally omitted because losing state on a stateful hash-based signer reuses a one-time key.

## Vendored C, on-demand linking, and test vectors

The post-quantum implementations are vendored portable C99 with no assembly: PQClean's `clean` ML-KEM and ML-DSA under `crates/hale-codegen/runtime/third_party/pqclean`, `slhdsa-c` (SHA-2 core, zero allocation) under `crates/hale-codegen/runtime/third_party/slhdsa`, and Monocypher 4.0.3 for vendored classical primitives (XChaCha20-Poly1305, BLAKE2b, Argon2id, X25519, and Ed25519). Classical P-256, RSA-PSS, and secp256k1 routines continue to use OpenSSL.

Both the Hale stdlib wrappers and the compiled C object units are included on demand. Wrappers for `std::crypto::{mlkem, mldsa, Profile}`, `slhdsa`, `hybrid`, and `lms` are injected only when referenced, and the C object units link only when a reachable call to `lotus_mlkem_*`/`lotus_mldsa_*` (including via `Credential.sign_hybrid` or `.hybrid_public`) or `lotus_slhdsa_*` survives optimization. ML-KEM and ML-DSA link independently from SLH-DSA.

Known-answer test suites pin every standard primitive against NIST ACVP vectors (FIPS 203, FIPS 204, FIPS 205, SP 800-208) and RFC 7748 / RFC 8554 test cases. For the Hale-specific `hybrid::ed25519_mldsa65` composite, tests verify each half independently under its framed domain context and pin deterministic key and signature outputs by SHA-256.

## Post-quantum TLS in `std::io::tls` and Habitat

`std::io::tls` sets its default TLS 1.3 key exchange groups to `X25519MLKEM768:X25519:P-256`. Against OpenSSL 3.5 or later, TLS connections negotiate `X25519MLKEM768` automatically. Against older OpenSSL releases, the default falls back to `X25519:P-256` with a diagnostic, while explicitly writing `groups: "X25519MLKEM768:..."` in `std::io::tls::Options` or `ServerOptions` refuses to build or connect unless marked optional with a leading `?` (`?X25519MLKEM768:X25519`).

In Hale's Habitat infrastructure (`hale habitat up`), the local certificate authority issues ECDSA P-256 certificates served over TLS 1.3 for Postgres 18 (OpenSSL 3.5) and NATS JetStream, both configured to prefer `X25519MLKEM768`. Clients linked against OpenSSL 3.5+ or Go 1.24+ negotiate post-quantum sessions automatically while falling back to X25519 on older libraries. The Habitat CA file (`tls/ca.pem`) is passed via `sslrootcert` and `HALE_DNA_TLS_CA` without modifying the host machine's trust store.

## Target and scope boundaries

- `wasm32` programs that reference `mlkem`, `mldsa`, `slhdsa`, or `hybrid` are refused at check or link time. Vendored classical Monocypher primitives (`xchacha20poly1305` except `credential_key`, which resolves a vault credential; `x25519`; `ed25519`; `blake2b`; `argon2id`) and `std::crypto::lms` verification (built over SHA-256) run on `wasm32` and all native targets.
- SLH-DSA ships the three SHA-2 parameter sets (`Sha2_128s`, `Sha2_128f`, `Sha2_256s`) with no SHAKE or pre-hash mode; `std::crypto::lms` rejects SHAKE256 parameter sets.
- Sealed cryptographic keys in `std::crypto` have no `reveal` method at all. Key material leaves `SharedSecret` only through HKDF derivation (`derive`, or `aead::xchacha20poly1305::derive_key` for `std::crypto::SharedSecret`).
- C glue routines wipe temporary secret buffers (`lotus_pqc_wipe`, `lotus_slhdsa_wipe`, `crypto_wipe`) before returning, while bytes stored inside a `@sealed` locus stay in the locus arena until the locus dissolves. Arena zeroization on dissolution is out of scope.
