**Performance, scoped honestly:** Hale is faster than Go at message
dispatch, JSON parsing and `@form` collections, and slower at raw
function-call and spawn overhead. From the cross-language grid at
v0.22.0 (2026-09-29, AMD Ryzen 7 9800X3D / x86_64 / Linux, the same
workload shape in each language):

| Bench | Hale | Go | vs Go |
|---|---:|---:|---|
| `bus_dispatch` (100k typed messages) | 178 µs | 458 µs | **2.6× faster** |
| `json_parse` (200k 7-field parses) | 61.8 ms | 143.6 ms | **2.3× faster** |
| `form_vec_push` (500k) | 671 µs | 2.63 ms | **3.9× faster** |
| `form_vec_get` (500k) | 11.8 µs | 39.1 µs | **3.3× faster** |
| `loop_overhead` (100M xor-reduce) | 1.79 ms | 19.8 ms | **11.0× faster**\* |
| `fn_call` (10M free-fn calls) | 11.5 ms | 7.7 ms | 1.5× slower |
| `locus_instantiation` (100k) | 1.52 ms | 153 µs | 9.9× slower |
| `coord_with_churn` (2000 children) | 35.0 µs | 2.0 µs | 17.5× slower |
