# Extended furniture categories (stage E), 2026-11-28

Single COCO 2017 photos with COCO or LVIS v1 labels, run on the RTX 4090 server. These are per-class detection numbers on photos, not room-level accuracy, and they say nothing about sizes, positions or orientation. LVIS is federated: a class counts only on images where it is verified, so its precision is not the precision on arbitrary rooms. OWLv2 base ensemble was fine-tuned on LVIS base classes (scenic README), so its LVIS numbers are not zero-shot. Classes with fewer than 30 val instances are reported but not decided on.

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

## COCO indoor-6: RF-DETR's own television and refrigerator classes (threshold 0.35)

| run | class | support | box AP | mask AP | P | R | F1 | missed |
|---|---|---|---|---|---|---|---|---|
| Seg Medium, val | television | 118 | 0.681 | 0.697 | 0.839 | 0.839 | 0.839 | 19 |
| Seg Medium, val | refrigerator | 64 | 0.767 | 0.764 | 0.841 | 0.828 | 0.835 | 11 |
| Seg Nano, val | television | 118 | 0.672 | 0.680 | 0.808 | 0.822 | 0.815 | 21 |
| Seg Nano, val | refrigerator | 64 | 0.775 | 0.774 | 0.873 | 0.859 | 0.866 | 9 |
| Seg Medium, test (once) | television | 170 | 0.698 | 0.703 | 0.887 | 0.835 | 0.861 | 28 |
| Seg Medium, test (once) | refrigerator | 62 | 0.712 | 0.683 | 0.807 | 0.742 | 0.773 | 16 |

## LVIS: OWLv2 base ensemble, prompts v1, SAM 2.1 tiny masks (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 47.82, "p95": 49.24, "max": 59.19}, "mask_latency_ms_per_image": {"n": 2489, "p50": 22.66, "p95": 37.86, "max": 97.8}, "vram_mib": {"max_allocated": 4619.8, "max_reserved": 9546.0}, "peak_rss_mib": 2441.6, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: {"n": 2202, "mask_iou_median": 0.8333, "filled_box_iou_median": 0.5795}.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.555 | 0.659 | 0.466 | 0.19 | 0.868 | 0.647 | 0.742 | 0.868 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.191 | 0.338 | 0.176 | 0.11 | 0.451 | 0.422 | 0.436 | 0.464 | none |
| cupboard | 150 | 0.247 | 0.403 | 0.251 | 0.18 | 0.579 | 0.440 | 0.500 | 0.632 | subtype |
| bookcase | 8 | 0.547 | 0.865 | 0.131 | 0.26 | 0.727 | 1.000 | 0.842 | 0.727 | none |
| dresser | 22 | 0.640 | 0.760 | 0.637 | 0.22 | 0.895 | 0.773 | 0.829 | 0.895 | none |
| desk | 204 | 0.485 | 0.689 | 0.232 | 0.25 | 0.780 | 0.627 | 0.696 | 0.787 | category |
| television | 205 | 0.753 | 0.964 | 0.732 | 0.37 | 0.959 | 0.902 | 0.930 | 0.959 | category |
| refrigerator | 195 | 0.749 | 0.912 | 0.657 | 0.44 | 0.934 | 0.805 | 0.865 | 0.941 | category |
| sofa | 247 | 0.649 | 0.797 | 0.404 | 0.31 | 0.904 | 0.765 | 0.829 | 0.904 | category |
| chair | 1232 | 0.267 | 0.480 | 0.161 | 0.09 | 0.632 | 0.506 | 0.562 | 0.636 | subtype |
| bed | 238 | 0.532 | 0.807 | 0.361 | 0.30 | 0.815 | 0.756 | 0.784 | 0.819 | category |
| table | 258 | 0.309 | 0.471 | 0.160 | 0.21 | 0.721 | 0.392 | 0.507 | 0.743 | subtype |
| dining_table | 51 | 0.257 | 0.354 | 0.085 | 0.34 | 1.000 | 0.333 | 0.500 | 1.000 | subtype |
| coffee_table | 93 | 0.669 | 0.792 | 0.397 | 0.23 | 0.937 | 0.796 | 0.861 | 0.937 | category |
| stool | 54 | 0.603 | 0.833 | 0.361 | 0.29 | 0.816 | 0.741 | 0.777 | 0.816 | category |
| ottoman | 30 | 0.616 | 0.750 | 0.665 | 0.34 | 1.000 | 0.667 | 0.800 | 1.000 | category |

