---
title: "C FFI, SIMD/GPU & WebAssembly"
description: "Calling C libraries with @ffi(\"c\"), exporting C and freestanding wasm32 ABIs with @export, SIMD loop vectorization, and iris compute/raster kernels."
section: "Stdlib, Systems & Toolchain"
tier: "stable"
sourcePath: "spec/ffi.md"
---

Hale compiles through LLVM 18 to standard C-ABI object code on native targets and freestanding WebAssembly modules on `wasm32`.

## 1. Calling C Libraries (`@ffi("c")`)

Declare external C functions with `@ffi("c")` using fixed-width C-compatible scalar types (`Int` / `I64`, `I32`, `U32`, `U8`, `Float`, `Bytes`, `String`):

```hale
@ffi("c")
fn crc32_fast(buf: Bytes, seed: U32) -> U32;

fn checksum(payload: Bytes) -> U32 {
    return crc32_fast(payload, 0);
}
```

Configure companion C source files and system link libraries in `hale.toml`:

```toml
[ffi]
csrc   = ["csrc/crc32_fast.c"]
cflags = ["-O3"]
link   = ["z"]
```

- **Effect tracking**: Every `@ffi("c")` function carries the `ffi` and `syscall` effect classes by default, so calling un-audited C inside `@no_syscall` or `@deterministic` fails closed unless explicitly audited.
- **Arena safety**: `Bytes` and `String` cross C FFI boundaries according to the Lotus C header ABI (`lotus_slice_t` / pointer+length) without exposing internal region chunk headers.

## 2. Exporting C ABI Symbols (`@export`)

Annotate pure functions or stateful loci with `@export` to expose stable C-callable symbols for embedding Hale inside C, Rust, Python, or Go hosts:

```hale
@export
fn hale_checksum(x: Int, y: Int) -> Int {
    return (x * 31) ^ y;
}
```

## 3. SIMD Vectorization & `iris` Compute Kernels

Tight numerical loops over `@form(vec)` / `@soa` slices and `bounded[T; N]` buffers lower directly to LLVM vector loops. Adding `@vectorize` asserts that the loop body contains no vectorization-inhibiting branches, arena allocations, or aliasing hazards—failing compilation if LLVM cannot vectorize the loop.

For portable data-parallel image, signal, and tensor pipelines, **`iris`** kernels express pure coordinate-indexed compute/raster stages that compile both to SIMD multi-core CPU tiles and GPU compute backends—and participate in `--lean-artifact` raster equivalence proofs.

<span id="webassembly"></span>

## 4. Freestanding WebAssembly (`target wasm`)

Hale compiles directly to freestanding `wasm32` (`.wasm` + thin `.mjs` ES module loader) with **no WASI polyfill bloat and no Emscripten dependency**:

```hale
target wasm { }

@ffi("js")
fn on_render(text: String);

@export
locus Counter {
    params { value: Int = 0; }

    fn increment(delta: Int) -> Int {
        self.value += delta;
        on_render(f"count = {self.value}");
        return self.value;
    }
}
```

Compile for the browser or embedded Wasm runtimes:

```sh
hale build counter.hl --target wasm32 -o dist/counter.wasm
```

### Compile-Time Target Capability Gating

Declaring `target wasm { }` activates target capability checking during `hale check`:

- Reaching any POSIX-only namespace (`std::io::fs`, raw TCP `std::http::Server`, `std::process`, `pinned` OS thread affinity) is **rejected at typecheck time** naming the unavailable capability—never failing mysteriously at browser load time.
- The exact same region memory allocator runs inside WebAssembly linear memory, yielding compact `.wasm` binaries (typically `6–25 KiB`) with zero GC runtime shipped in the module.
