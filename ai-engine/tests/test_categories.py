"""Stage E: extended categories (class map, extended pass, open-vocabulary helpers).
No weights and no images are needed."""

import dataclasses

import numpy as np
import pytest

from movelogic_cv import categories as cat
from movelogic_cv.models import (Detection, ExtendedDetector, Instance, Segmenter, label_scores, nms_per_label,
                                 owlv2_boxes_to_image, phrase_token_groups, to_instances)
from movelogic_cv.priors import EXTENDED_PRIORS, PRIORS

# Which canonical categories a label may honestly land on. Anything else (a wardrobe as a table, a television as a
# sofa) is a wrong category and must fail.
ALLOWED_CANONICAL = {
    "television": {"unknown"}, "refrigerator": {"unknown"}, "armchair": {"armchair"}, "desk": {"desk"},
    "coffee_table": {"table"}, "dining_table": {"table"}, "cupboard": {"unknown", "wardrobe"},
    "stool": {"unknown"}, "ottoman": {"unknown"}, "cabinet": {"unknown", "dresser", "wardrobe"},
    "bookcase": {"shelf", "unknown"}, "dresser": {"dresser", "unknown"}, "wardrobe": {"wardrobe", "unknown"},
    "nightstand": {"nightstand", "unknown"},
}


def _mask(x0, x1, y0=4, y1=28, size=32):
    m = np.zeros((size, size), dtype=bool)
    m[y0:y1, x0:x1] = True
    return m


def _inst(category, score, mask, **kw):
    ys, xs = np.nonzero(mask)
    return Instance(category, score, (float(xs.min()), float(ys.min()), float(xs.max()) + 1, float(ys.max()) + 1), mask,
                    **kw)


# ---- class map ------------------------------------------------------------------------------------------------
def test_class_map_lands_only_on_honest_categories():
    cat.validate_rules()
    for rule in cat.EXTENDED_RULES:
        if rule.decision != "none":
            assert rule.canonical in ALLOWED_CANONICAL[rule.label], rule
            assert rule.label in EXTENDED_PRIORS, rule.label
    assert {r.label for r in cat.emitted_rules()} == {"television", "refrigerator", "armchair", "desk", "coffee_table",
                                                      "dining_table", "cupboard", "stool", "ottoman"}
    assert cat.rule_for("wardrobe").decision == "none" and cat.rule_for("nightstand").decision == "none"


@pytest.mark.parametrize("change, message", [
    ({"label": "wardrobe", "canonical": "table", "refines": ()}, "v2 category"),
    ({"canonical": "sofa", "refines": ("sofa",), "decision": "category"}, "v2 category"),
    ({"canonical": "kitchen"}, "not a SceneDocument category"),
    ({"canonical": "unknown", "decision": "category"}, "real SceneDocument category"),
    ({"canonical": "armchair", "decision": "obstacle"}, "canonical unknown"),
    ({"visual_model": "sofa_3"}, "catalog asset"),
    ({"threshold": 0.0}, "threshold"),
    ({"refines": ("armchair",)}, "v2 categories"),
])
def test_validate_rules_rejects_wrong_maps(change, message):
    base = cat.rule_for("armchair")
    with pytest.raises(ValueError, match=message):
        cat.validate_rules((dataclasses.replace(base, **change),))


def test_validate_rules_rejects_duplicates_and_unemitted_leftovers():
    rule = cat.rule_for("armchair")
    with pytest.raises(ValueError, match="duplicate"):
        cat.validate_rules((rule, rule))
    with pytest.raises(ValueError, match="not emitted"):
        cat.validate_rules((dataclasses.replace(cat.rule_for("wardrobe"), canonical="wardrobe"),))


def test_extended_flag_defaults_off_and_rejects_junk():
    assert cat.extended_enabled({}) is False
    assert cat.extended_enabled({"MOVELOGIC_EXTENDED_CATEGORIES": "0"}) is False
    assert cat.extended_enabled({"MOVELOGIC_EXTENDED_CATEGORIES": " 1 "}) is True
    assert cat.extended_enabled({"MOVELOGIC_EXTENDED_CATEGORIES": "on"}) is True
    with pytest.raises(ValueError):
        cat.extended_enabled({"MOVELOGIC_EXTENDED_CATEGORIES": "maybe"})