## LVIS: OWLv2 base ensemble, prompts v2 (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 48.36, "p95": 51.14, "max": 59.89}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 771.3, "max_reserved": 866.0}, "peak_rss_mib": 2005.8, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: null.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.555 | 0.665 | - | 0.26 | 0.842 | 0.627 | 0.719 | 0.842 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.177 | 0.315 | - | 0.11 | 0.476 | 0.397 | 0.433 | 0.490 | none |
| cupboard | 150 | 0.253 | 0.408 | - | 0.23 | 0.593 | 0.427 | 0.496 | 0.648 | subtype |
| bookcase | 8 | 0.388 | 0.637 | - | 0.35 | 0.500 | 0.750 | 0.600 | 0.500 | none |
| dresser | 22 | 0.577 | 0.686 | - | 0.29 | 0.938 | 0.682 | 0.789 | 0.938 | none |
| desk | 204 | 0.485 | 0.689 | - | 0.25 | 0.780 | 0.627 | 0.696 | 0.787 | category |
| television | 205 | 0.753 | 0.964 | - | 0.37 | 0.949 | 0.907 | 0.928 | 0.949 | category |
| refrigerator | 195 | 0.749 | 0.912 | - | 0.44 | 0.934 | 0.805 | 0.865 | 0.941 | category |
| sofa | 247 | 0.644 | 0.791 | - | 0.31 | 0.908 | 0.757 | 0.826 | 0.908 | category |
| chair | 1232 | 0.264 | 0.474 | - | 0.09 | 0.634 | 0.502 | 0.560 | 0.638 | subtype |
| bed | 238 | 0.532 | 0.807 | - | 0.30 | 0.815 | 0.756 | 0.784 | 0.819 | category |
| table | 258 | 0.306 | 0.465 | - | 0.21 | 0.723 | 0.384 | 0.501 | 0.745 | subtype |
| dining_table | 51 | 0.257 | 0.354 | - | 0.34 | 1.000 | 0.333 | 0.500 | 1.000 | subtype |
| coffee_table | 93 | 0.669 | 0.792 | - | 0.23 | 0.937 | 0.796 | 0.861 | 0.937 | category |
| stool | 54 | 0.603 | 0.833 | - | 0.29 | 0.816 | 0.741 | 0.777 | 0.816 | category |
| ottoman | 30 | 0.597 | 0.728 | - | 0.28 | 0.955 | 0.700 | 0.808 | 0.955 | category |

## LVIS: OWLv2 base ensemble, prompts v3 (v1 + cabinet synonyms) (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 48.38, "p95": 51.29, "max": 60.65}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 771.3, "max_reserved": 864.0}, "peak_rss_mib": 2006.2, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: null.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.555 | 0.659 | - | 0.19 | 0.868 | 0.647 | 0.742 | 0.868 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.203 | 0.364 | - | 0.17 | 0.498 | 0.391 | 0.439 | 0.506 | none |
| cupboard | 150 | 0.238 | 0.385 | - | 0.18 | 0.584 | 0.440 | 0.502 | 0.637 | subtype |
| bookcase | 8 | 0.547 | 0.865 | - | 0.26 | 0.727 | 1.000 | 0.842 | 0.727 | none |
| dresser | 22 | 0.640 | 0.760 | - | 0.22 | 0.895 | 0.773 | 0.829 | 0.895 | none |
| desk | 204 | 0.485 | 0.689 | - | 0.25 | 0.780 | 0.627 | 0.696 | 0.787 | category |
| television | 205 | 0.753 | 0.964 | - | 0.37 | 0.959 | 0.902 | 0.930 | 0.959 | category |
| refrigerator | 195 | 0.749 | 0.912 | - | 0.44 | 0.934 | 0.805 | 0.865 | 0.941 | category |
| sofa | 247 | 0.649 | 0.797 | - | 0.31 | 0.904 | 0.765 | 0.829 | 0.904 | category |
| chair | 1232 | 0.267 | 0.480 | - | 0.09 | 0.632 | 0.506 | 0.562 | 0.636 | subtype |
| bed | 238 | 0.532 | 0.807 | - | 0.30 | 0.815 | 0.756 | 0.784 | 0.819 | category |
| table | 258 | 0.309 | 0.469 | - | 0.21 | 0.721 | 0.392 | 0.507 | 0.743 | subtype |
| dining_table | 51 | 0.257 | 0.354 | - | 0.34 | 1.000 | 0.333 | 0.500 | 1.000 | subtype |
| coffee_table | 93 | 0.669 | 0.792 | - | 0.23 | 0.937 | 0.796 | 0.861 | 0.937 | category |
| stool | 54 | 0.603 | 0.833 | - | 0.29 | 0.816 | 0.741 | 0.777 | 0.816 | category |
| ottoman | 30 | 0.616 | 0.750 | - | 0.34 | 1.000 | 0.667 | 0.800 | 1.000 | category |

