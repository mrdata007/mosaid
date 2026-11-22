FROM python:3.12-slim
WORKDIR /service
COPY pyproject.toml app.py adapters.py publication.py ./
COPY procurement procurement
COPY documents documents
COPY erp_core erp_core
COPY fiscal fiscal
RUN pip install --no-cache-dir .
USER 65534:65534
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
