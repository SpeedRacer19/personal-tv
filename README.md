# Personal TV

A self-hosted TV station built from your own movies and shows. [Tunarr](https://github.com/chrisbenincasa/tunarr) turns your Plex, Jellyfin or NAS library into live channels with a guide. The **AI host** in this repo keeps those channels' breaks stocked with short station IDs, promos for what's coming up, and gently absurd fake commercials, written by an LLM (or templates), voiced by a TTS engine and rendered to video with FFmpeg.

The AI host is modeled on [SUB/WAVE](https://github.com/perminder-klair/subwave), the personal AI radio station: same idea of a persona-driven host, a pluggable LLM, an offline Piper voice, and templates when no model is set. See [CREDITS.md](CREDITS.md).

```
 Plex / Jellyfin / NAS ──▶ Tunarr ──▶ Plex Live TV, Jellyfin Live TV, web player, M3U
                             ▲
             filler lists    │ scans ./data/clips
                             │
                   AI host ──┘  LLM writes · TTS voices · FFmpeg renders
                      ▲
                      └── reads Tunarr's guide for promos
```

## Install

You need three things on your network:

1. **A media server** with your movies and shows: Plex (Plex Pass is needed for Live TV) or Jellyfin.
2. **[Tunarr](https://github.com/chrisbenincasa/tunarr)**, which turns that library into live channels with a guide.
3. **The Personal TV AI host** from this repo (port 8090). It programs the channels and makes the breaks.

The AI host comes in two images with the same features. Pick by voice:

| Image | Tag | Voices built in | Pick it if |
| --- | --- | --- | --- |
| Lite | `:latest` | Piper (plain) | You already run Sub/Wave or a Kokoro-FastAPI server, or voices don't matter much |
| All-in-one | `:aio` | Kokoro (natural) and Piper | You want good voices with nothing else to install (about 300 MB larger) |

### Unraid

1. **Install Tunarr** from Community Apps.
   - Map your media share **read-only at the same container path Plex uses** (for example `/mnt/user/media` → `/media`), so Tunarr reads files straight off the array.
   - Add a path for the clips: container `/clips`, host `/mnt/user/appdata/personal-tv/clips`, access **Read Only**.
   - Give Tunarr a RAM transcode folder. In **Extra Parameters** (Advanced View) add
     `--mount type=tmpfs,destination=/transcode,tmpfs-size=4G,tmpfs-mode=1777`
     and later, in Tunarr, set **Settings → FFmpeg → Transcode Path** to `/transcode`. Keep `tmpfs-mode=1777`: without it the folder comes back owned by root after a restart and **every channel stops playing** (`EACCES` in Tunarr's log). This also keeps streaming from hammering your cache drive.
   - Intel or AMD GPU: pass `/dev/dri` as a device. NVIDIA: the Nvidia Driver plugin and the template's GPU variables.
   - If port 8000 is taken, map a different host port (say 8010). Containers on the same custom network still use 8000.
2. **Install the AI host:** search Community Apps for **Personal TV AI host** (lite) or **Personal TV AI host AIO**. Until the listing is live, copy [unraid/personal-tv-ai-host.xml](unraid/personal-tv-ai-host.xml) or [unraid/personal-tv-ai-host-aio.xml](unraid/personal-tv-ai-host-aio.xml) to the flash drive at `config/plugins/dockerMan/templates-user/my-personal-tv-ai-host.xml` (over SMB: `\\<server>\flash\config\plugins\dockerMan\templates-user\`), then Docker → **Add Container** → pick it.
   The only fields you need are the port (8090) and the clips folder (`/mnt/user/appdata/personal-tv/clips`, the same host folder Tunarr has). Everything else is set in the setup wizard. Tip: put both containers on the same custom Docker network (Network Type: your custom network) so the AI host can reach Tunarr by name.
3. **Open the WebUI** (`http://<unraid-ip>:8090`). The setup wizard opens. See [First-run setup](#first-run-setup).

### Docker Compose (any Linux box or NAS)

```bash
git clone https://github.com/SpeedRacer19/personal-tv && cd personal-tv
cp .env.example .env              # set TZ and MEDIA_DIR; the rest can wait for the wizard
docker compose --profile tunarr up -d --build    # AI host + Tunarr
```

- Already running Tunarr elsewhere? Leave off `--profile tunarr`, and make sure that Tunarr mounts the same clips folder (`CLIPS_HOST_DIR`, default `./data/clips`) read-only, at the path you'll enter as "Clips folder inside Tunarr" (default `/clips`).
- The compose file's Tunarr has a RAM transcode folder at `/transcode` (`mode=1777`); set Tunarr's **Settings → FFmpeg → Transcode Path** to `/transcode` to use it.
- Want a local AI model too? `docker compose --profile ollama up -d`, then `docker compose exec ollama ollama pull llama3.2`.
- `INSTALL_KOKORO=true` in `.env` builds the all-in-one image with Kokoro voices.

Then open `http://<server>:8090`. Tunarr is at `http://<server>:8000`.

## First-run setup

The first time you open the AI host's web page it starts a short wizard (also under **Setup** in the sidebar at any time):

1. **Station.** Name, tagline, announcer, time zone, and how the announcer talks.
2. **Tunarr.** Two addresses, because containers and TVs see the network differently:
   - *Tunarr address from this container*: `http://Tunarr:8000` on a shared custom network, otherwise `http://SERVER-IP:PORT`.
   - *Tunarr address your TVs use*: the LAN address you open Tunarr with, like `http://192.168.1.10:8010`. Logos and the guide links use it.
   - **Test connection** shows Tunarr's version, its channels and media sources, or says what's wrong (name doesn't resolve, wrong port, login needed).
3. **Watching.** Step-by-step instructions for Plex, Jellyfin or a plain web link, filled in with your real addresses. Optionally your Plex address and token, for the [health check](#health-check).
4. **Voice.** Kokoro (all-in-one image), Piper, a Sub/Wave station or an OpenAI-compatible speech server. **Play a sample** speaks a station ID with exactly that engine.
5. **AI writer.** None (built-in scripts), Ollama, OpenAI or any OpenAI-compatible server (LM Studio, LocalAI, vLLM...), or Anthropic. **Test the writer** asks for one line, and token limits for paid APIs are set here too.
6. **Finish.** Save, and the service restarts itself in a few seconds with the new settings. Then run the health check and program your first channel.

What the wizard saves goes to `settings.json` in the clips folder (readable by the container only, since it can hold API keys) and wins over the container's environment variables. Only the values you changed are saved, so later edits to the Unraid template or `.env` still apply to everything else. **Skip setup** keeps the container settings; **Use container settings only** on the last step forgets everything saved in the wizard.

### Health check

The **System** page runs a health check (`/system#health`) for the problems that most often take a station off the air, such as a transcode folder Tunarr can't write to or Plex losing track of the Tunarr tuner, and says how to fix each one.

## Tunarr setup

1. **Add your media.** In Tunarr open **Settings → Media Sources** and add your Plex or Jellyfin server. Use its LAN address (`http://192.168.1.10:32400`); a public hostname may not resolve inside the container.
2. **Create channels**, with **Channels → New** or the auto-create presets. Then give each a mood in the AI host's **Programmer** page, or schedule it by hand in Tunarr.
3. **Breaks.** The AI host registers its clips in Tunarr itself (a local source called **AI Host Clips** and three filler lists). Don't add the clip folders by hand. In a channel's **Filler** (or Flex) settings, add the **AI Host** filler lists. For hand-built time-slot schedules:
   - **Head** or **Pre**: station IDs before shows.
   - **Mid**: commercial breaks inside shows. Set the interval (for example every 15 minutes) and a break length (1–2 minutes). This is where you keep commercials *limited*.
   - **Post** or **Fallback**: promos and leftover time.
   Tunarr picks filler as the channel plays, so new clips join the rotation without rebuilding schedules.
4. **Metadata timing.** Tunarr syncs Plex libraries every 6 hours by default. After Kometa adds labels or collections, run a library sync in Tunarr (or wait).

## Watch it

**Plex (Live TV & DVR, needs Plex Pass)**
1. Plex → **Settings → Live TV & DVR → Set up Plex DVR**.
2. Plex won't find Tunarr on its own. Choose **"Don't see your HDHomeRun device? Enter its network address manually"** and type your server's `IP:PORT` for Tunarr (for example `192.168.1.10:8000`). Use the IP, not `localhost` or a container name.
3. For the guide pick **XMLTV** and enter `http://<server-ip>:<port>/api/xmltv.xml`.
4. **The Plex Windows desktop app can't play Tunarr Live TV** ([tunarr#718](https://github.com/chrisbenincasa/tunarr/issues/718)). Use Plex Web in a browser on a PC; TV and mobile apps work.
5. If you change Tunarr's address or port later, **remove the DVR in Plex and add it again**: Plex caches the stream addresses.
6. A movie that won't start (Tunarr logs "No media streams passed for version") has no stream info in Plex yet: run **Analyze** on it in Plex, then rescan the library in Tunarr.

**Jellyfin.** Dashboard → Live TV → Tuner Devices → add an **M3U Tuner** with `http://<server-ip>:<port>/api/channels.m3u` (an HDHomeRun tuner at `http://<server-ip>:<port>` also works), then add an **XMLTV** guide provider with `http://<server-ip>:<port>/api/xmltv.xml`. Jellyfin has had less testing here than Plex.

**Plain web link.** Open `http://<server-ip>:<port>/web/guide` and play any channel in the browser. IPTV players (VLC, TiviMate...) can use `http://<server-ip>:<port>/api/channels.m3u` with the XMLTV guide above.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Every channel stopped after a Tunarr restart, `EACCES` / `mkdir` errors | The tmpfs transcode folder came back owned by root. Add `tmpfs-mode=1777` to the `--mount` in Extra Parameters (quick fix until then: `docker exec -u 0 Tunarr chmod 1777 /transcode`). |
| Plex shows channels but they won't play | Plex Windows app (use Plex Web), or Plex is using an old Tunarr address (remove and re-add the DVR). |
| Setup's Tunarr test says the name doesn't resolve | The two containers aren't on the same custom network. Use `http://SERVER-IP:PORT` instead of the container name. |
| Connection refused to Tunarr | Inside a shared network use Tunarr's own port (8000), not the host port you mapped. |
| Logos don't show on the TV | "Tunarr address your TVs use" must be a LAN IP or hostname, not `http://Tunarr:8000`. Then Plex → Live TV & DVR → Refresh Guide. |
| Clips never appear in Tunarr | Tunarr must mount the same host clips folder, and "Clips folder inside Tunarr" must be its path there. |

## What the AI host makes

With the defaults (no AI writer, Piper voice) everything runs offline. Within a minute the AI host makes its first clips, creates a local media source called **AI Host Clips** in Tunarr, and keeps three filler lists up to date:

| Filler list | What's in it | Length |
| --- | --- | --- |
| AI Host · Station IDs | "You're watching Personal TV" idents | 5–12 s |
| AI Host · Promos | "Tonight at 8:00 PM on channel 5: Heat" | 8–20 s |
| AI Host · Fake Commercials | Invented products from invented brands | up to `MAX_COMMERCIAL_SECONDS` (30 s) |

Promos only cover programmes at least an hour away, and each one is deleted (and dropped from its filler list) before its show starts, so a promo never airs after the fact. Promos for one channel can air on any channel that uses the list, like real cross-promotion.

What the clips look like (watch them all at `http://<server>:8090/clips`):

- **Station IDs**: station name, tagline, a drifting backdrop of an upcoming title, and an "UP NEXT" ticker with times and channel numbers.
- **Promos**: the title's poster slides in over its backdrop, with "COMING UP", the air time and a `CH 5 · ACTION MOVIES` bug.
- **Fake commercials**: one designed scene per line of the ad, each caption on screen while its line is spoken, with transitions, a voice and a music bed per look. Seven looks: 80s toy / cereal (chrome logo, laser grid, starbursts, VHS wobble), late-night infomercial (black-and-white "there has to be a better way", check marks, flashing price burst, CALL NOW bar), pharmaceutical (pastels, side effects crawl), luxury (black and gold, letterbox, film grain), tech launch (white, minimal), local business (rainbow WordArt, camcorder fuzz) and injury lawyer (navy and gold, giant phone number). Fonts are bundled, so they look the same on every server.

### Clip styles

The **Clip styles** page (`/styles`) decides what the host makes. Each style is a kind of clip with a writing brief, a look, a voice and how often it comes up. Built in: 80s toy commercial, sugary cereal, infomercial, pharmaceutical, luxury, tech launch, local business, injury lawyer and car dealership (off), plus two station ID tones and a promo tone. You can:

- switch styles on and off and set how often each one airs,
- rewrite a style's brief (the kind of ad, its era, its tropes and the joke) and give it ideas to riff on,
- add your own styles (say, "90s phone hotline" or "monster truck rally") and pick a look and voice for them,
- set house rules for every ad (for example "keep it PG") and the ad length,
- press **Write a sample** to read a script, or **Make a test clip** to render one right away,
- press **Replace all fake commercials now** to clear the old ones and make new ones in the current styles.

The writer is told to start from something true (a real annoyance or a real ad cliche), add one absurd twist, play it completely straight in the genre's own voice, and be specific rather than random, so the ads are silly enough not to be believed but close enough to the real thing to be funny. Edits are saved in `clip-styles.json` in the clips folder. With no LLM, each built-in style has its own set of written ads.
- Music sits under the voice and ducks while the host speaks. If an OpenAI-compatible voice fails (bad or missing key), the built-in Piper voice takes over, so clips are never silent.

## Ratings and themes (kids, horror, holiday...)

Plex and Jellyfin stay the source of truth for metadata; Tunarr copies it on each library scan and builds channels from **saved searches (Smart Collections)** assigned to schedule slots. Checked against Tunarr's search code, these filters exist:

| You want | Tunarr filter | Comes from |
| --- | --- | --- |
| Movies at or under a rating | `rating IN ["G", "PG", "PG-13"]` | Plex/Jellyfin content rating |
| A genre | `genre = "Horror"`, or `show_genre = "Animation"` for episodes of matching series | Plex/Jellyfin genres |
| A collection or label | `tags = "Christmas Movies"`, `show_tags = "Holiday Specials"` | Plex/Jellyfin collections and Plex labels |
| An era | `release_year between [1980, 1989]` | release year |
| Studio, actor, director | `studio = "Pixar"`, `actor = "..."`, `director = "..."` | Plex/Jellyfin |

Two limits to plan around:

- **TV episodes carry no content rating in Tunarr** (the rating comes through for movies and shows, but there is no `show_rating` filter). For a kids-safe TV channel, put a label such as `Kids Safe` on the shows and filter with `show_tags = "Kids Safe"`.
- **Themes like "holiday" aren't genres.** Use collections or labels for them.

[Kometa](https://kometa.wiki) fits here: it builds Plex collections and labels from IMDb, TMDb, TVDB, Trakt and Letterboxd lists (for example a Christmas collection, or a `Kids Safe` label on everything rated G/PG/TV-Y/TV-G). Tunarr imports each collection as a tag on the next scan, and the saved search picks up new items on the next schedule generation, so the channel "sticks" as your library grows. Kometa isn't part of this compose file yet.

## AI programmer: channels with a mood

Like SUB/WAVE picking the next song to fit the vibe, the AI host can program whole channels. Open **`http://<server>:8090/`** (the AI host's WebUI on Unraid). Every Tunarr channel is listed. For one channel:

1. Write a **mood** in plain words, e.g. *"late night dread: slow-burn horror and paranoid thrillers, 70s and 80s, no comedy"* or *"cozy Sunday: warm comedies and gentle adventures"*.
2. **Decades and genres named in the mood are rules** (on by default): *"80's comedy films"* only airs 1980–1989 comedies, and *"no horror"* keeps horror out. Softer words (*cozy*, *classic*, *late night*) only steer the picks. The preview shows which words became rules. If too few titles fit, the lineup is shorter and Tunarr repeats it rather than adding off-mood titles.
3. Set any other **rules**: highest rating, genres to include or never include, Plex/Jellyfin **labels or collections** to require or exclude (this is where Kometa's work plugs in), years, length, libraries. Rules are enforced in code and never broken, even by the AI.
4. Pick the **order** (*Flow* chains each film into one that fits after it; or release year, title, shuffle), where movies **start** (half hours by default), and how often it **rebuilds** (daily at 04:00 by default, weekly, or only by hand).
5. **Preview** shows exactly what would air, with times. **Rebuild now** (tick the box first) writes it into Tunarr straight away. Tick **Programmer manages this channel** and Save to have it rebuilt on schedule; the first build happens within a few minutes.

What it does in Tunarr: it reads the movies and shows Tunarr already imported from Plex/Jellyfin (genre, year, content rating, labels/collections, summary), chooses enough for the build length (48 hours for daily rebuilds, 8 days for weekly, so the channel never runs dry), orders them, and saves them as the channel's programming with Tunarr's API. The guide in Tunarr, Plex and Jellyfin updates as for any edit. It avoids repeating a film aired in the last 7 days (adjustable) when the library allows.

- **Breaks.** With "Movies start on: half hours", the time between a movie's end and the next half hour is a flex gap. Tunarr fills flex from the channel's filler, so in Tunarr open the channel → **Filler** (or Flex) and add the **AI Host** filler lists. That is where the station IDs, promos and fake ads air. Choose "No breaks" to run movies back to back.
- **It replaces the channel's lineup.** A channel the programmer manages should be programmed only by it: a time-slot schedule built in Tunarr is overwritten. Channels you don't switch on are never touched.
- **Without an AI key** (`LLM_PROVIDER=none`) a built-in programmer reads the mood with a vocabulary of genres, eras ("80s", "classic"), seasons ("christmas") and "no …" phrases, scores every film, and chains them by shared genres, labels and era. **With an LLM** (local or cloud), the built-in programmer first narrows the library to films that pass the rules, then the model picks and orders them like a programming director and says why for each one; its answer is checked against that list.
- **TV shows.** Set **Airs** to *TV shows* or *Movies and TV shows*. A show airs its next episodes in order as a block (about **Show block** minutes, 60 by default, so two half-hour sitcom episodes), each episode starting on its own mark, with breaks between. The programmer remembers the last episode that actually aired and picks up after it at the next rebuild, wrapping to the start at the end; specials (season 0) are skipped. Rules use the show's metadata: its content rating (TV-PG, TV-14 … on the same ladder as film ratings), genres and collections, with episode labels added.
- **Host intros.** With **Host introduces each feature** on (the default), each time a lineup is written the host records a short voiced card for every feature that airs before the next scheduled rebuild (later features are a spare that the rebuild replaces before they air; `PROGRAMMER_INTROS_PER_BUILD` can cap it): *"Tonight at 8:00 PM: from 1979, Ridley Scott's Alien, starring Sigourney Weaver and Tom Skerritt."* Trivia comes only from your Plex/Jellyfin metadata (year, director, cast, studio, rating, runtime, summary), and with an LLM the host writes it in its persona without making anything up. Each intro goes at the very end of the break before its feature, so the feature still starts on its mark. Intros are written to `intros/` in the clips folder, scanned into Tunarr, and deleted when the channel is rebuilt. They share the promos' look: the title's backdrop and poster from Tunarr, a music bed, a FEATURE PRESENTATION tag and the channel bug.
- **"Up next" lower-thirds.** With **"Up next" lower-third as each feature ends** on (the default), every feature but the first gets a few seconds at the very start of the break before it, right as the previous one ends: an UP NEXT tag with the start time, the title, year, rating and runtime, its poster, a *LATER* line naming what follows, and a short voiced line (*"Stay with us. Tonight at 8:00 PM, it's Aliens."*). It sits over the finished film's backdrop, dimmed like end credits. Tunarr can't lay a different graphic over each movie (its watermark is one fixed image per channel), so the lower-third airs as its own clip; the intro still sits at the end of the same break. The voice lines are templates, so they cost no AI tokens.
- **Marathons.** Under **Marathons** on the Programmer page, add a run of movies that airs in order at a set time: pick a channel, a Plex/Jellyfin collection or label (franchise collections such as Kometa's *Star Wars Collection* are suggested first) or words from the titles, the order (release year, title, or your own with the arrows), the weekdays or a one-off date, and the start time. The page lists the titles it would air and their total length; ✕ leaves one out. The programmer books the films back to back from that time, fills the hours around them with the channel's usual picks (only picks that finish in time go just before), and keeps a scheduled rebuild from cutting into a marathon that's on the air. Only the channel's rating limit applies to a marathon, so a G channel never gets an R film. The intros and up-next clips say which part of the marathon is next. The channel must be managed by the programmer; a new marathon goes in at the next rebuild (or click **Rebuild now**).
- Plans and history are saved in `programmer.json` in the clips folder. A copy of the library list is kept in `programmer-library.json` beside it, so the page opens at once (also after a restart) and the list refreshes in the background every 10 minutes.

### Holiday channel

Tick **Holiday channel** on a channel and it plays whatever holiday is current, then moves straight on to the next one when it ends: Halloween, then Veterans Day, Thanksgiving, Christmas, New Year's, and so on. The holiday list is at the bottom of the page.

**Whose holidays.** Above the list, tick the **countries** and **religions or traditions** whose holidays you want, in any combination (say United States + Thailand + Jewish). Holidays of everything ticked are switched on; the default is United States and Christian. The built-in list has about 80 holidays across 19 countries (US, Canada, Mexico, Brazil, UK, Ireland, France, Germany, Italy, Spain, Australia, New Zealand, India, China, Japan, South Korea, Philippines, Thailand, Vietnam) and Christian, Orthodox, Jewish, Muslim, Hindu, Buddhist, Sikh and Pagan holidays. Any holiday can still be set to *Always on* or *Always off* by hand, edited, or added.

**Dates.** Fixed dates, nth weekdays (Thanksgiving), a weekday on or before a date (Victoria Day), Western or Orthodox Easter offsets, the Hebrew calendar (Hanukkah, Passover, Rosh Hashanah; exact), the Islamic calendar (Ramadan, the Eids; arithmetic calendar, so within a day or two of the local moon sighting), moon phases (Diwali, Holi, Lunar New Year, Mid-Autumn, Loy Krathong; about a day), or a list of dates. Each holiday has **Move the date by** for communities that keep it a day earlier or later. Dates follow the station's time zone (`TZ`).

- **Which titles fit.** A title matches a holiday through its Plex/Jellyfin **labels or collections** (strongest, for example Kometa's "Christmas" collection), its genres (War for Veterans Day, Horror for Halloween), and words in its title or summary. With an LLM, the model picks the titles that truly fit from those matches. The channel's own rules still apply, so a kids holiday channel with a G limit stays G.
- **Thin holidays are skipped.** A holiday with fewer matching titles than the channel's minimum (3 by default) is skipped, and the channel plays the next one instead. The page says which holiday is playing, how many titles match, what comes next, and what was skipped.
- **Switching over.** The channel rebuilds within a few minutes of a holiday changing, whatever its rebuild schedule.
- **Rest between holidays (optional, off by default).** Holidays then play only in their lead-in window (Christmas from December 1, Halloween from October 1, 3 days for most), and the channel's mood plays in between.
- **Greetings.** On a holiday's own day the host opens each intro with its greeting (*"Happy Veterans Day from Personal TV!"*), and the station makes a few extra station IDs with the greeting for every channel (`HOLIDAY_STATION_IDS`, 2 by default, 0 = off). They're deleted when the day ends.
- The list, your edits and your country and religion picks are saved in `holidays.json` in the clips folder.

## Channel logos

Open **Logos** in the AI host's web page (port 8090). Every Tunarr channel gets a logo in the station's look: a marquee-lit tile with a picture for its genre (film reel, explosion, heart, rainbow, ghost, planet...) and the channel name. The logo is uploaded to Tunarr and set as the channel icon, so it shows in Tunarr's guide and in the Plex/Jellyfin guide (Plex may need **Settings → Live TV & DVR → Refresh Guide** first).

- Enter **Tunarr address your TVs use** once (the LAN address and port you open Tunarr with, e.g. `http://192.168.1.10:8010`). Logos are loaded from there, so a container name like `http://Tunarr:8000` won't work on a TV. `TUNARR_PUBLIC_URL` sets the same thing.
- Channels with no icon get a logo by themselves (checked hourly). Channels with an icon you uploaded in Tunarr are left alone until you press **Use this logo**. If you change a logo in Tunarr by hand later, yours is kept.
- Pick a different **Theme** or change the **Text on logo** per channel; the preview updates as you type. **Download** saves the 512×512 PNG.
- The Holiday channel's logo follows the holiday on air (a tree for Christmas, fireworks for New Year's, a heart for Valentine's...).
- `LOGOS_AUTO=false` stops the automatic updates; the page still works.

## Local LLM (no cloud key)

Both the clip writer and the programmer can use a model running on your own hardware:

| Server | `LLM_PROVIDER` | `LLM_BASE_URL` | `LLM_MODEL` |
| --- | --- | --- | --- |
| [Ollama](https://ollama.com) (Unraid Community Apps, or `--profile ollama` here) | `ollama` | `http://<server-ip>:11434`, or `http://ollama:11434` on the same Docker network | e.g. `llama3.2`, `qwen2.5:14b` |
| LM Studio (on a PC, server mode) | `openai` | `http://<pc-ip>:1234/v1` | the model id LM Studio shows |
| LocalAI, llama.cpp server, vLLM, Open WebUI's API | `openai` | that server's `/v1` URL | its model name |

No API key is needed for local servers. Picking a lineup is a much longer prompt than a station ID: a 7–8B model works for clips, while a 14B-class model gives noticeably better lineups. On CPU-only hardware raise `PROGRAMMER_LLM_TIMEOUT_MS` (default 5 minutes) and lower `PROGRAMMER_MAX_POOL` (default 120 films) if the model's context is short. If the model times out or answers badly, the built-in programmer takes over for that build.

### Token limits

If you pay per token or have a monthly allowance, open **System** in the web page (port 8090) and set **Tokens per day**, **Tokens per month** and **Longest reply** under *AI token limits*. The page shows what has been used today and this month, split into clip scripts, lineup picks and feature intros. When a limit is reached the AI is skipped until the day or month resets in the station's time zone: clips use the built-in scripts and the programmer its built-in rules, so the station keeps running. 0 means no limit. `LLM_DAILY_TOKEN_LIMIT`, `LLM_MONTHLY_TOKEN_LIMIT` and `LLM_MAX_OUTPUT_TOKENS` set starting values; once you save on the page, the page wins (**Use container settings** goes back).

For a sense of scale, a clip script is roughly 400 to 900 tokens and a lineup pick with 120 films is roughly 6,000 to 12,000. Lowering `PROGRAMMER_MAX_POOL`, `MAX_NEW_CLIPS_PER_PASS` or `PROGRAMMER_INTROS_PER_BUILD` also cuts usage.

## Settings

The everyday settings live in the [setup wizard](#first-run-setup). Everything is also an environment variable (`.env`, or the Unraid template); [.env.example](.env.example) documents each one, and what the wizard saves wins. The main ones:

| Setting | Default | Meaning |
| --- | --- | --- |
| `STATION_NAME`, `STATION_TAGLINE` | Personal TV | Shown and spoken in every clip |
| `HOST_NAME`, `HOST_PERSONA` | Max, a late-night announcer | How the AI host writes |
| `LLM_PROVIDER` | `none` | `none`, `ollama`, `openai` (or compatible), `anthropic` |
| `LLM_DAILY_TOKEN_LIMIT` / `LLM_MONTHLY_TOKEN_LIMIT` / `LLM_MAX_OUTPUT_TOKENS` | 0 / 0 / 0 | Token limits (0 = none); also set on the System page, which wins. See [Token limits](#token-limits) |
| `TTS_ENGINE` | `piper` (`kokoro` in the `:aio` image) | `kokoro` (built into the all-in-one image), `piper` (offline), `subwave` (a Sub/Wave station's voices, see below), `openai` (OpenAI-compatible speech, e.g. Kokoro-FastAPI), `none` |
| `TTS_VOICES` | built-in Kokoro picks | Voice per clip type, e.g. `station-id=am_michael,promo=am_fenrir@0.95` |
| `MUSIC_DIR` (mount `/music`) | `/music` | Royalty-free tracks for clip beds. Empty: a generated groove (chords, bass, drums) that fits the kind of clip |
| `CLIP_ARTWORK` | `true` | Promos show the title's poster over its backdrop; station IDs use a backdrop of something coming up. Art comes from Tunarr, which gets it from Plex/Jellyfin |
| `KEEP_STATION_IDS` / `KEEP_COMMERCIALS` / `KEEP_PROMOS` | 6 / 12 / 8 | Clips kept per kind |
| `MAX_COMMERCIAL_SECONDS` | 30 | Longest fake ad |
| `GENERATE_EVERY_MINUTES` | 60 | Top-up interval |
| `PROGRAMMER_ENABLED` | `true` | Scheduled rebuilds of channels switched on in the programmer |
| `PROGRAMMER_USE_LLM` | `true` | Let the LLM choose and order films |
| `PROGRAMMER_LLM_TIMEOUT_MS` / `PROGRAMMER_MAX_POOL` | 300000 / 120 | Room for slow local models |
| `PROGRAMMER_INTROS_PER_BUILD` | `auto` | Host intros per build: `auto` = every feature before the next rebuild, a number caps it, 0 = none |

The LLM is told to invent brands and never name real companies or people. If it returns anything unusable, the clip falls back to a template.

## Lite or all-in-one image

The AI host comes in two images. Both have the same features and settings; they differ only in which voices are built in.

| Image | Tag | Voices built in | Size | Pick it if |
| --- | --- | --- | --- | --- |
| Lite | `:latest` (also `:lite`) | Piper | base | You already run Sub/Wave or a Kokoro-FastAPI server, or don't need good voices |
| All-in-one | `:aio` | Kokoro and Piper | about 300 MB more | You want natural voices with nothing else to install |

On Unraid, install **Personal TV AI host AIO** (or [unraid/personal-tv-ai-host-aio.xml](unraid/personal-tv-ai-host-aio.xml)); it defaults to `TTS_ENGINE=kokoro`. Already on the lite template? Change **Repository** to `ghcr.io/speedracer19/personal-tv-ai-host:aio`, then pick Kokoro on the wizard's Voice step. With compose, set `INSTALL_KOKORO=true` and `TTS_ENGINE=kokoro` in `.env`, then `docker compose build ai-host`.

Kokoro (v1.0, int8, via [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx), MIT; the model is Apache-2.0) runs on the CPU, no GPU needed. On a 4-core CPU it renders speech in 0.4 to 0.8 times its length (a 30-second ad takes roughly 12 to 25 seconds) and uses about 400 MB of RAM, only while speaking. Clips are made in the background, so this never holds up playback. It uses the same per-clip voices as the Sub/Wave option below, and `TTS_VOICES` changes them the same way (any of Kokoro's English voices, `af_*`/`am_*` American, `bf_*`/`bm_*` British). If Kokoro fails, or you set `kokoro` on the lite image, the clip is voiced by Piper and the log says why.

To hear the voice setup without waiting for a pass: `docker exec personal-tv-ai-host npx tsx src/voice-check.ts promo` (any role) writes `/tmp/voice-check-promo.wav` inside the container.

Why not bundle more engines? PocketTTS and Chatterbox are much heavier (PyTorch, several GB; Chatterbox wants a GPU) for a modest gain over Kokoro. Use them through Sub/Wave if you have it.

## Voices from Sub/Wave

Already running [Sub/Wave](https://github.com/perminder-klair/subwave)? The AI host can speak through its engines (Kokoro, PocketTTS, Chatterbox, and any OpenAI or ElevenLabs voice set up there), so there's no second voice model to install. It uses Sub/Wave's voice-sample endpoint (`POST /api/settings/tts/preview`, the "Play sample" button), which needs the Sub/Wave admin login. That endpoint speaks up to 200 characters at a time, so the host sends one sentence at a time and joins them with short pauses, which also gives a more natural pace.

```
TTS_ENGINE=subwave
SUBWAVE_URL=http://subwave        # container name on the same Docker network
SUBWAVE_USER=<Sub/Wave ADMIN_USER>
SUBWAVE_PASSWORD=<Sub/Wave ADMIN_PASS>
SUBWAVE_ENGINE=kokoro
```

With Kokoro, each clip type gets its own voice: an announcer for station IDs (`am_michael`), a trailer voice for promos (`am_fenrir`), and one per ad style. Infomercials talk fast, luxury ads slowly, and pharma ads rush their side effects. Change any of them with `TTS_VOICES`. A refused login pauses Sub/Wave voices for 30 minutes and uses Piper, so a wrong password can't trip Sub/Wave's admin lockout. (Sub/Wave's `tts-heavy` container can't be used directly: it writes audio inside its own container rather than returning it. Its PocketTTS and Chatterbox voices still work through the main Sub/Wave container, with `SUBWAVE_ENGINE=pocket-tts`.)

## Acknowledgements

Personal TV stands on the shoulders of some excellent projects. Please check them out.

- **[SUB/WAVE](https://github.com/perminder-klair/subwave)** by Parminder Klair, the personal AI radio station. It's the inspiration for the whole idea: a persona-driven AI host, a pluggable LLM, offline voices and template fallbacks. A small amount of its code is adapted here (the Piper wrapper and Piper install block), used under its MIT license; the notice is in [CREDITS.md](CREDITS.md).
- **[homescreen-hero](https://github.com/trentferguson/homescreen-hero)** by Trent Ferguson. Its clean dashboard look, and especially its System Overview with glowing outlines, inspired the AI host's web UI. The UI was written from scratch; no code or assets were copied.
- **[Tunarr](https://github.com/chrisbenincasa/tunarr)**, the front end of the station. It does the real playout: live channels, the guide, filler slots and the HDHomeRun tuner that Plex and Jellyfin watch. It runs as its own container, unmodified (zlib license).

The full list of libraries, fonts and their licenses is in [CREDITS.md](CREDITS.md), and on the **Credits** page of the web UI (`http://<server>:8090/credits`).

## Development

```bash
cd ai-host
npm install
npm test            # unit tests + an FFmpeg render test (needs ffmpeg on PATH)
npm run typecheck
CLIPS_DIR=./tmp-clips TUNARR_SYNC=false TTS_ENGINE=none npm run once
```
