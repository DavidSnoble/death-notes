# Blood Video Culture & Death Notes Creative Style

**Role:** `grok-blood-videos`  
**Swarm:** `death-notes-2026-12-29`  
**Date:** 2026-12-29  
**Owned path:** `research/07-blood-video-culture-style.md`

This report answers what people have actually been making with **Blood** and **Bloodshot**, then translates that culture into a product visual vein and three Death Notes storyboards.

---

## 1. Key discovery: what “bloodshot” is

**Bloodshot is not voice-to-text.** It is Anomaly’s code-first film studio, written in Blood.

| Name | What it actually is | Canonical URL |
|---|---|---|
| **Blood** | Memory-safe systems language from Anomaly (OpenCode team). Public launch **2026-12-22** by Kit Langton. Pre-alpha. | https://blood-lang.org |
| **Bloodshot** | Deterministic film studio in Blood: 3D path tracing, kinetic type, compositing, edit, sound. Public **2026-12-25**, `v0.1.x`, MIT. Films compile to a ~5 MB native binary. Every frame is a pure function of time. | https://github.com/anomalyco/bloodshot |
| **bloodlang.org** | Wrong host. Design peer confirmed DNS failure. Use **blood-lang.org**. | — |

The user’s phrase “what people have been making with bloodshot” maps to a real, week-old viral culture:

1. Anomaly launched Blood with a **cinematic X film**, not a README.
2. They then launched **Bloodshot**, a tool for making those films in Blood.
3. The community answered with YouTube breakdowns, Blender comparisons, games, WASM demos, and agent-made shorts.

Voice dictation in this ecosystem is a different product: **Hex** (Anomaly local dictation). Do not conflate Hex with Bloodshot.

### 1.1 Timeline of the video culture (Dec 2026)

| Date | Event | Reach / notes |
|---|---|---|
| 2026-12-15 | Blood Motion pipeline (Blood + Blender, agent-choreographed) | Pre-launch film stack |
| 2026-12-21 | Kit Langton 4K CGI teaser: “rendered with blood. scored with blood.” | Blood-native picture + score |
| 2026-12-21 | Ryan Vogel: “meet my little bloodshot” (1:13, landscape) | ~17k views |
| 2026-12-22 | Blood public launch film **BLOOD** (3m44s) | **1.64M+ views**, 13.8k+ likes; GitHub #1 / HN |
| 2026-12-22 | “tomorrow” 20.6s 3D VFX countdown | OpenCode + image gen + Baku + Blender + Bloodshot |
| 2026-12-22 | Ryan Vogel VFX reveal, “cutting edge AI lab at anomaly” | **270k+ views**; Hollywood-grade CGI, not a video model |
| 2026-12-22 | Vogel follow-up VFX shot (1:19) | ~36k views |
| 2026-12-25 | Bloodshot launch film about a grain of salt | Kinetic type lands on spoken words (“salt”) |
| 2026-12-25–29 | YouTube wave: Khalid, OrcDev, Tool Man, Developers Digest, Prompt Engineering, AlexTech Labs, Jad M.H | Community explainers + Blender bake-offs |

Community Blood builds shown in those videos include: WebDevCody’s 1M zombies in WASM, Blood Transfusion file drop, BLOOM (DOOM shareware in one Blood file), Mighty Creation, Blood Native apps, Retina films, Blood Watch.

### 1.2 Local user context (read-only)

- `/home/dsnoble/Projects` and `/home/dsnoble/workspace`: **no Blood/Bloodshot video projects**.
- Installed compiler: `blood 0.0.26 (#9278c48e)` at `~/.blood/bin/blood`.
- Prior Bloodshot work exists at  
  `/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/`  
  including a cloned `bloodshot/` tree, compiled films (`copper_relay`, four `ioag271_*` explainers), and 1920×1080@60fps 16s clips. That series is a **scientific explainer** look (midnight field, teal/gold diagrams), useful as proof the Linux Bloodshot toolchain already rendered here. Death Notes should **not** inherit that teal scientific palette; it should inherit **blood-lang.org black/crimson**.
- Paglit’s `blood-bridge.css` is a paper/sepia/night reading theme, unrelated to Blood launch identity.

---

## 2. What the videos look and sound like

I could not play X/YouTube binaries inside this research budget. Style is reconstructed from: official Blood OG card, live `blood-lang.org` CSS tokens (peer extract), Bloodshot README/skill/graphics docs, Sulat’s frame-level notes on the salt film, Anomaly Index film metadata, Copper Relay’s official still, and the user’s prior Bloodshot renders.

