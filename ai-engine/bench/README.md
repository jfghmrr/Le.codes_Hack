# CV benchmarks

Run from `ai-engine/` with the worker environment.

| Benchmark | Command | Measures | Does not measure |
|---|---|---|---|
| Synthetic geometry | `.venv/bin/python -I bench/synthetic_bench.py 20 1000` | floor, walls, registration, fusion, world frame on ray-cast rooms with exact truth; masks are ground truth, depth is ground truth with a ±10 % per-photo scale bias, a 3 % smooth warp and 0.3 % speckle | RF-DETR or Depth Anything accuracy on real photos |
| Real rooms | `.venv/bin/python -I bench/real_bench.py DATA_DIR` | the whole pipeline on real photos against tape-measured sizes, raw and after one reference length | positions (no ground truth for them), anything about rooms without consent |

Results are stored in `bench/results/` as JSON with the commit and machine. Real photos never enter the repository.

## Capturing a real room for `real_bench.py`

1. Ask the owner for consent and write it into `truth.json`.
2. Take 3–6 photos walking along one or two walls, each overlapping the previous by about a third, phone upright at chest height, floor and wall corners visible, no people.
3. Measure the inner room width and length wall to wall and the width/depth/height of the main furniture with a tape.
4. Put the photos and `truth.json` (format in the script header) in `DATA_DIR/<room-name>/`.
