# AI host for the personal TV station: Node + FFmpeg + the Piper voice.
FROM node:22-bookworm-slim

# ffmpeg: renders clips. fonts-dejavu: on-screen text. wget/ca-certificates: Piper download.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-dejavu-core wget ca-certificates tar tini \
    && rm -rf /var/lib/apt/lists/*

ARG WGET_RETRY="--tries=5 --retry-connrefused --waitretry=10 --timeout=60 --retry-on-http-error=429,500,502,503,504"

# --- Piper (default TTS, CPU-only) -------------------------------------------
# Same pinned binary, voice revision and checksums as Sub/Wave's
# docker/Dockerfile.controller: upstream retrains voices in place, and a newer
# en_GB-alan-medium needs a newer Piper than this binary. One line is spoken at
# build time so a voice that cannot load fails the build, not the station.
# Set INSTALL_PIPER=false to skip it (then use TTS_ENGINE=openai or none).
ARG INSTALL_PIPER=true
ARG PIPER_VERSION=2023.11.14-2
ARG PIPER_VOICES_REV=a2a2ad2739cb8a08e4fca97d6d08cd635d8333b7
ARG PIPER_VOICE_SHA256=0a309668932205e762801f1efc2736cd4b0120329622adf62be09e56339d3330
ARG PIPER_VOICE_CONFIG_SHA256=c0f0d124e5895c00e7c03b35dcc8287f319a6998a365b182deb5c8e752ee8c1e
ARG TARGETARCH
RUN if [ "$INSTALL_PIPER" = "true" ]; then \
      cd /tmp && \
      case "${TARGETARCH}" in \
        amd64|"") piper_arch=x86_64 ;; \
        arm64)    piper_arch=aarch64 ;; \
        *) echo "unsupported TARGETARCH=${TARGETARCH} for Piper" >&2; exit 1 ;; \
      esac && \
      wget -q ${WGET_RETRY} https://github.com/rhasspy/piper/releases/download/${PIPER_VERSION}/piper_linux_${piper_arch}.tar.gz && \
      tar -xzf piper_linux_${piper_arch}.tar.gz -C /opt && \
      ln -s /opt/piper/piper /usr/local/bin/piper && \
      rm piper_linux_${piper_arch}.tar.gz && \
      mkdir -p /opt/piper/voices && \
      wget -q ${WGET_RETRY} -O /opt/piper/voices/en_GB-alan-medium.onnx \
        https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/en/en_GB/alan/medium/en_GB-alan-medium.onnx && \
      wget -q ${WGET_RETRY} -O /opt/piper/voices/en_GB-alan-medium.onnx.json \
        https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/en/en_GB/alan/medium/en_GB-alan-medium.onnx.json && \
      echo "${PIPER_VOICE_SHA256}  /opt/piper/voices/en_GB-alan-medium.onnx" | sha256sum -c - && \
      echo "${PIPER_VOICE_CONFIG_SHA256}  /opt/piper/voices/en_GB-alan-medium.onnx.json" | sha256sum -c - && \
      echo "You are watching your own station" | piper \
        --model /opt/piper/voices/en_GB-alan-medium.onnx \
        --config /opt/piper/voices/en_GB-alan-medium.onnx.json \
        --output_file /tmp/piper-smoke.wav && \
      test -s /tmp/piper-smoke.wav && rm /tmp/piper-smoke.wav; \
    fi

# --- Kokoro (all-in-one image only) -------------------------------------------
# INSTALL_KOKORO=true builds the :aio image: Kokoro v1.0 (int8, ~92 MB model +
# 28 MB voices) run by kokoro-onnx in a Python venv, the same engine Sub/Wave
# runs in-process. Adds roughly 300 MB. Pinned versions and checksums; one
# sentence is spoken at build time so a broken install fails the build.
ARG INSTALL_KOKORO=false
ARG KOKORO_ONNX_VERSION=0.6.1
ARG KOKORO_MODEL_RELEASE=model-files-v1.0
ARG KOKORO_MODEL_SHA256=6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb
ARG KOKORO_VOICES_SHA256=bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d
COPY kokoro /app/kokoro
RUN if [ "$INSTALL_KOKORO" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && \
      rm -rf /var/lib/apt/lists/* && \
      python3 -m venv /opt/kokoro/venv && \
      /opt/kokoro/venv/bin/pip install --no-cache-dir "kokoro-onnx==${KOKORO_ONNX_VERSION}" && \
      base=https://github.com/thewh1teagle/kokoro-onnx/releases/download/${KOKORO_MODEL_RELEASE} && \
      wget -q ${WGET_RETRY} -O /opt/kokoro/kokoro-v1.0.int8.onnx $base/kokoro-v1.0.int8.onnx && \
      wget -q ${WGET_RETRY} -O /opt/kokoro/voices-v1.0.bin $base/voices-v1.0.bin && \
      echo "${KOKORO_MODEL_SHA256}  /opt/kokoro/kokoro-v1.0.int8.onnx" | sha256sum -c - && \
      echo "${KOKORO_VOICES_SHA256}  /opt/kokoro/voices-v1.0.bin" | sha256sum -c - && \
      echo '{"out":"/tmp/kokoro-smoke.wav","chunks":[{"text":"You are watching your own station.","voice":"am_michael"}]}' \
        | /opt/kokoro/venv/bin/python -I /app/kokoro/speak.py && \
      test -s /tmp/kokoro-smoke.wav && rm /tmp/kokoro-smoke.wav; \
    fi
# The aio image speaks with Kokoro unless TTS_ENGINE says otherwise.
ARG DEFAULT_TTS_ENGINE=piper
ENV TTS_ENGINE=${DEFAULT_TTS_ENGINE}

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src

ENV NODE_ENV=production \
    CLIPS_DIR=/clips \
    PORT=8090
VOLUME ["/clips"]
EXPOSE 8090
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8090)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
# supervisor.mjs restarts the service in place after the setup wizard saves.
CMD ["node", "src/supervisor.mjs"]
