FROM python:3.11-slim

WORKDIR /app
# Models live in /models (a volume in docker-compose), owned by the unprivileged user that runs the service.
ENV PYTHONUNBUFFERED=1 PORT=8001 HF_HOME=/models HF_HUB_DISABLE_TELEMETRY=1

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip setuptools && pip install --no-cache-dir -r requirements.txt

RUN useradd --create-home --uid 10001 app && mkdir -p /models && chown app:app /models
COPY segmenter.py app.py ./

USER app
EXPOSE 8001
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD python -c "import json,urllib.request,sys; sys.exit(0 if json.load(urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=4)).get('ok') else 1)"
CMD ["python", "app.py"]
