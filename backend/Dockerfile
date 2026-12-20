# Rawlate backend
# CPU: docker build --build-arg TORCH_VARIANT=cpu -t rawlate-backend .
# GPU: docker build -t rawlate-backend .
#
# The server runs as the unprivileged user "rawlate": entrypoint.py starts as
# root, hands the storage, model and database folders to that user (volumes
# written by older root containers included), then drops root. If it cannot,
# it keeps running as root and logs why. RAWLATE_RUN_AS_ROOT=1 skips the switch.
#
# FORWARDED_ALLOW_IPS decides which proxies may give the client address in
# X-Forwarded-For (used by the wrong-key limit). It is unset here, so uvicorn
# trusts 127.0.0.1 only and clients cannot pick their own address. On Railway
# entrypoint.py sets it to "*", because every request comes through Railway's
# proxy. Behind another proxy, set it yourself.
#
# The engine (zyddnys/manga-image-translator) is fetched at the commit pinned
# by the backend/engine submodule, so the image also builds on hosts that do
# not check out git submodules (e.g. Railway). Keep ENGINE_REF in sync with
# `git ls-tree HEAD backend/engine` (and in app/pipeline/modal_engine.py) when the submodule is updated.
FROM python:3.13-slim

ARG TORCH_VARIANT=cuda
ARG ENGINE_REPO=https://github.com/zyddnys/manga-image-translator.git
ARG ENGINE_REF=89d7a8ead7fc6f9b21236a6c51d3854ccfe0acbf
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_DISABLE_XET=1

# Build and OpenCV deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends git build-essential libgl1 libglib2.0-0 curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Engine source at the pinned commit
RUN git init -q engine \
    && git -C engine remote add origin "$ENGINE_REPO" \
    && git -C engine fetch -q --depth 1 origin "$ENGINE_REF" \
    && git -C engine checkout -q FETCH_HEAD \
    && rm -rf engine/.git

RUN if [ "$TORCH_VARIANT" = "cpu" ]; then \
        pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu; \
    fi \
    && pip install -r engine/requirements.txt

COPY requirements.txt requirements.txt
RUN pip install -r requirements.txt

COPY app/ app/
COPY fonts/ fonts/
COPY entrypoint.py entrypoint.py
# App user; it owns only the folders the app writes. Bytecode is compiled
# now because the user cannot write __pycache__ next to the code.
RUN useradd --system --create-home --home-dir /home/rawlate --user-group rawlate \
    && mkdir -p storage engine/models engine/result \
    && chown rawlate:rawlate storage engine/models engine/result \
    && (python -m compileall -q app engine > /dev/null || true)

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD curl -fsS http://localhost:8000/health || exit 1
ENTRYPOINT ["python", "/app/entrypoint.py"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
