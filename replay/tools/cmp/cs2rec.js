// Records reference clips of a demo in CS2 through HLAE (window on DISPLAY1, never activated).
// usage: node cs2rec.js <scenes.json> <outdir> [--keep]
// scenes.json: [{ "name": "he", "player": "F3D3_C4RDY", "start": 1900, "end": 2620 },
//               { "name": "cam", "cam": [x, y, z, pitch, yaw], "start": 2160, "end": 2330 }, ...]
// "player" scenes follow that player in first person; "cam" scenes use a fixed HLAE camera (eye position).
// Video frame i shows demo tick start + i + 6 (calibrated on the HUD ammo counter vs weapon_fire).
// Only one process may drive CS2: a lock directory serializes callers (waits up to 30 min).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HlaeSession } = require('E:/Dev/CS2 ClipMaker/src/lib/hlae.js');

const DEMO = 'replays/match730_003859792538030309380_0286489986_447.dem';
const scenes = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).sort((a, b) => a.start - b.start);
const out = path.resolve(process.argv[3]);
const keep = process.argv.includes('--keep');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function moveWindow() {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); }
"@
foreach ($p in Get-Process cs2 -ErrorAction SilentlyContinue) { if ($p.MainWindowHandle -ne 0) { [W]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, -1910, 370, 0, 0, 0x0015) | Out-Null; "moved" } }`;
  try { return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim(); } catch (e) { return 'err ' + e.message; }
}

const LOCK = path.join(require('os').tmpdir(), 'dust-cs2rec.lock');
async function lock() {
  const until = Date.now() + 30 * 60000;
  for (;;) {
    try { fs.mkdirSync(LOCK); fs.writeFileSync(path.join(LOCK, 'pid'), String(process.pid)); return; } catch {}
    try { const pid = Number(fs.readFileSync(path.join(LOCK, 'pid'), 'utf8')); process.kill(pid, 0); } catch { fs.rmSync(LOCK, { recursive: true, force: true }); continue; }
    if (Date.now() > until) throw new Error('CS2 recorder busy for 30 min');
    await sleep(5000);
  }
}
process.on('exit', () => { try { if (fs.readFileSync(path.join(LOCK, 'pid'), 'utf8') === String(process.pid)) fs.rmSync(LOCK, { recursive: true, force: true }); } catch {} });

if (!process.env.DUST_ALLOW_CS2) {
  console.error('CS2 recording is disabled: the user wants CS2 closed. Use the existing reference clips in replay/reference.');
  console.error('Only the orchestrator records new scenes (DUST_ALLOW_CS2=1).');
  process.exit(2);
}

(async () => {
  await lock();
  fs.mkdirSync(out, { recursive: true });
  const s = new HlaeSession({
    dir: 'C:/Users/garen/AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/cs2-clipmaker/hlae',
    cs2Dir: 'D:/SteamLibrary/steamapps/common/Counter-Strike Global Offensive', port: 2121,
    width: 1600, height: 900, ffmpegPath: 'C:\\ffmpeg\\ffmpeg.exe', log,
  });
  // CS2 saves the -w/-h window size into the user's video config on quit: keep their file and put it back.
  const VIDEO = 'C:/Program Files (x86)/Steam/userdata/984284938/730/local/cfg/cs2_video.txt';
  const VIDEO_KEEP = path.join(require('os').tmpdir(), 'dust-cs2rec.cs2_video.txt');
  if (!fs.existsSync(VIDEO_KEEP) && fs.existsSync(VIDEO)) fs.copyFileSync(VIDEO, VIDEO_KEEP);
  const mover = setInterval(() => moveWindow(), 4000);
  const r = await s.start(() => false);
  log('connected', r);
  await sleep(8000);
  log(moveWindow());
  // The user's original values survive --keep runs in a state file: a later run would otherwise read
  // the already-changed value (volume 0) as the user's and CS2 saves it on quit.
  const STATE = path.join(require('os').tmpdir(), 'dust-cs2rec.restore.json');
  const restore = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  for (const [cvar, value] of Object.entries({ engine_no_focus_sleep: '0', fps_max: '0', volume: '0' })) {
    const was = await s.query(cvar);
    if (was !== null && was !== value && !(cvar in restore)) restore[cvar] = was;
    await s.send([`${cvar} ${value}`]);
  }
  fs.writeFileSync(STATE, JSON.stringify(restore));
  log('restore later', restore);
  const opts = '-c:v h264_nvenc -preset p7 -rc vbr -cq 12 -b:v 0 -pix_fmt yuv444p -profile:v high444p {QUOTE}{AFX_STREAM_PATH}\\\\video.mp4{QUOTE}';
  await s.send([
    'demo_ui_mode 0', 'r_show_build_info 0', 'cl_trueview_show_status 0', 'cl_hud_telemetry_frametime_show 0',
    'cl_hud_telemetry_ping_show 0', 'cl_hud_telemetry_net_misdelivery_show 0', 'cl_demo_predict 1',
    `mirv_streams settings add ffmpeg cmpref "${opts}"`, `mirv_streams settings edit cmpref options "${opts}"`,
    'mirv_streams record screen enabled 1', 'mirv_streams record screen settings cmpref',
    'mirv_streams record fps 64', 'mirv_streams record startMovieWav 1',
  ]);
  s.mark();
  await s.send([`playdemo "${DEMO}"`]);
  if (!(await s.waitFor(/Demo is version|Signon traffic "DEMO"/, 240000, () => false))) throw new Error('demo did not load');
  await sleep(6000);
  log('demo loaded', moveWindow());
  for (const sc of scenes) {
    const dir = path.join(out, sc.name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const id = sc.name.replace(/\W/g, '');
    await s.send([
      'demo_pause', 'mirv_cmd clear', `mirv_streams record name "${dir}"`,
      ...(sc.cam ? [
        `mirv_cmd addAtTick ${sc.start - 64} spec_player "${sc.player || 'F3D3_C4RDY'}"`,
        `mirv_cmd addAtTick ${sc.start - 60} spec_mode 2`,
        `mirv_cmd addAtTick ${sc.start - 56} mirv_input camera`,
        `mirv_cmd addAtTick ${sc.start - 52} mirv_input position ${sc.cam.slice(0, 3).join(' ')}`,
        `mirv_cmd addAtTick ${sc.start - 52} mirv_input angles ${sc.cam[3]} ${sc.cam[4]} 0`,
        `mirv_cmd addAtTick ${sc.start - 52} mirv_input fov 90`,
      ] : [
        'mirv_input end',
        `mirv_cmd addAtTick ${sc.start - 64} spec_player "${sc.player}"`,
        `mirv_cmd addAtTick ${sc.start - 60} spec_mode 2`,
      ]),
      `mirv_cmd addAtTick ${sc.start - 32} demo_timescale 1`,
      `mirv_cmd addAtTick ${sc.start} mirv_streams record start`,
      `mirv_cmd addAtTick ${sc.end} mirv_streams record end`,
      `mirv_cmd addAtTick ${sc.end} demo_pause`,
      `mirv_cmd addAtTick ${sc.end} echo CMPDONE_${id}`,
    ]);
    s.mark();
    await s.send([`demo_gototick ${Math.max(1, sc.start - 192)}`, 'demo_timescale 4', 'demo_resume']);
    const secs = (sc.end - sc.start) / 64;
    const ok = await s.waitFor(new RegExp(`^CMPDONE_${id}`, 'm'), (secs * 10 + 90) * 1000, () => false);
    log(sc.name, ok ? 'recorded' : 'TIMEOUT', fs.readdirSync(dir).join(','));
  }
  fs.writeFileSync(path.join(out, 'console.log'), s.buf);
  clearInterval(mover);
  if (!keep) {
    await s.send(['demo_timescale 1', ...Object.entries(restore).map(([c, v]) => `${c} ${v}`)]);
    fs.rmSync(STATE, { force: true });
    await sleep(1500);
    await s.send(['quit']).catch(() => {});
    await sleep(12000);
    try { execFileSync('taskkill', ['/IM', 'cs2.exe', '/F'], { windowsHide: true }); } catch {}
    if (fs.existsSync(VIDEO_KEEP)) { fs.copyFileSync(VIDEO_KEEP, VIDEO); fs.rmSync(VIDEO_KEEP); }
  }
  log('done');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
