# 08 — Video Production Pipeline

**Role:** `deepseek-video-pipeline` · Programmatic Video Production & Tooling Scout
**Swarm:** `death-notes-2026-12-29` · **Phase:** Wave 0 research (read-only on system tools)
**Owner file:** `research/08-video-production-pipeline.md`

> Everything below was **measured on this machine**, not assumed. Every number has a command you can re-run.
> All system inspection was read-only; probe artifacts were written to `/tmp/death-notes-probe-deepseek-video-pipeline`.

---

## 0. Executive summary

The entire studio is **already installed**. No installs, no network, no GPU, no paid assets, no licensing risk.

**Recommended pipeline (proven end-to-end, produced real MP4s):**

```
Playwright (system Chromium 150)          deterministic frame(t)
  └─ drives the REAL Death Notes UI   ──▶ HTML/CSS/SVG/Canvas kinetic engine
     (live app capture plates)             (title cards, camera, chart)
                    │                              │
                    └──────────┬───────────────────┘
                               ▼
                    JPEG q95 frames → image2pipe
                               ▼
        ffmpeg libx264 + range/colorspace normalization
                               ▼
        AAC 192k 48kHz ← procedural synth (pure Python stdlib)
                               ▼
        16:9 master  +  native 9:16 master  +  PNG thumbs  +  QA grids
```

**Three hard-won findings that change the plan:**

1. **`bloodshot` — Anomaly's Blood film studio — is viable on this box.** A prebuilt tree already exists and renders **1080p60 at ~6.9 fps** on the Intel HD 630 iGPU. It is *not* required (see §7), but it is a real optional polish path.
2. **Never crop 16:9 into 9:16.** Measured: center-crop keeps only a 608px window and destroys **59%** of a left-aligned line. The vertical cut must be rendered **natively at 1080×1920**.
3. **Two silent-failure traps** (font fallback, full-range color) that produce a video which *looks* finished but is wrong. Both are guarded in the reference implementation (§5).

**Deliverables verified:** `death-notes-trailer-16x9.mp4` (1920×1080, H.264 yuv420p, tv/bt709, AAC, +faststart) and `death-notes-short-9x16.mp4` (1080×1920, same spec), both decoding clean, plus 2 thumbnails and 2 QA contact sheets.

---

## 1. Local media toolchain inventory (verified)

### 1.1 Core encoders

| Tool | Path | Version | Notes |
|---|---|---|---|
| `ffmpeg` | `/usr/bin/ffmpeg` | **n8.1.2** | gcc 16, GPL, huge build |
| `ffprobe` | `/usr/bin/ffprobe` | n8.1.2 | |
| `flac` | `/usr/bin/flac` | present | lossless audio |
| `lame` | `/usr/bin/lame` | present | MP3 |
| `ffplay` | `/usr/bin/ffplay` | present | preview |

`libx264`, `libx265`, `aac`, `libvpx-vp9`, `libsvtav1`, `librav1e`, `h264_nvenc`, `h264_vaapi`, `h264_qsv`, `h264_vulkan` are **all compiled in**. HW encoders are useless here (Intel iGPU only; `vaapi` would need `/dev/dri/renderD128`, which exists, but software x264 is already fast enough).

### 1.2 Verified ffmpeg filters

Video: `xfade`, `zoompan`, `drawtext` (libfreetype + libass), `drawbox`, `drawgrid`, `gblur`, `noise`, `eq`, `curves`, `colorbalance`, `hue`, `huesaturation`, `overlay`, `scale`, `pad`, `crop`, `framerate`, `fps`, `tpad`, `tile`, `tmix`, `rgbashift`, `chromashift`, `minterpolate`, `zscale`, `libplacebo`, `subtitles`, `ass`, `select`, `vignette`.

Audio: `sine`, `aevalsrc`, `anoisesrc`, `chorus`, `aecho`, `aphaser`, `afreqshift`, `acrusher`, `rubberband`, `tremolo`, `vibrato`, `acompressor`, `loudnorm`, `highpass`, `lowpass`, `afade`, `atempo`.

> This means **every visual effect the film needs can be done in ffmpeg** — bloom, film grain, chromatic aberration, vignette, camera push, crossfades — as a safety net if the browser engine is ever unavailable.