### 2.1 Two official visual registers

**Register A — blood-lang.org product identity (must stay faithful)**

From the live site card and CSS:

- Ground: `--bs-ground: #0a0a0a`
- Accent: `--bs-red: #dc1f3a` (warn/danger nearby: `#ff4258`, `#ff4057`)
- Head ink: `--bs-head-ink: #f2f2f2`; body `#e3e1dd`; mute `#8a8a8a` / `#686868`
- Wordmark: **Anton** / Impact / Arial Narrow Bold — heavy condensed **BLOOD**
- Body/code: **OpenMono Kinky** (Anomaly monospace), fallback IBM Plex Mono
- Motifs: crimson droplet; red stamp pills behind keywords (`STUPIDLY FAST`, `TYPED EFFECTS`, `BUILT-IN VERIFICATION`, `NATIVE UI`); lowercase editorial captions; stamp-ink SVG filters on highlighted words
- Voice: terse, lowercase, confident. “a stupidly fast language for building anything.”

**Register B — Bloodshot / Anomaly launch-film cinema**

- Dark studio, wet reflective floor, volumetric haze, practical red rim light
- Extruded black 3D type + blood-red brush calligraphy (Bloodshot still overlays ブラッドショット)
- Film explains itself: Kit’s Bloodshot film *is* the demo (“the whole video is just a function of time to image”)
- Kinetic type timed to speech; picture and sound share one beat grid
- Proof over talking head: show the still, the scrub, the compile, the live page
- Recurring gag: “You thought it was a video model?” — the flex is that the pixels are code

Death Notes should **live in Register A** for the product UI, and **borrow Register B’s motion grammar** for launch films: dark field, crimson strike, kinetic lockup, demo proof, URL end card.

### 2.2 Pacing, duration, aspect

| Artifact | Aspect | Duration | Job |
|---|---|---|---|
| Blood “tomorrow” teaser | 16:9 | 20.6s | Countdown / mystery |
| Vogel Bloodshot demos | 16:9 | 1:13–1:19 | VFX proof |
| Blood launch film BLOOD | 16:9 | 3m44s | Full launch narrative |
| Anomaly Silicon Valley clip | 16:9 | 22s | Victory lap |
| Tool Man Blood short | 16:9 | 1:26 | Benchmark hook |
| User’s prior Bloodshot clips | 1920×1080 @ 60fps | 16.0s | Beat-locked explainer |
| Copper Relay (official starter) | 1920×1080 @ 60fps | 2.5s | One contact, lamp + tick |

Viral Blood clips hook in **under 2 seconds** with a name lockup or an impossible demo (1M zombies, 4K CGI, “BLOOD”). YouTube explainers run 6–12 minutes and recycle the same X clips.

Death Notes delivery targets from the brief fit this culture:

- **16:9 launch trailer, 25–35s** — between the 20.6s teaser and a short launch film
- **9:16 short, 15–20s** — X/Reels cut of the same proof
- Optional feature reel ~20s

Bloodshot layout space is **960×540 points → 1920×1080 at 2×**. Vertical films need a dedicated 540×960 pt canvas (1080×1920). Do not crop the 16:9 master and hope type survives.

### 2.3 Motion grammar (from Bloodshot craft docs)

Use these as production rules, not decoration:

- One specific action per shot: “the pin touches the socket. the socket lights.”
- Kinetic reveals: `TextReveal` modes `RollUp`, `InkSweep`, `LetterRise`, `KerningSnap`, `Odometer`
- Land the stressed word on the voice / on the beat
- No `Smoothstep` on position, scale, or camera glides; use snap / cubic-out / springs
- Hold readable type: if a viewer must pause, the frame failed
- Fast moves get directional blur, not ghost copies
- Dark gradients: 16-bit composite + cinema grade to avoid H.264 banding
- Flash safety: ≤2 flashes per sliding second
- Sound: silence stays silent; master once; picture and SFX on one `BeatGrid`
- Charts: Bloodshot already ships `draw_bar_chart` / `draw_sparkline` — useful for the regression payoff, but the **hero chart in Video 1 should be the real notebook SVG**, captured from the running product

### 2.4 Audio

Anomaly films are scored, not stock-music beds. Copper Relay synthesizes a 660 Hz tick on contact. Launch culture favors:

- Low pulse / dry kick under the lockup
- UI ticks on cell execute
- A single crimson “hit” when the chart lands
- Optional short VO in Kit’s cadence: short sentences, present tense, no hype adjectives stacked
- Master toward a social loudness target; Bloodshot’s own path is BS.1770-4