def test_rfdetr_extra_classes_are_the_coco_names():
    assert cat.rfdetr_extra_map() == {"tv": "television", "refrigerator": "refrigerator"}


def test_v2_priors_unchanged_and_extended_priors_ordered():
    assert set(PRIORS) == {"sofa", "chair", "bed", "table"}
    assert PRIORS["chair"].width == (0.38, 0.55, 1.0) and PRIORS["bed"].front_on_long_axis
    for name, prior in EXTENDED_PRIORS.items():
        for lo, typical, hi in (prior.width, prior.depth, prior.height):
            assert 0 < lo <= typical <= hi, name


# ---- v2 pass stays identical -------------------------------------------------------------------------------------
class FakeDetections:
    def __init__(self, names, scores, masks):
        self.data = {"class_name": np.array(names)}
        self.confidence = np.array(scores)
        self.mask = np.array(masks)
        self.xyxy = np.array([[0.0, 0.0, 10.0, 10.0]] * len(names))

    def __len__(self):
        return len(self.confidence)


def _segmenter(detections):
    seg = object.__new__(Segmenter)  # no weights: only the postprocessing is under test
    seg.dedup_iou, seg.class_map = 0.6, None
    seg._predict = lambda image: detections
    return seg


def test_detect_returns_exact_v2_result_plus_non_overlapping_extras():
    detections = FakeDetections(["couch", "tv", "refrigerator", "chair", "person"], [0.9, 0.8, 0.7, 0.6, 0.95],
                                [_mask(0, 8), _mask(8, 16), _mask(0, 8), _mask(16, 24), _mask(24, 32)])
    seg = _segmenter(detections)
    legacy, extra = seg.detect(None, cat.rfdetr_extra_map())
    assert [(i.category, i.score) for i in legacy] == [(i.category, i.score) for i in to_instances(detections)]
    assert [(i.category, i.score) for i in legacy] == [("sofa", 0.9), ("chair", 0.6)]
    # the refrigerator sits on the sofa's mask and is dropped; the tv is free
    assert [(i.category, i.score) for i in extra] == [("television", 0.8)]
    plain, none = seg.detect(None)
    assert [(i.category, i.score) for i in plain] == [("sofa", 0.9), ("chair", 0.6)] and none == []


def test_class_map_option_maps_by_name():
    detections = FakeDetections(["tv", "chair"], [0.8, 0.7], [_mask(0, 8), _mask(16, 24)])
    assert [i.category for i in to_instances(detections, class_map={"tv": "television"})] == ["television"]
    assert [i.category for i in to_instances(detections)] == ["chair"]


# ---- extended pass ------------------------------------------------------------------------------------------------
class FakeOpenVocab:
    name = cat.OPEN_VOCAB_MODEL

    def __init__(self, dets):
        self.dets = dets

    def __call__(self, image):
        return self.dets


class FakeMasker:
    def __init__(self, masks):
        self.masks = masks

    def __call__(self, image, boxes):
        assert len(boxes) == len(self.masks)
        return self.masks


