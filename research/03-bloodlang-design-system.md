# Death Notes — Blood Design System Spec

**Role:** `grok-bloodlang-design`  
**Swarm:** `death-notes-2026-12-29`  
**Inspected:** 2026-12-29  
**Audience:** `grok-notebook-ux`, implementers, `grok-blood-videos`

Death Notes must look like an official companion of the Blood language site: printed ink on a near-black sheet, one crimson, monospace everywhere, square hairline boxes, no glow, no rounded SaaS chrome.

---

## 0. Source of truth (read this first)

| Claimed URL | Result |
|---|---|
| `https://bloodlang.org` | **Does not resolve.** DNS `SERVFAIL` / “No Reachable Authority”. WebFetch returned HTTP 500. |
| **`https://blood-lang.org`** | **Official site.** README “Website” link, GitHub homepage, `site/README.md`. Live HTTP 200 on Cloudflare. |

All tokens below were extracted from live `blood-lang.org` HTML/CSS/SVG on 2026-12-29:

- Homepage HTML: `https://blood-lang.org/`
- Homepage CSS: `https://blood-lang.org/assets/Home.9035b995e687.css` (192 477 bytes)
- Changelog HTML/CSS (docs/subpage): `https://blood-lang.org/changelog` → `/assets/changelog.f7ce959584ee.css`
- Favicon: `https://blood-lang.org/favicon.svg`
- Fonts: `https://blood-lang.org/fonts/*.woff2` (example: `openmono-kinky-400.woff2` → `font/woff2`, immutable cache)

**No local Blood web repo** exists in `~/Projects` or `~/workspace`. Local toolchain is `~/.blood` (`blood 0.0.26`). Site source lives in `anomalyco/blood` (`site/`) and `anomalyco/blood-web`.

**Do not invent a second palette.** Approximate guesses from video stills (`#E31C3D`, `#E10600`, `#0A0A0A` vs `#000`) are close but wrong. Use the hex values in this spec.

**Ignore** `html[data-hemo-mode]` kawaii override (`--bs-red: #ff8fb1`, plum cards, Fredoka). That is an easter egg, not the product identity.

**No playground page** was linked from the homepage. Docs-like surface inspected: `/changelog`. Homepage is the brand sheet; changelog is the boxed companion-page vocabulary (surfaces, rules, command boxes). Death Notes should combine both: homepage brand + changelog surfaces for notebook chrome.

---

## 1. Brand identity

### 1.1 Copy tone (from live homepage)

Terse, lowercase, confident, no corporate gloss.

Live hero lead:

> a **stupidly fast** language for building anything.  
> **memory-safe** with **typed effects** and **built-in verification**.  
> no garbage collector. includes a **native UI** library.

Warning:

> **early pre-alpha.** cryptography and TLS are unaudited. do not use them in production.

Footer:

> ©2026 anomaly · changelog · github · discord · llms.txt

Death Notes copy should follow the same register: short labels (`run all`, `restart`, `export`), lowercase where the official site is lowercase, no “Welcome to your AI-powered notebook journey”.

### 1.2 Logo / droplet

Official favicon (verbatim):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" rx="224" fill="#0e0e0e"/>
  <g transform="translate(512 488) scale(1.5) translate(-512 -513)">
    <path d="M 494.75 307.37 A 20.0 20.0 0 0 1 529.25 307.37 L 648.24 509.99 A 158.0 158.0 0 1 1 375.76 509.99 Z" fill="#dc1f3a"/>
  </g>
</svg>
```

Homepage lockup droplet (same geometry, `currentColor`):

```svg
<svg class="bs-lockup-drop" viewBox="354 297.48 316 450.54" fill="currentColor" aria-hidden="true">
  <path d="M 494.75 307.36 A 20 20 0 0 1 529.25 307.36 L 648.24 510 A 158 158 0 1 1 375.76 510 Z"/>
</svg>
```

Wordmark: SVG `<text>BLOOD</text>` in **Anton**, filled with the lockup color (`--bs-red` `#dc1f3a`). Hover/focus: `#f23652`. Drop aspect-ratio `316 / 450.54`. Cap height `--bs-cap: 48px` desktop; phone `min(88px, 100cqi / 3.695)`.

Lockup construction:

- Drop height = BLOOD cap height
- Drop margin-right = `0.2 * --bs-cap`
- Both drop and word filtered with `#bs-ink` (fractal displacement, scale `1.9`)
- Pressing the drop: `translateY(1px) scale(0.97)`

