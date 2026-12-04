// Thin wrappers around ffmpeg: muxing HLAE recordings, joining segments, montages.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

let ffmpegPath = 'ffmpeg';

function resolve(custom) {
  const candidates = [];
  if (custom) candidates.push(custom);
  // The installer ships ffmpeg in resources\ffmpeg (package.json → build.extraResources).
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe'));
  try {
    const out = execFileSync('where', ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
    candidates.push(...out.split(/\r?\n/).filter(Boolean));
  } catch {}
  candidates.push('C:\\ffmpeg\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffmpeg.exe');
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      ffmpegPath = c;
      return c;
    }
  }
  return null;
}

function run(bin, args, { onProgress, totalSeconds } = {}) {
  return new Promise((resolveP, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let err = '';
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => {
      const s = d.toString();
      err = (err + s).slice(-8000);
      if (onProgress && totalSeconds) {
        const m = /time=(\d+):(\d+):([\d.]+)/.exec(s);
        if (m) onProgress(Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / totalSeconds));
      }
    });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolveP(out) : reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.split('\n').slice(-6).join('\n')}`)));
  });
}

// Reads the input header that `ffmpeg -i` prints, so the installer needs no ffprobe.exe (83 MB).
// ffmpeg exits 1 here ("At least one output file must be specified"): only a missing "Input #0" is a failure.
function probe(file) {
  return new Promise((resolveP, reject) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', () => {
      if (!/^Input #0/m.test(err)) return reject(new Error(`ffmpeg could not read ${path.basename(file)}: ${err.trim().split('\n').slice(-3).join('\n')}`));
      const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
      const v = /Stream #0:\d+.*?: Video: .*/.exec(err)?.[0] || '';
      const size = /, (\d{2,5})x(\d{2,5})\b/.exec(v);
      const fps = parseFloat(/([\d.]+) fps/.exec(v)?.[1]);
      resolveP({
        duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0,
        width: size ? +size[1] : undefined, height: size ? +size[2] : undefined,
        fps: fps ? Math.round(fps) : 60,
        hasAudio: /Stream #0:\d+.*?: Audio:/.test(err),
      });
    });
  });
}

const ENCODERS = {
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'],
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
  h264_amf: ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20'],
  h264_qsv: ['-c:v', 'h264_qsv', '-global_quality', '20'],
};
let chosenEncoder = 'libx264';

// Picks the first hardware encoder that actually works on this PC, else x264.
async function pickEncoder(pref) {
  if (pref && pref !== 'auto') { chosenEncoder = pref; return pref; }
  for (const enc of ['h264_nvenc', 'h264_amf', 'h264_qsv']) {
    try {
      await run(ffmpegPath, ['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30', '-frames:v', '5', ...ENCODERS[enc], '-f', 'null', '-']);
      chosenEncoder = enc;
      return enc;
    } catch {}
  }
  chosenEncoder = 'libx264';
  return chosenEncoder;
}

const videoArgs = () => [...ENCODERS[chosenEncoder], '-pix_fmt', 'yuv420p'];
const audioArgs = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];

// Puts HLAE's separate video.mp4 + audio.wav together (video copied as-is, audio to AAC).
function mux(video, audio, output) {
  const hasAudio = audio && fs.existsSync(audio);
  return run(ffmpegPath, ['-y', '-hide_banner', '-i', video, ...(hasAudio ? ['-i', audio] : []),
    '-map', '0:v', ...(hasAudio ? ['-map', '1:a', ...audioArgs, '-shortest'] : []),
    '-c:v', 'copy', '-movflags', '+faststart', output]);
}

// Joins segments that share the same encoding parameters (no re-encode).
async function concat(inputs, output) {
  if (inputs.length === 1) { fs.copyFileSync(inputs[0], output); return; }
  const list = output + '.txt';
  fs.writeFileSync(list, inputs.map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  try {
    await run(ffmpegPath, ['-y', '-hide_banner', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', output]);
  } finally { fs.rmSync(list, { force: true }); }
}

// Montage with short fade between clips. Everything is normalised to the first clip's size/fps,
// or to what fits in `mb` MB when a target size is given.
async function montage(inputs, output, { fade = 0.25, mb = 0, onProgress, floor } = {}) {
  const infos = await Promise.all(inputs.map(probe));
  const total = infos.reduce((s, x) => s + x.duration, 0);
  const src = { width: infos[0].width || 1920, height: infos[0].height || 1080, fps: Math.min(infos[0].fps || 60, 240) };
  // A target above the source size should use the same constant-quality path as Best quality.
  if (!mb || inputs.reduce((sum, file) => sum + fs.statSync(file).size, 0) <= mb * MB) {
    // With a target, the build fills 0-60 % of the bar so a fitting pass can follow without going backwards.
    const share = mb && onProgress ? p => onProgress(p * 0.6) : onProgress;
    await montageOnce(inputs, infos, output, src, fade, [...videoArgs(), ...audioArgs], share, total);
    let plan;
    if (mb && fs.statSync(output).size > mb * MB) {
      const tmp = output + '.fit.mp4';
      try {
        plan = await fitToSize(output, tmp, mb, { onProgress: onProgress && (p => onProgress(0.6 + p * 0.4)), floor });
        fs.renameSync(tmp, output);
      } finally { fs.rmSync(tmp, { force: true }); }
    }
    return { duration: total, plan };
  }
  const r = await encodeToSize(mb, sizePlan(mb, total, src, floor), async p => {
    await montageOnce(inputs, infos, output, p, fade,
      [...bitrateArgs(p.videoKbps), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${p.audioKbps}k`, '-ar', '48000', '-ac', '2'], onProgress, total);
    return output;
  });
  return { duration: total, plan: r };
}