def test_extended_pass_refines_creates_and_drops():
    legacy = [_inst("chair", 0.9, _mask(0, 8)), _inst("table", 0.8, _mask(8, 16))]
    rf_extra = [_inst("television", 0.5, _mask(24, 32)), _inst("refrigerator", 0.3, _mask(16, 20))]  # 0.3 < 0.35
    ov = [Detection("armchair", 0.6, (0, 4, 8, 28)),  # over the v2 chair: refinement
          Detection("television", 0.9, (16, 4, 24, 28)),  # rf-detr owns television: open-vocab copy ignored
          Detection("stool", 0.5, (16, 4, 24, 28)),  # free space: a new instance
          Detection("ottoman", 0.4, (16, 4, 23, 28)),  # same object as the stool, lower score: dropped
          Detection("cupboard", 0.1, (0, 0, 4, 4)),  # below its threshold 0.18
          Detection("wardrobe", 0.9, (0, 0, 4, 4)),  # not emitted
          Detection("desk", 0.7, (0, 4, 8, 28))]  # over the chair: desk refines tables only -> dropped
    masker = FakeMasker([_mask(0, 8), _mask(16, 24), _mask(16, 23), _mask(0, 8)])
    ext = ExtendedDetector(open_vocab=FakeOpenVocab(ov), masker=masker)
    new, refined = ext(None, legacy, rf_extra)
    assert [(i.category, i.subtype, i.label, i.detector) for i in new] == [
        ("unknown", "television", "television", "rf-detr-seg"), ("unknown", "stool", "stool", cat.OPEN_VOCAB_MODEL)]
    assert [(k, r.category, r.label, r.score) for k, r in refined] == [(0, "armchair", "armchair", 0.6)]
    assert refined[0][1].box == legacy[0].box and refined[0][1].mask is legacy[0].mask
    assert [(i.category, i.subtype) for i in legacy] == [("chair", None), ("table", None)]  # untouched


def test_extended_pass_needs_its_models_for_open_vocabulary_rules():
    with pytest.raises(ValueError, match="OpenVocabDetector"):
        ExtendedDetector()
    only_rf = ExtendedDetector(rules=cat.emitted_rules("rf-detr-seg"))
    new, refined = only_rf(None, [], [_inst("television", 0.9, _mask(0, 8))])
    assert [i.subtype for i in new] == ["television"] and refined == []


def test_coffee_table_refines_a_v2_table_with_its_catalog_asset():
    legacy = [_inst("table", 0.8, _mask(8, 16))]
    ext = ExtendedDetector(rules=(cat.rule_for("coffee_table"),), open_vocab=FakeOpenVocab([]), masker=FakeMasker([]))
    new, refined = ext.resolve(legacy, [_inst("table", 0.5, _mask(8, 16), subtype="coffee_table",
                                              label="coffee_table", detector=cat.OPEN_VOCAB_MODEL)])
    assert new == [] and refined[0][1].subtype == "coffee_table"
    assert cat.rule_for("coffee_table").visual_model == "table_coffee"


# ---- open-vocabulary helpers ---------------------------------------------------------------------------------------
def test_label_scores_takes_best_prompt_of_best_group():
    scores = np.array([[0.1, 0.7, 0.2], [0.5, 0.1, 0.6]])
    best, score = label_scores(scores, [[0], [1, 2]])
    assert best.tolist() == [1, 1] and score.tolist() == [0.7, 0.6]


def test_phrase_token_groups_by_character_span():
    # "coffee table. table" -> tokens coffee(0-6) table(7-12) .(12-13) table(14-19), plus specials (0, 0)
    offsets = [(0, 0), (0, 6), (7, 12), (12, 13), (14, 19), (0, 0)]
    assert phrase_token_groups(offsets, [(0, 12), (14, 19)]) == [[1, 2], [4]]


def test_owlv2_boxes_scale_by_the_padded_square():
    # a 200x100 image is padded to 200x200; a box centred at (0.5, 0.25) of the square is at (100, 50) in pixels
    xyxy = owlv2_boxes_to_image(np.array([[0.5, 0.25, 0.1, 0.1], [0.5, 0.9, 0.2, 0.2]]), 200, 100)
    assert np.allclose(xyxy[0], [90, 40, 110, 60])
    assert xyxy[1][3] == 100  # clipped to the image, not the padding


def test_nms_per_label_keeps_other_labels():
    dets = [Detection("desk", 0.5, (0, 0, 10, 10)), Detection("desk", 0.9, (1, 0, 10, 10)),
            Detection("table", 0.4, (0, 0, 10, 10))]
    assert [(d.label, d.score) for d in nms_per_label(dets, 0.5)] == [("desk", 0.9), ("table", 0.4)]
    assert len(nms_per_label(dets, None)) == 3