### 1.3 Death Notes mark (companion, not a replacement)

Keep the official droplet path and `#dc1f3a`. Add a ledger/notebook motif **behind or beside** the drop — ruled lines, a left binding rail — never a second brand color.

Suggested lockup: `[droplet] DEATH NOTES` with `DEATH NOTES` in Anton or OpenMono Cond uppercase, tracking `0.04em`. Favicon: `#0e0e0e` rounded square (`rx` ≈ 22% of size) + crimson droplet + three hairline ledger rules in `#343230` under the drop.

Outbound-link arrow used on the official site (12×12, square caps):

```svg
<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter">
  <path d="M2.25 9.75 9.5 2.5"/>
  <path d="M4.25 2.25H9.75V7.75"/>
</svg>
```

---

## 2. Color tokens (exact)

### 2.1 Canonical product palette

Use **homepage brand reds** + **changelog surfaces**. Homepage body SSR fallback is `#090909`; the sheet token is `#0a0a0a`. Death Notes canvas = `#0a0a0a`. Theme-color meta on the live site is `#090909`; prefer `#0a0a0a` to match `--bs-ground`.

| Token | Hex | Role | Source |
|---|---|---|---|
| `--bs-ground` | `#0a0a0a` | Page canvas | `.blood-sheet`, changelog `:root` |
| body SSR | `#090909` | Pre-CSS fallback / theme-color | homepage `<body>` / `<meta theme-color>` |
| favicon plate | `#0e0e0e` | Icon background | `favicon.svg` |
| `--bs-surface` | `#131211` | Elevated panel, command box, GitHub star button | changelog `:root`; homepage `.start-command` |
| `--bs-surface-2` | `#161618` | Nested / hover surface | changelog `:root` |
| figure well | `#050505` | Recessed figure/output well | homepage `.sd-figure` |
| `--bs-rule` | `#222120` | Hairline | changelog |
| `--bs-rule-strong` | `#343230` | Box border | changelog; homepage command/star buttons |
| rule hover | `#5a5650` | Box border hover | homepage `.start-command:hover` |
| `--rule` (home) | `#262626` | Corner hairline | homepage `.bs-corner-rule` |
| chart rule | `#1d1d1d` | Chart header underline | homepage `.bs-charts-head` |
| `--bs-red` | `#dc1f3a` | Primary accent, keywords, droplet, stamps | everywhere |
| `--bs-red-bright` | `#ff4258` | Warnings, URLs, hover emphasis | changelog; homepage `.hero-warning strong`, `.start-url` |
| lockup hover | `#f23652` | Lockup / stamp hover | homepage `a.bs-lockup:hover` |
| stamp active | `#c0182f` | Stamp press | homepage `a.bs-stamp:active` |
| bar gradient | `#b8162e` → `#dc1f3a` → `#e8324c` | Chart fill | homepage `.bs-fb-fill` |
| `--bs-ink` | `#f4f2ee` | Primary text (docs) | changelog |
| home primary | `#fff` / `#f2f2f2` | Primary text / headings | homepage |
| `--bs-ink-body` | `#c9c6c0` | Body copy (docs) | changelog |
| home code | `#e3e1dd` / `#e2e2e2` / `#f0f0f0` | Code ink | homepage |
| `--bs-ink-2` | `#8a8a8a` (home) / `#94918b` (docs) | Secondary | both |
| `--bs-ink-3` | `#686868` (home) / `#6c6a66` (docs) | Muted, comments, punctuation | both |
| dim chrome | `#5a5a5a` / `#5c5c5c` / `#777` | Corner icons, footnotes | homepage |
| `--danger` | `#ff4057` | Trap / bounds-check danger in demos | homepage `.search-stage` |
| warn note | `#ff4258` | Inline warning | homepage `.source-note[data-tone=warn]` |
| selection | bg `#dc1f3a`, fg `#fff` | `::selection` | homepage |
| stamp type | `#0a0a0a` on `#dc1f3a` | Highlight pills | homepage `.bs-stamp` |
| success-ish | `#e6e6e6` | “ok” diagram ink (no green) | homepage `.pf-site-ok` |

**There is no green success color** on the official site. Success is white/off-white ink; failure/warn is crimson `#dc1f3a` or bright `#ff4258`. Death Notes kernel “idle/ok” should be muted `#8a8a8a` or `#f2f2f2`, never emerald.

