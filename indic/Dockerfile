# Build from the repo root (see docker-compose.yml) so the sidecar shares whisper/segmenter.py.
FROM python:3.11-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1 PORT=8002 HF_HUB_DISABLE_TELEMETRY=1

COPY indic/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY whisper/segmenter.py indic/engine.py indic/ctc.py indic/app.py ./

EXPOSE 8002
# Model files (about 2.5 GB) download on first start into ~/.cache/huggingface (a volume in docker-compose).
# The model is gated: pass HF_TOKEN from a Hugging Face account that accepted its terms.
CMD ["python", "app.py"]
