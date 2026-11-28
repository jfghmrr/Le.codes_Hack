FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /bin/uv
WORKDIR /app
ENV UV_LINK_MODE=copy UV_NO_CACHE=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp MOVELOGIC_MODEL_DIR=/models
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-install-project --no-dev
# Weights are pinned (URL, size, checksum) and baked into the image: the worker never downloads during a scan.
COPY models.json fetch_models.py ./
RUN mkdir -p /models && .venv/bin/python -I fetch_models.py && chmod -R a+rX /models
COPY worker.py ./
COPY movelogic_cv ./movelogic_cv
# Keep the source readable by the runtime user even when the build context is private.
RUN chmod a+r /app/worker.py && chmod -R a+rX /app/movelogic_cv
USER 65534:65534
EXPOSE 7317
HEALTHCHECK --interval=10s --timeout=3s --start-period=120s --retries=12 \
  CMD .venv/bin/python -I -c "import json,urllib.request,sys; sys.exit(json.load(urllib.request.urlopen('http://127.0.0.1:7317/health'))['status']!='ready')"
ENTRYPOINT ["/app/.venv/bin/uvicorn", "worker:app", "--host", "0.0.0.0", "--port", "7317", "--workers", "1"]
