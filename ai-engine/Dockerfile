FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /bin/uv
WORKDIR /app
RUN mkdir /model-cache && chown 65534:65534 /model-cache
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-install-project
COPY worker.py ./
ENV RF_HOME=/model-cache PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 65534:65534
ENTRYPOINT ["/app/.venv/bin/uvicorn", "worker:app", "--host", "0.0.0.0", "--port", "7317"]