## LVIS: OWLv2 base ensemble, prompts v1, no NMS (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 48.49, "p95": 51.32, "max": 55.66}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 771.3, "max_reserved": 864.0}, "peak_rss_mib": 2006.5, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: null.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.556 | 0.654 | - | 0.23 | 0.889 | 0.627 | 0.736 | 0.889 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.198 | 0.330 | - | 0.16 | 0.477 | 0.372 | 0.418 | 0.489 | none |
| cupboard | 150 | 0.253 | 0.399 | - | 0.29 | 0.688 | 0.367 | 0.478 | 0.738 | subtype |
| bookcase | 8 | 0.549 | 0.865 | - | 0.26 | 0.727 | 1.000 | 0.842 | 0.727 | none |
| dresser | 22 | 0.651 | 0.760 | - | 0.22 | 0.895 | 0.773 | 0.829 | 0.895 | none |
| desk | 204 | 0.493 | 0.673 | - | 0.34 | 0.841 | 0.569 | 0.678 | 0.848 | category |
| television | 205 | 0.768 | 0.964 | - | 0.37 | 0.954 | 0.907 | 0.930 | 0.954 | category |
| refrigerator | 195 | 0.756 | 0.903 | - | 0.49 | 0.962 | 0.769 | 0.855 | 0.962 | category |
| sofa | 247 | 0.657 | 0.792 | - | 0.31 | 0.879 | 0.765 | 0.818 | 0.879 | category |
| chair | 1232 | 0.265 | 0.465 | - | 0.10 | 0.611 | 0.493 | 0.545 | 0.617 | subtype |
| bed | 238 | 0.564 | 0.792 | - | 0.38 | 0.815 | 0.723 | 0.766 | 0.820 | category |
| table | 258 | 0.320 | 0.459 | - | 0.21 | 0.664 | 0.399 | 0.499 | 0.684 | subtype |
| dining_table | 51 | 0.257 | 0.351 | - | 0.34 | 1.000 | 0.333 | 0.500 | 1.000 | subtype |
| coffee_table | 93 | 0.680 | 0.802 | - | 0.23 | 0.938 | 0.806 | 0.867 | 0.938 | category |
| stool | 54 | 0.600 | 0.816 | - | 0.29 | 0.769 | 0.741 | 0.755 | 0.769 | category |
| ottoman | 30 | 0.629 | 0.738 | - | 0.34 | 0.952 | 0.667 | 0.784 | 0.952 | category |

## LVIS: OWLv2 base ensemble, prompts v1, NMS at box IoU 0.7 (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 48.33, "p95": 52.11, "max": 66.62}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 771.3, "max_reserved": 864.0}, "peak_rss_mib": 2001.5, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: null.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.556 | 0.654 | - | 0.23 | 0.889 | 0.627 | 0.736 | 0.889 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.199 | 0.337 | - | 0.11 | 0.414 | 0.438 | 0.425 | 0.428 | none |
| cupboard | 150 | 0.253 | 0.401 | - | 0.17 | 0.511 | 0.453 | 0.481 | 0.594 | subtype |
| bookcase | 8 | 0.547 | 0.865 | - | 0.26 | 0.727 | 1.000 | 0.842 | 0.727 | none |
| dresser | 22 | 0.651 | 0.760 | - | 0.22 | 0.895 | 0.773 | 0.829 | 0.895 | none |
| desk | 204 | 0.487 | 0.680 | - | 0.34 | 0.847 | 0.569 | 0.680 | 0.854 | category |
| television | 205 | 0.767 | 0.964 | - | 0.37 | 0.954 | 0.907 | 0.930 | 0.954 | category |
| refrigerator | 195 | 0.750 | 0.903 | - | 0.49 | 0.968 | 0.769 | 0.857 | 0.968 | category |
| sofa | 247 | 0.653 | 0.794 | - | 0.31 | 0.879 | 0.765 | 0.818 | 0.879 | category |
| chair | 1232 | 0.266 | 0.470 | - | 0.10 | 0.624 | 0.492 | 0.550 | 0.629 | subtype |
| bed | 238 | 0.562 | 0.797 | - | 0.38 | 0.819 | 0.723 | 0.768 | 0.824 | category |
| table | 258 | 0.320 | 0.465 | - | 0.21 | 0.673 | 0.399 | 0.501 | 0.693 | subtype |
| dining_table | 51 | 0.257 | 0.354 | - | 0.34 | 1.000 | 0.333 | 0.500 | 1.000 | subtype |
| coffee_table | 93 | 0.676 | 0.802 | - | 0.23 | 0.938 | 0.806 | 0.867 | 0.938 | category |
| stool | 54 | 0.599 | 0.819 | - | 0.29 | 0.769 | 0.741 | 0.755 | 0.769 | category |
| ottoman | 30 | 0.627 | 0.738 | - | 0.34 | 0.952 | 0.667 | 0.784 | 0.952 | category |

