<p align="center">
  <img src="docs/MoveLogic_Logo.png" width="112" height="112" alt="Иконка MoveLogic">
</p>

<h1 align="center">MoveLogic</h1>

<p align="center"><strong>Сначала виртуально. Затем в реальности.</strong></p>
<p align="center">Спланируйте перестановку мебели на модели своей комнаты.</p>

<p align="center">
  <a href="https://store.le.codes/ru/uc05a39cce9/movelogic?lang=ru"><strong>Открыть в LeStore</strong></a>
  · <a href="https://lecodes.lumnex.ru/demo-stend/">Попробовать демостенд</a>
  · <a href="docs/MoveLogic_AIst.pdf">Презентация</a>
  · <a href="https://disk.yandex.ru/d/V-ti75EsTsY6Ng">Видео</a>
</p>

## Как это работает

1. **Создайте комнату.** Загрузите фотографии с нескольких ракурсов или введите размеры вручную.
2. **Проверьте модель.** Уточните размеры комнаты и положение распознанной мебели.
3. **Примерьте расстановку.** Передвигайте мебель в редакторе 2D/3D, сравнивайте варианты и смотрите, как пройти рассчитанный маршрут по шагам.

## Открыть на телефоне

Отсканируйте QR-код или введите код приложения **`d31kfe9p`**.

<a href="https://le.codes/qr/d31kfe9p"><img src="docs/MoveLogic_QR.png" width="116" height="116" alt="Открыть приложение MoveLogic по QR-коду"></a>

**AIst** · Ильин Кирилл и Васильева Арина · LeCodes48, 2026

## Технологии

LeCodes и TypeScript для приложения, Rust для API и планировщика, Python для распознавания мебели и оценки глубины.

## Локальный запуск

Локальная проверка выполнена с LeCodes CLI 2.14.3, Rust stable, `uv`, Python 3.12 и PostgreSQL 17. Поддерживается PostgreSQL 16 или новее.

1. Веса моделей (около 235 МБ, с проверкой контрольных сумм, докачка при обрыве):
   `uv sync --directory ai-engine --locked && ai-engine/.venv/bin/python -I ai-engine/fetch_models.py`
2. Скопируйте `.env.example` в `.env` и заполните: `DATABASE_URL` (например, `postgres:///movelogic_dev`), секреты `MOVELOGIC_API_SECRET` и `MOVELOGIC_WORKER_KEY` (`openssl rand -base64 48`), `MOVELOGIC_DATA_DIR`, `PUBLIC_MOVELOGIC_API=http://127.0.0.1:7318`. Файл `.env` не попадает ни в Git, ни в LeCodes.
3. В отдельных терминалах из корня репозитория, после `set -a; . ./.env; set +a`:

~~~sh
uv run --directory ai-engine --locked uvicorn worker:app --host 127.0.0.1 --port 7317
cargo run --locked --manifest-path backend/Cargo.toml
lecodes dev --entry main.ts
~~~

Воркер отвечает `loading`, пока модели загружаются в память, затем `ready`; `GET /ready` у Rust API проверяет базу, каталог файлов и воркер. Задания распознавания хранятся в PostgreSQL и переживают перезапуск. Оригиналы фото удаляются после обработки, превью и результат через 7 дней. Боевое развёртывание с HTTPS описано в [deploy/README.md](deploy/README.md).

## Проверки

~~~sh
lecodes compile --entry main.ts -o /tmp/movelogic.js
lecodes test --entry main.ts
lecodes test --dir tests-unit --entry tests-unit/main.ts
MOVELOGIC_TEST_DATABASE_URL=postgres:///movelogic_test cargo test --locked --manifest-path backend/Cargo.toml
ai-engine/.venv/bin/python -m pytest ai-engine/tests
ai-engine/.venv/bin/python -I ai-engine/bench/synthetic_bench.py 20 1000
~~~

Сквозная проверка серверной части на реальном фото (воркер и API запущены, переменные из `.env` экспортированы): `ai-engine/.venv/bin/python -I prep/labs/e2e/backend_e2e.py ФОТО.jpg`. Она проверяет токен, загрузку, очередь, распознавание, подписанное превью, идемпотентность и изоляцию владельцев. Headless-тесты LeCodes не проверяют камеру, AR и нативный рендер: их проверяют на устройстве.

Для проверки полного сценария запустите те же серверы с настроенным `.env` и выполните из корня репозитория.

~~~sh
case_dir=$(mktemp -d)
cp prep/labs/e2e/photo-app.flow.json "$case_dir/"
curl -fsSL 'https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=640' -o "$case_dir/room.jpg"
lecodes test "$case_dir/photo-app.flow.json" prep/labs/e2e/recommendations.flow.json --entry main.ts --no-flows --wait-network
~~~

[Карта экранов](docs/SCREENS.md) · [Передача дел и что осталось сделать](docs/HANDOFF.md) · [Состояние прототипа](STATUS.md) · [Архитектура](docs/ARCHITECTURE.md) · [Логика и правила](docs/LOGIC.md) · [История изменений](docs/CHANGES.md) · [Контракты v2](contracts/README.md) · [Происхождение наработок](prep/provenance.md)
