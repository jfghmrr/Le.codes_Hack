# Происхождение предварительных материалов

На 27 ноября 2026 года исходный шаблон LeCodes уже существовал. Его снимок `1feba273d36c16c48148a6caa687087542a273c0` зафиксирован локально в 03:45:58 МСК. Спецификация, архив переписки и мастер-промпт остаются локальными исходными материалами. Они использованы для проектирования.

В этот же день до конкурсного старта подготовлены `prep/contracts/`, учебные стенды `prep/labs/` и заготовки `prep/bench/`. Git-коммиты ветки `pre-hackathon` отражают время предварительной разработки. Перед использованием любого результата в конкурсной версии сверить полное задание и зафиксировать разрешённые заимствования.

Учебные изображения для flow-тестов создаёт раннер. Наблюдения, пример сцены и записи benchmark синтетические. SDK LeCodes предоставлен своей платформой. Зависимости сторонних сервисов, веса моделей и геометрические ассеты требуют записи конкретной версии, источника, лицензии и контрольной суммы перед включением в поставку. Материалы Telegram не являются ассетами продукта.

Предварительный прототип добавил процедурную геометрию и RF-DETR Seg Nano из Roboflow, пакет `rfdetr==1.12.1`. Источник указывает Apache 2.0 для кода и весов Seg Nano. SHA-256 локального checkpoint `a44613a4ecd6b5ba61a62002c600b0b6cb7a9da2936a45317ec4b62c635fb99b`. Веса загружаются в кеш и не входят в Git. Для проверки использовано открытое фото дивана из Unsplash, оно не входит в приложение. [Roboflow](https://rfdetr.roboflow.com/latest/learn/pretrained/) · [Фото для локальной проверки](https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=640)

В обновлении интерфейса от 27 ноября 2026 года использованы иконки Lucide через макрос LeCodes `assetIcon` (ISC, для значков из Feather — MIT) и собственные векторные превью мебели. Тексты лицензий сохранены в `assets/LICENSE-lucide.txt`. `assets/movelogic-room.jpg` — новая иллюстрация, сгенерированная в OpenAI ImageGen в режиме генерации по тексту и преобразованная в JPEG. [Лицензия Lucide](https://lucide.dev/license)

> Premium product illustration for MoveLogic. A single modern rectangular living room in an architectural isometric cutaway, exactly two visible low off-white walls, white oak slab floor, a linen sofa, walnut coffee table, a rust leather chair and a quiet charcoal cabinet. Studio background solid very light cool gray #ECEEF2. Editorial render with realistic material texture, soft shadows, crisp edges and generous clear margin around the complete diorama. Landscape 4:3, centered. No people, no text, no graphic overlays, no watermark.

## Подготовка 27 ноября 2026 года до 20:00 МСК (ветка `movelogic-v2`)

До официального старта на ветке `movelogic-v2` сделаны общие заготовки и окружение. Время каждого коммита соответствует фактическому времени работы; стартовая ревизия конкурсного этапа будет записана в этот файл в 20:00.

- `contracts/` — контракты v2 (схемы JSON, соглашения о координатах, формат токена API, эталонные примеры), `e60b12d`.
- `ai-engine/movelogic_cv/` — CV-конвейер v2 (маски, оценка глубины, пол и стены, регистрация ракурсов, слияние, HTTP-вход воркера) и синтетические тесты, `362859f`, `4805634`, `3fd3ae6`, `595cdf5`.
- `src/scene/types.ts`, `src/server/types.ts` и типизированные заглушки интерфейсов клиента, `ed3f016`.
- `docs/` — архитектура, логика, история изменений, `cbd8fcb`.

## Сторонние компоненты v2

| Компонент | Версия | Лицензия | Источник |
|---|---|---|---|
| RF-DETR Seg Nano (веса `rf-detr-seg-n-ft.pth`, MD5 `9995497791d0ff1664a1d9ddee9cfd20`) | пакет `rfdetr==1.12.1` | Apache-2.0 | https://github.com/roboflow/rf-detr |
| Depth Anything V2 Metric Indoor Small (HF, ревизия `8078d68a9c75a972131914f6afd0c1723be0da7f`, SHA-256 `e990eb82fbf11b05b7813261196a2b841bdcf5a05f64396724a8987fa90504a3`) | transformers 5.24.1 | Apache-2.0 (карточка `Depth-Anything-V2-Metric-Hypersim-Small` и README репозитория; у конвертированной карточки `-hf` поле лицензии пустое) | https://github.com/DepthAnything/Depth-Anything-V2 |
| OpenCV (`opencv-python-headless`) | 4.14.0 | Apache-2.0 | https://opencv.org |
| PyTorch, NumPy, SciPy, Pillow, FastAPI | по `ai-engine/uv.lock` | BSD/MIT-совместимые | PyPI |

Тестовые фотографии интерьеров (Unsplash) используются только локально для проверки и не входят в репозиторий и приложение.

## Старт конкурсного этапа

Конкурсный этап начался 27 ноября 2026 года в 20:00 МСК. Стартовая ревизия — последний коммит ветки `movelogic-v2`, сделанный до этого момента: `b4aa1d0` (проверка: `git log -1 --before="2026-11-27 20:00:00 +0300" movelogic-v2`). Всё, что закоммичено позже, относится к конкурсной работе. Время коммитов сохранено при однократной смене автора на `coder-smookki`.

27 ноября после старта в `codex/contest-integration` объединены конкурсные ветки (`76d7e1f`). Добавлены проверка всей траектории перед воспроизведением, рекомендации с проверкой Rust, приоритетный гостевой вход, компактная панель редактора, повторное использование инференса для идентичных снимков и сквозные тесты. Все изменения используют существующие модели и ассеты. Референсы Figma просмотрены без импорта ассетов.

## Сторонние компоненты конкурсного этапа: CV на GPU (ветка `feat/cv-gpu-quality`, 28 ноября 2026)

Ветка создана от `c090a54` (`codex/contest-integration`). Все работы выполнены после старта конкурса. Веса не входят в Git: их адрес, размер, SHA-256 и источник лицензии записаны в `ai-engine/models.json`, загрузка воспроизводится командой `fetch_models.py --only <имя>`. Лицензии сверены 28 ноября 2026 года по первоисточникам (README пакета, карточки моделей, репозитории).

| Компонент | Версия или ревизия | SHA-256 основного файла, размер | Лицензия | Статус |
|---|---|---|---|---|
| RF-DETR Seg Small (`rf-detr-seg-s-ft.pth`) | `rfdetr==1.12.1` | `6de3da31b2572cac214a1c76cce4a92a13966d56390ac2b3a3de9a8dc2b2bca3`, 135 042 342 байт | Apache-2.0 (README пакета 1.12.1) | только эксперимент |
| RF-DETR Seg Medium (`rf-detr-seg-m-ft.pth`) | `rfdetr==1.12.1` | `3ad325094735f431aee9962a8d204d68eb5bfc393d53e7e836e70998fef5ea58`, 143 024 058 байт | Apache-2.0 (README пакета 1.12.1) | по умолчанию в GPU-образе; в production не включён |
| RF-DETR Seg Large (`rf-detr-seg-l-ft.pth`) | `rfdetr==1.12.1` | `ca7b7c630ba22496067cc4f034c4e70c8e47fd7adcea04c3a49aa8c1755cbe6b`, 145 055 866 байт | Apache-2.0 (README пакета 1.12.1) | только эксперимент |
| OWLv2 base patch16 ensemble (HF `google/owlv2-base-patch16-ensemble`) | `cfd3195ba4ea9592eec887ded089f4c08eff231d` | `e1e130b9e404cf91a75ad45644c1da9d7fa5284085eecc864266a6923efb99e7`, 619 918 824 байт (`model.safetensors`) | Apache-2.0 (карточка модели) | расширенные категории, выключены по умолчанию |
| SAM 2.1 hiera-tiny (HF `facebook/sam2.1-hiera-tiny`) | `de431c4043854a71d8101e17995dfe596bf101a5` | `48c14467e5cf9e51870511feb72c89688e82dd74523142c0538b663e193ac2a7`, 155 908 064 байт | Apache-2.0 (карточка модели и README репозитория sam2) | маски для расширенных категорий, выключены по умолчанию |
| Grounding DINO tiny (HF `IDEA-Research/grounding-dino-tiny`) | `a2bb814dd30d776dcf7e30523b00659f4f141c71` | `1a2412ef99bd74bcd3c2a246fa1e48581f8889a1300c9051974741314fc042f3`, 689 359 096 байт | Apache-2.0 (карточка модели и LICENSE репозитория GroundingDINO) | проверен на LVIS val и не выбран |
| PyTorch 2.15.0+cu134, torchvision 0.29.2+cu134 | индекс `download.pytorch.org/whl/cu134` | хеши в `ai-engine/gpu/requirements-cuda134.txt` | torch: выражение лицензии в метаданных пакета `Apache-2.0 AND … AND BSD-3-Clause AND MIT …` (код и встроенные сторонние части); torchvision: BSD. Лицензия пакетов `nvidia-*` с библиотеками CUDA не проверялась; её нужно сверить до распространения GPU-образа | только GPU-образ, в реестр не публиковался |
| pycocotools | 2.0.11, группа `bench` в `uv.lock` | по `uv.lock` | FreeBSD (BSD-2-Clause), по метаданным пакета | только бенчмарки, в образ не входит |

RF-DETR Seg XLarge и 2XLarge не загружались и не использовались: README пакета указывает Apache 2.0 для всех размеров Seg, а FAQ rf-detr относит XLarge и 2XLarge к PML 1.0 без разделения детекции и сегментации. Причина записана в `models.json` в разделе `excluded`.

Данные для оценки: COCO 2017 (аннотации CC BY 4.0, изображения с лицензиями Flickr) и LVIS v1 val (аннотации CC BY 4.0). Они хранятся только на RTX 4090 сервере и используются для внутренней оценки. В Git входят манифесты с идентификаторами, размерами и SHA-256 изображений (`ai-engine/bench/manifests/`) и агрегированные результаты (`ai-engine/bench/results/`). Синтетические комнаты строит `bench/synthetic_bench.py`. Фотографии с замерами реальных комнат не предоставлялись.
