# AI/CV preparation для MoveLogic

Статус: подготовка без обучения, входа во внешние сервисы и скачивания весов/датасетов. Проверено 27.11.2026 по публичным первичным источникам. Это инженерная, а не юридическая оценка лицензий.

## Решение для MVP

Основной baseline instance segmentation — **RF-DETR Seg Nano**. Challenger — **RF-DETR Seg Small**, только если Nano не достигает приемлемого recall на фиксированном тесте. Официальная документация RF-DETR относит пакет, все segmentation-размеры Nano–2XLarge и их checkpoints к Apache-2.0. Не подменять segmentation-модель одноимённой detection-моделью: часть новых detection-размеров RF-DETR распространяется по PML 1.0.

Fallback без собственного CV-сервера — серверный vision-вызов LeCodes с тем же ограниченным контрактом наблюдений и обязательной ручной проверкой. Он не создаёт метрические координаты. Если недоступны и baseline, и встроенный vision, пользователь вручную отмечает категорию и bbox на фотографии; приложение всё равно формирует сцену только после ввода размеров комнаты и размещения человеком.

Монокулярная глубина не входит в обязательный P0. Допустимый первый кандидат — **Depth Anything V2 Metric Indoor Small (Hypersim)**. Его результат считается оценкой глубины, а не измерением. Без intrinsics, известного масштаба или сенсорной калибровки он не может автоматически породить размеры мебели или мировые координаты.

## Реестр моделей и лицензий

| Кандидат | Код | Веса/checkpoint | Решение |
|---|---|---|---|
| RF-DETR Seg Nano / Small | Apache-2.0 | Официальная FAQ прямо относит все segmentation sizes к Apache-2.0 | Nano — основной, Small — challenger. Перед загрузкой зафиксировать URL, версию пакета и SHA-256 файла. |
| YOLO11n-seg / s-seg | AGPL-3.0 либо Ultralytics Enterprise | Те же варианты лицензирования указаны для YOLO11 models | Только исследовательский comparator при совместимости всей поставки с AGPL либо после отдельной коммерческой лицензии. Не production fallback по умолчанию. |
| Depth Anything V2 Metric Indoor Small | Код репозитория Apache-2.0 | Model card `Metric-Hypersim-Small` — Apache-2.0; Small-модель Apache-2.0. Base/Large/Giant — CC-BY-NC-4.0 | Small допустим как optional depth. Base/Large/Giant не использовать в коммерциализируемом продукте. |
| Metric3D V2 | Репозиторий: BSD-2-Clause | README явно лицензирует **код**, но для коммерческих вопросов предлагает обращаться к авторам; отдельное ясное разрешение на каждый checkpoint не найдено | Заблокирован для production до письменного подтверждения лицензии конкретного веса. Можно оставить исследовательским кандидатом без загрузки. |
| SAM 2.1 Tiny | Apache-2.0 | README прямо включает model checkpoints в Apache-2.0 | Только вспомогательное уточнение масок/разметка. Не определяет класс предмета и не нужен в первом baseline. |
| VGGT | Специальная VGGT License + Acceptable Use Policy | Оригинальный VGGT-1B остаётся non-commercial; только `VGGT-1B-Commercial` разрешён для коммерческого использования и требует принятия условий/заявки | Не P0, не CPU production. Возможен отдельный ограниченный GPU-эксперимент только с Commercial checkpoint после одобрения и фиксации условий. |

Первичные источники:

- RF-DETR: https://github.com/roboflow/rf-detr и https://github.com/roboflow/rf-detr/blob/develop/docs/faq.md
- YOLO11: https://docs.ultralytics.com/models/yolo11/ и https://www.ultralytics.com/license
- Depth Anything V2: https://github.com/DepthAnything/Depth-Anything-V2 и https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Hypersim-Small
- Metric3D: https://github.com/YvanYin/Metric3D
- SAM 2: https://github.com/facebookresearch/sam2
- VGGT: https://github.com/facebookresearch/vggt и https://huggingface.co/facebook/VGGT-1B-Commercial

## Датасеты