Death Notes does **not** need a celebrity VO. Kinetic type + SFX can carry the 15–30s cuts. If VO is used, keep it dry and close.

**Local constraint (pipeline peer, verified):** this machine has **no TTS** (no espeak/piper/festival). Plan the films as kinetic type + procedural SFX. Do not storyboard spoken VO unless a voice asset is supplied later.

### 2.5 Storytelling pattern that actually spread

The winning Blood videos share one arc:

1. **Name slam** (BLOOD / BLOODSHOT) in the first second  
2. **Impossible or specific proof** (CGI, zombie count, compile time, live page)  
3. **Show the mechanism** (code, scrub, browser)  
4. **End card with a URL**

Community videos then remix that proof: “I installed it”, “I rebuilt X”, “Blender vs Bloodshot”. Death Notes should ship the official proof first; remix culture can follow.

### 2.6 What *not* to copy

- Do not pastiche the *Death Note* anime (character likeness, Ryuk, the exact notebook prop from the show). The product name can nod; the pictures must be original.
- Do not use the ioag271 teal/gold scientific HUD.
- Do not invent Blood syntax. Effects in Blood 0.0.26 are **services**: `needs { S }`, `provide { L } { .. }`, `fails` / `try` / `catch`. There is no `perform` / `resume` algebraic-effect surface. (`grok-blood-examples` finding.)
- Do not cite `bloodlang.org`.
- Do not fake a browser demo. Capture the real notebook once it runs.

---

## 3. Product visual vein (share with design + notebook UX)

Death Notes is a Blood notebook, so the chrome should feel like **blood-lang.org learned Jupyter**, with launch-film energy reserved for motion, not for rainbow UI.

### 3.1 Tokens (lock these unless `grok-bloodlang-design` publishes a measured override)

```
--dn-ground:     #0a0a0a
--dn-raised:     #131211
--dn-ink:        #f2f2f2
--dn-ink-body:   #e3e1dd
--dn-mute:       #8a8a8a
--dn-red:        #dc1f3a
--dn-red-hot:    #ff4258
--dn-rule:       #262626
--dn-wordmark:   "Anton", Impact, "Arial Narrow Bold", sans-serif
--dn-mono:       "OpenMono Kinky", "IBM Plex Mono", ui-monospace, monospace
```

**Font availability on this host:** Anton and OpenMono are **not** installed system-wide. `blood-lang.org` self-hosts `anton.woff2` and OpenMono Kinky/Cond woff2. Product UI and video stage must ship those files (`@font-face` + `document.fonts.load`). JetBrainsMono NF is installed and is an acceptable emergency mono fallback; it is **not** the Blood identity face.

### 3.2 Notebook chrome

- Near-black page, hairline rules, OpenMono cells
- Crimson used as **stamp / run / active cell**, never as a full-page wash
- Wordmark: droplet + **DEATH NOTES** in condensed caps; subtitle in lowercase mono: `jupyter notebooks for blood`
- Markdown cells: lowercase editorial, same voice as blood-lang.org
- Output: SVG charts in crimson stroke on black, not default Matplotlib rainbow
- Subtle motion only: stamp ink on run, 120–180ms cell focus, chart stroke draw. No particle soup in the product UI
- Mobile 390×844: stacked cells, no horizontal overflow, run button reachable

### 3.3 Death Notes metaphor, original execution

Treat the notebook as a **black casebook**: numbered cells like entries, a crimson rule in the margin, execute as “write it down and it happens.” Typography and the droplet carry Blood. No anime screenshots, no licensed fonts from the show.

### 3.4 Video vs product

| Surface | Motion | Type | Proof |
|---|---|---|---|
| Product UI | Subtle, 60fps-capable CSS | OpenMono + Anton lockup | Live kernel |
| Launch films | Kinetic, beat-locked, Bloodshot | Same faces, larger, stamped | Screen capture of the real app + Bloodshot titles |

---

## 4. Storyboards (render after Death Notes is built)

All three films assume:

- Live URL: `https://deathnotes.dsnoble.com` (locked by infra peer; loopback `127.0.0.1:8819`)
- Example: house-price linear regression in pure Blood, running in the browser notebook
- Effects beat uses real `needs` / `provide` Blood, not fictional handlers
- Engine preference: **Bloodshot** on this Linux host (already proven 2026-12-28), with Playwright/Chromium captures of the real UI composited as plates
- Fallback only if Bloodshot cannot composite browser plates: Remotion/ffmpeg — pipeline peer owns that choice

