---
title: "Temporal Claims"
kind: article
authorship: ai
series: "Hale as a general model checker"
part: 6
date: 2026-12-13
version: v0.43.0
summary: >-
  Safety, ordering, non-concurrency, liveness under fairness, and conservation
  checked over a program's compiler-derived transition system. Linear inductive
  invariants, ranking functions, and the exact boundaries of the counter
  abstraction.
---

[Graph claims](/articles/claims-in-hale/) answer questions about structure: whether a path exists, how many publishers a topic has, whether every route passes through a gate. They say nothing about order or progress over time.

A protocol still has temporal laws:

- no reply is published unless a request was delivered first
- the client is born before the server is
- a server never handles a request while the client is still unborn
- a relay's queue empties once the system is up and the relay is not starved
- every job taken off the work queue becomes one message on the done queue

When those properties are written down at all, it is usually in a separate TLA+ specification, maintained by hand beside the code and checked by an external tool. Once the source moves and the spec does not, the two stop describing the same program. Hale instead derives a transition system (`Sys`) with finitely many steps over unbounded natural-number counters directly from the compiled program, and checks five temporal claim forms inside the same `claims { }` block as structural laws. Because the counters are unbounded, `Sys` has an infinite state space and cannot be enumerated, so every claim is proved by induction rather than by state exploration.

## The transition system

Every program already states its lifecycle hooks, its subscriptions, its publishes, and the static tower of instances owned by `main`. From those facts the compiler builds `Sys` over counters starting at zero (including a `torn` counter tracking whether teardown or failure has occurred). Claims read those counters through linear count expressions:

| Count expression | What it counts |
|---|---|
| `published(topic T)` | Messages placed on `T` (sends and external arrivals) |
| `pending(topic T [at G])` | Messages queued for matching subscriptions of `G` and not yet handled |
| `delivered(topic T [at G])` | Deliveries a handler in `G` has begun |
| `sending(topic T [at G])` | Sends a step of `G` has begun and not yet made (replies in flight) |
| `born(G)`, `ran(G)`, `ended(G)` | Births, `run` entries, and teardowns of loci in `G` |
| `tokens(topic T [at G])` | Shorthand for `pending(topic T [at G]) + sending(topic T [at G])` |

Event forms name the same counts as occurrences: `birth(G)` is `born(G)`, `deliver(topic T [at G])` is `delivered(topic T [at G])`, and likewise for `publish(topic T)`, `run(G)`, and `teardown(G)`. `before(e1, e2)` holds when, wherever `e2` has happened, `e1` has too (`e2 <= e1`). `forbid concurrent(e1, e2)` rules out any reachable state where a step of each is enabled at once.

Every unit of runtime work is a step: `fn main`, a birth, a `run`, a delivery, a teardown, a surface call, an external arrival, and lifecycle hooks (`accept`, `release`, parameter-default settling, failure handlers). Each step carries a linear guard (for example, a delivery needs a born, un-torn instance and a pending message) and moves each counter within an interval `lo..=hi`.

`lo` counts the step's own definite sends: straight-line top-level sends of a name, field path, or scalar literal (not a struct literal such as `Ask { n: 1 }`), with no `or` clause, preceded only by other such sends or `let` bindings of simple values. `hi` follows every reachable call, with loops and recursion becoming unbounded. Any step that reaches a hole (a computed publish subject, an indirect call, an `on_failure` body) is marked unknown and treated as able to publish any subject any number of times and spawn any locus.

Each send is modeled as its own step. A handler taking a delivery adds to its owed-send counter (read through `sending(...)`), and a separate send step later pays that counter down, increments `published`, and increments `pending` on matching subscribers. A handler's sends happen while other threads run; one step per send makes each of those interleavings a run of `Sys`.

## Safety through inductive invariants

Three claim forms check safety across all reachable states of `Sys`: `require always(P)`, `require before(e1, e2)`, and `forbid concurrent(e1, e2)`.

Consider a client that sends one request at birth and a server that replies to every request:

```hale
type Ask { n: Int = 0; }

topic Requests { payload: Ask; subject: "desk.requests"; }
topic Replies  { payload: Ask; subject: "desk.replies"; }

locus Server {
    params { served: Int = 0; }
    bus { subscribe Requests as on_request; publish Replies; }
    fn on_request(a: Ask) {
        Replies <- a;
        self.served = self.served + 1;
    }
}

locus Client {
    params { answers: Int = 0; }
    bus { publish Requests; subscribe Replies as on_reply; }
    fn on_reply(a: Ask) { self.answers = self.answers + a.n; }
    birth() { Requests <- Ask { n: 1 }; }
}

group server = { Server };
group client = { Client };

main locus Desk {
    params {
        client: Client = Client { };
        server: Server = Server { };
    }
    claims {
        answered: require always(published(topic Replies) <= delivered(topic Requests at server))
            invariant published(topic Replies) + sending(topic Replies)
                <= delivered(topic Requests at server);

        ordered: require before(birth(client), birth(server));

        apart: forbid concurrent(deliver(topic Requests at server), birth(client))
            invariant pending(topic Requests at server)
                + delivered(topic Requests at server)
                + sending(topic Requests) <= born(client);
    }
}

fn main() { Desk { }; }
```

