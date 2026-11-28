import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve().parents[1] / "bench" / "pipeline_bench.py"
spec = importlib.util.spec_from_file_location("pipeline_bench", HERE)
bench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bench)


def test_frame_sets_are_fixed_consecutive_and_end_with_a_duplicate_upload():
    images = [Path(f"{i}.jpg") for i in range(10)]
    sets = bench.frame_sets(images, [1, 3], 2)
    assert [(size, dup) for size, dup, _ in sets] == [(1, False), (1, False), (3, False), (3, True)]
    assert [[p.name for p in paths] for _, _, paths in sets] == [["0.jpg"], ["1.jpg"], ["2.jpg", "3.jpg", "4.jpg"],
                                                                 ["5.jpg", "6.jpg", "5.jpg"]]
    assert all(len(paths) == size for size, _, paths in bench.frame_sets(images, [8], 3))  # wraps around


def test_percentile_interpolates_and_handles_empty():
    assert bench.percentile([], 0.5) is None
    assert bench.percentile([10.0, 20.0, 30.0, 40.0], 0.5) == 25.0
    assert bench.percentile([10.0, 20.0, 30.0, 40.0], 0.95) == 38.5
    assert bench.percentile([5.0], 0.95) == 5.0


def test_without_timings_ignores_only_the_timings():
    a = {"pipeline": {"timings_ms": {"total": 1}}, "x": 1}
    b = {"pipeline": {"timings_ms": {"total": 2}}, "x": 1}
    assert bench.without_timings(a) == bench.without_timings(b)
    assert bench.without_timings(a) != bench.without_timings({**b, "x": 2})