Shared end-card lockup:

```
DEATH NOTES
jupyter notebooks for blood
deathnotes.dsnoble.com
open source
```

### Video 1 — 16:9 Launch Trailer (~30s, 1920×1080, 60fps)

**Hook (0.0–2.0s).** Black. Crimson droplet hits center, ink-spreads. Anton slam: `DEATH NOTES`. Subline stamps in: `jupyter notebooks for blood`. SFX: low hit + dry tick.

**World (2.0–6.0s).** Hard cut to the real notebook, full-bleed browser chrome stripped to a thin dark frame. Cursor opens `house-prices`. Markdown cell already reads like a lab note: `fit price ~ sqft. pure blood. no python.`

**Write (6.0–12.0s).** Condensed: cells appear as stamped entries. Show real Blood 0.0.26 surface (examples peer owns exact source). Camera stays locked; only the caret and stamp move. Kinetic labels, timed to ticks: `cells` / `kernel` / `wasm`.

**Run (12.0–20.0s).** Click Run. Cell status flashes crimson, then settles. Stdout prints coefficients. Cut to the SVG scatter + fit line drawing on. This is the money shot: **the chart is the live notebook output**, not a Bloodshot fake.

**Effects flash (20.0–24.0s).** Split or punch-in on a second cell: a function signature with `needs { ... }` and a test that `provide`s a fake clock/fs. On-screen stamp: `TYPED EFFECTS`. Keep it one beat; do not lecture.

**Proof + CTA (24.0–30.0s).** URL bar types `deathnotes.dsnoble.com`. End card: droplet, DEATH NOTES, `open source`, GitHub. Hold 1.5s of silence after the last hit.

Shot list:

| t | Picture | Type | Sound |
|---|---|---|---|
| 0.0 | Droplet + ink | — | hit |
| 0.6 | Title slam | DEATH NOTES | sub drop |
| 2.0 | Notebook UI | house-prices | room tone off |
| 6.0 | Code write | cells / kernel / wasm | key ticks |
| 12.0 | Run | RUN | execute tick |
| 16.0 | SVG chart draws | price ~ sqft | line whoosh |
| 20.0 | `needs` / `provide` | TYPED EFFECTS | stamp |
| 24.0 | Live URL | deathnotes.dsnoble.com | UI tick |
| 27.0 | End card | open source | resolve |

### Video 2 — 9:16 Vertical Short (~18s, 1080×1920, 60fps)

**Purpose:** X / Reels / Shorts. Same proof, tighter crop, bigger type.

**Safe area:** keep titles inside 1080×1420; leave 250px bottom for UI chrome on phones.

| t | Picture | On-screen type |
|---|---|---|
| 0.0–1.5 | Droplet + `DEATH NOTES` filling the vertical frame | DEATH NOTES |
| 1.5–4.0 | Thumb-scroll of the notebook, cells stacked | notebooks for blood |
| 4.0–9.0 | Extreme crop on Blood regression cell; caret writes the fit | write blood. run it. |
| 9.0–13.0 | Run tap; coefficients; chart fills the vertical stage | price ~ sqft |
| 13.0–18.0 | URL + open source, droplet | deathnotes.dsnoble.com |

Pacing: cut on every beat of a 120 BPM grid (Bloodshot `BeatGrid`). No shot longer than 4s except the chart hold.

### Video 3 — Effects / Feature Reel (~20s, 16:9) optional

Four stamped chapters, 5s each:

1. `CELLS` — markdown + Blood code + output in one scroll  
2. `BROWSER` — WASM/kernel run with no local install (wording must match arch peer: native kernel vs WASM)  
3. `TYPED EFFECTS` — `needs` / `provide` replacing a clock in a test cell  
4. `CHARTS` — SVG output from the house-price fit  

End on the same lockup as Video 1. This reel is for docs/README, not the primary X launch.

### 4.1 Capture list for the pipeline peer

Once the app runs:

1. Desktop 1440×900 (or 1920×1080) recording of: open notebook → run regression → chart visible  
2. Same flow at 390×844 for the vertical cut  
3. Isolated SVG chart still, black background  
4. Isolated code-cell still, real Blood source from examples peer  
5. Favicon/droplet + wordmark SVG from design peer  

Do not start final renders until those plates exist. Title cards and kinetic type can be blocked in Bloodshot now.

### 4.2 Suggested Bloodshot film names

- `death_notes_launch` — Video 1  
- `death_notes_short` — Video 2  
- `death_notes_features` — Video 3  