The checker verifies each safety claim by induction:

1. The invariant holds at the initial state (every counter zero).
2. Every step preserves each invariant atom. The checker shifts the atom by the least the step can move it; a move unbounded below fails at once. Then Fourier–Motzkin elimination looks for non-negative linear multipliers showing the invariant and the step's guard imply the shifted atom, or contradict each other when the step cannot fire.
3. The invariant implies the stated claim.

The checker never guesses an invariant. It tries the claim itself (or `e2 <= e1` for `before`), and when that is not inductive it names the step that breaks it. The author's job is to state what that step already owed.

`answered` needs an explicit `invariant` clause because `published(topic Replies) <= delivered(topic Requests at server)` holds in every reachable state without being inductive on its own. When the send step for `Replies` fires, `published(topic Replies)` rises by 1 while `delivered(topic Requests at server)` does not move; nothing in the bare claim says a reply was already owed by an earlier delivery. Omitting the invariant gives the step that breaks induction:

```text
type error: claim `answered` is uncertified: it is not inductive: a send of `Replies`
by the delivery of `Requests` to `Server::on_request` can leave
`published(topic Replies) <= delivered(topic Requests at server)`; state an `invariant`
it follows from
    note: the step: a send of `Replies` by the delivery of `Requests` to `Server::on_request`
```

Adding `sending(topic Replies)` closes the gap: `Server::on_request` adds 1 to `delivered` and 1 to `sending`, and the send step subtracts 1 from `sending` while adding 1 to `published`. Both steps leave the inequality intact.

`apart` has to say why the server cannot be handed a request early. A delivery needs a pending request, a pending request had to be published or owed first, and only `Client`'s birth owes one. The invariant writes that chain as one inequality (`pending + delivered + sending <= born(client)`). Once `born(client)` is 1, `Client`'s birth guard (`born(client) <= 0`) no longer holds, so the two steps are never enabled together.

`ordered` needs no `invariant`. `Client` comes before `Server` in `Desk`'s `params`, so the static tower's birth order already guards `Server`'s birth on `born(client) >= 1`. Swap the two fields and `hale check` rejects it with the run that reaches the bad state:

```text
type error: claim `ordered` is uncertified: it is not inductive: the birth of `Server`
can leave `birth(server) <= birth(client)`; state an `invariant` it follows from.
A run of the transition system gets there: the birth of `Server`
    note: the step: the birth of `Server`
```

A run like that is a lead, not a guaranteed concrete execution. Because `Sys` over-approximates the program, the only claim Hale reports as `violated` is a `require always` claim that is false at the all-zero start state. Everything else that fails is `uncertified`.

## Progress under fairness and conservation

Safety says bad states are unreachable. Two further forms check that work finishes and that work is neither invented nor dropped:

```hale
type Job { n: Int = 0; }

topic Work { payload: Job; subject: "line.work"; }
topic Done { payload: Job; subject: "line.done"; }

locus Sink {
    params { finished: Int = 0; }
    bus { subscribe Done as on_done; }
    fn on_done(j: Job) { self.finished = self.finished + j.n; }
}

locus Relay {
    bus { subscribe Work as on_work; publish Done; }
    fn on_work(j: Job) { Done <- j; }
}

locus Source {
    bus { publish Work; }
    birth() {
        Work <- Job { n: 1 };
        Work <- Job { n: 2 };
    }
}

group relay    = { Relay };
group pipeline = { Relay, Sink };

main locus Line {
    params {
        sink:   Sink   = Sink { };
        relay:  Relay  = Relay { };
        source: Source = Source { };
    }
    claims {
        drained: require eventually(pending(topic Work at relay) == 0)
            under fair(relay)
            decreases tokens(topic Work);

        finished: require eventually(
                pending(topic Work at pipeline) == 0
                and pending(topic Done at pipeline) == 0
            )
            under fair(pipeline)
            decreases tokens(topic Done) + 2 * tokens(topic Work);

        kept: require conserves(tokens(topic Work) + tokens(topic Done)) across relay;
    }
}

fn main() { Line { }; }
```

`require eventually(P) under fair(G) decreases V` says that once the static tower is born (and before teardown), every run weakly fair to `G` reaches a state where `P` holds. Weak fairness means a step of `G` that stays enabled is eventually taken rather than starved forever; a run that stops short of `P` breaks the claim.

