# Containerized runtime for Railway.
#
# Python is kept in sync with .github/workflows/main.yml. Dependencies are
# currently range-based in requirements.txt; this image therefore does not
# yet guarantee byte-for-byte reproducible dependency resolution.
#
# Why this exists: Nixpacks was intermittently producing a broken virtualenv
# whose Python symlink was dead, so the container crashed at start with
#   /app/.venv/bin/gunicorn: cannot execute: required file not found
# A plain Docker image installs gunicorn to /usr/local/bin with a valid
# interpreter, so that class of failure cannot occur. Running it via
# `python -m gunicorn` is belt-and-suspenders — it never touches a console
# script shebang at all.

FROM node:22-bookworm-slim AS companion
WORKDIR /build/extension-companion

COPY extension-companion/package.json extension-companion/package-lock.json ./
RUN npm ci --ignore-scripts

COPY extension-companion/src ./src
COPY extension-companion/build.mjs extension-companion/package.mjs \
    extension-companion/popup.html \
    extension-companion/manifest.json \
    extension-companion/beta-public-key.txt \
    extension-companion/tsconfig.json ./

COPY extension/icons /build/extension/icons

RUN INTELLIPLAN_EXTENSION_PUBLIC_KEY=$(cat beta-public-key.txt) \
    npm run package

RUN cp artifacts/*.zip /companion.zip

FROM python:3.13-slim AS overlay
WORKDIR /build
ADD --checksum=sha256:c9974747ee3feeb338be107d431eb7e53d4a3f37a6fd9af85f7ae554cd9385b8 https://github.com/electron/electron/releases/download/v43.8.4/electron-v43.8.4-win32-x64.zip runtime.zip
RUN apt-get update && apt-get install -y --no-install-recommends nsis && rm -rf /var/lib/apt/lists/*
COPY scripts/build_overlay_beta.py scripts/overlay.nsi ./
COPY desktop/src desktop/src
COPY desktop/package.json desktop/
COPY static/icons/icon-512.png static/icons/favicon.ico static/icons/
RUN python build_overlay_beta.py runtime.zip desktop /overlay-win.exe

FROM python:3.13-slim

# The *_NUM_THREADS caps: numpy's OpenBLAS spawns a thread per host CPU at
# import, and in a container that multiplies across gunicorn workers.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OPENBLAS_NUM_THREADS=1 \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1

WORKDIR /app

# Install dependencies first so this layer caches across source-only changes.
# Every requirement ships a manylinux wheel, so no build toolchain is needed.
COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

# Application source.
COPY . .
COPY --from=companion /companion.zip /opt/companion.zip
COPY --from=overlay /overlay-win.exe /opt/overlay-win.exe

# Runtime-writable dirs (excluded from the build context) that the app may
# write to for uploads and filesystem sessions.
RUN mkdir -p instance uploads

# Railway injects $PORT at runtime; default keeps `docker run` working locally.
ENV PORT=8080
EXPOSE 8080

# Exec form — no shell needed. gunicorn.conf.py reads $PORT in Python, so the
# start command carries no "$PORT" that could reach gunicorn unexpanded.
CMD ["python", "-m", "gunicorn", "App:app", "-c", "gunicorn.conf.py"]
