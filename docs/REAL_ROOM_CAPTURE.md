# Measured-room pilot

Use at least five independently measured rooms for a held-out pilot. Capture eight original photos per room to compare 1, 3, 6 and 8 views. Use pseudonymous IDs and keep raw photos, measurements and signed consent on the private data root. Get consent for evaluation before collecting them. Training and publication have separate consent.

## Measurement sheet

| Field | Record |
| --- | --- |
| Room ID, building ID, session ID | Pseudonyms. Use one building ID for rooms in the same home. |
| Consent | Evaluation scope, date and recorder. Document training or publication only when separately agreed. |
| Phone and capture | Device, time, lighting, whether focal metadata is present. Number photos in capture order and note occlusion and reflective surfaces. |
| Coordinates | Describe the inside corner that defines the origin and the wall that defines +X. Use metres. Put +Y up, and mark the floor outline in counterclockwise order in X/Z. |
| Room and openings | Measure the floor outline and height. For each door, window or passage record its edge, distance along the edge, width, height and sill. |
| Furniture and other obstacles | Stable ID, category and subtype, width/depth/height, footprint centre X/Z, yaw, whether the front is identifiable, visibility in each photo, measurement method and tolerance. Include obstacles even if the app has no matching furniture class. |
| Review and route | Keep independent notes on dimensions and missing obstacles that had to be corrected, correction count and time, each attempted move, feasible/blocked ground truth from the measured plan, and reason. Keep those notes separate from the raw machine proposal. |

Mark unmeasured values as estimated or unknown. Measure and annotate before looking at any predictions. Record skipped or occluded obstacles so a model can be evaluated on visible coverage separately from room coverage. Use the machine-readable template in [the truth schema](../ai-engine/bench/real-room.schema.json) and the field layout in [the benchmark instructions](../ai-engine/bench/README.md#real-rooms-ground-truth-format-and-tools).

## Run

```sh
cd ai-engine
.venv/bin/python -I bench/real_manifest.py /private/data/rooms --out /private/data/rooms.jsonl --write-split
MOVELOGIC_DEVICE=cpu MOVELOGIC_SEG_MODEL=rf-detr-seg-nano \
  .venv/bin/python -I bench/real_bench.py run /private/data/rooms --manifest /private/data/rooms.jsonl \
  --split test --frames 1 3 6 8 --save-proposals /private/data/cpu --out /private/data/cpu.json
```

Use the same manifest with `MOVELOGIC_DEVICE=cuda` and `MOVELOGIC_SEG_MODEL=rf-detr-seg-medium` for the GPU candidate when the host is available. Keep the raw, one-reference-length and manually verified results separate. Reports include match coverage, false positives and misses, geometry, uncertainty and health checks. Compare correction and route outcomes with the independent measurement sheet. Publish only aggregate non-identifying metrics. Five rooms provide a pilot, with real-room accuracy unknown until the pilot runs.
