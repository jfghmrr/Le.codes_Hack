# Whole-worker runs on the RTX 4090 server, 2026-11-28

`bench/pipeline_bench.py`: the production factory (`api.default_factory`, the profile from `MOVELOGIC_*`, models loaded once, one warm-up scan) on sets of 1, 3, 6 and 8 COCO val2017 photos of the frozen `coco-indoor4-v1` manifest (val split, image-id order, consecutive images; the last set of each size above 1 repeats its first photo). The photos are unrelated, so they do not register with each other: these numbers are latency, memory, stability and contract validity of the whole worker, **not** reconstruction or room accuracy. Times are wall clock per request after warm-up, CUDA synchronised, sequential requests in one process, 8 CPU threads. Each set was answered twice, once at the highest version the profile serves ("latest": v3 with extended categories, else v2) and once as v2.

| Profile (git sha) | sets | 1 photo p50/p95 ms | 3 photos | 6 photos | 8 photos | peak VRAM alloc/reserved MiB | peak RSS MiB | models load + warm-up s | errors | valid |
|---|---|---|---|---|---|---|---|---|---|---|
| GPU, Seg Medium, extended on, v3 (`b0eccaa`) | 40 | 232 / 310 | 726 / 822 | 1481 / 1622 | 1864 / 2113 | 1398 / 1764 | 2865 | 4.79 | 0 | 40/40 |
| same, v2 request (`b0eccaa`) | 40 | 164 / 210 | 565 / 627 | 1112 / 1228 | 1402 / 1586 | (same process) | | | 0 | 40/40 |
| GPU, Seg Medium, extended off (`23f796d`) | 40 | 163 / 211 | 541 / 597 | 1094 / 1231 | 1366 / 1532 | 428 / 924 | 2747 | 4.41 | 0 | 40/40 |
| GPU, Seg Nano (`23f796d`) | 40 | 177 / 201 | 518 / 566 | 1044 / 1189 | 1347 / 1497 | 418 / 912 | 2740 | 4.41 | 0 | 40/40 |
| CPU, Seg Nano, 8 threads (`23f796d`) | 12 | 329 / 351 | 1148 / 1228 | 2212 / 2352 | 2961 / 3137 | – | 1816 | 3.73 | 0 | 12/12 |

"valid" means: the answer passes its JSON Schema (v3 or v2) and `contract.check`, the v2 answer passes the v2 schema, and `contract.to_v2` of the v3 answer equals the v2 answer apart from timings. The Rust validator (`validate_answer` as v3 and v2, `serve` to v2 equal to the worker's v2 answer) passed on all 40 pairs of the extended run (`MOVELOGIC_PROPOSAL_DIR=<pairs> cargo test --lib real_worker`). Four pairs are committed as `contracts/fixtures/worker/` and run in Python, Rust and the TypeScript unit entry.

Where the time goes (extended run, medians of stage timings): 1 photo: segmentation incl. extended pass 88 ms, depth 11, geometry 111, registration 24; 8 photos: segmentation 586, depth 75, geometry 966, registration 214. On the GPU the CPU-side geometry (back-projection, normals, floor and wall fits, object boxes) is the largest stage; the models are not.

Extended content of the 40 v3 answers: 228 objects, of which 36 extended-only (v2 has no class for them) and 11 v2 objects refined (for example armchair over a v2 chair). Before commit `b0eccaa` there were 41 extended objects; 4 dining tables and 1 desk stood on top of a v2 table (a second copy of the same table) and are now dropped. These counts are not precision or recall: COCO has no labels for most of these classes.

Cold start: imports 1.2 s plus models load and warm-up 4.4-4.8 s in the benchmark process. The container's own start (weights sha256 check, then the same) is reported in docs/CHANGES.md.

v2 parity with the code before integration: the stage K code (`f334ab1`) on the same 40 sets (Seg Medium, GPU, v2): 32 answers byte for byte identical to the final code's v2 answers apart from timings; the other 8 differ only in one photo's floor, which the old fallback "found" 0.08 m to -0.005 m below the camera and the final code reports as `not_found` (commit `6cfaa24`). 3 of the 40 old answers failed the v2 schema (negative camera height); the final code has none.
