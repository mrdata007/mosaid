# Dependencies come from requirements.txt (a pinned, hashed lock; it is named requirements.txt so Trivy reads it; how to regenerate: README.md), the service itself on top.
FROM public.ecr.aws/docker/library/python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
WORKDIR /service
COPY requirements.txt pyproject.toml app.py adapters.py publication.py timecheck.py ./
COPY procurement procurement
COPY documents documents
COPY erp_core erp_core
COPY fiscal fiscal
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-fra tesseract-ocr-ara antiword \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir --require-hashes -r requirements.txt \
    && pip install --no-cache-dir --no-deps .
# Import the installed wheel even when files in the build context are owner-readable only.
WORKDIR /app
USER 65534:65534
# R12 (tender agent spec): zoneinfo reads ONLY the pinned tzdata package (not the base image's older system files),
# and the service refuses to start unless it knows Casablanca = UTC+0 since 2026-09-20 (CI runs `python -m timecheck` on this image).
ENV PYTHONTZPATH=
CMD ["sh", "-c", "python -m timecheck && exec uvicorn app:app --host 0.0.0.0 --port 8000"]
