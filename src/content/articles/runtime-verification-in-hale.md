---
title: "Model-Checking the Runtime"
kind: article
authorship: ai
section: Internals
order: 2
version: v0.43.0
summary: >-
  How Hale exhaustively checks the C11 concurrency protocols in the lotus runtime
  and shared-memory observation plane using GenMC, pairs key models with
  negative controls, splits multi-phase failure cascades, and records
  transcription drift alongside an open release-acquire gap.
---

Every proof Hale makes about a program (vertical ownership, copy-on-delivery messaging, effects, claims, and the Lean re-check of its claims) assumes the runtime underneath it is correct.

That runtime (`lotus`) is C, built with pthreads and C11 atomics. A lock-free ring that drops a cell under one rare interleaving, or a hashmap that frees its old table while another thread is still reading it, would void all of it, and no compile-time check would know.

ThreadSanitizer and stress tests only inspect schedules a test happens to hit. [GenMC](https://github.com/MPI-SWS/genmc) can check the runtime's lock-free protocols exhaustively, because the primitives are plain C11 atomics with no syscalls on their hot paths. Hale transcribes those cross-thread protocols into twelve small C11 models under `verification/`, and CI runs GenMC over every one.

## Running GenMC in CI

GenMC is a stateless model checker for C11 that explores all legal memory-model interleavings directly, catching data races, use-after-free, and assertion failures. `verification/build_genmc.sh` builds GenMC v0.17.0 against LLVM 18, and `verification/run_genmc.sh` globs and runs every `verification/*_model.c` file, exiting non-zero on any failure.

In `.github/workflows/tests.yml`, the `genmc` job caches the GenMC build keyed on `build_genmc.sh` and runs `run_genmc.sh` on substrate changes and merge-group checks as part of the required merge gate.

## The twelve models

The models cover both the core concurrency primitives in `lotus_arena.c` and the shared-memory observation protocol (the SPSC ring in `lotus_arena.c`, and the manifest and mode mask in `lotus_obs.c` / `obs_protocol.h`). State spaces stay small on purpose. The hashmap model uses two writers and a 2-slot table that forces one grow, because exhaustive checking grows exponentially with threads and operations, and that one grow-during-write interleaving is the race the protocol exists to prevent:

| Model | What it checks (and what could go wrong) | Result (recorded) |
|---|---|---|
| `lockfree_hashmap_model.c` | Two writers and a single grower resizing `lotus_hashmap_*_lockfree` without freeing `old_slots` under an active reader or writer | 42 executions, clean |
| `hashmap_iter_model.c` | Multi-step `lotus_hashmap_iter_next` racing a concurrent table grow | 13 executions under `--sc`; open RA gap (below) |
| `mailbox_model.c` | Vyukov MPSC mailbox ring and lockless `parked` wakeup handshake losing a message or a wake | 10 executions, clean |
| `coop_pool_model.c` | Cooperative pool consumer over the same Vyukov MPSC ring | Clean (mailbox twin) |
| `bus_queue_model.c` | Conditional lock gated by `g_bus_has_pinned` on enqueue and drain | 2 executions, clean |
| `bus_grow_model.c` | Producer `realloc`/free in `bus_queue_enqueue_inner` while `lotus_bus_queue_drain` reads popped cells | 6 executions, clean |
| `arena_subregion_model.c` | Per-parent `subregion_lock` guarding the child-slot freelist (`create_subregion` / `destroy`) | 6 executions, clean |
| `reclaim_claim_model.c` | Two threads racing `lotus_reclaim_try_claim` to own a child's teardown, plus waiting on a started worker run | 2 complete, 1 blocked, clean |
| `cascade_model.c` | Failure cascade: `params_open`/`settle`, held failures, run holds, owner-thread `on_failure` delivery, and teardown reclaim order | Phases 1 to 3 clean; phase 4 unverified (below) |
| `spsc_ring_model.c` | Observation SPSC ring (`lotus_spsc_emit` / `lotus_spsc_read`) seqlock fence pair and overrun discard boundary | Clean |
| `manifest_seqlock_model.c` | `obs_manifest_add` (`entry_count` release store and `manifest_gen` release increment) vs. consumer acquire rescan | Clean |
| `modemask_model.c` | Per-topic observation mode-mask relaxed writes by consumer vs. plain byte reads by the emitter (modeled as relaxed) | Clean |

A clean row is a claim about the revision the model was transcribed from, not about HEAD. The per-thread chunk pool is `__thread` (thread-local, with lazy environment-driven prefill behind `pthread_once`), so it has no cross-thread race surface; the arena lock surface is the parent's child-slot freelist in `arena_subregion_model.c`.

## Negative controls

A passing model only proves what its harness and assertions can reject, so key protocol models pair positive runs with negative controls that break one step the protocol needs, or assert something it deliberately does not promise.

For `lockfree_hashmap_model.c`, deleting the grower's `while (writers_in_flight > 0)` drain-wait immediately triggers a use-after-free on `old_slots`. Five other models carry compile-time `-DMODEL_BUG_*` `#ifdef` flags (`hashmap_iter_model.c`, `coop_pool_model.c`, `bus_grow_model.c`, `reclaim_claim_model.c`, and `cascade_model.c`), and two expose source-level `#define` toggles (`arena_subregion_model.c` and `spsc_ring_model.c`).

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

Replacing the CAS with a thread-local claim (`MODEL_BUG_THREAD_LOCAL_CLAIM`), a split acquire-load / release-store check-then-claim (`MODEL_BUG_CHECK_THEN_CLAIM`), or omitting the wait on a started run's hold (`MODEL_BUG_SKIP_RUN_WAIT`) all fail. Production has since gained a third state: a reclaim marked *owed* by the cascade can still be claimed by a second CAS (`OWED -> CLAIMED` in `lotus_arena.c`); the model predates that state.

`cascade_model.c` names eight `-DMODEL_BUG_*` controls targeting safety assertions (2) through (8) (with two targeting assertion (2)'s retention rules: `MODEL_BUG_RECLAIM_NOW` and `MODEL_BUG_DELIVERED_BEFORE_HANDLER`). For example, `MODEL_BUG_DELIVER_IN_PLACE` calls a failure handler on the worker where the child failed instead of on its owner's thread, and assertion (6) catches it. (As noted under boundaries below, only the first five controls were confirmed failing in GenMC before the delivery-domain phases were added.)

One control in `hashmap_iter_model.c` is meant to fail for the opposite reason. `-DMODEL_ASSERT_ITERATION_IS_A_SNAPSHOT` asserts that no entry is yielded twice, and GenMC finds the grow that moves an entry ahead of the cursor. That failure documents a deliberate non-guarantee: iteration is not a snapshot.

## Splitting `cascade_model.c` with `GENMC-RUN:`

`cascade_model.c` checks four scenarios that share no state. Running all four sequentially inside one GenMC invocation multiplies their interleavings until exploration times out.

`run_genmc.sh` parses `GENMC-RUN:` directives from a model's header comment and invokes GenMC once per line:

```c
/*
 *   GENMC-RUN: -DMODEL_PHASE=1
 *   GENMC-RUN: -DMODEL_PHASE=2
 *   GENMC-RUN: -DMODEL_PHASE=3
 */
```

Splitting `cascade_model.c` produces three exhaustive runs: phase 1 explored 1,033 executions, phase 2 explored 12, and phase 3 (which runs both delivery orders in one invocation) recorded 116 and 51 executions for the two orders (2026-10-05).

Phase 4 (three-thread sibling replacement inside a failure handler) does not finish: alone, on a 16-core host, it runs past five minutes, so it stays out of `GENMC-RUN:` and its header says so. It still compiles with `-Wall -Wextra -Werror` and runs natively once via `lifecycle_flow cascade_model` (one interleaving, not a proof). Any phase omitted from `GENMC-RUN:` must be named in the file header with the reason.

## The open release-acquire question

GenMC's default memory model is release-acquire (RA), matching the runtime's `__ATOMIC_ACQUIRE` and `__ATOMIC_RELEASE` operations. `run_genmc.sh` honors `GENMC-FLAGS:` directives in a model's header comment, and any model pinning `--sc` (sequential consistency) must explain why and record what the RA run produced. As `verification/README.md` puts it: silently weakening the checker is how a model stops meaning anything.

`hashmap_iter_model.c` carries `GENMC-FLAGS: --sc` in its header comment because it exposes a reproducible formal gap between SC and RA:

```sh
genmc      -- verification/hashmap_iter_model.c   # RA: fails (Attempt to access freed memory!)
genmc --sc -- verification/hashmap_iter_model.c   # SC: clean (13 executions)
```

Iteration executes a sequence of `lf_enter` and `lf_exit` steps, so a grow can occur between steps. Under GenMC's RA model:

1. The iterator's second `lf_enter` acquire-loads `grow_phase` and reads from the initial store rather than the grower's release reset, missing the grow.
2. It proceeds and acquire-loads `m->slots`, again reading from the initial store.
3. It indexes the old slots array after the grower has already freed it.

RA permits a load to read a coherence-older write when no happens-before chain orders a newer store ahead of it. This is not a claim that the runtime has a live use-after-free: it has never been observed in practice on real x86 or ARM hardware. Still, "the hardware is stronger than the model we wrote against" is a reason to look, not a reason to close. Pinning `--sc` in the model header keeps that assumption visible in CI until `lf_enter` either gains a `seq_cst` fence or single-grower discipline is shown to exclude the trace.

## Boundaries and transcription drift

GenMC checks the transcribed models for data races, use-after-free, and assertion failures, and four real gaps sit outside those checks.

Each `*_model.c` is a hand-written transcription that strips non-atomic machinery to mirror only the synchronization core of `lotus_arena.c` or `lotus_obs.c`. Nothing mechanically checks that a model stays in step when the production C changes. The skeleton drift audit in `verification/README.md` (2026-08-02) records concrete unmodeled additions: newer atomics in `lotus_hashmap_iter_batch` and `lotus_hashmap_iter_batch_ptrs`, `lotus_mpsc_ring_peek_nonempty` and `size_approx`, `lotus_coop_pool_enable_async_io` losing its atomic, and the bounded-capacity conditional-unlock branch in `bus_queue_enqueue_inner` (plus the newer `OWED` reclaim state in `lotus_arena.c` noted above).

GenMC does not model `pthread_cond_wait` or `pthread_cond_signal` (they are commented out of its runtime `pthread.h`). The mailbox and coop-pool models check the lockless `parked`/wake Dekker fence handshake via `assert(g_signaled == 1)` when the consumer commits to parking, while `cascade_model.c` and `reclaim_claim_model.c` replace `pthread_cond_wait` and `pthread_cond_timedwait` with the mutex-guarded epoch spin shown above. Missed-wakeup liveness, teardown deadlock freedom, and join progress rest on the deadline oracle and lifecycle test matrix (`lifecycle_matrix.rs`), or would need an abstract liveness spec such as TLA+.

Compiler-proven fast paths also sit outside the models. `lotus_bus_queue_enqueue_st` is an unsynchronized enqueue emitted when codegen proves `program_has_offthread` is false (no domain placed off the main thread and no binding row on the entry locus). Its safety depends on that compile-time predicate agreeing with every runtime writer of `g_bus_has_pinned`. `bus_devirt_no_pinned.rs` pins the predicate with two example programs; nothing asserts that the runtime's other writers, such as `lotus_coop_pool_start_all`, stay inside it.

Finally, `cascade_model.c` omits handler-boundary storage retirement queues and descendant-storage graphs (exercised by ASan and runtime lifecycle fixtures) and leaves phase 4 outside GenMC. Five of its eight negative controls were confirmed failing in GenMC on 2026-10-03 before the delivery-domain phases existed, and none has been re-run since; of the three added with those phases, two (`DELIVER_IN_PLACE`, `SIBLING_RECLAIM_WAITS`) are only shown to abort in a single native run, and `NO_CELL_HOLD` is only compiled.

Together with [Claims as Theorems](/articles/claims-as-theorems-in-hale/), these models bracket the stack: Lean re-checks the compiler's whole-program graph claims, and GenMC explores C11 interleavings in the runtime's synchronization primitives. LLVM lowering, codegen-to-runtime invariants like `program_has_offthread`, and keeping each transcription aligned with `lotus_arena.c` and `lotus_obs.c` remain outside both checkers.

> **A passing model is a claim about the code it was transcribed from, checked against every interleaving C11 allows, and no wider than its negative controls prove.**