Star gem (GitHub CTA only, not a UI token): gradient `#ff7c83` → `#ff1739` → `#80031f`, stroke `#ed2344`, facet `#860322`, highlight `#ffddd4`.

### 2.2 Syntax highlighting (exact)

From homepage CSS comment: *keywords in the drop’s crimson, names crisp, calls a step whiter, types in a muted warm slate, literals in one warm paper tone, punctuation and comments stepped well back.*

| Class | Meaning | Color | Style |
|---|---|---|---|
| `.tk-k` | keyword | `var(--bs-red)` `#dc1f3a` | roman |
| `.tk-t` | type | `#a8a195` | roman |
| `.tk-f` | function / call | `#fff` | roman |
| `.tk-a` | attribute / annotation-like | `#fff` | roman |
| `.tk-s` | string | `#d1bc8c` | roman |
| `.tk-n` | number | `#d1bc8c` | roman |
| `.tk-p` | punctuation | `#686868` | roman |
| `.tk-c` | comment | `#686868` | **italic** |
| default code | names / identifiers | `#e3e1dd` (home source) or `#f0f0f0` (`.bs-code`) | roman |
| `mark` highlight | stamped span | fg `#090909`, bg `#dc1f3a` | weight 700 |

CodeMirror mapping for `grok-notebook-ux`:

```
keyword     → #dc1f3a
type        → #a8a195
function    → #ffffff
attribute   → #ffffff
string      → #d1bc8c
number      → #d1bc8c
punctuation → #686868
comment     → #686868 italic
variable    → #e3e1dd
operator    → #686868
```

Blood 0.0.26 keywords to paint as `.tk-k` (per `grok-notebook-ux`): `fn`, `struct`, `enum`, `impl`, `let`, `mut`, `match`, `linear`, `pub`, `priv`, `namespace`, `needs`, `fails`, `provide`, `service`, `layer`, `try`, `catch`, `fail`. Also `if`, `else`, `loop`, `for`, `in`, `while`, `return`, `defer`, `errdefer`, `fork`. **Not** `effect` / `perform` / `resume`.

### 2.3 Chart / table palette

| Element | Value |
|---|---|
| Blood series | `#dc1f3a` (bars: `#b8162e` → `#dc1f3a` → `#e8324c`) |
| Rival / muted series | `#555` / `#5c5c5c` / hatch `#454545`–`#161616` |
| Void / empty bar | diagonal hatch `#202020` |
| Chart head rule | `1px solid #1d1d1d` |
| Axis / col head | `#555`, 11px |
| Blood value | `#e2e2e2` 12px |
| Rival value | `#5c5c5c` 12px |
| Gain | `#dc1f3a` 12px |
| Table header | `#666`, 11px, bottom `1px solid #262626` |
| Table cell | `#c8c8c8`, bottom `1px solid #151515` |
| Figure well | bg `#050505`, border `1px solid #1f1f1f`, pad 18px |

No rainbow charts. Two inks: crimson and grey.

---

## 3. Typography (exact)

The official site is **monospace-first**. There is no separate “UI sans” except Anton for the BLOOD wordmark and OpenMono Cond for uppercase section titles.

### 3.1 Stacks

```css
--bs-text: "OpenMono Kinky", "OpenMono Kinky Fallback", "Open Mono", "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace;
--bs-wordmark: "Anton", Impact, "Arial Narrow Bold", sans-serif;
--bs-head-face: "OpenMono Cond", "OpenMono Cond Signs", "OpenMono Cond Fallback", var(--bs-text);
--bs-cond: "OpenMono Cond", "OpenMono Cond Fallback", "OpenMono Kinky", ui-monospace, monospace; /* changelog */
```

Homepage also lists IBM Plex Mono in the body stack; changelog drops IBM Plex from `--bs-text`. Death Notes should include IBM Plex Mono as fallback.

### 3.2 Font files (self-host; do not hotlink)

Official CSP is `font-src 'self' data:`. Death Notes on `dsnoble.com` **must self-host** copies. Anton and IBM Plex Mono are also on Google Fonts as fallbacks; **OpenMono Kinky / OpenMono Cond are custom** and only served from blood-lang.org.

