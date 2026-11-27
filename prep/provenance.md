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
