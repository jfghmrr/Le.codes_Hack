"""Worker model/device settings and the detector→category mapping, without loading any weights."""

import numpy as np
import pytest

from movelogic_cv.models import (DEFAULT_SEG_MODEL, SEG_MODELS, config_from_env, device_label, resolve_device,
                                 to_instances)
from movelogic_cv.pipeline import Reconstructor


def test_defaults_keep_production_behaviour():
    config = config_from_env({})
    assert (config.device, config.seg_model, config.seg_threshold) == ("cpu", "rf-detr-seg-nano", 0.35)
    assert DEFAULT_SEG_MODEL == "rf-detr-seg-nano"


def test_env_overrides_are_validated():
    config = config_from_env({"MOVELOGIC_DEVICE": "CUDA", "MOVELOGIC_SEG_MODEL": "rf-detr-seg-small",
                              "MOVELOGIC_SEG_THRESHOLD": "0.4"})
    assert (config.device, config.seg_model, config.seg_threshold) == ("cuda", "rf-detr-seg-small", 0.4)
    for bad in ({"MOVELOGIC_DEVICE": "tpu"}, {"MOVELOGIC_SEG_MODEL": "yolo"}, {"MOVELOGIC_SEG_THRESHOLD": "1.5"},
                {"MOVELOGIC_SEG_THRESHOLD": "0"}, {"MOVELOGIC_SEG_THRESHOLD": "nan"}):
        with pytest.raises(ValueError):
            config_from_env(bad)


def test_registry_matches_rfdetr_classes():
    import rfdetr

    for name, spec in SEG_MODELS.items():
        assert hasattr(rfdetr, spec.rfdetr_class), name
        assert spec.weights == f"{name}.pt"


def test_device_resolution():
    assert resolve_device("cpu", cuda_available=True) == "cpu"
    assert resolve_device("auto", cuda_available=True) == "cuda"
    assert resolve_device("auto", cuda_available=False) == "cpu"
    assert resolve_device("cuda", cuda_available=True) == "cuda"
    with pytest.raises(RuntimeError):
        resolve_device("cuda", cuda_available=False)


def test_device_label_fits_contract():
    assert device_label("cpu") == "cpu"
    assert device_label("cuda", "NVIDIA GeForce RTX 4090") == "cuda:NVIDIA GeForce RTX 4090"
    assert len(device_label("cuda", "NVIDIA RTX PRO 6000 Blackwell Server Edition")) <= 32
    assert device_label("cuda", "") == "cuda"


class FakeDetections:
    """Just the parts of supervision.Detections that to_instances reads."""

    def __init__(self, names, scores, masks):
        self.data = {"class_name": np.array(names)}
        self.confidence = np.array(scores)
        self.mask = np.array(masks)
        self.xyxy = np.array([[0.0, 0.0, 10.0, 10.0]] * len(names))

    def __len__(self):
        return len(self.confidence)


def _mask(x0, x1):
    m = np.zeros((32, 32), dtype=bool)
    m[4:28, x0:x1] = True
    return m


def test_mapping_uses_class_names_and_drops_other_classes():
    detections = FakeDetections(["couch", "person", "dining table", "chair", "bed"],
                                [0.9, 0.95, 0.8, 0.7, 0.6],
                                [_mask(0, 8), _mask(8, 16), _mask(16, 24), _mask(24, 32), _mask(0, 1)])
    found = to_instances(detections)
    # person is not furniture; the 24-pixel bed mask is below the 64-pixel floor.
    assert [i.category for i in found] == ["sofa", "table", "chair"]


def test_duplicate_label_on_one_object_keeps_best():
    detections = FakeDetections(["chair", "couch"], [0.5, 0.8], [_mask(0, 16), _mask(0, 16)])
    assert [(i.category, i.score) for i in to_instances(detections)] == [("sofa", 0.8)]


def test_pipeline_reports_adapter_device():
    class Model:
        def __init__(self, label=None):
            if label:
                self.device_label = label

    assert Reconstructor(Model(), Model())._device() == "cpu"
    assert Reconstructor(Model("cuda:NVIDIA GeForce RTX 4090"),
                         Model("cuda:NVIDIA GeForce RTX 4090"))._device() == "cuda:NVIDIA GeForce RTX 4090"
