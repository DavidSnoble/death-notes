# Death Notes Bloodshot films

Official launch films written in Blood and rendered with Anomaly's Bloodshot (`anomalyco/bloodshot`).

| Film | Source | Canvas | Duration |
|---|---|---|---|
| 16:9 trailer | `films/death_notes_trailer.blood` | 960×540 pt → 1920×1080 @ 30 fps | 32 s |
| 9:16 short | `films/death_notes_short.blood` | 540×960 pt → 1080×1920 @ 30 fps | 19 s |

The vertical short is a native 9:16 canvas. It is never a cropped 16:9 master. Bottom 250 px stay clear.

## Locked picture

- Ground `#0a0a0a`, crimson `#dc1f3a`, bright `#ff4258`, ink `#f4f2ee`, surface `#131211`
- Faces: Anton + OpenMono (`films/assets/fonts/*.ttf`, copied into the Bloodshot work tree)
- 16:9 live plate: `/tmp/dn-plates/peer-live-run-16x9.mp4`, a stable snapshot of peer `videos/plates/live-run-16x9.mp4` (fallback `/tmp/dn-plates/live-run-16x9.mp4`)
- 9:16 live plate: `/tmp/dn-plates/live-run-9x16.mp4` at 1080×1920, timed so the 6 s live act opens on the notebook and holds OLS RMSE `3.07`, GD MSE `10.64`, and both crimson charts. Peer fallback: `videos/plates/live-run-9x16.mp4`.
- Both plates are live house-prices runs that finish on OLS RMSE `3.07`, GD MSE `10.64`, and the crimson charts.
- Bloodshot composites those plates with `VideoSource` / `Stage.video_clipped` when the files exist

## Measured callouts (do not invent)

From `benchmarks/footprint/REPORT.md` and `benchmarks/compute/REPORT.md`:

- Idle RAM, 5 notebooks: Death Notes native **3.0 MB** vs JupyterLab **387.6 MB** → **129× less RAM**
- Boot → first result: **13 ms** vs JupyterLab first result **1,189 ms** / server boot **2,360 ms** → **93×–181×**
- House GD 2,000×500: Blood **3.73 ms** vs Python **310.5 ms** → **83×**
- Monte Carlo 5,000,000 darts: Blood **17.2 ms** vs Python **5,220 ms** → **304×**; **6.9 MB** vs NumPy **227.5 MB**
- Install: native `death-notes-server` **1.3 MB** vs JupyterLab venv **168 MB** → **129× smaller**

## Build and render

Bloodshot on this machine is the 2026-12-28 snapshot (Blood 0.0.23). Keep the original tree clean; compile from a work copy.

```sh
# one-shot pipeline used for the masters
node videos/build-videos.mjs
```

Manual equivalent:

```sh
WORK=/var/tmp/dn-bloodshot
SRC=/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/bloodshot
rsync -a --delete --exclude .git "$SRC/" "$WORK/"
cp films/death_notes_trailer.blood "$WORK/src/examples/studies/"
cp films/death_notes_short.blood "$WORK/src/examples/studies/"
cp films/assets/fonts/*.ttf "$WORK/assets/fonts/"
cd "$WORK"
./scripts/bloodshot build death_notes_trailer
./scripts/bloodshot build death_notes_short
# Brand black-on-crimson stamps match blood-lang.org and fail Bloodshot WCAG verify.
# Shutter is off so live UI plates stay crisp while they scroll.
./target/death_notes_trailer --render /var/tmp/dn-trailer-raw.mp4 --no-verify --preset print
./target/death_notes_short --render /var/tmp/dn-short-raw.mp4 --no-verify --preset print
```

`videos/build-videos.mjs` then masters both movies (`alimiter` + makeup gain + `loudnorm -14 LUFS`, H.264 `yuv420p` `tv/bt709`, AAC 48 kHz, `+faststart`) and writes thumbs plus 4×3 QA contact sheets. Linear loudnorm alone cannot reach -14 LUFS because the Bloodshot print mix already peaks near -1.5 dBTP.

Place live plates at the absolute paths baked into the `.blood` sources before the final render so Act 2 composites real Death Notes footage inside Bloodshot.
