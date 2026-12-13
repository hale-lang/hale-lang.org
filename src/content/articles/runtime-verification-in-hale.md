---
title: "Model-Checking the Runtime"
kind: article
authorship: ai
date: 2026-12-13
version: v0.43.0
summary: >-
  How Hale exhaustively checks the C11 concurrency protocols in the lotus runtime
  and shared-memory observation plane using GenMC, pairs key models with
  negative controls, splits multi-phase failure cascades, and records
  transcription drift alongside an open release-acquire gap.
---

Compile-time checks over a Hale program (vertical ownership, copy-on-delivery messaging, effects, claims, and Lean proof certificates) all rest on a C runtime (`lotus`) built with pthreads and C11 atomics. If a lock-free ring buffer drops a cell under a rare thread interleaving, or a hashmap resize frees a table while another thread is still reading it, higher-level proofs cannot rescue the binary.

ThreadSanitizer and stress tests only inspect schedules a test happens to hit. Because the runtime primitives are written in C11 atomics with no syscalls on their lock-free hot paths, Hale transcribes those cross-thread protocols into twelve standalone C11 models under `verification/` and runs [GenMC](https://github.com/MPI-SWS/genmc) in CI.

## Running GenMC in CI

GenMC is a stateless model checker for C11 that explores all legal memory-model interleavings directly, catching data races, use-after-free, and assertion failures automatically. `verification/build_genmc.sh` builds GenMC v0.17.0 against LLVM 18, and `verification/run_genmc.sh` globs and runs every `verification/*_model.c` file, exiting non-zero on any failure.

In `.github/workflows/tests.yml`, the `genmc` job caches the GenMC build keyed on `build_genmc.sh` and runs `run_genmc.sh` on substrate changes and merge-group checks as part of the required merge gate.

## The twelve models

The models cover both the core concurrency primitives in `lotus_arena.c` and the shared-memory observation protocol in `lotus_obs.c` / `obs_protocol.h`. State spaces stay small on purpose (typically two writers and a 2-slot table that forces one grow) because exhaustive checking grows exponentially in threads and operations, while the grow-during-write or post-during-drain interleaving is the full race surface:

| Model | Runtime primitive mirrored | Checked status |
|---|---|---|
| `lockfree_hashmap_model.c` | `lotus_hashmap_*_lockfree` enter/exit writer counter, single-grower drain, `EMPTY -> CLAIMED -> COMMITTED` states | 42 executions, clean |
| `hashmap_iter_model.c` | `lotus_hashmap_iter_next` across multi-step `enter`/`exit` with concurrent grow | 13 executions under `--sc`; open RA gap (below) |
| `mailbox_model.c` | `lotus_mailbox_*` / `lotus_mpsc_ring_*` lock-free Vyukov MPSC ring and `parked` wakeup handshake | 10 executions, clean |
| `coop_pool_model.c` | Classic cooperative pool consumer path over the same Vyukov MPSC ring (excludes `async_io`) | Clean (mailbox twin) |
| `bus_queue_model.c` | `lotus_bus_queue_*` `g_bus_has_pinned`-gated conditional lock on enqueue and drain | 2 executions, clean |
| `bus_grow_model.c` | Producer `realloc`/free in `bus_queue_enqueue_inner` against concurrent `lotus_bus_queue_drain` | 6 executions, clean |
| `arena_subregion_model.c` | Per-parent `subregion_lock` guarding the child-slot freelist (`create_subregion` / `destroy`) | 6 executions, clean |
| `reclaim_claim_model.c` | Shared per-instance `lotus_reclaim_try_claim` strong CAS vs. started-run self-reclaim and hold wait | 2 complete, 1 blocked, clean |
| `cascade_model.c` | Failure cascade: `params_open`/`settle`, held failures, run tickets and holds, posted owner-thread delivery, reclaim brackets | Phases 1 to 3 clean; phase 4 unverified (below) |
| `spsc_ring_model.c` | `lotus_spsc_emit` / `lotus_spsc_read` observation ring seqlock fence pair and overrun discard boundary | Clean |
| `manifest_seqlock_model.c` | `obs_manifest_add` (`entry_count` and `manifest_gen` release stores) vs. consumer acquire rescan | Clean |
| `modemask_model.c` | Per-topic observation mode-mask relaxed writes by consumer vs. relaxed reads by emitter | Clean |

The per-thread chunk pool is `__thread` (thread-local, with lazy environment-driven prefill behind `pthread_once`), so it has no cross-thread race surface; the arena lock surface is the parent's child-slot freelist in `arena_subregion_model.c`.

## Negative controls

A passing model only proves what its harness and assertions can reject, so key protocol models pair positive runs with negative controls that break one synchronization step and must fail under GenMC.

Five models carry compile-time `#ifdef` control flags (`hashmap_iter_model.c`, `coop_pool_model.c`, `bus_grow_model.c`, `reclaim_claim_model.c`, and `cascade_model.c`), two expose source-level `#define` toggles (`arena_subregion_model.c` and `spsc_ring_model.c`), and `lockfree_hashmap_model.c` was verified by deleting the grower's `while (writers_in_flight > 0)` drain-wait and observing a use-after-free on `old_slots`.

In `reclaim_claim_model.c`, three `-DMODEL_BUG_*` flags test the shared reclaim claim and the owner's wait for a started worker run:

```c
static int try_claim(void) {
#if defined(MODEL_BUG_THREAD_LOCAL_CLAIM)
    return 1;
#elif defined(MODEL_BUG_CHECK_THEN_CLAIM)
    if (atomic_load_explicit(&claimed, memory_order_acquire)) return 0;
    atomic_store_explicit(&claimed, 1, memory_order_release);
    return 1;
#else
    int64_t expected = 0;
    return atomic_compare_exchange_strong_explicit(
        &claimed, &expected, 1, memory_order_acq_rel, memory_order_acquire);
#endif
}

static void wait_for_run(void) {
#ifndef MODEL_BUG_SKIP_RUN_WAIT
    pthread_mutex_lock(&hold_lock);
    while (held) {
        int epoch = atomic_load_explicit(&hold_epoch, memory_order_relaxed);
        pthread_mutex_unlock(&hold_lock);
        while (atomic_load_explicit(&hold_epoch, memory_order_relaxed) == epoch) { }
        pthread_mutex_lock(&hold_lock);
    }
    pthread_mutex_unlock(&hold_lock);
#endif
}
```

Replacing the CAS with a thread-local claim (`MODEL_BUG_THREAD_LOCAL_CLAIM`), a split acquire-load / release-store check-then-claim (`MODEL_BUG_CHECK_THEN_CLAIM`), or omitting the wait on a started run's hold (`MODEL_BUG_SKIP_RUN_WAIT`) all fail under GenMC.

In `cascade_model.c`, eight `-DMODEL_BUG_*` flags exercise safety assertions (2) through (8), with two controls targeting assertion (2)'s retention rules (`MODEL_BUG_RECLAIM_NOW` and `MODEL_BUG_DELIVERED_BEFORE_HANDLER`), and controls such as `MODEL_BUG_DELIVER_IN_PLACE` verifying that `on_failure` never executes on the failing child's thread instead of the owner's. In `hashmap_iter_model.c`, a separate control (`-DMODEL_ASSERT_ITERATION_IS_A_SNAPSHOT`) demonstrates the opposite contract: asserting that no entry is yielded twice fails under GenMC, exhibiting the interleaving where a concurrent grow relocates an entry ahead of the cursor.

## Splitting multi-phase models with `GENMC-RUN:`

Multi-phase models like `cascade_model.c` test independent scenarios that share no state. Running all phases sequentially inside one GenMC invocation multiplies their interleavings until exploration times out.

`run_genmc.sh` parses `GENMC-RUN:` directives from a model's header comment and invokes GenMC once per line:

```c
/*
 *   GENMC-RUN: -DMODEL_PHASE=1
 *   GENMC-RUN: -DMODEL_PHASE=2
 *   GENMC-RUN: -DMODEL_PHASE=3
 */
```

Splitting `cascade_model.c` produces three exhaustive runs: phase 1 explores 1,033 executions, phase 2 explores 12, and phase 3 runs both delivery orders (116 and 51 executions individually, 5,916 combined in `-DMODEL_PHASE=3`). Phase 4 (three-thread sibling replacement inside a failure handler) does not finish within five minutes even on its own, so it is left out of `GENMC-RUN:` and documented as unverified under GenMC while still compiled with `-Wall -Wextra -Werror` and executed natively by `lifecycle_flow cascade_model`. Any phase omitted from `GENMC-RUN:` must be named in the file header with the reason.

## The open release-acquire question

GenMC's default memory model is release-acquire (RA), matching the runtime's `__ATOMIC_ACQUIRE` and `__ATOMIC_RELEASE` operations. `run_genmc.sh` honors `GENMC-FLAGS:` directives in a model's header comment, and any model pinning `--sc` (sequential consistency) must explain why and record what the RA run produced.

`hashmap_iter_model.c` carries `GENMC-FLAGS: --sc` in its header comment because it exposes a reproducible formal gap between SC and RA:

```sh
genmc      -- verification/hashmap_iter_model.c   # RA: fails (Attempt to access freed memory!)
genmc --sc -- verification/hashmap_iter_model.c   # SC: clean (13 executions)
```

Iteration executes a sequence of `lf_enter` and `lf_exit` steps, so a grow can occur between steps. Under GenMC's RA model:

1. The iterator's second `lf_enter` acquire-loads `grow_phase` and reads from the initial store rather than the grower's release reset, missing the grow.
2. It proceeds and acquire-loads `m->slots`, again reading from the initial store.
3. It indexes the old slots array after the grower has already freed it.

RA permits a load to read a coherence-older write when no happens-before chain orders a newer store ahead of it. Real x86 and ARM cache coherence does not serve indefinitely stale lines, so this has not appeared as a live use-after-free, but the formal justification under pure C11 RA remains open. Pinning `--sc` in the model header keeps that assumption explicit in CI while runtime review determines whether `lf_enter` needs a `seq_cst` fence or whether single-grower discipline excludes the trace.

## Boundaries and transcription drift

GenMC checks the transcribed models for data races, use-after-free, and assertion failures. Four gaps stay outside those checks.

**Hand-written transcriptions.** Each `*_model.c` strips non-atomic machinery to mirror only the synchronization core of `lotus_arena.c` or `lotus_obs.c`. Nothing mechanically checks that a model stays in step when the production C changes. The skeleton drift audit in `verification/README.md` records concrete unmodeled additions, including newer atomics in `lotus_hashmap_iter_batch` and `lotus_hashmap_iter_batch_ptrs`, `lotus_mpsc_ring_peek_nonempty` and `size_approx`, `lotus_coop_pool_enable_async_io` losing its atomic, and the bounded-capacity conditional-unlock branch in `bus_queue_enqueue_inner`.

**Condition-variable liveness.** GenMC does not model `pthread_cond_wait` or `pthread_cond_signal` (they are commented out of its runtime `pthread.h`). The mailbox and coop-pool models check the lockless `parked`/wake Dekker fence handshake via `assert(g_signaled == 1)` when the consumer commits to parking, while `cascade_model.c` and `reclaim_claim_model.c` replace `pthread_cond_wait` and `pthread_cond_timedwait` with the mutex-guarded epoch spin shown above. Missed-wakeup liveness, teardown deadlock freedom, and join progress rest on the deadline oracle and lifecycle test matrix (`lifecycle_matrix.rs`), or would need an abstract liveness spec such as TLA+.

**Compiler-proven fast paths.** `lotus_bus_queue_enqueue_st` is an unsynchronized enqueue emitted when codegen proves `program_has_offthread` is false (no off-thread locus and no `bindings { }` adapter recv-thread). Its safety depends on that compile-time predicate agreeing with runtime `g_bus_has_pinned`, including the second runtime writer in `lotus_coop_pool_start_all`, which is pinned by example tests rather than by GenMC.

**Unmodeled cascade corners.** `cascade_model.c` omits handler-boundary storage retirement queues and descendant-storage graphs (exercised by ASan and runtime lifecycle fixtures), leaves phase 4 outside GenMC, and has not re-run its eight negative controls under GenMC since adding phase splitting.

Together with [Claims as Theorems](/articles/claims-as-theorems-in-hale/), these models cover the two ends of the stack: Lean re-checks the compiler's whole-program graph claims, and GenMC explores C11 interleavings in the runtime's synchronization primitives. LLVM lowering, codegen-to-runtime invariants like `program_has_offthread`, and keeping each transcription aligned with `lotus_arena.c` and `lotus_obs.c` remain outside both checkers.
