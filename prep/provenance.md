# Происхождение предварительных материалов

На 27 ноября 2026 года исходный шаблон LeCodes уже существовал. Его снимок `1feba273d36c16c48148a6caa687087542a273c0` зафиксирован локально в 03:45:58 МСК. Спецификация, архив переписки и мастер-промпт остаются локальными исходными материалами. Они использованы для проектирования.

В этот же день до конкурсного старта подготовлены `prep/contracts/`, учебные стенды `prep/labs/` и заготовки `prep/bench/`. Git-коммиты ветки `pre-hackathon` отражают время предварительной разработки. Перед использованием любого результата в конкурсной версии сверить полное задание и зафиксировать разрешённые заимствования.

Учебные изображения для flow-тестов создаёт раннер. Наблюдения, пример сцены и записи benchmark синтетические. SDK LeCodes предоставлен своей платформой. Зависимости сторонних сервисов, веса моделей и геометрические ассеты требуют записи конкретной версии, источника, лицензии и контрольной суммы перед включением в поставку. Материалы Telegram не являются ассетами продукта.

Предварительный прототип добавил процедурную геометрию и RF-DETR Seg Nano из Roboflow, пакет `rfdetr==1.12.1`. Источник указывает Apache 2.0 для кода и весов Seg Nano. SHA-256 локального checkpoint `a44613a4ecd6b5ba61a62002c600b0b6cb7a9da2936a45317ec4b62c635fb99b`. Веса загружаются в кеш и не входят в Git. Для проверки использовано открытое фото дивана из Unsplash, оно не входит в приложение. [Roboflow](https://rfdetr.roboflow.com/latest/learn/pretrained/) · [Фото для локальной проверки](https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=640)

В обновлении интерфейса от 27 ноября 2026 года использованы иконки Lucide через макрос LeCodes `assetIcon` (ISC, для значков из Feather — MIT) и собственные векторные превью мебели. Тексты лицензий сохранены в `assets/LICENSE-lucide.txt`. `assets/movelogic-room.jpg` — новая иллюстрация, сгенерированная в OpenAI ImageGen в режиме генерации по тексту и преобразованная в JPEG. [Лицензия Lucide](https://lucide.dev/license)

> Premium product illustration for MoveLogic. A single modern rectangular living room in an architectural isometric cutaway, exactly two visible low off-white walls, white oak slab floor, a linen sofa, walnut coffee table, a rust leather chair and a quiet charcoal cabinet. Studio background solid very light cool gray #ECEEF2. Editorial render with realistic material texture, soft shadows, crisp edges and generous clear margin around the complete diorama. Landscape 4:3, centered. No people, no text, no graphic overlays, no watermark.
