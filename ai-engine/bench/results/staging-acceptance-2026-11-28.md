# Staging acceptance on the RTX 4090 server, 2026-11-28

Numbers: `staging-acceptance-2026-11-28.json` (same folder). Tool: `ai-engine/bench/staging_acceptance.py`. Setup and the list of checks: `deploy/README.md`, "Staging on the RTX 4090 server".

Every scan went through the real Rust API (upload, PostgreSQL queue, worker, proposal, status). The photos are COCO val2017 images of the frozen `coco-indoor4-v1` val split, the same sets as `bench/pipeline_bench.py`. They are unrelated single photos, not rooms: the numbers below are latency, memory, stability, errors and contract validity. There is no spatial or room-level accuracy here, and no geometry is `measured` (every object is `estimated` or `partial`).

End to end = upload start to the first poll (50 ms apart) that sees the scan finished. Worker = `pipeline.timings_ms.total` inside the worker. 5 scans per size per profile (15 in the 60-scan run, 2 in the host-down run).

| Profile | 1 photo e2e p50 / p95 | 3 photos | 6 photos | 8 photos | Worker p50, 1 / 8 photos | Errors |
| --- | --- | --- | --- | --- | --- | --- |
| GPU, Seg Medium 0.35, worker-only via tunnel | 252 / 379 ms | 706 / 788 | 1297 / 1365 | 1679 / 1898 | 170 / 1431 ms | 0 of 20 |
| same, 60 sequential scans, API with the transport fix | 311 / 758 ms | 754 / 1022 | 1443 / 1867 | 1855 / 2200 | 197 / 1381 ms | 0 of 60 |
| GPU, Seg Nano 0.35 | 261 / 348 ms | 765 / 827 | 1251 / 1299 | 1744 / 1966 | 182 / 1359 ms | 0 of 20 |
| GPU, Seg Medium + extended pass, gate v3 | 351 / 525 ms | 1005 / 1132 | 1763 / 1809 | 2439 / 2590 | 227 / 1990 ms | 0 of 20 |
| CPU fallback, Seg Nano, 4 threads, GPU side down | 545 / 566 ms | 1652 / 1678 | 3358 / 3560 | 4562 / 4794 | 454 / 4089 ms | 0 of 8 |
| CPU fallback, GPU worker stopped, stand-in sshd up | 2544 / 2675 ms | 3769 / 4028 | 5484 / 5689 | 6665 / 6966 | 480 / 4244 ms | 0 of 20 |

The last row includes the API's 2 s primary health timeout per scan. It comes from the stand-in sshd (its name lookup of the stopped container hangs); on a real GPU host the forward to 127.0.0.1 is refused at once, as in the row above it. Baseline from the docs (stage F, in-process, not through the API, 8 threads): Seg Nano on this CPU 329 / 1148 / 2212 / 2961 ms worker p50 for 1 / 3 / 6 / 8 photos.

Memory (nvidia-smi process memory includes the CUDA context and the caching allocator's reserve; docker stats every ~3 s):

| Profile | GPU process peak | Worker container peak RSS |
| --- | --- | --- |
| Seg Medium | 1208 MiB (20 scans), 1382 MiB (after 90 scans) | 1948 / 1968 MiB |
| Seg Nano | 1266 MiB | 1869 MiB |
| Seg Medium + extended | 2144 MiB | 1990 MiB |
| CPU worker (Nano) | - | 1223 MiB |

Growth over the 60-scan run (the worker process had already served 30 scans): GPU process 1368 to 1382 MiB, container RSS 1904 to 1968 MiB (+64 MiB, 3%), counters 90 succeeded, 0 failed, 0 out of memory. The first 20-30 scans after a start raise both by 200-400 MiB while the allocator reaches the largest (8-photo) shapes; after that the GPU figure is flat. The small RSS growth was not investigated further; a longer run would tell whether it levels off.

Cold start (container recreated, weights on disk): worker ready after 7.5 s (Nano), 7.7 s (Medium), 8.5 s (Medium + extended), including a 1.6-1.7 s warm-up scan; Docker's health check runs every 10 s, so `healthy` came 12.3-18.8 s after the recreate. CPU worker: 19.4 s from start to healthy.

Objects on the same 20 photo sets (sums over the scans, v2 view): Seg Medium 115 (chair 74, table 35, sofa 4, bed 2), Seg Nano 104 (chair 75, table 22, sofa 4, bed 3), CPU Nano 105. Geometry status: Medium 58 estimated and 57 partial; Nano 53 and 51. With the extended pass the v3 view had 132 objects (armchair 6, desk 1, unknown 14 among them) and the v2 view was identical to the gate-v2 run in 20 of 20 sets. These counts say nothing about precision or recall: COCO has no room labels and these photos have no ground truth.

Found and fixed: a CV worker killed in the middle of a job closed the connection before answering, and the API ended the scan at once (`failed`, `RECOGNITION_UNAVAILABLE`) although the CPU fallback was ready. Such a broken connection now counts as transient (`backend/src/worker/vision.rs`, test `a_connection_that_breaks_mid_request_is_retried`); on staging the same kill then ended `ready` via a retry on the CPU worker 12.3 s after submit, or on the restarted GPU worker 12.7 s after submit when the fallback was stopped.