| Family | File | Weight | Style |
|---|---|---|---|
| OpenMono Kinky | `https://blood-lang.org/fonts/openmono-kinky-400.woff2` | 400 | normal |
| OpenMono Kinky | `https://blood-lang.org/fonts/openmono-kinky-400i.woff2` | 400 | italic |
| OpenMono Kinky | `https://blood-lang.org/fonts/openmono-brand-500.woff2` | 500 | normal |
| OpenMono Kinky | `https://blood-lang.org/fonts/openmono-brand-700.woff2` | 700 | normal |
| Open Mono | `https://blood-lang.org/fonts/openmono-regular-latin.woff2` (+ `-rest`) | 400 | normal |
| Open Mono | `https://blood-lang.org/fonts/openmono-bold-latin.woff2` (+ `-rest`) | 500–700 | normal |
| OpenMono Cond | `https://blood-lang.org/fonts/openmono-cond-500.woff2` | 500 | normal |
| Anton | `https://blood-lang.org/fonts/anton.woff2` | 400 | normal |
| IBM Plex Mono | `https://blood-lang.org/fonts/ibm-plex-mono-400.woff2` | 400 | normal |
| IBM Plex Mono | `https://blood-lang.org/fonts/ibm-plex-mono-500.woff2` | 500 | normal |

Google Fonts fallbacks if custom files cannot be redistributed:

```
https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:ital,wght@0,400;0,500;1,400;1,500&display=swap
```

Fallback metrics from official CSS:

```css
@font-face { font-family: "OpenMono Kinky Fallback"; src: local("Menlo"), local("Consolas"), local("DejaVu Sans Mono"), local("Courier New"); size-adjust: 99.66%; ascent-override: 92%; descent-override: 24%; line-gap-override: 0%; }
@font-face { font-family: "OpenMono Cond Fallback"; src: local("Menlo"), local("Consolas"), local("Courier New"); size-adjust: 87.2%; ascent-override: 92%; descent-override: 24%; line-gap-override: 0%; }
@font-face { font-family: "Anton Fallback"; src: local("Impact"), local("Haettenschweiler"), local("Arial Narrow Bold"); size-adjust: 98.9%; ascent-override: 98%; descent-override: 18%; line-gap-override: 0%; }
```

### 3.3 Type scale and metrics

| Role | Spec |
|---|---|
| Body (full sheet) | `font-size: clamp(15px, 14px + 0.1vw, 16px)`; `line-height: 1.65` (`--bs-lh`) |
| Changelog body | `clamp(14.5px, 13.8px + 0.1vw, 15.5px)`; `line-height: 1.68` |
| Code (phone) | `--bs-code-fs: clamp(12px, 3.3vw, 13.5px)`; `11.5px` at `max-width: 480px` |
| Headings (rail/docs) | OpenMono Cond 500, size `1.3 * --bs-fs`, tracking `0.04em`, uppercase, color `#f2f2f2` |
| Changelog `h1` | OpenMono Cond 500, `clamp(2rem, 3.8vw, 2.75rem)`, line-height `1.05`, `#fff` |
| Wordmark | Anton 400, color `#dc1f3a` |
| Stamp pills | weight 700, uppercase, tracking `0.04em`, color `#0a0a0a` on crimson |
| Ligatures | **off** for prose (`"calt" 0`); **on** for `pre, code` (contextual common-ligatures) |
| Smoothing | antialiased |
| Numeric | `tabular-nums lining-nums` on charts/tables |
| Italic | comments, footnotes, chart meta (`.tk-c`, `.bs-foot-left`) |

Spacing scale on `.blood-sheet`: `--bs-s1: 8px; --bs-s2: 16px; --bs-s3: 32px; --bs-s4: 64px; --bs-s5: 128px`. At `max-width: 600px`: `--bs-s4: 48px; --bs-s5: 80px`.

---

## 4. Structural aesthetics

Official CSS comment, verbatim in spirit:

> The sheet’s material is blood-lang.org’s: a warm ink-black ground, one printed crimson, and two layers of coarse grain over everything.

And for the full sheet:

> ink (`#fff`, `#8a8a8a`, `#686868` and the drop’s crimson), weight (500/400) and space. No rules, no boxes.

**Death Notes adaptation:** the marketing homepage avoids boxes. Notebook chrome **needs** boxes. Use the changelog/command-box language: **square corners, 1px `#343230` hairline, fill `#131211`**. Radius is `0` for panels. The only radii on the official site are `2px` on stamp ink and `50%` on status dots.