## LVIS: Grounding DINO tiny, prompts v1, SAM 2.1 tiny masks, unchunked (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 72.57, "p95": 78.76, "max": 279.02}, "mask_latency_ms_per_image": {"n": 2489, "p50": 32.48, "p95": 61.92, "max": 417.92}, "vram_mib": {"max_allocated": 14109.2, "max_reserved": 23486.0}, "peak_rss_mib": 2978.4, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: {"n": 2104, "mask_iou_median": 0.8339, "filled_box_iou_median": 0.5906}.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.421 | 0.485 | 0.315 | 0.31 | 0.936 | 0.431 | 0.591 | 0.936 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.317 | 0.538 | 0.301 | 0.18 | 0.541 | 0.616 | 0.576 | 0.555 | subtype |
| cupboard | 150 | 0.051 | 0.096 | 0.044 | 0.08 | 0.170 | 0.253 | 0.204 | 0.170 | none |
| bookcase | 8 | 0.233 | 0.427 | 0.033 | 0.35 | 0.500 | 0.500 | 0.500 | 0.500 | none |
| dresser | 22 | 0.135 | 0.156 | 0.129 | 0.11 | 0.333 | 0.227 | 0.270 | 0.333 | none |
| desk | 204 | 0.516 | 0.722 | 0.229 | 0.30 | 0.742 | 0.676 | 0.708 | 0.758 | category |
| television | 205 | 0.779 | 0.948 | 0.745 | 0.36 | 0.979 | 0.907 | 0.942 | 0.979 | category |
| refrigerator | 195 | 0.763 | 0.862 | 0.643 | 0.33 | 0.924 | 0.810 | 0.863 | 0.924 | category |
| sofa | 247 | 0.703 | 0.845 | 0.455 | 0.29 | 0.937 | 0.781 | 0.852 | 0.942 | category |
| chair | 1232 | 0.297 | 0.461 | 0.171 | 0.20 | 0.641 | 0.415 | 0.504 | 0.641 | subtype |
| bed | 238 | 0.542 | 0.780 | 0.367 | 0.24 | 0.799 | 0.786 | 0.792 | 0.803 | category |
| table | 258 | 0.256 | 0.368 | 0.104 | 0.09 | 0.531 | 0.364 | 0.432 | 0.537 | subtype |
| dining_table | 51 | 0.002 | 0.002 | 0.000 | 0.05 | 0.083 | 0.020 | 0.032 | 0.083 | none |
| coffee_table | 93 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| stool | 54 | 0.662 | 0.804 | 0.369 | 0.34 | 0.929 | 0.722 | 0.812 | 0.929 | category |
| ottoman | 30 | 0.522 | 0.572 | 0.512 | 0.33 | 0.739 | 0.567 | 0.641 | 0.739 | category |

## LVIS: Grounding DINO tiny, prompts v1, SAM 2.1 tiny masks, chunked 16 (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 73.75, "p95": 79.75, "max": 293.02}, "mask_latency_ms_per_image": {"n": 2489, "p50": 34.47, "p95": 62.47, "max": 259.64}, "vram_mib": {"max_allocated": 2248.4, "max_reserved": 5186.0}, "peak_rss_mib": 2582.5, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: {"n": 2104, "mask_iou_median": 0.8339, "filled_box_iou_median": 0.5906}.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.421 | 0.485 | 0.315 | 0.31 | 0.936 | 0.431 | 0.591 | 0.936 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.317 | 0.538 | 0.301 | 0.18 | 0.541 | 0.616 | 0.576 | 0.555 | subtype |
| cupboard | 150 | 0.051 | 0.096 | 0.044 | 0.08 | 0.170 | 0.253 | 0.204 | 0.170 | none |
| bookcase | 8 | 0.233 | 0.427 | 0.033 | 0.35 | 0.500 | 0.500 | 0.500 | 0.500 | none |
| dresser | 22 | 0.135 | 0.156 | 0.129 | 0.11 | 0.333 | 0.227 | 0.270 | 0.333 | none |
| desk | 204 | 0.516 | 0.722 | 0.229 | 0.30 | 0.742 | 0.676 | 0.708 | 0.758 | category |
| television | 205 | 0.779 | 0.948 | 0.745 | 0.36 | 0.979 | 0.907 | 0.942 | 0.979 | category |
| refrigerator | 195 | 0.763 | 0.862 | 0.643 | 0.33 | 0.924 | 0.810 | 0.863 | 0.924 | category |
| sofa | 247 | 0.703 | 0.845 | 0.455 | 0.29 | 0.937 | 0.781 | 0.852 | 0.942 | category |
| chair | 1232 | 0.297 | 0.461 | 0.172 | 0.20 | 0.641 | 0.415 | 0.504 | 0.641 | subtype |
| bed | 238 | 0.542 | 0.780 | 0.366 | 0.24 | 0.799 | 0.786 | 0.792 | 0.803 | category |
| table | 258 | 0.256 | 0.368 | 0.104 | 0.09 | 0.531 | 0.364 | 0.432 | 0.537 | subtype |
| dining_table | 51 | 0.002 | 0.002 | 0.000 | 0.05 | 0.083 | 0.020 | 0.032 | 0.083 | none |
| coffee_table | 93 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| stool | 54 | 0.662 | 0.804 | 0.369 | 0.34 | 0.929 | 0.722 | 0.812 | 0.929 | category |
| ottoman | 30 | 0.522 | 0.572 | 0.512 | 0.33 | 0.739 | 0.567 | 0.641 | 0.739 | category |