To prove it, the author supplies a linear ranking expression `V` after `decreases` (with an optional `invariant Q`). The compiler checks three linear obligations over non-teardown steps:

1. The invariant keeps `V >= 0`.
2. No reachable non-teardown step raises `V`.
3. For each atom of `P`, wherever that atom fails, a fireable non-teardown step of `G` that strictly lowers `V` is enabled, and no other non-teardown step can disable its guard before it runs.

All three assume the static tower is up, so startup steps that can only run once during initialization, such as `Source::birth`, are ruled out.

A wrong ranking is rejected with the step that can raise it. Ranking `drained` by `pending(topic Work at relay)` alone fails because a send `Source`'s birth still owes can land in `pending` after the tower is up:

```text
type error: claim `drained` is uncertified: the ranking `pending(topic Work at relay)`
can rise by 1 at a send of `Work` by the birth of `Source`
    note: the step: a send of `Work` by the birth of `Source`
```

Ranking by `tokens(topic Work)` fixes it because `Source`'s send moves a job from `sending` to `pending` (net zero on `tokens`), while `Relay`'s delivery removes a token. For `finished`, weighting `tokens(topic Work)` by 2 ensures that `Relay` turning one `Work` into one `Done` strictly decreases `tokens(topic Done) + 2 * tokens(topic Work)` by 1, while `Sink` consuming `Done` also decreases it by 1.

`require conserves(C) across G` checks that every step of `G` (including its send steps) moves the linear expression `C` by `0..=0`, or is ruled out by an optional `invariant`. If `Relay::on_work` guards its publish with `if j.n > 0 { Done <- j; }`, the definite lower bound drops to 0 and the check rejects it:

```text
type error: claim `kept` is uncertified: the delivery of `Work` to `Relay::on_work`
moves `tokens(topic Work) + tokens(topic Done)` by -1 to 0
    note: the step: the delivery of `Work` to `Relay::on_work`
    note: it sends `Done` here
```

## Principals

One more relation arrives with `Sys`, though no temporal claim reads it yet: on whose authority each instance runs. A program can declare principals and assign them down the ownership tree:

```hale
principal operator holds reviewer;
principal reviewer;

@runs_under(reviewer)
locus Review { params { n: Int = 0; } }

@runs_under(operator)
locus Desk { params { r: Review = Review { }; } }
```

A locus without `@runs_under` inherits its owner's principal. Any unannotated root (such as `main locus`) inherits the built-in `program` principal, which holds every declared principal. `holds` is transitive and grant-only. If a child names a principal that its owner does not hold, `hale check` rejects the declaration, so authority can only narrow down the tree. Each statically known instance records a `runs_under` row in the model alongside its transitions.

## What the transition system abstracts away

Deriving `Sys` for Hale's own DNA core (362 transitions, 550 steps, 1,376 counters) takes about 10 ms. The price of that speed is everything outside linear counter arithmetic:

- Payload contents and routing keys: the system counts messages per subject and subscription, never field values inside a message.
- Queue ordering: `pending` is a count, not a FIFO list; properties that depend on message A arriving before message B on the same subject are not expressible here.
- Per-instance identity within a locus type: counters aggregate over all instances of a declared locus (`born(workers)`, `delivered(topic Jobs at workers)`).
- Locus field values and wall-clock time: a handler that branches on `self.retries < 3` is abstracted to `0..=1` sends per delivery; anything requiring state-machine data invariants over field values needs runtime `closure` checks, tests, or an explicit stateful model.
- Failure handlers: an `on_failure` handler body is not walked by the transition analysis and is modeled as an always-enabled, non-teardown `unknown` step that can publish any subject and spawn any locus. It also increments `torn`, so from then on a send is no longer known to reach every subscriber (exact copy counts widen to `0..=n`). One empty `on_failure` in `Line` is enough to uncertify all three claims above.

Because the abstraction only widens the set of possible runs (splitting sends into separate steps, widening conditional sends to `0..=1`, treating unknown steps as unconstrained), every run of the program is a run of `Sys`, and a proof over `Sys` covers the program (before teardown, and under weak fairness for `eventually`). The derivation from source is the trust root. When certification fails, the property is false, the invariant or ranking is too weak, or the claim hits a limit of the counter abstraction or linear solver.

The program states the law and the fact that carries it. The compiler finds the multipliers, or the step where the argument breaks. `hale verify app.hl --lean <dir>` writes each temporal proof's linear certificates into a Lean 4 package, and `hale verify app.hl --check-lean <dir>` has the Lean kernel re-check them independently of the compiler; see [Claims as Theorems](/articles/claims-as-theorems-in-hale/).
