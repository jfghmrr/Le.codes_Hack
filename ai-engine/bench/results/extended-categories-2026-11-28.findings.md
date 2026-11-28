## Findings and decisions

Measured on the RTX 4090 server on 2026-11-28. The runs record `git_sha: wip-e`: they ran from the working tree
before commit `3201137`, whose detection and evaluation code is the code that ran, with one difference. `owl-v1-val`
and `gd-v1-val` used SAM 2.1 on all boxes in one call; every later run (and the committed code) feeds the mask
decoder 16 boxes at a time. On the Grounding DINO val run this lowered peak reserved VRAM from 23,486 MiB to
5,186 MiB with the same median mask IoU (0.834). The unchunked run broke the stage's 21 GiB VRAM cap.

- Free win. RF-DETR's own COCO classes `tv` and `refrigerator` (names checked in the checkpoint's `class_names`)
  come out of the same forward pass as the v2 classes. Seg Medium @0.35 on COCO indoor-6 val: television mask AP
  0.697, P 0.839, R 0.839 (118 instances); refrigerator mask AP 0.764, P 0.841, R 0.828 (64, low N). Test, run once:
  television P 0.887, R 0.835 (170); refrigerator P 0.807, R 0.742 (62). Neither class was ever confused with a
  v2 class at 0.35, on val or test.
- Open-vocabulary detector: OWLv2 base ensemble (Apache-2.0). On LVIS val it beat Grounding DINO tiny
  (Apache-2.0) on armchair (box AP 0.555 vs 0.422), cupboard (0.247 vs 0.051), dresser (0.640 vs 0.135), coffee
  and dining table (Grounding DINO scored 0.000 and 0.002 there; probably the shared word "table" in the caption,
  not verified) and ottoman. Grounding DINO was better on cabinet (0.317 vs 0.191), sofa and stool. OWLv2 took
  48 ms per photo at p50 against 73 ms. Prompt set v2 (synonym groups) did not help. For OWLv2 it changed box AP
  by -0.159 (bookcase, 8 instances) to +0.006 (cupboard), dresser -0.063. For Grounding DINO it lost on 11 of 16
  classes, sofa -0.284. A cabinet-only synonym group (v3: cabinet, kitchen cabinet, storage cabinet) raised cabinet box AP from 0.191 to 0.203, with P 0.499 and R 0.391 at its best F1, so cabinet still fails the rule. v1 (the class names) stays. NMS at box IoU 0.5 against none or 0.7 changed AP by 0.013 or less and changed no decision; 0.5 stays.
  OWLv2 was fine-tuned on LVIS base classes, so these LVIS numbers are not zero-shot.
- Masks: SAM 2.1 hiera-tiny on the detector boxes. For OWLv2 true positives on val the median mask IoU with the
  LVIS mask is 0.833, against 0.580 for the filled box (2202 boxes); on test 0.825 against 0.574. Depth+box
  masks were not tried.
- Decisions on val by the rule fixed before any LVIS run (category: >= 30 val instances, P >= 0.70, R >= 0.40;
  subtype: P >= 0.50, R >= 0.25; obstacle: class-agnostic P >= 0.70; else none):
  - own canonical category: armchair (P 0.868, R 0.647, 102) and desk (P 0.780, R 0.627, 204);
  - subtype of the v2 table: coffee_table (P 0.937, R 0.796, 93; catalog asset table_coffee) and dining_table
    (P 1.000, R 0.333, 51; table_dining);
  - canonical unknown with a subtype, because SceneDocument has no such category: television and refrigerator
    (RF-DETR), stool (P 0.816, R 0.741, 54), ottoman (P 1.000, R 0.667, 30, the minimum) and cupboard
    (P 0.579, R 0.440, 150);
  - not emitted: cabinet (P 0.451, R 0.422; Grounding DINO would pass "subtype" but is not the chosen detector),
    bookcase (8 val instances) and dresser (22), both under the minimum, wardrobe (no LVIS annotation) and
    nightstand (no LVIS or COCO class).
- End-to-end extended pass (RF-DETR Seg Medium @0.35 plus `ExtendedDetector.from_rules`), test run once, all
  2457 test images. On the 1830 train2017-sourced images RF-DETR's v2 masks are optimistic, because RF-DETR was
  trained on them:
  armchair P 0.967, R 0.562 (105); desk P 0.764, R 0.808 (156); coffee_table P 0.909, R 0.761 (92);
  dining_table P 0.895, R 0.304 (56); television P 0.932, R 0.922 (192); refrigerator P 0.931, R 0.763 (211);
  stool P 0.909, R 0.676 (74); ottoman P 0.909, R 0.556 (18); cupboard P 0.788, R 0.374 (179).
  On the 627 val2017 test images only, desk precision is 0.698 (46 instances), just under the category bar.
- With Seg Nano as the v2 segmenter (val, 614 val2017-sourced images) the extended labels come out almost the same: television P 0.940, R 0.922; refrigerator P 0.943, R 0.926; desk P 0.761, R 0.673; armchair P 0.867, R 0.520 (25). v2 parity held on all 614 images.
- Refinement: on val (all images) 211 v2 chairs or sofas were refined to armchair, and the armchair result
  through the pass (P 0.855, R 0.637) matches OWLv2 alone (P 0.868, R 0.647).
- v2 output unchanged: on all 1241 val2017-sourced val and test images, `Segmenter.detect` gave exactly the v2
  instances of `Segmenter.__call__` (same classes, boxes and scores to 5 decimals).
- Cost on the RTX 4090 for the extended pass (OWLv2 + SAM + overlap resolution) after the v2 segmenter: p50
  52.5 ms, p95 82.2 ms per photo (test); `Segmenter.detect` p50 13.9 ms; peak VRAM 1654 MiB allocated and
  2368 MiB reserved for both together; peak process RSS 2651 MiB. On CPU (same server, 8 threads, 40 val images, low N) the extended pass took p50 1171 ms and p95 1650 ms per photo, against 123 ms for `Segmenter.detect` with Seg Medium; on a CPU fallback it adds about 1.2 s per photo.
- Test split: LVIS test was run for one configuration, OWLv2 v1 at the val thresholds, standalone and through the
  extended pass. COCO indoor-6 test was run once (Seg Medium). Its images include the indoor-4 test images, which
  earlier stages had run 3 times for the four v2 classes; television and refrigerator had not been looked at.
