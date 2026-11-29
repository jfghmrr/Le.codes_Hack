# MoveLogic

**MoveLogic** помогает спланировать перестановку мебели до того, как вы начнёте двигать её в комнате. Проект команды **AIst** (Ильин Кирилл и Васильева Арина) для LeCodes48.

## Попробовать

| Материал | Ссылка |
| --- | --- |
| Приложение | [MoveLogic в LeStore](https://store.le.codes/ru/uc05a39cce9/movelogic?lang=ru) |
| Код приложения | [`d31kfe9p`](https://le.codes/qr/d31kfe9p) |
| Демо-стенд | [Открыть в браузере](https://lecodes.lumnex.ru/demo-stend/) |
| Презентация | [MoveLogic × AIst (PDF)](docs/MoveLogic_AIst.pdf) |
| Видео | [Два ролика на Яндекс Диске](https://disk.yandex.ru/d/V-ti75EsTsY6Ng) |

<img src="docs/MoveLogic_QR.png" width="150" alt="QR-код приложения MoveLogic">

## Как это работает

1. Сфотографируйте комнату с нескольких ракурсов или введите её размеры вручную.
2. Проверьте предложенную модель и уточните размеры и положение мебели.
3. Сравните варианты в редакторе 2D/3D. Планировщик проверит, можно ли переместить мебель по рассчитанному маршруту, и покажет движение по шагам.

Приложение работает на LeCodes и TypeScript. Сервер на Rust принимает снимки и рассчитывает маршруты. Python-воркер распознаёт мебель и оценивает глубину.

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