| Источник | Полезные данные | Условия и решение |
|---|---|---|
| COCO 2017 | Instance masks для chair, couch, bed, dining table | Аннотации/сайт — CC BY 4.0; права на изображения принадлежат авторам Flickr и требуют отдельной проверки. Использовать только небольшой manifest с provenance и атрибуцией, не считать лицензию аннотаций лицензией изображений. Источник: https://cocodataset.org/dataset/termsofuse.htm |
| Open Images V6 | Boxes и masks, дополнительные классы мебели | Аннотации — CC BY 4.0; изображения перечислены как CC BY 2.0, но Google не гарантирует статус каждого изображения. Разрешать образец только после проверки metadata/landing page и сохранения attribution. Источник: https://storage.googleapis.com/openimages/web/factsfigures.html |
| ARKitScenes | RGB-D, poses, 3D boxes, indoor geometry | Официальный LICENSE содержит специальные Apple terms и отдельный коммерческий grant для лицензиата ниже указанного порога MAU; применимость требует фиксации принятой версии и проверки всех subcomponents/ACKNOWLEDGEMENTS. Объём 3DOD около 623.4 GB, поэтому сейчас не скачивать. Источники: https://github.com/apple-aiml-research/ARKitScenes/blob/main/LICENSE и `DATA.md`. |
| ScanNet | RGB-D, poses, meshes, instance semantics | Доступ только после соглашения и одобрения с institutional email; data — ScanNet Terms of Use, code — MIT. Не использовать без сохранённого разрешения и проверки допустимости конкретного сценария. Источник: https://www.scan-net.org/ScanNet/ |
| ScanNet++ | High-resolution indoor scans | Регистрация, application и персональный token; Terms v3 разрешают данные только для non-commercial research/education и прямо запрещают commercial use. Исключить из production и обучения конкурсной модели. Источник: https://scannetpp.mlsg.cit.tum.de/scannetpp/static/scannetpp-terms-of-use.pdf |
| Собственные кадры | Реальный domain test | Только с явным согласием владельца. Удалять EXIF/GPS, не публиковать, не загружать в публичные notebooks, разделять по комнатам. Raw удалять после вычисления наблюдений; в benchmark хранить только обезличенные производные данные, если согласие это допускает. |

Первый воспроизводимый benchmark должен ограничиться 4 классами `chair`, `sofa`, `bed`, `table`, небольшой проверенной подвыборкой COCO/Open Images и собственным закрытым тестом с согласием. `cabinet`, `wardrobe`, `desk`, `door` добавляются только после проверки, что есть именно instance masks, а не только bounding boxes.

## Контракт Vision → валидатор сцены

Vision выдаёт **наблюдения изображения**, а не мебель в мировых координатах:

```json
{
  "schema_version": 1,
  "request_id": "uuid",
  "image_id": "sha256:…",
  "image_size": { "width": 1280, "height": 960 },
  "model": { "name": "rfdetr-seg-nano", "version": "locked", "weights_sha256": "…" },
  "observations": [
    {
      "observation_id": "obs-1",
      "category": "sofa",
      "bbox_xyxy_normalized": [0.10, 0.25, 0.75, 0.90],
      "confidence": 0.83,
      "mask": null
    }
  ]
}
```

Правила:

- все bbox — `[x_min, y_min, x_max, y_max]` в диапазоне `[0, 1]` относительно исходного изображения;
- `confidence` — score детектора, не точность размера и не вероятность физической категории;
- mask передаётся только при необходимости как компактный RLE или ссылка на короткоживущий приватный объект; для MVP можно вернуть `null`;
- запрещены `position_xyz`, `dimensions`, `rotation`, `object_id` SceneDocument и любые «точные» физические координаты;
- исходный файл после inference не хранится; рабочая копия очищается от EXIF/GPS и удаляется. В логах допустимы только request/image hash, latency и коды ошибок;
- validator объединяет наблюдения нескольких кадров, но stable `object_id` создаёт только после подтверждения пользователем.

Геометрический валидатор получает размеры комнаты и мебели от пользователя или подтверждённого сенсора, предлагает размещение на плане, проверяет границы/коллизии и только затем создаёт SceneDocument. Для непроверенной геометрии: `geometry_source: "estimated"`, `user_confirmed: false`, отдельный `uncertainty_m`.

Depth — отдельный контракт. Он может вернуть `depth_kind: "relative"` и нормализованную карту либо `depth_kind: "metric"` только вместе с `calibration`, `max_depth_m`, confidence/validity mask и идентификатором метода масштаба. Depth никогда не меняет SceneDocument напрямую; размеры и позы проходят тот же validator и подтверждение человеком.

## Протокол benchmark

