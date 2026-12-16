# DejaVu server, ready for Render, Railway, Fly.io or any Docker host.
FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend ./backend
COPY frontend ./frontend
COPY data ./data
COPY scripts ./scripts
# Online defaults: read GitHub repos only, seed an empty memory bank with the public postmortems.
ENV DEJAVU_ALLOW_LOCAL_FOLDERS=0 \
    DEJAVU_AUTOSEED=1 \
    PYTHONUNBUFFERED=1
RUN useradd --create-home dejavu && chown -R dejavu /app
USER dejavu
EXPOSE 8000
CMD ["sh", "-c", "uvicorn backend.app:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
