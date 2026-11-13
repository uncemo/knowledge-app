FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

# Install dependencies first so source edits don't bust the layer cache.
COPY pyproject.toml ./
RUN pip install --upgrade pip && pip install .

COPY app ./app
COPY migrations ./migrations

# Non-root runtime user.
RUN useradd --create-home --uid 10001 api && chown -R api:api /srv
USER api

EXPOSE 8000

# Apply any new migrations, then serve. $PORT is injected by the host; 8000 for local runs.
CMD ["sh", "-c", "python -m app.cli init && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