async function montageOnce(inputs, infos, output, { width: W, height: H, fps: F }, fade, encodeArgs, onProgress, total) {
  const parts = [];
  const labels = [];
  infos.forEach((info, i) => {
    const D = info.duration;
    const f = Math.min(fade, D / 4);
    parts.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${F},format=yuv420p` +
      (f > 0 ? `,fade=t=in:st=0:d=${f},fade=t=out:st=${(D - f).toFixed(3)}:d=${f}` : '') + `[v${i}]`);
    const a = info.hasAudio ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo` : `anullsrc=r=48000:cl=stereo,atrim=0:${D.toFixed(3)}`;
    parts.push(a + (f > 0 ? `,afade=t=in:st=0:d=${f},afade=t=out:st=${(D - f).toFixed(3)}:d=${f}` : '') + `[a${i}]`);
    labels.push(`[v${i}][a${i}]`);
  });
  parts.push(`${labels.join('')}concat=n=${inputs.length}:v=1:a=1[v][a]`);
  await run(ffmpegPath, ['-y', '-hide_banner', ...inputs.flatMap(f => ['-i', f]), '-filter_complex', parts.join(';'),
    '-map', '[v]', '-map', '[a]', ...encodeArgs, '-movflags', '+faststart', output], { onProgress, totalSeconds: total });
}

// ---------- Target file size ----------
// The user picks a rough size in MB (MiB, as Windows shows it); bitrate, resolution and fps follow from the length.
const MB = 1024 * 1024;
const LADDER = [[0, 0], [1080, 0], [720, 0], [720, 30], [540, 30], [480, 30], [360, 30]]; // [height, fps], 0 = source
const MIN_BPP = 0.045;  // bits per pixel per frame below which H.264 gets visibly blocky in CS2's fast motion
const MAX_BPP = 0.3;    // above this more bits don't show: the file just ends up smaller than the target

