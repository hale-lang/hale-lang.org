---
title: "Standard Library (std::*)"
description: "Reference guide to Hale's bundled std::* modules: HTTP clients & streaming, compile-time JSON codecs, filesystem/socket I/O, post-quantum cryptography, CLI config, logging, and metrics."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/stdlib.md"
---

Hale ships a batteries-included standard library (`std::*`) compiled directly alongside your program with no external runtime dependencies beyond libc, OpenSSL/libcrypto (on native TLS/crypto targets), and zlib.

## Module Inventory (`std::*`)

| Module | Tier | Capabilities |
|---|---|---|
| `std::str` | `stable` | UTF-8 splitting, trimming, prefix/suffix search, `parse_int`, `parse_float`, byte views. |
| `std::bytes` | `stable` | Zero-alloc `BytesBuilder`, endian readers/writers, hex/base64 helpers. |
| `std::io::fs` | `stable` | `read_file`, `write_file`, atomic `rename`, `mkdir`, directory iteration, `File` handles. |
| `std::io::net` | `stable` | TCP/UDP sockets, Unix domain sockets, deadlines (`epoll`/`kqueue`-aware under `where async_io`). |
| `std::tls` | `stable` | TLS 1.3 client & server streams, certificate pinning, mTLS. |
| `std::http` | `stable` | `Server`, path-parameter `Router`, client (`get`, `post`, `Request`), streaming `SseReader`. |
| `std::json` | `stable` | Synthesized `T::from_json` / `T::to_json` via backtick tags + DOM/cursor reader for untyped payloads. |
| `std::crypto` | `stable` | SHA-256/512, HMAC, ChaCha20-Poly1305, AES-GCM, Ed25519, X25519, and post-quantum **ML-DSA-65** (FIPS 204) & **ML-KEM-768** (FIPS 203). |
| `std::time` | `stable` | Monotonic & UTC clocks, `sleep`, duration math, RFC 3339 formatting. |
| `std::env` & `std::cli` | `stable` | `arg_or`, `var`, and layered `std::cli::Resolver` (argv + `$PREFIX_*` env + defaults). |
| `std::process` | `stable` | Subprocess execution, exit codes, and standard stream capture. |
| `std::log` & `std::metrics` | `stable` | Structured key-value logging and lock-free counters/gauges/histograms. |
| `std::rand` & `std::math` | `stable` | Deterministic PRNG (recorded by `hale replay`) and elementary floating-point/integer math. |

<span id="http"></span>

## 1. HTTP Clients, Streaming & API Surfaces (`api`, `std::http`)

To expose an HTTP REST, RPC, Unix-socket, gRPC, or MCP service, declare an **[`api` surface](/docs/api)** and serve it via `api::serve(Surface, http::Rest { ... }, ...)`—the compiler synthesizes strict codecs, role checks, contract digests, OpenAPI/Protobuf specs, and typed clients automatically.

Use **`std::http`** directly when making outbound HTTP client requests (`std::http::get`, `std::http::post`), consuming Server-Sent Events (`SseReader`), or writing raw streaming `fallback:` handlers (`SseWriter`) attached to an `http::Rest` exposure:

```hale
fn fetch_manifest(url: String) fallible(HttpError) {
    let resp = std::http::get(url) or raise;
    let body = std::str::from_bytes(resp.body);
    println(f"status={resp.status} len={len(body)}");
}
```

<span id="json"></span>

## 2. Zero-Reflection JSON (`json:` Tags)

Adding backtick `json:"..."` tags to a `type` generates a single-pass parser and serializer at compile time:

```hale
type Webhook {
    event: String  `json:"event"`;
    seq:   Int     `json:"seq"`;
    note?: String  `json:"note"`;
}

fn decode(body: String) fallible(JsonError) {
    let wh = Webhook::from_json(body) or raise;
    if wh.has_note {
        println("note: ", wh.note);
    }
    println(Webhook::to_json(wh));
}
```

Missing required fields fail with `err.field` naming the exact missing JSON key.

<span id="io-and-fs"></span>

## 3. Filesystem & Network I/O (`std::io`)

All `std::io::fs` and `std::io::net` calls are `fallible(IoError)` and carry `{ syscall, block }` effects:

```hale
fn load_or_init(path: String) -> String fallible(IoError) {
    let existing = std::io::fs::read_file(path) or {
        std::io::fs::write_file(path, "init\n") or raise;
        return "init\n";
    };
    return existing;
}
```

<span id="cli-and-env"></span>

## 4. CLI Arguments & Layered Config (`std::env`, `std::cli`)

`std::env::arg_or(index, fallback)` reads positional arguments safely; `std::cli::Resolver` layers CLI flags/positional args over prefixed environment variables:

```hale
fn main() {
    let cfg = std::cli::Resolver {
        env_prefix: "SVC_",
        argv_keys:  "host\nport\n",
    };
    let host = cfg.get("host", "127.0.0.1");
    let port = cfg.get_int("port", 9000);
    println(f"binding {host}:{port}");
}
```

For database drivers (`pq` PostgreSQL, `sqlite`), WebSockets, NATS JetStream, subprocess pipelines, and terminal UIs, see [`/packages` (`pond`)](/packages).