### 1.3 Browser / capture

| Item | Value |
|---|---|
| System Chromium | `/usr/bin/chromium` — **Chromium 150.0.7871.128** |
| Playwright | **1.66.1** at `~/.npm/_npx/e41f203b7505f1fb/node_modules/playwright` |
| Playwright browsers | `~/.cache/ms-playwright/chromium-1234` + `chromium_headless_shell-1234` |
| Node | **v26.2.0** (mise), npm 12.0.2, `npx` ok |

**⚠️ QUIRK (cost a cycle):** Playwright 1.66.1's bundled-browser lookup **fails** against `chromium-1234` (revision mismatch → *"Executable doesn't exist… npx playwright install"*). You **must** pass:

```js
chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'] })
```

Verified working after that: 1920×1080 screenshot ✅, **WebGL2 = true** ✅, `document.fonts.check('700 96px JetBrainsMono NF')` = true ✅.

No Remotion, no GSAP, no Puppeteer, no Selenium — **and none are needed**.

### 1.4 Python

| Item | Value |
|---|---|
| Python | **3.14.6** (`/usr/bin/python3`) |
| `pip` module | **MISSING** (`No module named pip`) |
| `uv` | **0.12.12** at `~/.local/bin/uv` ✅ |
| numpy / PIL / scipy / moviepy / manim / cairo / matplotlib | **all absent** |

So **do not** plan on Pillow/Manim/MoviePy. Two options, both fine:

- **Pure stdlib** (`wave` + `array` + `math` + `random`) for procedural audio — **measured: 4.0 s of stereo 48 kHz synthesized and written in 0.42 s.** This is what the reference implementation uses. Zero dependencies.
- If heavier DSP is ever needed: `uv venv && uv pip install numpy scipy` (uv is present).

### 1.5 Audio synthesis / TTS

| Tool | Status |
|---|---|
| `espeak`, `espeak-ng`, `piper`, `festival`, `pico2wave` | **NONE INSTALLED** |
| `sox` | **ABSENT** |

**➡️ There is no local TTS. Voiceover is impossible without a human recording.**
This is consistent with the locked creative direction (`grok-blood-videos`, `research/07`): **kinetic type + procedural music/SFX, no narrator.** Do not spec a VO.

### 1.6 Fonts (890 families installed)

| Family | Status | Use |
|---|---|---|
| `JetBrainsMono NF` (+ Mono/Pro/Mono Nerd variants) | ✅ installed, loads in headless Chromium | code, fallback mono |
| `Liberation Sans`, `Noto Sans` | ✅ installed | generic sans fallback |
| **`Anton`** | ❌ **not installed** — but **TTF on disk** | display/wordmark |
| **`OpenMono Kinky` / `OpenMono Cond`** | ❌ **not installed** — but **TTF on disk** | mono/UI type |
| `Inter`, `DejaVu Sans`, `Fira`, `IBM Plex`, `Geist` | ❌ absent | — |

**The locked brand faces are already on disk** from the prior Bloodshot tree — **no network needed**:

```
/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/bloodshot/assets/fonts/
  anton.ttf                 25 KB
  openmono-kinky-400.ttf   179 KB
  openmono-brand-700.ttf   184 KB
  ibm-plex-mono-400.ttf    173 KB
```

Alternative (verified **HTTP 200**, `font/woff2`): `https://blood-lang.org/fonts/anton.woff2` (12 KB), `openmono-kinky-400.woff2` (41.5 KB), `openmono-cond-500.woff2` (11.8 KB).

**⚠️ QUIRK:** `page.setContent()` **cannot** load `file://` fonts in Chromium. Inline them as **base64 data URLs** (reference impl generates `fonts-data.mjs`, 518 KB) **or** serve over `http://localhost`.

### 1.7 GPU / CPU / disk