| Trait | Official behavior | Death Notes rule |
|---|---|---|
| Corners | Square boxes; stamp radius `2px` | Cells, trays, buttons: `border-radius: 0` |
| Borders | Hairline `#343230` / `#222120`; homepage bands often **no** rules | Hairlines only; no drop shadows except star-gem |
| Glow | None. Ink displacement filters, not neon | No `box-shadow` glow, no crimson bloom |
| Texture | Grain multiply 0.24 + paper screen 0.025; `#bs-ink` wobble on lockup | Optional grain overlay; keep subtle |
| Focus | Homepage: no outline, control turns white. Changelog: `outline: 1px solid #ff4258; outline-offset: 3px` | Use changelog focus (notebooks need visible keyboard focus) |
| Press | `translateY(1px)` | Same |
| Selection | crimson bg, white fg | Same |
| Motion | 0.15–0.18s color; stamp thump; respect `prefers-reduced-motion` | Same |

Grain overlay (from live CSS): 260×260 fractalNoise `baseFrequency 0.85`, multiply opacity `0.24`, plus inverted paper screen opacity `0.025`.

Layout grid (homepage `.bs-full`):

```
--bs-gutter: clamp(16px, 4vw, 48px);
--bs-page: calc(1200px + 2 * var(--bs-gutter));
--bs-rail-w: 260px;          /* changelog: 252px */
--bs-col-gap: clamp(32px, 4vw, 60px);
```

Responsive ladder: **1180** narrow desktop, **1024** tablet (single column), **640** phone. Touch targets ≥ 40px (`padding: 12px` on corner buttons).

Header/nav: **not** a sticky filled navbar. Lockup sits top-left; folio links (`changelog · github · discord`) sit top-right, muted `#6a6a6a`, separator `·` in `#383838`. Corner tools are `#5a5a5a`, hover `#e6e6e6`.

Hero: left-aligned lockup, lead max `68ch`, stamp links for key claims, warning in `--bs-ink-2` with strong `#ff4258`.

Buttons:

- Text tabs: dim `#686868`, selected `#fff`, crimson underline on tablet
- Command/star: `background #131211; border 1px solid #343230; color #eee`; hover border `#5a5650`
- Stamp CTA: crimson plate, black type
- Links: white, crimson on hover for rail links

Footer: centered, `#909090`, 13px/24px, underline `rgba(255,255,255,.2)`.

---

## 5. Ready-to-paste `:root` token table

Self-host fonts under `/fonts/` (same filenames as blood-lang.org).

