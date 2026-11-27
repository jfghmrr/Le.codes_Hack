# Нейтральный benchmark-каркас AI/CV

Каркас не скачивает данные и модели и не выполняет inference. Он проверяет, что до запуска зафиксированы конфигурация, provenance, групповые split, shards и ограниченный контракт Vision → validator.

Файлы:

- `benchmark.config.json` — неизменяемые параметры сравнения;
- `class_map.json` — единая онтология MVP;
- `manifest.example.csv` — формат manifest без реальных данных;
- `shards.example.json` — формат locked shards;
- `observations.example.json` — допустимый выход vision;
- `model-registry.json` — лицензионные gates кандидатов;
- `validate_benchmark.py` — stdlib-валидатор;
- `test_validate_benchmark.py` — unit-тесты валидатора.

Запуск:

```bash
python3 prep/bench/validate_benchmark.py \
  --config prep/bench/benchmark.config.json \
  --manifest prep/bench/manifest.example.csv \
  --shards prep/bench/shards.example.json \
  --models prep/bench/model-registry.json \
  --observations prep/bench/observations.example.json

python3 -m unittest prep/bench/test_validate_benchmark.py
```

Перед реальным benchmark скопируйте examples в закрытую рабочую область, замените демонстрационные строки реальными разрешёнными образцами и вычислите SHA-256. Реальные изображения, ключи, результаты и checkpoints в этот каталог не добавляются.