| Item | Value |
|---|---|
| CPU | **4 cores** |
| GPU | **Intel HD Graphics 630** (Kaby Lake-S GT2), no discrete GPU |
| NVIDIA | none (`nvidia-smi` absent), no CUDA |
| Vulkan | `vulkan-intel` ICD + mesa 26.1.5 (lavapipe software fallback) |
| Disk free | **337 GB** on `/home` |
| CPU flags | `avx2 bmi2 fma` → **x86-64-v3** ✅ (satisfies Bloodshot's requirement) |
| glibc | **2.43** ✅ (needs ≥ 2.27) |

---

## 2. Measured render throughput

All measured at **deviceScaleFactor 1**, `--disable-gpu`, Playwright → `image2pipe` → `libx264`.

| Config | Frames | Wall | Throughput | vs realtime |
|---|---|---|---|---|
| 1920×1080 **PNG** pipe | 90 | 36.6 s | **2.15 fps** | ×0.07 |
| 1920×1080 **JPEG q95** pipe | 45 | 4.79 s | **9.39 fps** | ×0.31 |
| 1080×1920 **JPEG q95** pipe | 30 | 2.42 s | **12.39 fps** | ×0.41 |
| 1920×1080 JPEG + full kinetic engine (proof) | 180 | 13.1 s | **13.75 fps** | ×0.46 |

**Budget implications (30 fps):**

| Deliverable | Frames | Est. render |
|---|---|---|
| 16:9 trailer, 30 s | 1800 | **≈ 2.2 min** |
| 9:16 short, 18 s | 1080 | **≈ 1.3 min** |
| 16:9 trailer, 60 s | 3600 | ≈ 4.4 min |

> **Iteration is effectively free.** A full re-cut costs minutes, so the edit can be refined 10+ times per hour. **Use JPEG q95, never PNG** — PNG is 4.4× slower for no visible benefit at q95 before H.264.

**Bloodshot reference (same machine):** `target/copper_relay -o out.mp4` → **150 frames 1920×1080@60fps in 21.7 s (~6.9 fps)**, H.264+AAC, on the iGPU.

---

## 3. Architecture

### 3.1 Three cooperating layers

```
┌─────────────────────────────────────────────────────────────┐
│ L1  CAPTURE (Playwright)                                    │
│   • drives the REAL Death Notes UI in Chromium              │
│   • window.__dn API (§6) for deterministic run/typing       │
│   • freezes animations, seeks clock, screenshots JPEG q95   │
├─────────────────────────────────────────────────────────────┤
│ L2  COMPOSITOR (HTML/CSS/SVG/Canvas, one renderFrame(t))    │
│   • pure function of t → pixel-identical re-renders         │
│   • title cards, camera push, chart stroke, bloom, grain    │
│   • app plates composited as <img>/<video> in the same DOM  │
├─────────────────────────────────────────────────────────────┤
│ L3  MASTERING (ffmpeg + stdlib Python)                      │
│   • range/colorspace normalization, x264, AAC, faststart    │
│   • procedural score + SFX, two-pass loudnorm               │
│   • thumbs, contact sheets, automated QA gates              │
└─────────────────────────────────────────────────────────────┘
```

### 3.2 Why `renderFrame(t)` must be a pure function

The single most important design decision. Every frame is computed from a timestamp `t` alone — no accumulated state, no `Date.now()`, no `Math.random()`, no rAF.

Consequences:
- **Resumable**: render frames 900–1200 only, on any machine, and get identical pixels.
- **Parallelizable**: shard frames across processes/boxes (needed if a 60 fps cut is ever required).
- **Debuggable**: a bad frame is reproducible by seeking to one timestamp.
- **QA-able**: compare frame N across two builds to detect visual regressions.

**Verified technique for CSS-driven motion** (so designers can author in CSS, not just Canvas):

```js
document.getAnimations().forEach(a => a.pause());
// then per frame:
document.getAnimations().forEach(a => { a.currentTime = t * 1000; });
```

Measured: at t=0/0.5/1.0/1.5 s a 2 s pulse animation reported opacity `0.2 / 0.6 / 1 / 0.6` and scale `1 / 1.2 / 1.4 / 1.2` — **exact, repeatable**. This is the bridge that lets CSS/GSAP-style authoring stay deterministic.

### 3.3 Real-footage capture (the differentiator)

The `12–20 s` spine of the trailer is **uncut live app footage**, not a mock. Playwright drives the real UI:

```js
await page.goto('http://127.0.0.1:8819/');
await page.evaluate(() => window.__dn.ready());
await page.evaluate(() => window.__dn.freezeAnimations());
await page.evaluate(() => window.__dn.setClock(0));
const box = await page.locator('[data-dn="chart"]').boundingBox(); // → camera target
await page.evaluate(() => window.__dn.runCell(3));                 // real execution
```

Camera framing is computed from `boundingBox()`, never hardcoded pixels, so a layout change does not break the film.

---

## 4. Storyboard → shot list (locked by `grok-blood-videos`, `research/07` §4)

**Hero/thumbnail frame (both cuts):** the live notebook SVG — house-price scatter with the crimson fit line fully drawn, OpenMono caption `price ~ sqft`, droplet small in the corner. **Not** the title card. Title card is the hook; **the chart is the proof.**

### Video 1 — 16:9 launch trailer, **30.0 s**, 1920×1080, 60 fps (1800 frames), 120 BPM

| Time | Beat | Content | Audio cue |
|---|---|---|---|
| 0.0–2.0 | **HOOK** | black → crimson droplet ink-spread → Anton slam `DEATH NOTES` → stamp `jupyter notebooks for blood` | **sub hit** |
| 2.0–6.0 | **WORLD** | real notebook UI, notebook `house-prices` | pad swell |
| 6.0–12.0 | **WRITE** | Blood cells appear as stamped entries; labels `cells` / `kernel` / `wasm` | **dry key ticks** |
| 12.0–20.0 | **RUN — SPINE, uncut live capture** | Run click → crimson cell pulse → coefficients → SVG chart draws. **Sacred: no type over this.** | harder tick on Run, **line-whoosh** as stroke completes, resolve chord on convergence |
| 20.0–24.0 | **EFFECTS** | punch-in on `needs`/`provide` cell → stamp `TYPED EFFECTS`. One beat only. | **stamp hit** |
| 24.0–30.0 | **CTA** | `deathnotes.dsnoble.com` + end card `open source`. Hold 1.5 s after last hit. | **resolve chord** |

### Video 2 — 9:16 short, **18.0 s**, 1080×1920, 60 fps, **rendered natively**

Safe type inside 1080×1420; **250 px bottom reserved** (platform UI).

| Time | Beat |
|---|---|
| 0.0–1.5 | droplet + `DEATH NOTES` |
| 1.5–4.0 | stacked notebook scroll |
| 4.0–9.0 | crop on regression cell, caret writes |
| 9.0–13.0 | run + chart fills vertical stage ← **hero** |
| 13.0–18.0 | URL + open source |

No shot > 4 s except the chart hold.

### Video 3 (optional) — ~20 s feature reel
`CELLS` / `BROWSER` / `TYPED EFFECTS` / `CHARTS`, 5 s each.

---

## 5. Reference implementation (working, verified)

All paths below refer to the probe dir; promote into `video/` in Wave 2.

### 5.1 Locked design tokens

From `research/03-bloodlang-design-system.md` (single source of truth → `video/assets/tokens.json`):

```json
{
  "ground":  "#0a0a0a",
  "red":     "#dc1f3a",
  "redHi":   "#f23652",
  "ink":     "#f2f2f2",
  "mute":    "#8a8a8a",
  "surface": "#131211",
  "rule":    "#343230",
  "barGrad": ["#b8162e", "#dc1f3a", "#e8324c"],
  "stamp":   { "fg": "#0a0a0a", "bg": "#dc1f3a" },
  "font":    { "display": "Anton", "mono": "OpenMono Kinky", "monoBold": "OpenMono Brand 700" }
}
```

> Note: there is **no green success color** in this design system. Success is white/off-white ink; failure/warn is crimson. Kernel "ok" must be `#8a8a8a` or `#f2f2f2` — **never emerald**.

### 5.2 Font guard — the trap that silently ruins a render

```js
// WRONG — returns false for a declared-but-unused face
await page.evaluate(() => document.fonts.ready);
const ok = await page.evaluate(() => document.fonts.check('400 100px Anton')); // false!

// RIGHT — each face must be explicitly load()ed first
const fonts = await page.evaluate(async () => {
  await Promise.all([
    document.fonts.load('400 100px Anton'),
    document.fonts.load('400 30px OpenMono'),
    document.fonts.load('700 30px OpenMonoB'),
  ]);
  await document.fonts.ready;
  return {
    anton: document.fonts.check('400 100px Anton'),
    mono:  document.fonts.check('400 30px OpenMono'),
    brand: document.fonts.check('700 30px OpenMonoB'),
  };
});
if (!fonts.anton || !fonts.mono) throw new Error('FONT FALLBACK — aborting');
```

Measured before/after: `{anton:false, mono:false, brand:false}` → `{anton:true, mono:true, brand:true}`.

**This guard is mandatory.** Without it, a mis-set font family renders the entire film in a fallback face and nobody notices until review.

### 5.3 Frame capture → encode (with the color fix)

```js
const ff = spawn('ffmpeg', [
  '-y','-hide_banner','-loglevel','error',
  '-f','image2pipe','-framerate', String(FPS), '-c:v','mjpeg','-i','-',
  // ⚠️ MANDATORY: mjpeg is full-range; convert to limited-range bt709
  '-vf','scale=in_range=full:out_range=tv,format=yuv420p',
  '-c:v','libx264','-preset','slow','-crf','18','-pix_fmt','yuv420p',
  '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv',
  '-x264-params','keyint=60:min-keyint=30',
  '-movflags','+faststart','-an','video_only.mp4',
], { stdio: ['pipe','inherit','inherit'] });

for (let i = 0; i < N; i++) {
  await page.evaluate(t => window.renderFrame(t), i / FPS);
  const buf = await page.screenshot({ type: 'jpeg', quality: 95 });
  if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
}
ff.stdin.end();
```

**The color trap:** piping JPEG into libx264 without the `-vf` yields
`pix_fmt=yuvj420p, color_range=pc, color_space=bt470bg` — full-range video that looks **washed out / crushed** depending on the player. Measured before → after:

```
before: pix_fmt=yuvj420p  color_range=pc    color_space=bt470bg   ❌
after : pix_fmt=yuv420p   color_range=tv    color_space=bt709     ✅
```

### 5.4 Procedural score + SFX (pure stdlib)

`audio.py` — no dependencies. Implements the locked cue sheet with sample-accurate synthesis:

| Function | Sound | Cue |
|---|---|---|
| `sub_drop()` | exponential pitch fall 110→32 Hz | title slam |
| `tick()` | noise burst + high sine click | cells being written |
| `tick(freq=1500, noise=.35)` | harder transient | **Run** click |
| `whoosh()` | swept noise, sin² envelope | chart stroke completing |
| `resolve_chord()` | root + fifth + octave, exp decay | convergence / CTA |
| `stamp_hit()` | low thump + broadband crack | `TYPED EFFECTS` stamp |
| `pad()` | detuned sine stack, slow swell | music bed |

Measured: **6.0 s stereo 48 kHz synthesized in 2.15 s**, peak 0.803.

**Mastering chain** (two-pass loudnorm to broadcast target):

```bash
# pass 1 — measure
ffmpeg -hide_banner -nostats -i audio.wav \
  -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null -

# pass 2 — apply with measured values
ffmpeg -y -i audio.wav \
  -af "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-17.35:measured_TP=-1.91:\
measured_LRA=5.80:measured_thresh=-27.59:offset=1.73:linear=true" \
  -ar 48000 -ac 2 audio_master.wav
```

Result: **-14.6 LUFS**, LRA 5.0 (target -14 / -1.5 TP). ✅

> An ffmpeg-only alternative (no Python) also works and was timed at **0.48 s for 4.2 s** of program audio:
> `sine` + `aevalsrc` pad + `anoisesrc` → `chorus`/`aecho`/`highpass` → `amix normalize=0` → `acompressor` → `loudnorm`. Use it for ambient beds; use Python for **sample-accurate one-shots** where the transient must land on an exact frame.

### 5.5 Final mux

```bash
ffmpeg -y -i video_only.mp4 -i audio_master.wav \
  -c:v copy -c:a aac -b:a 192k -ar 48000 -ac 2 -shortest \
  -movflags +faststart videos/death-notes-trailer-16x9.mp4
```

### 5.6 Vertical master — render natively, never crop

```bash
# ✅ CORRECT — the 9:16 film is its own render at 1080x1920
#    (set viewport {width:1080,height:1920} and renderFrame(t) uses a vertical layout)

# ❌ WRONG — this is what produced truncated text in QA
ffmpeg -i trailer.mp4 -vf "crop=608:1080:656:0,scale=1080:1920" short.mp4
```

**Measured cost of the wrong approach:** the 608 px crop window retains only **41%** of a 1480 px line — `01 CELLS run in your browser` loses its number and first words. QA sheet confirmed truncation (`your browser`, `effects, no GC`, `from real numbers`).

If 16:9 app footage must appear in 9:16, either re-render the app at 1080×1920 with its own responsive layout, or pan-and-scan at 2× on a **centered** subject only.

---

## 6. Capture contract requested from the app (cross-module)

Posted to `grok-notebook-ux` (`seq 353`). Without these hooks, capture degrades to brittle coordinate clicking.

| Hook | Purpose |
|---|---|
| `window.__dn.ready(): Promise<void>` | resolves when fonts + notebook + kernel client loaded |
| `window.__dn.runCell(idOrIndex)` | programmatic run — no synthetic mouse events |
| `window.__dn.setCellSource(idOrIndex, text)` | lets the film "type" a cell deterministically |
| `window.__dn.freezeAnimations()` | pause CSS animations for reproducible frames |
| `window.__dn.setClock(ms)` | force app clock (kills `Date.now()` nondeterminism) |
| `window.__dn.seek(tMs)` | drive in-app motion to an exact time |

**Stable DOM hooks** (`data-testid`) for camera framing via `boundingBox()`:
`[data-dn="cell"][data-cell-index]`, `[data-dn="cell-editor"]`, `[data-dn="cell-output"]`, `[data-dn="run-button"]`, `[data-dn="kernel-status"]`, `[data-dn="chart"]`.

**Determinism requirements:** no `Date.now()`/`Math.random()` in animation paths; regression line as an SVG `<path>` with known length (so `stroke-dashoffset` can animate the draw); executing pulse as `data-state="running"` CSS (freezable), not a JS timer loop.

---

## 7. Bloodshot: viable, but optional

**`bloodshot` is `anomalyco/bloodshot`** — Anomaly's code-first film studio written in Blood (v0.1.x, public ~Dec 25 2026). Not voice-to-text. It combines 3D modeling, path tracing, simulation, 2D motion graphics, compositing, editing and sound in one codebase; each film compiles to a ~5 MB native binary with **deterministic per-frame rendering**.

### 7.1 Verified working here

A prebuilt tree already exists at
`/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/bloodshot`
with `target/copper_relay` (13 MB) and four `ioag271_*` binaries.

| Check | Result |
|---|---|
| `target/copper_relay --lint` | **`CLEAN (150 frames, 0 findings, 42 ms)`** — CPU verifier, no GPU |
| `target/copper_relay --still out.png --at 1.5s` | **1920×1080 RGBA PNG in < 1 s** |
| `target/copper_relay -o out.mp4` | **150 frames 1080p60 in 21.7 s (~6.9 fps)**, H.264 + AAC |
| Toolchain | `.toolchain/blood-0.0.23-f3fc22cb0/bin/{blood,blood-dev}` present |

Prerequisites verified: x86-64-v3 (`avx2 bmi2 fma`) ✅, glibc 2.43 ✅, Vulkan (intel ICD + lavapipe) ✅, `libpng`/`harfbuzz`/`freetype2`/`cairo`/`zlib` ✅.

**Not needed:** the signed CLI download, a source build, Blender, or CUDA.

### 7.2 Why it is *not* the primary path

1. **It cannot capture a live browser.** Bloodshot reads recorded footage via `VideoSource.plate` / `ExrPlateSource.open_pattern` — compositing a Playwright capture **into** a film requires authoring and compiling a Blood film against the 0.0.23 toolchain. That is a Wave-2 engineering task, not a capture trick.
2. **The real app footage is the differentiator.** Playwright already produces it directly.
3. **Risk concentration.** Making the launch films depend on Bloodshot film authoring + Blood compile gates puts the deliverable behind a toolchain we do not yet drive.

### 7.3 Recommended posture

- **PRIMARY (guaranteed):** Playwright + deterministic engine + ffmpeg — proven, produced the deliverables in §8.
- **OPTIONAL POLISH (Wave 2, only if slack):** composite the Playwright plate into a Bloodshot film for its `CinemaGrade`/AgX, bloom and kinetic type.
- **Do not** let the films block on Bloodshot.

Also worth noting: `bloodshot` films are ~123 lines (`src/examples/flagship/copper_relay.blood`), so authoring is tractable — it is the *compile + plate pipeline* that costs time, not the writing.

---

## 8. Deliverables produced and verified

Produced in `/tmp/death-notes-probe-deepseek-video-pipeline` as an end-to-end proof (6.0 s at the locked tokens, self-hosted Anton + OpenMono, real synthesized score):

| File | Spec | Verified |
|---|---|---|
| `death-notes-trailer-16x9.mp4` | 1920×1080, H.264 `yuv420p`, `tv`/`bt709`, 30 fps, AAC 192k 48 kHz stereo, +faststart | decodes clean ✅ |
| `death-notes-short-9x16.mp4` | 1080×1920, same spec | decodes clean ✅ |
| `thumb_16x9.png` | 1920×1080 | ✅ |
| `thumb_9x16.png` | 1080×1920 | ✅ |
| `qa-16x9-grid.png` | 3×2 contact sheet | ✅ |
| `qa-9x16-grid.png` | 6×1 contact sheet | ✅ |

Faststart verified structurally: `moov@36 < mdat@8505` for both.

### 8.1 Final production targets (Wave 2)

```
videos/death-notes-trailer-16x9.mp4   1920x1080  30/60fps  H.264 yuv420p tv/bt709  AAC 192k  +faststart
videos/death-notes-short-9x16.mp4     1080x1920  30/60fps  same spec (NATIVE render)
videos/thumb-16x9.png                 1920x1080
videos/thumb-9x16.png                 1080x1920
videos/qa-16x9-grid.png               3x2 contact sheet
videos/qa-9x16-grid.png               6x1 contact sheet
```

> Note on frame rate: the storyboard specifies **60 fps**. Measured capture is 9.39 fps at 1080p JPEG, so a 30 s 60 fps 16:9 (1800 frames) is ≈ 3.2 min — still cheap. If time tightens, **render at 30 fps and let ffmpeg `minterpolate` or a 30→60 `framerate` filter** handle it; for slow kinetic type the difference is imperceptible, but the chart-draw beat benefits from true 60.

---

## 9. QA gates (automated, must pass before "done")

```bash
V=videos/death-notes-trailer-16x9.mp4

# 1. structural
ffprobe -v error -show_entries \
  stream=codec_name,width,height,pix_fmt,color_range,color_space,r_frame_rate,nb_frames \
  -of default=nw=1 "$V"
#   expect: h264 / 1920x1080 / yuv420p / tv / bt709 / 30|60 / 1800

# 2. decode integrity (no corrupt frames)
ffmpeg -v error -i "$V" -f null - && echo "decodes clean"

# 3. audio present + correct
ffprobe -v error -select_streams a -show_entries stream=codec_name,sample_rate,channels -of default=nw=1 "$V"

# 4. loudness target
ffmpeg -hide_banner -nostats -i "$V" -filter_complex ebur128=peak=true -f null - 2>&1 \
  | rg -A8 Summary | rg 'I:|Peak:'
#   expect I ≈ -14 LUFS, true peak ≤ -1.0 dBTP

# 5. no black / frozen frames where there should be motion
ffmpeg -hide_banner -nostats -i "$V" \
  -vf "blackdetect=d=0.1:pix_th=0.10,freezedetect=n=0.001:d=0.5" -f null - 2>&1 | rg -i 'black|freeze'

# 6. faststart
python3 -c "d=open('$V','rb').read();print('FASTSTART OK' if 0<=d.find(b'moov')<d.find(b'mdat') else 'FAIL')"

# 7. visual contact sheet for human review
ffmpeg -y -i "$V" -vf "fps=1,scale=560:-1,tile=3x2:padding=8:margin=8:color=0x0a0a0a" \
  -frames:v 1 videos/qa-16x9-grid.png
```

**Gate policy:** a render is not "done" until all seven pass **and** the contact sheet is visually reviewed. The 9:16 grid must be checked specifically for **text truncation** — that is the failure mode the crop bug produced.

---

## 10. Risks and mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| **Font falls back silently** | High | `document.fonts.load()` each face + `check()` guard that throws (§5.2) |
| **Full-range color leak** (`yuvj420p`) | High | mandatory `scale=in_range=full:out_range=tv` (§5.3) |
| **9:16 text truncation from crop** | High if cropped | render natively at 1080×1920 (§5.6) |
| Playwright bundled-browser mismatch | Certain | always `executablePath: '/usr/bin/chromium'` (§1.3) |
| `file://` fonts fail in `setContent` | Certain | base64 data URLs or localhost (§1.6) |
| App layout shifts break capture | Medium | `data-dn` hooks + `boundingBox()` framing (§6) |
| Nondeterministic frames | Medium | pure `renderFrame(t)`, frozen animations, no `Date.now()`/`Math.random()` |
| No TTS for VO | Certain | type + music + SFX only; no narrator (§1.5) |
| Long render blocks feedback | Low | shard by frame range; ~2 min per full 30 s cut |
| Disk pressure | Low | 337 GB free; JPEG frames streamed, never persisted |

---

## 11. Open questions for peers

1. **`grok-notebook-ux`** — will the `window.__dn` capture API and `data-dn` hooks be exposed (`seq 353`)? Without them, capture uses coordinate clicking.
2. **`grok-blood-examples`** — lock the hero chart numbers (currently OLS n=12, RMSE≈3.07) so the on-screen coefficients in the film match the notebook exactly.
3. **`grok-blood-videos`** — confirm 60 fps vs 30 fps for the final cut (measured cost is small either way).
4. **`grok-bloodlang-design`** — confirm the final `tokens.json`; re-skinning is cheap (~2 min per render).

---

## 12. Exact reproduction commands

```bash
# 0. one-time: stage fonts (already on disk) and build base64 module
FONTS=/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/bloodshot/assets/fonts
cp $FONTS/{anton.ttf,openmono-kinky-400.ttf,openmono-brand-700.ttf} video/assets/fonts/

# 1. render frames + encode video (see §5.3 for the script)
PW=~/.npm/_npx/e41f203b7505f1fb/node_modules/playwright \
  node video/capture.mjs

# 2. synthesize + master audio
python3 video/audio.py build/audio.wav 30.0
ffmpeg -hide_banner -nostats -i build/audio.wav \
  -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null -   # read measured_* values
ffmpeg -y -i build/audio.wav -af "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=…:linear=true" \
  -ar 48000 -ac 2 build/audio_master.wav

# 3. mux
ffmpeg -y -i build/video_only.mp4 -i build/audio_master.wav \
  -c:v copy -c:a aac -b:a 192k -ar 48000 -ac 2 -shortest -movflags +faststart \
  videos/death-notes-trailer-16x9.mp4

# 4. thumbnails + QA sheets
ffmpeg -y -i videos/death-notes-trailer-16x9.mp4 -vf "select='eq(n\,600)'" -frames:v 1 videos/thumb-16x9.png
ffmpeg -y -i videos/death-notes-trailer-16x9.mp4 \
  -vf "fps=1,scale=560:-1,tile=3x2:padding=8:margin=8:color=0x0a0a0a" -frames:v 1 videos/qa-16x9-grid.png

# 5. gates
bash video/qa.sh videos/death-notes-trailer-16x9.mp4
```

---

## 13. Bottom line

**Nothing needs to be installed, downloaded, or licensed.** Playwright driving the real notebook in Chromium, a pure-`frame(t)` kinetic engine at the locked tokens, pure-stdlib procedural audio, and ffmpeg mastering produce **studio-grade, fully reproducible, royalty-free** deliverables in **minutes per cut**.

The two cuts must be **separate native renders** (16:9 at 1920×1080, 9:16 at 1080×1920) — the single most important production rule discovered here. Guard the fonts, guard the color range, and the pipeline is dependable.

Bloodshot is a genuine bonus: it already renders 1080p60 on this iGPU and is the culturally authentic tool, so it is worth a Wave-2 attempt to composite the real-app plate into a Bloodshot film for its grade and bloom — **but the films must not block on it.**