1. Зафиксировать `benchmark.config.json`, `class_map.json`, manifest и shards до теста.
2. Split делать по `room_id`/сцене, а не по кадрам. Соседние кадры одной комнаты не могут попасть в разные split.
3. Каждый файл имеет SHA-256, provenance, лицензию изображения, лицензию аннотации и consent/attribution status.
4. Один preprocessing для сопоставимых runs: точные resize/pad, цветовое пространство, threshold, NMS/postprocess и batch=1.
5. Segmentation: COCO mask AP50:95, AP50, precision/recall/F1 по классам, confusion и число ручных исправлений.
6. Runtime: 30 warmup + минимум 100 measured samples, p50/p95/p99, wall time, peak RSS, peak VRAM, размер weights/export, preprocessing/inference/postprocessing отдельно. На CPU фиксировать threads и ISA; на GPU — имя, driver, CUDA, precision.
7. Depth: AbsRel, RMSE в метрах, median absolute error, valid fraction и ошибка подтверждённых размеров. Sensor и monocular выводятся отдельными строками.
8. Не копировать значения из model cards в result-файлы. Пустой или прерванный run имеет статус `failed`/`cancelled`, но не нулевые метрики.

### Lock и выгрузка

- Python и зависимости фиксируются `uv.lock`; исходный `pyproject.toml` и lock должны храниться вместе.
- Контейнер фиксируется по immutable image digest, не `latest`.
- Для модели сохраняются source URL, license URL, точное имя checkpoint, byte size и SHA-256.
- Dataset manifest и class map также хешируются; `run_id` вычисляется из config + environment lock + model/data hashes.
- Предпочтительная согласованная выгрузка — один ONNX artifact с dynamic batch disabled, фиксированным input size и зафиксированными preprocessing/postprocessing. Но выгрузка принимается только после численного parity-теста с исходным PyTorch на locked validation shard; в противном случае production остаётся на проверенном PyTorch adapter.
- RF-DETR официально заявляет ONNX export. Для Depth Anything V2 официальный repo не поставляет собственный ONNX production path; сторонний экспорт не считать подтверждённым без parity и лицензии.

## Вычислительные ресурсы и бюджет запуска

Локально обнаружены Apple M4, 16 GB RAM, Python 3.14.5 и `uv`. Не обнаружены `torch`, `onnx`, `onnxruntime`, `numpy`, OpenCV, `kaggle`, `marimo` и `nvidia-smi`; локальная CUDA/GPU-среда отсутствует. Тяжёлый benchmark локально сейчас невозможен и не запускался.

Kaggle официально документирует варианты P100 и T4 x2, 4 CPU, 29 GB RAM, 20 GB сохраняемого `/kaggle/working`, до 12 часов CPU/GPU-сессии; доступность ограничена и запуск GPU расходует квоту. Заявленные командой «30 часов» надо проверить в аккаунте после разрешения — публичная документация не гарантирует конкретный остаток. Источники: https://www.kaggle.com/docs/notebooks и https://docs.nvidia.com/datascience/deployment/latest/platforms/kaggle/

molab документирует 4 CPU/32 GB RAM по умолчанию, одну подключаемую RTX Pro 6000 Blackwell с 96 GB VRAM, максимум 12 часов сессии и shutdown после 90 минут idle. Notebooks публичны, хотя по умолчанию undiscoverable; реальные сканы и секреты туда не загружать. Одновременное право на две GPU не подтверждено. Источник: https://docs.marimo.io/guides/molab/

Пороговый 36-часовой бюджет после разрешённого старта:

- 0–3 ч: проверить доступ/квоты и лицензии, собрать locked smoke shard; GPU не включать;
- 3–8 ч: pretrained RF-DETR Seg Nano и YOLO11n-seg только как лицензионно допустимый comparator; depth smoke отдельно;
- 8–18 ч: запуск Small только если Nano провалил заранее установленный recall/ручные исправления; fine-tune максимум одного кандидата;
- 18–24 ч: parity export, locked validation, CPU benchmark;
- 24–30 ч: однократный locked test, без подбора параметров по test;
- 30–36 ч: интеграция и резерв, никаких новых тяжёлых экспериментов.

Stop rules: к 8-му часу нет импортируемых наблюдений — перейти на LeCodes vision/ручной fallback; к 18-му нет измеримого выигрыша — оставить pretrained Nano; после 24-го часа не менять test manifest; после 30-го часа не запускать обучение.
