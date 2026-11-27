# MoveLogic

Предварительный прототип планировщика мебели. Клиент работает на LeCodes, траектории рассчитывает Rust, мебель на фото распознаёт RF-DETR в Python. Начать можно с готовой гостиной или с фотографии. Для сцены по фото пользователь вводит размеры комнаты и подтверждает исходную расстановку.

## Локальный запуск

Запускайте команды в отдельных терминалах из корня репозитория. Понадобятся LeCodes CLI 2.14.3, Rust stable, `uv` и Python 3.12.

~~~sh
uv run --directory ai-engine --locked uvicorn worker:app --host 127.0.0.1 --port 7317
MOVELOGIC_VISION_ORIGIN=http://127.0.0.1:7317 cargo run --locked --manifest-path backend/Cargo.toml
lecodes dev --entry main.ts
~~~

При первом запуске Python скачивает pretrained-веса Seg Nano. После готовности `/health` Python возвращает `ready`. Для локального браузера укажите `http://127.0.0.1:7318` в разделе «Профиль» → «Настройки подключения». Перед запуском API задайте `MOVELOGIC_BROWSER_ORIGIN` с точным origin браузерного приложения, если требуется CORS. На телефоне укажите доступный с него HTTPS-адрес Rust API. Сервер по умолчанию слушает только loopback. Статусы задач распознавания хранятся в памяти до 10 минут, фотографии не сохраняются в PostgreSQL.

Если задан `DATABASE_URL`, сервер применит миграции и проверит соединение через `/ready`. Docker Compose описывает локальные PostgreSQL, Rust и Python. Перед запуском задайте `POSTGRES_PASSWORD` и соответствующий `DATABASE_URL` с хостом `db`. Сборка контейнеров требует Docker Engine и Compose. Публичный запуск требует HTTPS, аутентификацию и права доступа.

## Проверки

~~~sh
lecodes compile --entry main.ts -o /tmp/movelogic.js
lecodes test --entry main.ts
cargo test --locked --manifest-path backend/Cargo.toml
lecodes test prep/labs/planner-live.flow.json --entry main.ts --no-flows --wait-network
~~~

Headless проверяет навигацию, состояние сцены и изменения объектов. Для визуальной проверки WebGL откройте адрес `/web/` из вывода `lecodes dev`. Камеру, нативный рендеринг и запуск из LeStore проверяйте на устройстве.

Для сквозного теста с фото запустите Python как выше и вторую копию Rust API с `MOVELOGIC_LISTEN=127.0.0.1:7320` и `MOVELOGIC_VISION_ORIGIN=http://127.0.0.1:7317`. Тест использует открытое фото только во временной директории.

~~~sh
test_dir=$(mktemp -d)
cp prep/labs/scan-live.flow.json "$test_dir/"
curl -fsSL 'https://images.unsplash.com/photo-1555041469-a586c61ea9bc?w=640' -o "$test_dir/movelogic-test-sofa.jpg"
lecodes test "$test_dir/scan-live.flow.json" --entry main.ts --no-flows --wait-network
~~~

[Состояние прототипа](STATUS.md) · [Архитектура](docs/ARCHITECTURE.md) · [Логика и правила](docs/LOGIC.md) · [История изменений](docs/CHANGES.md) · [Контракты v2](contracts/README.md) · [Происхождение наработок](prep/provenance.md)