function sizePlan(mb, seconds, src = {}, floor = {}, fixed = {}) {
  const W = src.width || 1920, H = src.height || 1080, F = src.fps || 60;
  const totalKbps = mb * MB * 8 * 0.97 / Math.max(seconds, 0.5) / 1000; // ~3% container overhead
  const audioKbps = fixed.videoKbps > 0 ? 192 : totalKbps > 3000 ? 192 : totalKbps > 1000 ? 128 : 96;
  let videoKbps = Math.max(150, Math.floor(totalKbps - audioKbps));
  const steps = LADDER.map(([h, f]) => [Math.min(H, h || H), Math.min(F, f || F)])
    .filter(([h, f], i, a) => a.findIndex(x => x[0] === h && x[1] === f) === i)
    .filter(([h, f], i) => i === 0 || (h >= Math.min(floor.minHeight || 0, H) && f >= Math.min(floor.minFps || 0, F)));
  let height = H, fps = F;
  for (const [h, f] of steps) {
    height = h; fps = f;
    if (videoKbps * 1000 / (Math.round(W * h / H) * h * f) >= MIN_BPP) break;
  }
  if (fixed.height > 0 || fixed.fps > 0 || fixed.videoKbps > 0) {
    height = fixed.height > 0 ? Math.min(H, Math.max(2, Math.round(fixed.height / 2) * 2)) : H;
    fps = fixed.fps > 0 ? Math.min(F, fixed.fps) : F;
  }
  if (fixed.videoKbps > 0) videoKbps = fixed.videoKbps;
  const width = Math.max(2, Math.round(W * height / H / 2) * 2);
  const bpp = videoKbps * 1000 / (width * height * fps);
  if (!(fixed.videoKbps > 0) && bpp > MAX_BPP) videoKbps = Math.round(MAX_BPP * width * height * fps / 1000);
  const quality = bpp >= 0.1 ? 'excellent' : bpp >= 0.06 ? 'good' : bpp >= MIN_BPP ? 'fair' : 'low';
  return { videoKbps, audioKbps, width, height, fps, quality, scaled: height !== H || fps !== F };
}

// Shared per-clip rules; best can carry the history-based estimate used by the picker.
function clipPlan(mb, seconds, src = {}, floor = {}, video = {}, best) {
  video = video || {};
  mb = video.mb !== undefined ? video.mb : mb;
  const source = { width: src.width || 1920, height: src.height || 1080, fps: src.fps || 60 };
  const manual = video.height > 0 || video.fps > 0 || video.videoKbps > 0;
  const custom = manual || video.mb !== undefined;
  if (!best) {
    const videoKbps = Math.round(0.12 * source.width * source.height * source.fps / 1000);
    best = { seconds, ...source, videoKbps, audioKbps: 192,
      bytes: (videoKbps + 192) * 1000 / 8 * seconds, quality: 'best', estimated: true };
  }
  let plan;
  if (!manual) {
    if (!mb) plan = best;
    else {
      const sized = sizePlan(mb, seconds, source, floor);
      plan = preferBest({ seconds, ...sized,
        bytes: Math.min(mb * MB, (sized.videoKbps + sized.audioKbps) * 1000 / 8 * seconds) }, best, mb);
    }
  } else {
    plan = sizePlan(mb, seconds, source, floor, video);
    const estimated = !(mb > 0) && !(video.videoKbps > 0);
    if (estimated) {
      plan.videoKbps = Math.round(best.videoKbps * plan.width * plan.height * plan.fps / (source.width * source.height * source.fps));
      plan.audioKbps = best.audioKbps;
      plan.quality = 'excellent';
    }
    plan = { seconds, ...plan, bytes: (plan.videoKbps + plan.audioKbps) * 1000 / 8 * seconds,
      estimated, kept: false };
  }
  return { ...plan, src: source, ...(custom ? { custom: true } : {}) };
}

// A size target cannot improve on the best-quality source, or require fitting one that already fits.
function preferBest(plan, best, mb) {
  if (best.bytes <= mb * MB) return { ...best, quality: 'best', estimated: true, kept: true };
  if (plan.videoKbps <= best.videoKbps) return plan;
  const videoKbps = best.videoKbps;
  const bpp = videoKbps * 1000 / (plan.width * plan.height * plan.fps);
  const quality = bpp >= 0.1 ? 'excellent' : bpp >= 0.06 ? 'good' : bpp >= MIN_BPP ? 'fair' : 'low';
  return { ...plan, videoKbps, bytes: (videoKbps + plan.audioKbps) * 1000 / 8 * plan.seconds, quality, kept: false };
}

