# Flask API served by gunicorn. Source is mounted from the host by
# docker-compose.yml, so code changes only need `make restart`.
FROM python:3.15-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/srv

COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --only-binary=:all: -r /tmp/requirements.txt

WORKDIR /srv
USER nobody

# One worker keeps startup checks, migrations and the change watchers in a
# single process. Threads serve requests; each open SSE stream holds one.
CMD ["gunicorn", \
     "--bind", "0.0.0.0:8000", \
     "--worker-class", "gthread", \
     "--workers", "1", \
     "--threads", "32", \
     "--graceful-timeout", "5", \
     "--no-control-socket", \
     "--access-logfile", "-", \
     "app.main:create_app()"]
