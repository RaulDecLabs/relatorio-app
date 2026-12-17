FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    TZ=America/Sao_Paulo

WORKDIR /srv

COPY agente/requirements.txt ./requirements.txt
RUN pip install -r requirements.txt

COPY agente/app ./app

EXPOSE 8000
# Várias threads: cada resposta do chat fica aberta em streaming enquanto o agente consulta os dados.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