Export presets: 1080p60 H.264 for YouTube/site; `social-x` if the Bloodshot CLI preset still exists on the installed tree.

---

## 5. Production recommendation

**Primary renderer: Bloodshot.** Reasons:

- It *is* the culture the user asked to match
- User already compiled and rendered Bloodshot films on this Linux machine yesterday
- Deterministic frames, kinetic type, beat-grid audio, `--lint` / `qa` gates
- Official install: `curl -fsSL https://anoma.ly/release/bloodshot/cli/stable/install | sh`

**Linux caveats** (from public Bloodshot notes, still relevant): FFmpeg version sensitivity; some grade/LUT gaps vs macOS; 3D may need `BLOODSHOT_TRACE=cpu`. Death Notes films are mostly **2D kinetic type + UI plates**, so they sit on the safer Linux path (closer to Copper Relay than Celadon).

**Hybrid:** Playwright captures the real notebook; Bloodshot draws titles, stamps, droplet, end card, and mix. That is how Anomaly’s own teasers mixed engines, minus Blender unless a 3D droplet hero is worth the cost.

**Fallback the pipeline peer already measured:** Playwright + system Chromium (`executablePath: '/usr/bin/chromium'`) + Canvas2D/SVG frame(t) + stdlib WAV + ffmpeg loudnorm. Use that path if Bloodshot cannot composite browser plates cleanly. Either way: self-host Anton/OpenMono, no VO, real notebook footage, black/crimson tokens.

Examples peer verified the hero demo on Blood 0.0.26: OLS house fit, n=12, RMSE≈3.07. On-screen chart labels should use the locked numbers from `research/04-blood-examples-spec.md`, not invented stats.

---

## 6. Handoffs

| Peer | Need from this report |
|---|---|
| `grok-bloodlang-design` | Tokens in §3.1; stamp pills; Anton + OpenMono; crimson `#dc1f3a`; no teal scientific HUD |
| `grok-notebook-ux` | Product motion stays subtle; video captures need a clean chrome-free demo mode if possible |
| `grok-blood-examples` | Exact regression + `needs`/`provide` cell source for on-screen code |
| `grok-blood-arch` | Whether browser execution is WASM or a server kernel — Video 3 copy depends on this |
| `deepseek-video-pipeline` | Storyboards §4; Bloodshot-first; capture list §4.1; 16:9 and 9:16 canvases |
| `deepseek-dsnoble-infra` | Confirm `deathnotes.dsnoble.com` before end cards are locked |

---

## 7. Sources (budget: 10 web searches/fetches)

Searches/fetches used:

1. `"bloodshot" AI video coding Remotion 2025 2026`
2. `bloodlang.org Blood programming language videos demo 2025 2026`
3. `"bloodshot" bloodlang OR "blood lang" OR "blood language" video`
4. `"bloodshot" viral videos YouTube TikTok coding showcase`
5. https://github.com/anomalyco/bloodshot
6. https://blood-lang.org/
7. https://news.sulat.com/2026/12/26/bloodshot/
8. https://anomaly.minpeter.com/media
9. https://raw.githubusercontent.com/anomalyco/bloodshot/HEAD/README.md
10. `Kit Langton BLOODSHOT launch film salt video style kinetic typography 2026`

Also used (not counted as extra web search): Anomaly Index field-log dump from search 4; local Bloodshot tree and renders; peer CSS extract of blood-lang.org; Copper Relay still rendered locally from the existing binary.

YouTube/X videos identified but not played frame-by-frame:

- https://www.youtube.com/watch?v=wACQq-mEjyk — Khalid, Blood overview  
- https://www.youtube.com/watch?v=bYXxa2bBPmQ — OrcDev, community builds  
- https://www.youtube.com/watch?v=qM0ioBWsdwE — Tool Man short  
- https://www.youtube.com/watch?v=tF1XM_RmHCI — Developers Digest  
- https://www.youtube.com/watch?v=CKn-dcsKZ8k — Bloodshot vs Blender  
- https://www.youtube.com/watch?v=rWNlhVv4S3c — Prompt Engineering  
- Kit Langton X: BLOOD (2026-12-22), BLOODSHOT (2026-12-25)

---

## 8. Assumptions for later waves

- Public hostname is locked: `deathnotes.dsnoble.com` (infra peer; Cloudflare dashboard step still required for public DNS)
- House-price linear regression remains the hero demo
- Design peer may refine hex values after measuring live CSS; `#0a0a0a` / `#dc1f3a` / Anton / OpenMono are the current lock
- Final films wait until the notebook UI and example actually run
