# Tool image: runs the extractor, the tests and the linters.
# Like the "utility" container in pandaria_5.4.8_docker it only runs on demand
# (`docker compose run --rm extractor ...`), never as a long-lived service.
FROM python:3.15-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/srv \
    MYPY_CACHE_DIR=/tmp/mypy_cache \
    RUFF_CACHE_DIR=/tmp/ruff_cache

COPY requirements.txt requirements-dev.txt /tmp/
RUN pip install --no-cache-dir --only-binary=:all: \
        -r /tmp/requirements.txt \
        -r /tmp/requirements-dev.txt

WORKDIR /srv
CMD ["python3.15", "-m", "extractor.main"]
