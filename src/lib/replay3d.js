// The 3D replay: a native viewer (replay/, Rust + OpenGL) that draws the match on the real map, with
// its textures and lighting read from the installed CS2. DemoLab only finds it, starts it at the moment
// and in the eyes of the player shown in the 2D replay (--tick, --player), and can build it from source
// when it is missing. It covers Dust II for now (it loads maps/de_dust2.vpk).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MAPS = ['de_dust2'];
const EXE = 'dust-replay.exe';

class Replay3d {
  // root: the project folder (replay/ lives there in a checkout); resources: process.resourcesPath.
  constructor({ root, resources, log = () => {} }) {
    this.src = path.join(root, 'replay');
    this.paths = [resources && path.join(resources, 'replay', EXE), path.join(this.src, 'target', 'release', EXE)].filter(Boolean);
    this.log = log;
    this.child = null;
    this.building = null;
  }

  exe() { return this.paths.find(p => fs.existsSync(p)) || null; }

  status(map) {
    return {
      maps: MAPS,
      supported: MAPS.includes(map),
      ready: !!this.exe(),
      buildable: fs.existsSync(path.join(this.src, 'Cargo.toml')),
      building: !!this.building,
      running: !!this.child && this.child.exitCode === null,
    };
  }

  // Starts the viewer on a demo. One viewer at a time: opening another moment replaces it.
  open({ demo, map, tick, steamid }) {
    if (!MAPS.includes(map)) throw new Error('The 3D replay covers Dust II only for now');
    const exe = this.exe();
    if (!exe) throw new Error('The 3D viewer is not built yet');
    if (!/\.dem$/i.test(demo || '') || !fs.existsSync(demo)) throw new Error('The 3D replay needs the match\'s .dem file');
    if (this.child && this.child.exitCode === null) this.child.kill();
    const args = [demo];
    if (Number.isFinite(tick)) args.push('--tick', String(Math.round(tick)));
    if (/^\d{17}$/.test(String(steamid || ''))) args.push('--player', String(steamid));
    this.log('replay3d: open', path.basename(demo), args.slice(1).join(' '));
    const child = spawn(exe, args, { cwd: path.dirname(exe), stdio: 'ignore', windowsHide: false });
    child.on('error', e => this.log('replay3d:', e.message));
    child.on('exit', code => { if (this.child === child) this.child = null; if (code) this.log('replay3d: exited', code); });
    this.child = child;
    return { started: true };
  }

  // cargo build --release in replay/, at low priority so a game running alongside keeps its frames.
  // onLine gets cargo's progress lines ("Compiling heatel v0.2.1" ...).
  build(onLine = () => {}) {
    if (this.building) return this.building;
    if (!fs.existsSync(path.join(this.src, 'Cargo.toml'))) return Promise.reject(new Error('The 3D viewer source (replay/) is not here'));
    this.building = new Promise((resolve, reject) => {
      const child = spawn('cargo', ['build', '--locked', '--release'], { cwd: this.src, windowsHide: true });
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch {}
      let tail = '';
      const read = buf => {
        tail += buf.toString();
        const lines = tail.split(/\r?\n/);
        tail = lines.pop();
        for (const l of lines) if (l.trim()) onLine(l.trim());
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('error', e => reject(new Error(e.code === 'ENOENT' ? 'Rust (cargo) is not installed: see replay/README.md' : e.message)));
      child.on('exit', code => (code === 0 && this.exe() ? resolve({ built: true }) : reject(new Error(`The build failed (cargo exit ${code}): ${tail || 'see the log'}`))));
    }).finally(() => { this.building = null; });
    return this.building;
  }
}

module.exports = { Replay3d, MAPS };
