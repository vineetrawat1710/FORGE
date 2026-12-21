# Forge: one image serves the API, the web app and mock servers from a single origin.

# ---- 1. build the web app
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 2. the API
FROM python:3.13-slim
# PYTHONPATH=/app: the code runs from /app itself (alembic too), never from an installed copy
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PYTHONPATH=/app
WORKDIR /app
# dependencies only, read from pyproject.toml, so this layer is cached until they change
COPY pyproject.toml ./
RUN pip install --upgrade pip && python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml','rb'))['project']['dependencies']))" > /tmp/requirements.txt && pip install -r /tmp/requirements.txt
COPY app/ ./app/
COPY main.py alembic.ini ./
COPY alembic/ ./alembic/
COPY --from=web /web/dist ./frontend/dist
RUN useradd --create-home --uid 1000 forge && chown -R forge /app
USER forge
EXPOSE 8000
# Migrations run on every start (a no-op when already current), then the server.
# --proxy-headers: Render terminates HTTPS, so URLs the app builds (mock URLs) use https.
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
