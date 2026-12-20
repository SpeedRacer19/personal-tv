# Credits

| Project | Used for | License |
| --- | --- | --- |
| [SUB/WAVE](https://github.com/perminder-klair/subwave) by Parminder Klair | Design of the AI host (personas, LLM provider layer, template fallbacks). `ai-host/src/tts.ts` adapts its Piper wrapper (`controller/src/audio/piper.ts`) and `ai-host/Dockerfile` reuses its pinned Piper install block | MIT |
| [Tunarr](https://github.com/chrisbenincasa/tunarr) | Channel playout, filler lists, HDHomeRun tuner, XMLTV, web player. Runs as its own container, not modified | zlib |
| [Piper](https://github.com/rhasspy/piper) and the `en_GB-alan-medium` voice | Built-in offline voice | MIT |
| [FFmpeg](https://ffmpeg.org) | Clip rendering | LGPL/GPL, runs as a separate program |
| [Vercel AI SDK](https://github.com/vercel/ai) | LLM calls | Apache-2.0 |
| [DejaVu fonts](https://dejavu-fonts.github.io) | On-screen text | Free license (Bitstream Vera derivative) |

## SUB/WAVE license notice

The parts adapted from SUB/WAVE are used under its MIT license:

> MIT License
>
> Copyright (c) 2026 Parminder Klair
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