## LVIS: Grounding DINO tiny, prompts v2 (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 2489, "p50": 75.59, "p95": 83.37, "max": 278.78}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 2095.9, "max_reserved": 5068.0}, "peak_rss_mib": 2397.2, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: null.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 102 | 0.440 | 0.513 | - | 0.35 | 0.541 | 0.578 | 0.559 | 0.596 | subtype |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 838 | 0.215 | 0.387 | - | 0.14 | 0.508 | 0.523 | 0.515 | 0.520 | subtype |
| cupboard | 150 | 0.059 | 0.107 | - | 0.12 | 0.164 | 0.213 | 0.185 | 0.169 | none |
| bookcase | 8 | 0.395 | 0.595 | - | 0.35 | 1.000 | 0.500 | 0.667 | 1.000 | none |
| dresser | 22 | 0.199 | 0.230 | - | 0.33 | 0.381 | 0.364 | 0.372 | 0.429 | none |
| desk | 204 | 0.491 | 0.683 | - | 0.26 | 0.722 | 0.662 | 0.691 | 0.733 | category |
| television | 205 | 0.757 | 0.938 | - | 0.33 | 0.969 | 0.912 | 0.940 | 0.969 | category |
| refrigerator | 195 | 0.728 | 0.822 | - | 0.29 | 0.906 | 0.795 | 0.847 | 0.906 | category |
| sofa | 247 | 0.418 | 0.626 | - | 0.13 | 0.604 | 0.672 | 0.636 | 0.611 | subtype |
| chair | 1232 | 0.261 | 0.438 | - | 0.16 | 0.567 | 0.435 | 0.492 | 0.567 | subtype |
| bed | 238 | 0.501 | 0.733 | - | 0.24 | 0.798 | 0.714 | 0.754 | 0.803 | category |
| table | 258 | 0.184 | 0.255 | - | 0.19 | 0.735 | 0.194 | 0.307 | 0.735 | obstacle |
| dining_table | 51 | 0.000 | 0.000 | - | - | - | - | - | - | none |
| coffee_table | 93 | 0.000 | 0.000 | - | - | - | - | - | - | none |
| stool | 54 | 0.569 | 0.703 | - | 0.34 | 0.944 | 0.630 | 0.756 | 0.944 | category |
| ottoman | 30 | 0.419 | 0.518 | - | 0.32 | 0.650 | 0.433 | 0.520 | 0.650 | subtype |

## LVIS: RF-DETR Seg Medium, COCO classes, val2017-sourced images only (val)