function bitrateArgs(kbps) {
  const k = Math.round(kbps);
  const rate = ['-b:v', `${k}k`, '-maxrate', `${Math.round(k * 1.5)}k`, '-bufsize', `${k * 2}k`];
  return {
    libx264: ['-c:v', 'libx264', '-preset', 'medium', ...rate],
    h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p6', '-tune', 'hq', '-rc', 'vbr', '-multipass', 'fullres', ...rate],
    h264_amf: ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'vbr_peak', ...rate],
    h264_qsv: ['-c:v', 'h264_qsv', ...rate],
  }[chosenEncoder] || ['-c:v', 'libx264', '-preset', 'medium', ...rate];
}

// Runs encode(plan) and, if the file came out more than 4% over the target, once more with a lower bitrate.
async function encodeToSize(mb, plan, encode) {
  for (let tries = 0; ; tries++) {
    const out = await encode(plan);
    const size = fs.statSync(out).size;
    if (size <= mb * MB * 1.04 || tries >= 2) return { ...plan, bytes: size };
    plan = { ...plan, videoKbps: Math.max(100, Math.floor(plan.videoKbps * (mb * MB / size) * 0.97)) };
  }
}

// Re-encodes a finished clip; manual dimensions always require an encoding pass.
async function encodeClip(input, output, { mb = 0, height, fps, videoKbps, floor, onProgress } = {}) {
  const info = await probe(input);
  const bytes = fs.statSync(input).size;
  const manual = height > 0 || fps > 0;
  if (!(videoKbps > 0) && !manual && (!(mb > 0) || bytes <= mb * MB)) {
    fs.copyFileSync(input, output);
    return { width: info.width, height: info.height, fps: info.fps,
      videoKbps: Math.max(0, bytes * 8 / Math.max(info.duration, 0.5) / 1000 - 192), bytes, kept: true };
  }
  const quality = !(mb > 0) && !(videoKbps > 0);
  const plan = mb > 0 || videoKbps > 0
    ? { ...sizePlan(mb, info.duration, info, floor, { height, fps, videoKbps }), kept: false }
    : clipPlan(mb, info.duration, info, floor, { height, fps, videoKbps });
  const encode = async p => {
    const vf = p.scaled ? ['-vf', `scale=${p.width}:${p.height}:flags=lanczos,fps=${p.fps}`] : [];
    await run(ffmpegPath, ['-y', '-hide_banner', '-i', input, '-map', '0:v', '-map', '0:a?', ...vf,
      ...(quality ? videoArgs() : [...bitrateArgs(p.videoKbps), '-pix_fmt', 'yuv420p']),
      '-c:a', 'aac', '-b:a', `${p.audioKbps}k`, '-ar', '48000', '-ac', '2', '-movflags', '+faststart', output], { onProgress, totalSeconds: info.duration });
    return output;
  };
  if (mb > 0 && !(videoKbps > 0)) return encodeToSize(mb, plan, encode);
  await encode(plan);
  const outputBytes = fs.statSync(output).size;
  return { ...plan, bytes: outputBytes, kept: false,
    ...(quality ? { videoKbps: Math.max(0, outputBytes * 8 / Math.max(info.duration, 0.5) / 1000 - plan.audioKbps) } : {}) };
}

function fitToSize(input, output, mb, { onProgress, floor } = {}) {
  return encodeClip(input, output, { mb, onProgress, floor });
}

// Small JPEG thumbnail for the clip library.
function thumbnail(input, output, at = 1) {
  return run(ffmpegPath, ['-y', '-hide_banner', '-ss', String(at), '-i', input, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', output]);
}

module.exports = { resolve, probe, pickEncoder, mux, concat, montage, thumbnail, sizePlan, clipPlan, preferBest, fitToSize, encodeClip, run, videoArgs, audioArgs, get encoder() { return chosenEncoder; }, get path() { return ffmpegPath; } };
