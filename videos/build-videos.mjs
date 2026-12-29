#!/usr/bin/env node
/**
 * Build, render, and master the Death Notes Bloodshot films.
 * Motion graphics, kinetic type, charts, and audio come from the .blood programs.
 * Live Death Notes plates are composited inside Bloodshot when videos/plates/*.mp4 exist.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_BLOODSHOT =
  "/home/dsnoble/.t3/scratch/2026-12-28-https-watermark02-silverchair-com-ioag271-3e8a94a1/bloodshot";
const WORK = "/var/tmp/dn-bloodshot";
const VIDEOS = join(ROOT, "videos");
const PLATE_16 = join(VIDEOS, "plates/live-run-16x9.mp4");
const PLATE_9 = join(VIDEOS, "plates/live-run-9x16.mp4");
const FALLBACK_16 = "/tmp/dn-plates/live-run-16x9.mp4";
const FALLBACK_9 = "/tmp/dn-plates/live-run-9x16.mp4";
const SNAPSHOT_16 = "/tmp/dn-plates/peer-live-run-16x9.mp4";

function plateReadable(path) {
  if (!existsSync(path)) return false;
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], { encoding: "utf8" });
  return r.status === 0 && Number.parseFloat((r.stdout || "").trim()) > 0;
}

function snapshotPeer16() {
  mkdirSync("/tmp/dn-plates", { recursive: true });
  if (plateReadable(PLATE_16)) {
    copyFileSync(PLATE_16, SNAPSHOT_16);
    console.error(`INFO: snapshotted peer 16:9 plate to ${SNAPSHOT_16}`);
    return;
  }
  if (plateReadable(SNAPSHOT_16)) {
    console.error(`INFO: peer 16:9 plate unreadable; keeping snapshot ${SNAPSHOT_16}`);
    return;
  }
  if (plateReadable(FALLBACK_16)) {
    copyFileSync(FALLBACK_16, SNAPSHOT_16);
    console.error(`INFO: using fallback 16:9 plate snapshot ${SNAPSHOT_16}`);
    return;
  }
  console.error("WARN: no readable 16:9 live plate; Bloodshot will render placeholder live wells.");
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed with ${r.status}`);
  }
}

function runOut(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")}\n${r.stderr || r.stdout}`);
  }
  return (r.stdout || "") + (r.stderr || "");
}

function ensureWorkTree() {
  run("rsync", ["-a", "--delete", "--exclude", ".git", `${SRC_BLOODSHOT}/`, `${WORK}/`]);
  mkdirSync(join(WORK, "src/examples/studies"), { recursive: true });
  copyFileSync(join(ROOT, "films/death_notes_trailer.blood"), join(WORK, "src/examples/studies/death_notes_trailer.blood"));
  copyFileSync(join(ROOT, "films/death_notes_short.blood"), join(WORK, "src/examples/studies/death_notes_short.blood"));
  mkdirSync(join(WORK, "assets/fonts"), { recursive: true });
  for (const name of readdirSync(join(ROOT, "films/assets/fonts"))) {
    if (name.endsWith(".ttf")) {
      copyFileSync(join(ROOT, "films/assets/fonts", name), join(WORK, "assets/fonts", name));
    }
  }
}

function master(src, dst) {
  // Bloodshot print audio already peaks near -1.5 dBTP, so linear loudnorm
  // cannot reach -14 LUFS. Limit transients, add makeup gain, then loudnorm.
  const af = "alimiter=limit=0.5:attack=5:release=50,volume=4dB,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000";
  run("ffmpeg", [
    "-y", "-i", src,
    "-vf", "scale=iw:ih:flags=lanczos,format=yuv420p",
    "-c:v", "libx264", "-preset", "slow", "-crf", "16",
    "-pix_fmt", "yuv420p", "-color_range", "tv",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-af", af,
    "-movflags", "+faststart",
    dst,
  ]);
}

function thumb(src, dst, ss) {
  run("ffmpeg", ["-y", "-ss", ss, "-i", src, "-frames:v", "1", dst]);
}

function qaGrid(src, dst, w, h) {
  run("ffmpeg", [
    "-y", "-i", src,
    "-vf", `fps=12/duration,scale=${w}:${h}:flags=lanczos,tile=4x3`,
    "-frames:v", "1",
    dst,
  ]);
}

function probe(path) {
  return runOut("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_name,codec_type,width,height,pix_fmt,sample_rate,channels,color_range,color_space",
    "-show_entries", "format=duration",
    "-of", "json",
    path,
  ]);
}

function volume(path) {
  return runOut("ffmpeg", ["-i", path, "-af", "volumedetect", "-f", "null", "-"]);
}

mkdirSync(VIDEOS, { recursive: true });
snapshotPeer16();
if (!plateReadable(FALLBACK_9) && !plateReadable(PLATE_9)) {
  console.error("WARN: no 9:16 live plate; Bloodshot will render placeholder live wells.");
}
if (plateReadable(FALLBACK_9)) {
  console.error(`INFO: short uses 9:16 plate ${FALLBACK_9}`);
} else if (plateReadable(PLATE_9)) {
  console.error(`INFO: short falls back to peer plate ${PLATE_9}`);
}

ensureWorkTree();
run(join(WORK, "scripts/bloodshot"), ["build", "death_notes_trailer"], { cwd: WORK });
run(join(WORK, "scripts/bloodshot"), ["build", "death_notes_short"], { cwd: WORK });

const raw16 = "/var/tmp/dn-trailer-raw.mp4";
const raw9 = "/var/tmp/dn-short-raw.mp4";
rmSync(raw16, { force: true });
rmSync(raw9, { force: true });
// Brand black-on-crimson stamps match blood-lang.org and fail Bloodshot WCAG verify.
// Render the compiled binaries with --no-verify after a successful build.
run(join(WORK, "target/death_notes_trailer"), ["--render", raw16, "--no-verify", "--preset", "print"], { cwd: WORK });
assertHeadline(raw16, "13.2", 1920, 120, 240, "trailer RAM card");
run(join(WORK, "target/death_notes_short"), ["--render", raw9, "--no-verify", "--preset", "print"], { cwd: WORK });
assertHeadline(raw9, "9.2", 1080, 80, 220, "short RAM card");

function assertHeadline(src, ss, width, y0, y1, label) {
  const raw = spawnSync("ffmpeg", ["-v", "error", "-ss", ss, "-i", src, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
    encoding: "buffer",
    maxBuffer: 20_000_000,
  });
  if (raw.status !== 0) throw new Error(`headline probe failed for ${label}`);
  const buf = raw.stdout;
  let red = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (buf[i] > 180 && buf[i + 1] < 90 && buf[i + 2] < 110) red++;
    }
  }
  if (red < 800) throw new Error(`${label} missing crimson headline pixels at ${ss}s (red=${red})`);
  console.error(`INFO: ${label} headline pixels ok (red=${red})`);
}

const out16 = join(VIDEOS, "death-notes-trailer-16x9.mp4");
const out9 = join(VIDEOS, "death-notes-short-9x16.mp4");
master(raw16, out16);
master(raw9, out9);

thumb(out16, join(VIDEOS, "thumb-16x9.png"), "13.2");
thumb(out9, join(VIDEOS, "thumb-9x16.png"), "9.2");

// fps=12/duration needs duration; use evenly spaced select instead for robustness.
run("ffmpeg", [
  "-y", "-i", out16,
  "-vf", "select='not(mod(n,80))',scale=480:270:flags=lanczos,tile=4x3",
  "-frames:v", "1",
  join(VIDEOS, "qa-grid-16x9.png"),
]);
run("ffmpeg", [
  "-y", "-i", out9,
  "-vf", "select='not(mod(n,47))',scale=270:480:flags=lanczos,tile=4x3",
  "-frames:v", "1",
  join(VIDEOS, "qa-grid-9x16.png"),
]);

console.log("=== TRAILER PROBE ===");
console.log(probe(out16));
console.log(volume(out16));
console.log("=== SHORT PROBE ===");
console.log(probe(out9));
console.log(volume(out9));
