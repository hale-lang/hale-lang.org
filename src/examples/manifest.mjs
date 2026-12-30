export const examples = [
  {
    id: 'convert',
    tier: 'everyday',
    eyebrow: 'cli & fallibility',
    title: 'Positional CLI arguments & inline error fallback',
    prose: 'Reads `argv[1]` with a default and parses an `Int` using an inline `or` fallback. `hale build` produces a standalone native binary. Replacing the fallback with a `String` fails typechecking because the `or` branch must unify with `Int`.',
    file: 'convert.hl',
    program: 'fn main() {\n    let raw = std::env::arg_or(1, "100");\n    let celsius = std::str::parse_int(raw) or 0;\n    let fahrenheit = celsius * 9 / 5 + 32;\n    println(raw, "°C = ", fahrenheit, "°F");\n}',
    run: true,
    brk: {
      find: 'std::str::parse_int(raw) or 0',
      replace: 'std::str::parse_int(raw) or "0"',
      note: 'Mismatched fallback type on `or`.'
    },
    docs: {
      href: '/docs/stdlib#cli-and-env',
      label: 'CLI arguments & environment'
    }
  },
  {
    id: 'orders-json',
    tier: 'everyday',
    eyebrow: 'json codec',
    title: 'Compile-time JSON codecs via field tags',
    prose: 'Backtick `json:` tags synthesize single-pass `Order::from_json` and `Order::to_json` routines with no runtime reflection. `from_json` is `fallible(JsonError)`, so omitting the `or` disposition is a compile-time error.',
    file: 'orders.hl',
    program: 'type Order {\n    id: Int          `json:"id"`;\n    price: Int       `json:"px"`;\n    currency: String = "USD";\n}\n\nfn main() {\n    let body = "{\\"id\\": 7, \\"px\\": 1899}";\n    let o = Order::from_json(body) or { println("bad order: ", err.field); return; };\n    let marked = Order { id: o.id, price: o.price * 105 / 100, currency: o.currency };\n    println(Order::to_json(marked));\n}',
    run: true,
    brk: {
      find: 'Order::from_json(body) or { println("bad order: ", err.field); return; }',
      replace: 'Order::from_json(body)',
      note: 'Bare fallible call without `or`.'
    },
    docs: {
      href: '/docs/stdlib#json',
      label: 'JSON encoding & decoding'
    }
  },
  {
    id: 'logsum',
    tier: 'everyday',
    eyebrow: 'filesystem & @form(vec)',
    title: 'Directory traversal and error propagation',
    prose: 'Uses `@form(vec)` dynamic containers and `std::io::fs` calls inside a `fallible(IoError)` function. `or raise` propagates errors up to `main`, where the root boundary requires explicit handling.',
    file: 'logsum.hl',
    program: '@form(vec)\nlocus Names { capacity { heap items of String; } }\n@form(vec)\nlocus Lines { capacity { heap items of String; } }\n\nfn count_errors(text: String) -> Int {\n    let lines = Lines { };\n    std::str::split_into(text, "\\n", lines);\n    let mut errors = 0;\n    for line in lines.items {\n        if std::str::starts_with(line, "ERROR") { errors += 1; }\n    }\n    return errors;\n}\n\nfn summarize() fallible(IoError) {\n    std::io::fs::mkdir("logs") or discard;\n    std::io::fs::write_file("logs/api.log", "ok\\nERROR timeout\\nok\\n") or raise;\n    std::io::fs::write_file("logs/db.log", "ERROR lock\\nERROR retry\\n") or raise;\n\n    let found = Names { };\n    let count = std::io::fs::list_dir_count("logs") or raise;\n    let mut i = 0;\n    while i < count {\n        found.push(std::io::fs::list_dir_at("logs", i) or raise);\n        i += 1;\n    }\n    let names = Names { };\n    found.sort_into(names);\n\n    for name in names.items {\n        let text = std::io::fs::read_file("logs/" + name) or "";\n        println(name, ": ", count_errors(text), " error(s)");\n    }\n}\n\nfn main() {\n    summarize() or { println("io error"); };\n}',
    run: true,
    brk: {
      find: 'summarize() or { println("io error"); };',
      replace: 'summarize();',
      note: 'Unhandled `fallible(IoError)` call in `fn main`.'
    },
    docs: {
      href: '/docs/stdlib#io-and-fs',
      label: 'Filesystem I/O'
    }
  },
  {
    id: 'configured',
    tier: 'everyday',
    eyebrow: 'locus params',
    title: 'Layered CLI / environment configuration',
    prose: '`std::cli::Resolver` resolves positional argv, `$APP_*` environment variables, and defaults into typed `locus` parameters. Passing an undeclared parameter field fails compilation.',
    file: 'configured.hl',
    program: 'locus App {\n    params { host: String = "0.0.0.0"; port: Int = 8080; }\n\n    run() {\n        println("listening on ", self.host, ":", self.port);\n    }\n}\n\nfn main() {\n    let cfg = std::cli::Resolver {\n        env_prefix: "APP_",\n        argv_keys: "host\\nport\\n",\n    };\n    App {\n        host: cfg.get("host", "0.0.0.0"),\n        port: cfg.get_int("port", 8080),\n    };\n}',
    run: true,
    brk: {
      find: 'host: cfg.get("host", "0.0.0.0"),',
      replace: 'hostname: cfg.get("host", "0.0.0.0"),',
      note: 'Unknown field in locus literal.'
    },
    docs: {
      href: '/docs/stdlib#cli-and-env',
      label: 'CLI arguments & config'
    }
  },
  {
    id: 'fetch',
    tier: 'everyday',
    eyebrow: 'http client',
    title: 'Typed HTTP request & error inspection',
    prose: '`std::http::get` returns a response record or `HttpError` carrying a structured `kind` and status. Callers branch on failure explicitly in the `or` block.',
    file: 'fetch.hl',
    program: 'fn main() {\n    let url = std::env::arg_or(1, "https://hale-lang.org/llms.txt");\n    let resp = std::http::get(url) or {\n        println("fetch failed: ", err.kind);\n        return;\n    };\n    let body = std::str::from_bytes(resp.body);\n    println("status ", resp.status, ", ", len(body), " bytes");\n}',
    run: false,
    docs: {
      href: '/docs/stdlib#http',
      label: 'HTTP servers & clients'
    }
  },
  {
    id: 'wasm-counter',
    tier: 'everyday',
    eyebrow: 'wasm32 target',
    title: 'Freestanding WebAssembly capability gating',
    prose: '`target wasm { }` selects the `wasm32` backend and gates POSIX syscall namespaces at typecheck time. `@export locus` methods become WebAssembly exports; reaching for `std::http` inside the browser target is rejected with a capability witness.',
    file: 'counter.hl',
    program: 'target wasm { }\n\n@ffi("js") fn console_log(msg: String);\n\n@export locus Counter {\n    params { clicks: Int = 0; }\n\n    birth() { console_log("counter ready"); }\n\n    fn bump() {\n        self.clicks += 1;\n        console_log("clicks: " + to_string(self.clicks));\n    }\n}',
    run: false,
    brk: {
      find: 'birth() { console_log("counter ready"); }',
      replace: 'birth() {\n        console_log("counter ready");\n        let r = std::http::get("https://example.com/config") or { return; };\n    }',
      note: 'Call a POSIX socket API under `target wasm`.'
    },
    docs: {
      href: '/docs/ffi-and-wasm#webassembly',
      label: 'WebAssembly & browser targets'
    },
    play: {
      href: '/play/',
      label: 'Static .wasm runner'
    }
  },
  {
    id: 'queue',
    tier: 'systems',
    eyebrow: 'keyed bus routing',
    title: 'Sharded worker pool via keyed topics',
    prose: '`keyed_by queue_id` routes each published `Job` directly to the subscriber whose `where key == self.queue_id` predicate matches. Removing the routing field from the payload breaks the topic contract at compile time.',
    file: 'workers.hl',
    program: 'type Job { queue_id: Int; body: String; }\ntopic JobReady { payload: Job; keyed_by queue_id; }\n\nlocus Worker {\n    params { queue_id: Int = 0; done: Int = 0; }\n    bus { subscribe JobReady as perform where key == self.queue_id; }\n    fn perform(job: Job) {\n        self.done = self.done + 1;\n        println("worker ", self.queue_id, " took ", job.body);\n    }\n}\n\nmain locus App {\n    params { a: Worker = Worker { queue_id: 1 }; b: Worker = Worker { queue_id: 2 }; }\n    bus { publish JobReady; }\n    run() {\n        JobReady <- Job { queue_id: 1, body: "resize" };\n        JobReady <- Job { queue_id: 2, body: "transcode" };\n        JobReady <- Job { queue_id: 1, body: "thumbnail" };\n    }\n}\nfn main() { App { }; }',
    run: true,
    brk: {
      find: 'type Job { queue_id: Int; body: String; }',
      replace: 'type Job { body: String; }',
      note: 'Remove the `keyed_by` field from `Job`.'
    },
    docs: {
      href: '/docs/quickstart',
      label: 'Quickstart: Sharded job queue'
    }
  },
  {
    id: 'hot',
    tier: 'systems',
    eyebrow: 'effect & alloc budget',
    title: 'Zero-allocation, non-blocking hot path',
    prose: 'Combines `@no_block`, `@no_syscall`, `@deterministic`, and `@budget(alloc_per_call = 0)`. Any transitive heap or arena allocation inside the call graph fails the build with an exact site count.',
    file: 'score.hl',
    program: 'type Sample { a: Float; b: Float; w: Float; }\n\n@no_block @no_syscall @deterministic\n@budget(alloc_per_call = 0)\nfn score(sample: Sample) -> Float {\n    return sample.a * sample.w + sample.b * (1.0 - sample.w);\n}\n\nfn main() {\n    let s = Sample { a: 0.9, b: 0.4, w: 0.75 };\n    println("score ", score(s));\n}',
    run: true,
    brk: {
      find: '    return sample.a * sample.w + sample.b * (1.0 - sample.w);',
      replace: '    let label = "sample-" + to_string(sample.w);\n    return sample.a * sample.w + sample.b * (1.0 - sample.w);',
      note: 'Allocate a formatted string inside a zero-alloc budget.'
    },
    docs: {
      href: '/docs/effects',
      label: 'Effect contracts & budgets'
    }
  },
  {
    id: 'causal',
    tier: 'systems',
    eyebrow: 'upstream bus closure',
    title: 'Closed transitive bus dependency set',
    prose: '`@effects(depends: { ... })` enumerates every bus subject permitted to influence a locus directly or via upstream republishers. Adding an unlisted subscription fails verification.',
    file: 'risk-view.hl',
    program: 'type Snapshot { id: Int; }\ntype Config   { limit: Int; }\ntype Tick     { n: Int; }\n\ntopic RiskSnapshot { payload: Snapshot; }\ntopic RiskConfig   { payload: Config; }\ntopic Clock        { payload: Tick; }\n\n@effects(depends: {RiskSnapshot, RiskConfig})\nlocus RiskView {\n    params { seen: Int = 0; }\n    bus {\n        subscribe RiskSnapshot as update;\n        subscribe RiskConfig as configure;\n    }\n    fn update(s: Snapshot) { self.seen = self.seen + 1; }\n    fn configure(c: Config) { self.seen = self.seen + 1; }\n}\n\nmain locus App {\n    params { v: RiskView = RiskView { }; }\n    bus { publish RiskSnapshot; publish RiskConfig; publish Clock; }\n    run() { RiskSnapshot <- Snapshot { id: 1 }; }\n}\nfn main() { App { }; }',
    run: false,
    brk: {
      find: '        subscribe RiskConfig as configure;',
      replace: '        subscribe RiskConfig as configure;\n        subscribe Clock as tick;',
      extraFind: '    fn configure(c: Config) { self.seen = self.seen + 1; }',
      extraReplace: '    fn configure(c: Config) { self.seen = self.seen + 1; }\n    fn tick(t: Tick) { self.seen = self.seen + 1; }',
      note: 'Subscribe to `Clock` outside the declared dependency set.'
    },
    docs: {
      href: '/docs/effects',
      label: 'Effects & causal boundaries'
    }
  },
  {
    id: 'sealed',
    tier: 'systems',
    eyebrow: 'state confinement',
    title: 'Private key confinement with `@sealed`',
    prose: '`@sealed` restricts `params` field reads and writes strictly to the locus\'s own methods. External callers hold an opaque handle and must invoke `@effects(is: { secret_use })` methods.',
    file: 'signer.hl',
    program: '@sealed locus Signer {\n    params { key: Int = 7; }\n    @effects(is: {secret_use})\n    fn sign(msg: Int) -> Int { return msg * 31 + self.key; }\n}\n\nlocus Gateway {\n    params { s: Signer = Signer { }; }\n    fn tag(msg: Int) -> Int {\n        return self.s.sign(msg);\n    }\n}\n\nfn main() {\n    let g = Gateway { };\n    println("sig ", g.tag(41));\n}',
    run: true,
    brk: {
      find: '        return self.s.sign(msg);',
      replace: '        let direct = self.s.key;\n        return msg * 31 + direct;',
      note: 'Read a `@sealed` parameter directly from `Gateway`.'
    },
    docs: {
      href: '/docs/loci#sealed',
      label: 'Secret confinement & `@sealed`'
    }
  },
  {
    id: 'claims',
    tier: 'systems',
    eyebrow: 'architectural & functional claims',
    title: 'Topology, taint dataflow, shard bijection, temporal, and functional laws',
    prose: 'One `claims` block simultaneously enforces mediated secret access (`avoiding`), field-level taint non-interference (`forbid flows`), symbolic shard coverage across pinned core replicas (`cover keys`), lossless routing (`no_silent_loss`), an inductive transition-system invariant (`require always`), 64-bit `BitVec` functional equivalence (`refines`), and an inductive state invariant (`invariant`)—all discharged automatically and re-checked in Lean 4.',
    file: 'settlement.hl',
    program: 'main locus Settlement {\n    params {\n        api:  Ingress = Ingress { };\n        w:    Settler = Settler { };\n        sink: Sink    = Sink { };\n    }\n    placement { w: pinned(cores = 0..4, replicas = 4); }\n\n    claims {\n        mediated_keys:    forbid reaches(ingress, effects(secret_use)) avoiding auth;\n        token_not_logged: forbid flows(Order.token, args(audit));\n        shard_bijection:  cover keys(topic Orders in 0..=3): delivered_to(exactly_one settlers);\n        lossless_orders:  require no_silent_loss(topic Orders);\n        bounded_replies:  require always(published(topic Receipts) <= delivered(topic Orders at settlers))\n                              invariant published(topic Receipts) + sending(topic Receipts)\n                                     <= delivered(topic Orders at settlers);\n        fee_refinement:   require refines(all fast_fees, ref_fee);\n        fee_non_negative: require invariant(all ledgers, last_fee >= 0);\n    }\n\n    run() { self.api.submit(Order { shard: 1, cents: 2500, token: "tok_live_9a" }); }\n}\n\ntype Order   { shard: Int; cents: Int; token: String; }\ntype Receipt { shard: Int; fee: Int; }\ntopic Orders   { payload: Order; keyed_by shard; on_unmatched: fallback; }\ntopic Receipts { payload: Receipt; }\n\nfn ref_fee(x: Int) -> Int  { return x * 3; }\nfn fast_fee(x: Int) -> Int { return x + x + x; }\nfn audit_log(msg: String)  { println(msg); }\n\n@sealed locus VaultKey {\n    params { secret: Int = 0x5f3759df; }\n    @effects(is: { secret_use })\n    fn mac(x: Int) -> Int { return x ^ self.secret; }\n}\nlocus AuthGate {\n    params { key: VaultKey = VaultKey { }; }\n    fn verify(x: Int) -> Bool { return self.key.mac(x) != 0; }\n}\nlocus Ingress {\n    params { auth: AuthGate = AuthGate { }; }\n    bus { publish Orders; }\n    fn submit(o: Order) {\n        audit_log(f"order cents={o.cents}");\n        if self.auth.verify(o.cents) { Orders <- o; }\n    }\n}\nlocus Settler {\n    bus { subscribe Orders as settle where key == replica; publish Receipts; }\n    fn settle(o: Order) { Receipts <- Receipt { shard: o.shard, fee: fast_fee(o.cents) }; }\n}\nlocus Ledger {\n    params { last_fee: Int = 0; }\n    fn record(fee: Int) { if fee >= 0 { self.last_fee = fee; } else { self.last_fee = 0; } }\n}\nlocus Sink {\n    params { ledger: Ledger = Ledger { }; }\n    bus { subscribe Orders as park where key == _; subscribe Receipts as commit; }\n    fn park(o: Order)     { audit_log(f"dlq shard={o.shard}"); }\n    fn commit(r: Receipt) { self.ledger.record(r.fee); }\n}\n\ngroup ingress = { Ingress };   group settlers  = { Settler };\ngroup auth    = { AuthGate };  group ledgers   = { Ledger };\ngroup audit   = { audit_log }; group fast_fees = { fast_fee };\n\nfn main() { Settlement { }; }',
    run: false,
    brk: {
      find: '        audit_log(f"order cents={o.cents}");',
      replace: '        audit_log(f"order cents={o.cents} token={o.token}");',
      extraFind: '        shard_bijection:  cover keys(topic Orders in 0..=3): delivered_to(exactly_one settlers);',
      extraReplace: '        shard_bijection:  cover keys(topic Orders in 0..=5): delivered_to(exactly_one settlers);',
      note: 'Interpolate `o.token` into an audit log string and demand shards `0..=5` across 4 replicas.'
    },
    docs: {
      href: '/docs/claims',
      label: 'Claims & compiler-generated proofs'
    }
  },
  {
    id: 'replay',
    tier: 'systems',
    eyebrow: 'deterministic replay',
    title: 'Multi-thread flight recording and replay',
    prose: '`LOTUS_OBS_RECORD` captures per-consumer bus delivery order and nondeterministic inputs (`rand`, clocks) from a pinned worker thread; `hale replay --diff` reproduces the run deterministically.',
    file: 'sensor.hl',
    program: 'type Reading { v: Int; }\n\nlocus Aggregator {\n    params { total: Int = 0; count: Int = 0; }\n    bus { subscribe Sensor as ingest; }\n    fn ingest(r: Reading) {\n        self.total = self.total + r.v;\n        self.count = self.count + 1;\n    }\n}\n\ntopic Sensor { payload: Reading; }\n\nlocus Probe {\n    bus { publish Sensor; }\n    run() {\n        let mut i = 0;\n        while i < 20 {\n            Sensor <- Reading { v: std::rand::next_int(100) };\n            i = i + 1;\n        }\n    }\n}\n\nmain locus App {\n    params { a: Aggregator = Aggregator { }; p: Probe = Probe { }; }\n    placement { p: pinned(core = 0); }\n    run() { std::time::sleep(700ms); }\n}\nfn main() { App { }; }',
    run: false,
    session: {
      steps: [
        'LOTUS_OBS_RECORD=session.halerec hale run sensor.hl',
        'hale replay session.halerec sensor.hl --allow-live-effects --diff'
      ]
    },
    pinned: {
      label: 'captured against hale main@e7dbca5',
      session: 'hale replay: journal served fully — 0 divergences, 20 consumes\nreplay matches the recording: 20 consumes across 1 consumers; canonical payloads identical, raw ABI payload sizes matched (110 ring records, 20 journal reads)'
    },
    docs: {
      href: '/docs/replay',
      label: 'Deterministic record & replay'
    }
  }
];
