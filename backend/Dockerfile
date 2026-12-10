# Backend Panelingo (FastAPI + manga-image-translator).
# Build dari folder backend/ setelah submodule di-clone:  git submodule update --init
#   CPU:  docker build --build-arg TORCH_VARIANT=cpu -t panelingo-backend .
#   GPU:  docker build -t panelingo-backend .   (torch dari PyPI sudah versi CUDA)
FROM python:3.13-slim

ARG TORCH_VARIANT=cuda
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_DISABLE_XET=1

# git + compiler: pydensecrf dibangun dari source. libgl/libglib: OpenCV.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git build-essential libgl1 libglib2.0-0 curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY engine/requirements.txt engine/requirements.txt
RUN if [ "$TORCH_VARIANT" = "cpu" ]; then \
        pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu; \
    fi \
    && pip install -r engine/requirements.txt

COPY requirements.txt requirements.txt
RUN pip install -r requirements.txt

COPY engine/ engine/
COPY app/ app/
COPY scripts/ scripts/
RUN mkdir -p storage fonts

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD curl -fsS http://localhost:8000/health || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
