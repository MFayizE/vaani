# Build from the repo root (see docker-compose.yml) so the sidecar shares whisper/segmenter.py.
FROM python:3.11-slim

WORKDIR /app
# Models live in /models (a volume in docker-compose), owned by the unprivileged user that runs the service.
ENV PYTHONUNBUFFERED=1 PORT=8002 HF_HOME=/models HF_HUB_DISABLE_TELEMETRY=1

COPY indic/requirements.txt .
RUN pip install --no-cache-dir --upgrade pip setuptools && pip install --no-cache-dir -r requirements.txt

RUN useradd --create-home --uid 10001 app && mkdir -p /models && chown app:app /models
COPY whisper/segmenter.py indic/engine.py indic/ctc.py indic/app.py ./

USER app
EXPOSE 8002
# Model files (about 2.5 GB) download on first start. The model is gated: pass HF_TOKEN from a Hugging Face
# account that accepted its terms. The token is only read from the environment, never written to disk.
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
  CMD python -c "import json,urllib.request,sys; sys.exit(0 if json.load(urllib.request.urlopen('http://127.0.0.1:8002/health', timeout=4)).get('ok') else 1)"
CMD ["python", "app.py"]