```css
/* Death Notes — locked to blood-lang.org live tokens, 2026-12-29 */

@font-face { font-family: "OpenMono Kinky"; src: url("/fonts/openmono-kinky-400.woff2") format("woff2"); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: "OpenMono Kinky"; src: url("/fonts/openmono-kinky-400i.woff2") format("woff2"); font-weight: 400; font-style: italic; font-display: swap; }
@font-face { font-family: "OpenMono Kinky"; src: url("/fonts/openmono-brand-500.woff2") format("woff2"); font-weight: 500; font-style: normal; font-display: swap; }
@font-face { font-family: "OpenMono Kinky"; src: url("/fonts/openmono-brand-700.woff2") format("woff2"); font-weight: 700; font-style: normal; font-display: swap; }
@font-face { font-family: "OpenMono Cond"; src: url("/fonts/openmono-cond-500.woff2") format("woff2"); font-weight: 500; font-style: normal; font-display: swap; }
@font-face { font-family: "Anton"; src: url("/fonts/anton.woff2") format("woff2"); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: "IBM Plex Mono"; src: url("/fonts/ibm-plex-mono-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "IBM Plex Mono"; src: url("/fonts/ibm-plex-mono-500.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "OpenMono Kinky Fallback"; src: local("Menlo"), local("Consolas"), local("DejaVu Sans Mono"), local("Courier New"); size-adjust: 99.66%; ascent-override: 92%; descent-override: 24%; line-gap-override: 0%; }
@font-face { font-family: "OpenMono Cond Fallback"; src: local("Menlo"), local("Consolas"), local("Courier New"); size-adjust: 87.2%; ascent-override: 92%; descent-override: 24%; line-gap-override: 0%; }
@font-face { font-family: "Anton Fallback"; src: local("Impact"), local("Haettenschweiler"), local("Arial Narrow Bold"); size-adjust: 98.9%; ascent-override: 98%; descent-override: 18%; line-gap-override: 0%; }

:root {
  /* type */
  --bs-text: "OpenMono Kinky", "OpenMono Kinky Fallback", "Open Mono", "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace;
  --bs-cond: "OpenMono Cond", "OpenMono Cond Fallback", "OpenMono Kinky", ui-monospace, monospace;
  --bs-wordmark: "Anton", "Anton Fallback", Impact, "Arial Narrow Bold", sans-serif;
  --bs-head-face: "OpenMono Cond", "OpenMono Cond Fallback", var(--bs-text);
  --bs-head-weight: 500;
  --bs-head-track: 0.04em;
  --bs-fs: clamp(15px, 14px + 0.1vw, 16px);
  --bs-lh: 1.65;
  --bs-code-fs: 13.5px;

  /* ground / surfaces */
  --bs-ground: #0a0a0a;
  --bs-ground-ssr: #090909;
  --bs-icon-plate: #0e0e0e;
  --bs-surface: #131211;
  --bs-surface-2: #161618;
  --bs-well: #050505;

  /* rules */
  --bs-rule: #222120;
  --bs-rule-strong: #343230;
  --bs-rule-hover: #5a5650;
  --bs-rule-chart: #1d1d1d;
  --bs-rule-faint: #151515;

  /* crimson */
  --bs-red: #dc1f3a;
  --bs-red-bright: #ff4258;
  --bs-red-hover: #f23652;
  --bs-red-active: #c0182f;
  --bs-red-bar-0: #b8162e;
  --bs-red-bar-1: #e8324c;
  --bs-danger: #ff4057;

  /* ink */
  --bs-ink: #f4f2ee;
  --bs-ink-white: #ffffff;
  --bs-head-ink: #f2f2f2;
  --bs-ink-body: #c9c6c0;
  --bs-code: #e3e1dd;
  --bs-ink-2: #8a8a8a;
  --bs-ink-2-docs: #94918b;
  --bs-ink-3: #686868;
  --bs-ink-3-docs: #6c6a66;
  --bs-dim: #5a5a5a;
  --bs-foot: #909090;

  /* syntax */
  --tk-k: #dc1f3a;
  --tk-t: #a8a195;
  --tk-f: #ffffff;
  --tk-a: #ffffff;
  --tk-s: #d1bc8c;
  --tk-n: #d1bc8c;
  --tk-p: #686868;
  --tk-c: #686868;
  --tk-v: #e3e1dd;

  /* layout */
  --bs-gutter: clamp(16px, 4vw, 48px);
  --bs-page: calc(1200px + 2 * var(--bs-gutter));
  --bs-rail-w: 260px;
  --bs-col-gap: clamp(32px, 4vw, 60px);
  --bs-cap: 48px;
  --bs-s1: 8px;
  --bs-s2: 16px;
  --bs-s3: 32px;
  --bs-s4: 64px;
  --bs-s5: 128px;
  --bs-header-h: 52px;
  --bs-cell-rail: 2px;
  --radius: 0px;
  --stamp-radius: 2px;

  color-scheme: dark;
}

html, body {
  margin: 0;
  background: var(--bs-ground);
  color: var(--bs-ink);
  font-family: var(--bs-text);
  font-size: var(--bs-fs);
  line-height: var(--bs-lh);
  font-variant-ligatures: none;
  font-feature-settings: "calt" 0;
  -webkit-font-smoothing: antialiased;
}

::selection { background: var(--bs-red); color: #fff; }

pre, code, .cm-editor {
  font-family: var(--bs-text);
  font-variant-ligatures: contextual common-ligatures;
  font-feature-settings: "calt" 1;
}
```

---

## 6. Death Notes component visual spec

### 6.1 Top header bar

Height `52px` desktop, `48px` at `390×844`. Background `#0a0a0a`. Bottom hairline `1px solid #222120`. No blur, no translucent glass.

Left → right:

1. **Brand lockup:** droplet (`#dc1f3a`, height 22–28px) + `DEATH NOTES` in Anton or OpenMono Cond uppercase, tracking `0.04em`. Optional tiny `blood` folio in `#6a6a6a` linking to `https://blood-lang.org`.
2. **Notebook selector:** text button, `#c9c6c0`, no chevron chrome; open state `#fff`. Menu panel: `#131211`, border `1px solid #343230`, square.
3. **Actions:** `run all` · `restart` · `export` as text tabs (dim `#686868`, hover `#fff`). `run all` may be a stamp: crimson plate, `#0a0a0a` type, weight 700, uppercase, tracking `0.04em`, radius `2px`.
4. **GitHub:** boxed like official `.star-link`: `#131211` / `#343230`, hover border `#5a5650`. Use outbound arrow SVG.
5. **Kernel status pill:** **not** a rounded capsule. Square stamp or hairline chip:
   - idle: `#8a8a8a` text, 4px `#5a5a5a` square (not circle glow)
   - busy: `#dc1f3a` text + crimson 4px square
   - error: `#ff4258`
   - ok: `#f2f2f2`
   Label lowercase: `idle` / `running` / `error`.

Corner tools stay `#5a5a5a`. Focus-visible: `outline: 1px solid #ff4258; outline-offset: 3px`.

### 6.2 Hero / gallery + workspace

**Gallery (no notebook open):** same sheet as blood-lang.org. Lockup, one-line lead (“interactive notebooks for blood”), stamp links (`stupidly fast`, `in the browser`), gallery of notebook cards.

Card:

```
background: #131211;
border: 1px solid #343230;
border-radius: 0;
padding: 1.2em 1.4em;
color: #e3e1dd;
```

Hover: `border-color: #5a5650`. Title `#f2f2f2`. Meta `#686868`. No thumbnail glow.

**Workspace:** left rail `260px` (notebook outline / cell list) + main column. At `≤1024px` stack to one column. Main measure ~`880px` for markdown; code cells may run full remaining width.

### 6.3 Code cell chrome

Match homepage source blocks: printed code on the sheet, not a VS Code island. For notebook affordance, wrap in changelog box language.

```
.dn-cell {
  background: transparent;          /* or #131211 if a filled card is required */
  border: 0;                        /* idle */
  border-left: 2px solid transparent;
  border-radius: 0;
}
.dn-cell[data-focused] {
  border-left-color: #dc1f3a;       /* focused crimson left rail — homepage already uses
                                       box-shadow: inset 2px 0 var(--bs-red) on .loan-caller */
}
.dn-cell-gutter {
  color: #686868;                   /* In [ ] / In [1] */
  font-variant-numeric: tabular-nums;
  min-width: 6ch;
}
.dn-cell-gutter[data-busy] { color: #dc1f3a; }
```

Execution counter: Jupyter-style `[1]` in `#686868`; running `[*]` in `#dc1f3a`.

Editor: CodeMirror 6, background `#0a0a0a` or `#131211`, caret `#dc1f3a`, selection `rgba(220,31,58,.35)` with white text. Syntax tokens from §2.2. Font size desktop `var(--bs-fs)`; phone `var(--bs-code-fs)`.

Toolbar on cell hover: `run` / `run above` as 12px muted text, hover `#fff`. No icon-button soup.

**Output tray:** recessed well

```
background: #050505;
border-top: 1px solid #1f1f1f;
color: #c9c6c0;
padding: 12px 14px;
```

stdout `#c9c6c0`; stderr `#ff4258`.

**Error diagnostics panel:**

```
border-left: 2px solid #ff4258;
background: #131211;
color: #f4f2ee;
```

Error code / `trap` label as a stamp: bg `#dc1f3a`, fg `#0a0a0a`, weight 700 (homepage `.search-result[data-trap]::before`). Message body `#c9c6c0`. Source span underline `#ff4258`.

### 6.4 Markdown cell chrome

No box. Prose `#f4f2ee` / `#c9c6c0`. `h1–h3` OpenMono Cond 500 uppercase tracking `0.04em` `#f2f2f2`. Links underline `#4d4a46`, hover underline `#dc1f3a`. Inline code `#d1bc8c`. Block quotes: left rail `2px #343230`, italic `#8a8a8a`. Focused markdown cell: same crimson left rail as code cells.

### 6.5 Chart / table / rich output

Tables: header `#666` 11px, rule `#262626`; cells `#c8c8c8`, rule `#151515`; numeric columns tabular. On phone, `display:block; overflow-x:auto`.

Charts: Blood series `#dc1f3a`, comparison `#555`, grid `#1d1d1d`, labels `#8a8a8a`. Bar fill may use the official 3-stop crimson gradient. No legend rainbow.

Images/SVG: sit in `.sd-figure` well (`#050505`, `1px #1f1f1f`).

