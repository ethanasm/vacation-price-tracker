# Temporal Worker Dockerfile
FROM python:3.15-slim AS base

WORKDIR /app

# Install curl (no other system dependencies required)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_SYSTEM_PYTHON=1 \
    PYTHONPATH=/app/apps/api:/app/apps/worker

# Development stage
FROM base AS development

COPY pyproject.toml uv.lock ./
# Same locked install as production, plus the dev tools.
RUN uv export --frozen --extra dev --no-emit-project --quiet -o /tmp/requirements.txt \
    && uv pip install --system -r /tmp/requirements.txt \
    && uv pip install --system --no-deps -e . \
    && rm /tmp/requirements.txt

COPY . .

WORKDIR /app/apps/worker

CMD ["python", "-m", "worker"]

# Production stage
FROM base AS production

COPY pyproject.toml uv.lock ./
# Install the exact versions in uv.lock, the ones CI tested. A plain
# `uv pip install -e .` ignores the lock and takes the newest release of everything.
RUN uv export --frozen --no-dev --no-emit-project --quiet -o /tmp/requirements.txt \
    && uv pip install --system -r /tmp/requirements.txt \
    && uv pip install --system --no-deps -e . \
    && rm /tmp/requirements.txt

COPY . .

WORKDIR /app/apps/worker

RUN adduser --disabled-password --gecos "" appuser && chown -R appuser:appuser /app
USER appuser

# Last, so a new commit reuses every layer above.
ARG REVISION=""
ENV REVISION=$REVISION

CMD ["python", "-m", "worker"]
