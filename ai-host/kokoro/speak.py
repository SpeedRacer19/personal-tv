"""Kokoro speech worker for the all-in-one image.

Reads one JSON job on stdin:
  {"out": "/path/file.wav",
   "chunks": [{"text": "...", "voice": "am_michael", "speed": 1.0,
               "lang": "en-us", "pause": 0.38}, ...]}
and writes a 24 kHz mono 16-bit WAV with each chunk's pause after it.

Uses kokoro-onnx (MIT) with the Kokoro v1.0 int8 model, the same engine
Sub/Wave runs in-process. Paths come from KOKORO_MODEL and KOKORO_VOICES_FILE.
Prints one JSON line with the duration so the caller can log it.
"""

import json
import os
import sys
import wave

import numpy as np
from kokoro_onnx import Kokoro


def main() -> int:
    job = json.load(sys.stdin)
    chunks = job.get("chunks") or []
    out = job["out"]
    if not chunks:
        print("no text to speak", file=sys.stderr)
        return 2

    kokoro = Kokoro(
        os.environ.get("KOKORO_MODEL", "/opt/kokoro/kokoro-v1.0.int8.onnx"),
        os.environ.get("KOKORO_VOICES_FILE", "/opt/kokoro/voices-v1.0.bin"),
    )
    voices = set(kokoro.get_voices())

    rate = 24000
    pieces = []
    for c in chunks:
        text = str(c.get("text", "")).strip()
        if not text:
            continue
        voice = c.get("voice") or "af_heart"
        if voice not in voices:
            print(f"unknown Kokoro voice {voice!r}; using af_heart", file=sys.stderr)
            voice = "af_heart"
        speed = min(max(float(c.get("speed") or 1.0), 0.5), 2.0)
        lang = c.get("lang") or ("en-gb" if voice.startswith("b") else "en-us")
        samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
        pieces.append(np.asarray(samples, dtype=np.float32))
        pause = float(c.get("pause") or 0)
        if pause > 0:
            pieces.append(np.zeros(int(rate * pause), dtype=np.float32))

    if not pieces:
        print("no text to speak", file=sys.stderr)
        return 2
    audio = np.concatenate(pieces)
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    print(json.dumps({"out": out, "seconds": round(len(pcm) / rate, 2)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