HTML output: isolate in the well; do not inherit notebook chrome fonts except `var(--bs-text)`.

### 6.6 Mobile `390×844`

Official phone rules to copy:

- Gutter `16px` (`--bs-gutter` min)
- Header actions collapse: brand + kernel chip stay; `run all` stays; `restart`/`export`/`github` move into an overflow text menu
- Notebook selector full remaining width, ellipsis
- Lockup can grow (`--bs-cap` up toward poster size) on gallery; in workspace keep lockup ≤ 28px so cells win
- Code `--bs-code-fs: clamp(12px, 3.3vw, 13.5px)`; at `≤480px` `11.5px`
- Cells full-bleed within gutter; **0 horizontal page overflow**
- Wide tables/charts scroll inside the cell, not the page
- Touch targets ≥ 40px; `-webkit-tap-highlight-color: transparent`
- Tabs/actions: crimson 2px underline for the current item (`max-width: 1024px` official behavior)
- Safe area: `padding` includes `env(safe-area-inset-*)`
- Grain overlay may stay; disable ink displacement on low-power if needed
- `prefers-reduced-motion: reduce` → no stamp thump, no smooth scroll

At 390px specifically: single column, rail becomes a top outline drawer, execution gutter shrinks to `4ch`, markdown `15px/1.65`.

---

## 7. Harmonizing Bloodshot / launch-film energy

From `grok-blood-videos` handoff (seq 291):

- Keep **blood-lang.org black / crimson / mono** in notebook chrome
- Video vein: cinematic dark studio, wet floor, volumetric haze, red rim light, kinetic type, proof-by-demo
- Death Note metaphor + Blood droplet

**Product vs film split (locked):**

| Surface | Treatment |
|---|---|
| Death Notes **app UI** | Printed sheet. Flat `#0a0a0a`. Square hairlines. No haze, no wet floor, no extruded 3D type. |
| Gallery hero / empty state | May use a faint crimson radial like changelog: `radial-gradient(ellipse 56% 28% at 14% 0%, rgba(220,31,58,.09), transparent 72%)` |
| Launch **videos** | Bloodshot cinematic language; lockup still uses official droplet + `#dc1f3a` + Anton |
| Accent hex in videos | `#dc1f3a`, not `#E10600` |

Do not restyle the notebook as a film still. The companion site should feel like blood-lang.org opened a ledger.

---

## 8. Implementation checklist

1. Self-host OpenMono Kinky, OpenMono Cond, Anton, IBM Plex Mono.
2. Paste `:root` from §5. Do not substitute Tailwind `red-600`.
3. Square corners. Crimson left rail on focused cells (`2px #dc1f3a`).
4. Syntax theme = §2.2. Keywords include `needs`/`provide`/`fails`.
5. No green success, no purple accent, no Inter/Roboto.
6. Focus ring = changelog `1px #ff4258`.
7. Mobile 390×844: no horizontal overflow; code 12–13.5px.
8. Official URL in footer/about: `https://blood-lang.org`.
9. Favicon: official droplet geometry on `#0e0e0e`.
10. Optional grain; never neon glow.

---

## 9. Fetch log (budget)

| # | Request | Result |
|---|---|---|
| 1 | `curl https://bloodlang.org` | DNS fail |
| 2 | WebFetch `https://bloodlang.org` | HTTP 500 |
| 3 | WebSearch official site | `blood-lang.org` |
| 4 | HEAD `https://blood-lang.org` | 200 |
| 5 | HEAD `https://bloodlang.dev` | 200 (unrelated; not used) |
| 6 | GET `https://blood-lang.org/` | homepage HTML |
| 7 | GET homepage CSS | tokens, fonts, syntax |
| 8 | GET `favicon.svg` | droplet path |
| 9 | GET `/changelog` + changelog CSS | docs surfaces |
| 10 | HEAD `openmono-kinky-400.woff2` | font confirmed |

Local search: no Blood web checkout in `~/Projects` or `~/workspace`.

---

## 10. Handoff

**Locked for `grok-notebook-ux`:** bg `#0a0a0a`, surface `#131211`, accent `#dc1f3a`, bright `#ff4258`, text `#f4f2ee`, muted `#686868`, code font OpenMono Kinky, wordmark Anton, radius `0`, syntax §2.2.

**Locked for `grok-blood-videos`:** same hexes; cinematic treatment stays in films, not in the notebook chrome.
