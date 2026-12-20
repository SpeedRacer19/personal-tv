# Credits

The same thanks and license notices are on the **Credits** page of the AI host's web UI (`http://<server>:8090/credits`).

| Project | Used for | License |
| --- | --- | --- |
| [SUB/WAVE](https://github.com/perminder-klair/subwave) by Parminder Klair | Design of the AI host (personas, LLM provider layer, template fallbacks). `ai-host/src/tts.ts` adapts its Piper wrapper (`controller/src/audio/piper.ts`) and `ai-host/Dockerfile` reuses its pinned Piper install block | MIT |
| [Tunarr](https://github.com/chrisbenincasa/tunarr) | Channel playout, filler lists, HDHomeRun tuner, XMLTV, web player. Runs as its own container, not modified | zlib |
| [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) run by [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) | Voices in the all-in-one (`:aio`) image | Apache-2.0 (model), MIT (kokoro-onnx) |
| [Piper](https://github.com/rhasspy/piper) and the `en_GB-alan-medium` voice | Built-in offline voice | MIT |
| [FFmpeg](https://ffmpeg.org) | Clip rendering | LGPL/GPL, runs as a separate program |
| [Vercel AI SDK](https://github.com/vercel/ai) | LLM calls | Apache-2.0 |
| [homescreen-hero](https://github.com/trentferguson/homescreen-hero) by Trent Ferguson | Visual design reference for the web UI (sidebar layout, flat cards, amber accent, section titles). Restyled from scratch in `ai-host/src/ui/`; no code or assets copied | MIT |
| [Lucide](https://lucide.dev) | Icon outlines in `ai-host/src/ui/shell.ts` | ISC |
| [Inter](https://rsms.me/inter/) and [Oxanium](https://github.com/sevmeyer/oxanium) | Web UI fonts, bundled in `ai-host/src/ui/fonts/` | SIL Open Font License 1.1 |
| [Bungee](https://github.com/djrrb/Bungee), [Anton](https://github.com/googlefonts/AntonFont), [Bangers](https://fonts.google.com/specimen/Bangers), [Pacifico](https://github.com/googlefonts/Pacifico), [Righteous](https://fonts.google.com/specimen/Righteous), [Poppins](https://github.com/itfoundry/Poppins), [Cinzel](https://github.com/NDISCOVER/Cinzel), [Abril Fatface](https://fonts.google.com/specimen/Abril+Fatface), [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) | Fake commercial artwork, bundled in `ai-host/src/adfonts/` (from the google/fonts repository) | SIL Open Font License 1.1 |
| [Bebas Neue](https://github.com/dharmatype/Bebas-Neue) by Dharma Type | Channel logo lettering, bundled in `ai-host/src/logos/fonts/` (license alongside) | SIL Open Font License 1.1 |
| [resvg-js](https://github.com/thx/resvg-js) | Renders channel logos and the fake commercial scenes (SVG to PNG) | MPL-2.0, unmodified npm package |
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

## Lucide license notice

The icon outlines in `ai-host/src/ui/shell.ts` come from Lucide:

> ISC License
>
> Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
>
> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