Thresholds: best F1 on this split. Cost: {"latency_ms_per_image": {"n": 614, "p50": 19.95, "p95": 152.98, "max": 525.4}, "mask_latency_ms_per_image": null, "vram_mib": {"max_allocated": 287.2, "max_reserved": 554.0}, "peak_rss_mib": 2590.2, "images": 614, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: {"n": 444, "mask_iou_median": 0.7967, "filled_box_iou_median": 0.6246}.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 25 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 214 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| cupboard | 0 | - | - | - | - | - | - | - | - | none |
| bookcase | 1 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| dresser | 4 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| desk | 52 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| television | 51 | 0.822 | 0.953 | 0.822 | 0.30 | 0.907 | 0.961 | 0.933 | 0.907 | category |
| refrigerator | 54 | 0.891 | 0.968 | 0.881 | 0.33 | 0.943 | 0.926 | 0.935 | 0.943 | category |
| sofa | 52 | 0.752 | 0.894 | 0.604 | 0.37 | 0.918 | 0.865 | 0.891 | 0.939 | category |
| chair | 424 | 0.311 | 0.536 | 0.221 | 0.16 | 0.684 | 0.557 | 0.614 | 0.690 | subtype |
| bed | 41 | 0.483 | 0.854 | 0.370 | 0.41 | 0.968 | 0.732 | 0.833 | 0.968 | category |
| table | 76 | 0.361 | 0.542 | 0.232 | 0.32 | 0.739 | 0.447 | 0.557 | 0.739 | category |
| dining_table | 27 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| coffee_table | 29 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| stool | 8 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |
| ottoman | 5 | 0.000 | 0.000 | 0.000 | - | - | - | - | - | none |

## LVIS: OWLv2 v1 + SAM at the val thresholds (test, once)

Thresholds: owl-v1-val.json. Cost: {"latency_ms_per_image": {"n": 2457, "p50": 48.88, "p95": 51.16, "max": 83.4}, "mask_latency_ms_per_image": {"n": 2457, "p50": 23.47, "p95": 40.68, "max": 148.62}, "vram_mib": {"max_allocated": 1519.0, "max_reserved": 2400.0}, "peak_rss_mib": 2310.4, "images": 2457, "hash_mismatches": [], "git_sha": "wip-e"}. Mask quality of true positives: {"n": 2148, "mask_iou_median": 0.8253, "filled_box_iou_median": 0.5743}.

| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |
|---|---|---|---|---|---|---|---|---|---|---|
| armchair | 105 | 0.489 | 0.597 | 0.362 | 0.19 | 0.968 | 0.571 | 0.719 | 0.968 | category |
| wardrobe | 0 | - | - | - | - | - | - | - | - | none |
| cabinet | 779 | 0.217 | 0.371 | 0.214 | 0.11 | 0.533 | 0.447 | 0.486 | 0.545 | subtype |
| cupboard | 179 | 0.289 | 0.462 | 0.288 | 0.18 | 0.791 | 0.380 | 0.513 | 0.791 | subtype |
| bookcase | 9 | 0.777 | 0.963 | 0.410 | 0.26 | 0.667 | 0.889 | 0.762 | 0.667 | none |
| dresser | 17 | 0.569 | 0.644 | 0.590 | 0.22 | 1.000 | 0.647 | 0.786 | 1.000 | none |
| desk | 156 | 0.576 | 0.844 | 0.230 | 0.25 | 0.768 | 0.827 | 0.796 | 0.768 | category |
| television | 192 | 0.788 | 0.956 | 0.728 | 0.37 | 0.940 | 0.896 | 0.917 | 0.940 | category |
| refrigerator | 211 | 0.670 | 0.849 | 0.582 | 0.44 | 0.959 | 0.668 | 0.788 | 0.959 | category |
| sofa | 281 | 0.670 | 0.822 | 0.414 | 0.31 | 0.850 | 0.765 | 0.805 | 0.862 | category |
| chair | 1136 | 0.300 | 0.502 | 0.163 | 0.09 | 0.675 | 0.525 | 0.591 | 0.678 | subtype |
| bed | 197 | 0.627 | 0.872 | 0.320 | 0.30 | 0.831 | 0.848 | 0.839 | 0.831 | category |
| table | 337 | 0.262 | 0.429 | 0.140 | 0.21 | 0.676 | 0.371 | 0.479 | 0.676 | subtype |
| dining_table | 56 | 0.213 | 0.364 | 0.114 | 0.34 | 0.947 | 0.321 | 0.480 | 0.947 | subtype |
| coffee_table | 92 | 0.630 | 0.769 | 0.370 | 0.23 | 0.910 | 0.772 | 0.835 | 0.910 | category |
| stool | 74 | 0.648 | 0.852 | 0.323 | 0.29 | 0.930 | 0.716 | 0.809 | 0.930 | category |
| ottoman | 18 | 0.598 | 0.757 | 0.592 | 0.34 | 0.909 | 0.556 | 0.690 | 0.909 | none |

## End to end: extended pass, val, val2017-sourced images (RF-DETR never trained on them)

Cost: {"latency_ms_per_image": {"n": 614, "p50": 50.23, "p95": 77.87, "max": 94.66}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 614, "p50": 12.79, "p95": 16.08, "max": 33.74}, "vram_mib": {"max_allocated": 1477.4, "max_reserved": 1942.0}, "peak_rss_mib": 2622.9, "images": 614, "hash_mismatches": [], "git_sha": "wip-e", "v2_check": {"images": 614, "changed": 0}, "emitted": {"new:armchair": 16, "new:coffee_table": 44, "new:cupboard": 220, "new:desk": 84, "new:dining_table": 30, "new:ottoman": 13, "new:refrigerator": 58, "new:stool": 20, "new:television": 100, "refined:armchair": 56, "refined:coffee_table": 7, "refined:desk": 5, "refined:dining_table": 11, "refined:stool": 12, "v2:bed": 46, "v2:chair": 354, "v2:sofa": 76, "v2:table": 134}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 25 | 0.867 | 0.520 | 0.650 | {} |
| cabinet | 214 | - | 0.000 | - | {} |
| bookcase | 1 | - | 0.000 | - | {} |
| dresser | 4 | - | 0.000 | - | {} |
| desk | 52 | 0.766 | 0.692 | 0.727 | {"chair": 1} |
| television | 51 | 0.923 | 0.941 | 0.932 | {} |
| refrigerator | 54 | 0.942 | 0.907 | 0.924 | {} |
| sofa | 52 | 0.902 | 0.712 | 0.796 | {} |
| chair | 424 | 0.914 | 0.276 | 0.424 | {} |
| bed | 41 | 0.886 | 0.756 | 0.816 | {} |
| table | 76 | 0.816 | 0.408 | 0.544 | {} |
| dining_table | 27 | 1.000 | 0.370 | 0.540 | {} |
| coffee_table | 29 | 1.000 | 0.724 | 0.840 | {} |
| stool | 8 | 0.857 | 0.750 | 0.800 | {} |
| ottoman | 5 | 1.000 | 0.800 | 0.889 | {} |

## End to end: extended pass with Seg Nano (the CPU production segmenter), val, val2017-sourced images

Cost: {"latency_ms_per_image": {"n": 614, "p50": 50.8, "p95": 79.32, "max": 93.55}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 614, "p50": 11.86, "p95": 15.02, "max": 28.12}, "vram_mib": {"max_allocated": 1468.9, "max_reserved": 1946.0}, "peak_rss_mib": 2627.0, "images": 614, "hash_mismatches": [], "git_sha": "wip-e", "v2_check": {"images": 614, "changed": 0}, "emitted": {"new:armchair": 20, "new:coffee_table": 42, "new:cupboard": 220, "new:desk": 82, "new:dining_table": 26, "new:ottoman": 13, "new:refrigerator": 61, "new:stool": 24, "new:television": 98, "refined:armchair": 53, "refined:coffee_table": 9, "refined:desk": 6, "refined:dining_table": 15, "refined:stool": 8, "v2:bed": 45, "v2:chair": 333, "v2:sofa": 74, "v2:table": 119}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 25 | 0.867 | 0.520 | 0.650 | {} |
| cabinet | 214 | - | 0.000 | - | {} |
| bookcase | 1 | - | 0.000 | - | {} |
| dresser | 4 | - | 0.000 | - | {} |
| desk | 52 | 0.761 | 0.673 | 0.714 | {"chair": 1} |
| television | 51 | 0.940 | 0.922 | 0.931 | {} |
| refrigerator | 54 | 0.943 | 0.926 | 0.935 | {} |
| sofa | 52 | 0.921 | 0.673 | 0.778 | {} |
| chair | 424 | 0.886 | 0.238 | 0.376 | {} |
| bed | 41 | 0.857 | 0.732 | 0.789 | {} |
| table | 76 | 0.765 | 0.342 | 0.473 | {} |
| dining_table | 27 | 1.000 | 0.370 | 0.540 | {} |
| coffee_table | 29 | 1.000 | 0.724 | 0.840 | {} |
| stool | 8 | 0.857 | 0.750 | 0.800 | {} |
| ottoman | 5 | 1.000 | 0.800 | 0.889 | {} |

## End to end: extended pass, val, all images (RF-DETR saw the train2017 ones in training)

Cost: {"latency_ms_per_image": {"n": 2489, "p50": 50.3, "p95": 78.41, "max": 126.63}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 2489, "p50": 13.3, "p95": 16.21, "max": 38.46}, "vram_mib": {"max_allocated": 1653.5, "max_reserved": 2504.0}, "peak_rss_mib": 2619.6, "images": 2489, "hash_mismatches": [], "git_sha": "wip-e", "v2_check": {"images": 0, "changed": 0}, "emitted": {"new:armchair": 78, "new:coffee_table": 180, "new:cupboard": 1047, "new:desk": 349, "new:dining_table": 97, "new:ottoman": 48, "new:refrigerator": 206, "new:stool": 86, "new:television": 380, "refined:armchair": 211, "refined:coffee_table": 24, "refined:desk": 23, "refined:dining_table": 33, "refined:stool": 62, "v2:bed": 262, "v2:chair": 1213, "v2:sofa": 317, "v2:table": 466}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 102 | 0.855 | 0.637 | 0.730 | {} |
| cabinet | 838 | - | 0.000 | - | {} |
| cupboard | 150 | 0.589 | 0.440 | 0.504 | {"cabinet": 6} |
| bookcase | 8 | - | 0.000 | - | {} |
| dresser | 22 | - | 0.000 | - | {} |
| desk | 204 | 0.790 | 0.627 | 0.700 | {"chair": 1} |
| television | 205 | 0.939 | 0.907 | 0.923 | {} |
| refrigerator | 195 | 0.945 | 0.877 | 0.910 | {} |
| sofa | 247 | 0.911 | 0.785 | 0.844 | {"ottoman": 1} |
| chair | 1232 | 0.869 | 0.346 | 0.495 | {} |
| bed | 238 | 0.818 | 0.735 | 0.774 | {"desk": 1} |
| table | 258 | 0.802 | 0.392 | 0.526 | {} |
| dining_table | 51 | 1.000 | 0.333 | 0.500 | {} |
| coffee_table | 93 | 0.937 | 0.796 | 0.861 | {} |
| stool | 54 | 0.816 | 0.741 | 0.777 | {} |
| ottoman | 30 | 1.000 | 0.567 | 0.723 | {} |

## End to end: extended pass, test (once), val2017-sourced images

Cost: {"latency_ms_per_image": {"n": 627, "p50": 52.58, "p95": 83.12, "max": 118.3}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 627, "p50": 13.75, "p95": 18.44, "max": 49.55}, "vram_mib": {"max_allocated": 1653.5, "max_reserved": 2286.0}, "peak_rss_mib": 2696.0, "images": 627, "hash_mismatches": [], "git_sha": "wip-e", "v2_check": {"images": 627, "changed": 0}, "emitted": {"new:armchair": 28, "new:coffee_table": 45, "new:cupboard": 294, "new:desk": 101, "new:dining_table": 23, "new:ottoman": 16, "new:refrigerator": 54, "new:stool": 24, "new:television": 113, "refined:armchair": 58, "refined:coffee_table": 7, "refined:desk": 7, "refined:dining_table": 8, "refined:stool": 18, "v2:bed": 44, "v2:chair": 368, "v2:sofa": 82, "v2:table": 143}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 45 | 0.931 | 0.600 | 0.730 | {} |
| cabinet | 207 | - | 0.000 | - | {} |
| bookcase | 4 | - | 0.000 | - | {} |
| dresser | 8 | - | 0.000 | - | {} |
| desk | 46 | 0.698 | 0.804 | 0.748 | {} |
| television | 52 | 0.962 | 0.981 | 0.971 | {} |
| refrigerator | 60 | 0.891 | 0.683 | 0.774 | {} |
| sofa | 71 | 0.911 | 0.718 | 0.803 | {} |
| chair | 169 | 0.805 | 0.562 | 0.662 | {"table": 1} |
| bed | 38 | 0.806 | 0.763 | 0.784 | {} |
| table | 112 | 0.775 | 0.339 | 0.472 | {} |
| dining_table | 38 | 0.917 | 0.289 | 0.440 | {} |
| coffee_table | 33 | 0.909 | 0.606 | 0.727 | {} |
| stool | 24 | 0.824 | 0.583 | 0.683 | {} |
| ottoman | 6 | 1.000 | 0.667 | 0.800 | {} |

## End to end: extended pass, test (once), all images

Cost: {"latency_ms_per_image": {"n": 2457, "p50": 52.52, "p95": 82.15, "max": 131.89}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 2457, "p50": 13.88, "p95": 17.73, "max": 53.66}, "vram_mib": {"max_allocated": 1653.5, "max_reserved": 2368.0}, "peak_rss_mib": 2650.5, "images": 2457, "hash_mismatches": [], "git_sha": "wip-e", "v2_check": {"images": 0, "changed": 0}, "emitted": {"new:armchair": 81, "new:coffee_table": 169, "new:cupboard": 1141, "new:desk": 360, "new:dining_table": 95, "new:ottoman": 58, "new:refrigerator": 206, "new:stool": 95, "new:television": 373, "refined:armchair": 189, "refined:coffee_table": 23, "refined:desk": 22, "refined:dining_table": 32, "refined:stool": 71, "v2:bed": 222, "v2:chair": 1277, "v2:sofa": 333, "v2:table": 481}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 105 | 0.967 | 0.562 | 0.711 | {} |
| cabinet | 779 | - | 0.000 | - | {} |
| cupboard | 179 | 0.788 | 0.374 | 0.508 | {} |
| bookcase | 9 | - | 0.000 | - | {} |
| dresser | 17 | - | 0.000 | - | {} |
| desk | 156 | 0.764 | 0.808 | 0.785 | {} |
| television | 192 | 0.932 | 0.922 | 0.927 | {} |
| refrigerator | 211 | 0.931 | 0.763 | 0.839 | {} |
| sofa | 281 | 0.892 | 0.797 | 0.842 | {"chair": 2} |
| chair | 1136 | 0.868 | 0.364 | 0.513 | {"table": 2} |
| bed | 197 | 0.869 | 0.807 | 0.837 | {} |
| table | 337 | 0.787 | 0.318 | 0.452 | {} |
| dining_table | 56 | 0.895 | 0.304 | 0.453 | {} |
| coffee_table | 92 | 0.909 | 0.761 | 0.828 | {} |
| stool | 74 | 0.909 | 0.676 | 0.775 | {} |
| ottoman | 18 | 0.909 | 0.556 | 0.690 | {} |

## End to end: extended pass on CPU (8 threads), first 40 val2017-sourced val images (latency only, low N)

Cost: {"latency_ms_per_image": {"n": 40, "p50": 1171.13, "p95": 1650.15, "max": 1780.07}, "mask_latency_ms_per_image": null, "v2_latency_ms_per_image": {"n": 40, "p50": 123.23, "p95": 135.87, "max": 144.2}, "peak_rss_mib": 2510.4, "images": 40, "hash_mismatches": [], "git_sha": "318999f", "v2_check": {"images": 0, "changed": 0}, "emitted": {"new:coffee_table": 1, "new:cupboard": 12, "new:desk": 4, "new:dining_table": 3, "new:refrigerator": 3, "new:stool": 2, "new:television": 8, "refined:armchair": 3, "refined:coffee_table": 1, "v2:bed": 2, "v2:chair": 34, "v2:sofa": 4, "v2:table": 11}}.

| label | support | P | R | F1 | confused with |
|---|---|---|---|---|---|
| armchair | 1 | 1.000 | 1.000 | 1.000 | {} |
| cabinet | 14 | - | 0.000 | - | {} |
| desk | 6 | 1.000 | 0.667 | 0.800 | {} |
| television | 5 | 1.000 | 1.000 | 1.000 | {} |
| refrigerator | 3 | 0.667 | 0.667 | 0.667 | {} |
| sofa | 1 | 1.000 | 1.000 | 1.000 | {} |
| chair | 3 | 1.000 | 1.000 | 1.000 | {} |
| bed | 2 | 1.000 | 1.000 | 1.000 | {} |
| table | 3 | 0.667 | 0.667 | 0.667 | {} |
| coffee_table | 2 | 1.000 | 0.500 | 0.667 | {} |

## Class map (movelogic_cv/categories.py)

| label | detector | decision | canonical | subtype | visual model | thr | refines v2 |
|---|---|---|---|---|---|---|---|
| television | rf-detr-seg | subtype | unknown | television | - | 0.35 | - |
| refrigerator | rf-detr-seg | subtype | unknown | refrigerator | - | 0.35 | - |
| armchair | owlv2-base-patch16-ensemble | category | armchair | - | armchair | 0.19 | chair, sofa |
| desk | owlv2-base-patch16-ensemble | category | desk | - | desk | 0.25 | table |
| coffee_table | owlv2-base-patch16-ensemble | subtype | table | coffee_table | table_coffee | 0.23 | table |
| dining_table | owlv2-base-patch16-ensemble | subtype | table | dining_table | table_dining | 0.34 | table |
| cupboard | owlv2-base-patch16-ensemble | subtype | unknown | cupboard | - | 0.18 | - |
| stool | owlv2-base-patch16-ensemble | subtype | unknown | stool | - | 0.29 | chair |
| ottoman | owlv2-base-patch16-ensemble | subtype | unknown | ottoman | - | 0.34 | - |
| cabinet | owlv2-base-patch16-ensemble | none | - | - | - | - | - |
| bookcase | owlv2-base-patch16-ensemble | none | - | - | - | - | - |
| dresser | owlv2-base-patch16-ensemble | none | - | - | - | - | - |
| wardrobe | owlv2-base-patch16-ensemble | none | - | - | - | - | - |
| nightstand | owlv2-base-patch16-ensemble | none | - | - | - | - | - |
