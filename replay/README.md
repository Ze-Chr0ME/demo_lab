# Dust II replay

Open `Start 3D Replay.bat` in the project root, or drop an uncompressed Dust II `.dem` onto it.
You can also run `replay/target/release/dust-replay.exe` directly. Open another demo with
Ctrl+O or drop it onto the window. Playback starts paused at the end of the first freeze time.

The viewer runs locally without Electron, Steam or CS2 running. It needs the **installed** game
files and a desktop OpenGL 4.2 GPU with BPTC support. It looks for the Steam library automatically.
If needed, choose the `game/csgo` folder containing `pak01_dir.vpk` and `maps/de_dust2.vpk`,
or set `CS2_GAME_DIR` to that folder.

## Controls

| Input | Action |
| --- | --- |
| Space | Play or pause |
| Left / Right | Seek five seconds |
| Shift + Left / Right | Pause and step one tick |
| Up / Down | Previous or next round |
| Drag the timeline | Scrub anywhere in the match |
| Click a red tick | Go to the attacker's POV two seconds before the kill |
| ⏮ ⏪ ⏸ ⏩ ⏭ | Previous round, back 5 s, play/pause, forward 5 s, next round |
| 1 through 0 | Choose a player in dropdown order |
| [ / ] | Previous or next living player |
| Hold Tab | Scoreboard |
| Shift + F2 | Show or hide playback controls while keeping the match HUD |
| F | Toggle free camera at the current eye position |
| Drag in free camera | Look around |
| WASD, Q / E, Shift | Fly, descend / ascend, boost |
| H / F11 | Toggle cinema mode / fullscreen |

Turn off **Follow alive** to stay with the selected player after death. Use the speed buttons
to play at 0.25× through 8×.

## Build and check

The launcher builds the executable if absent. For a fresh Windows build, install Rust stable
with the MSVC toolchain and Visual Studio C++ Build Tools. Run these commands from `replay`
to rebuild after edits, run tests and measure performance.

```powershell
cargo build --locked --release
cargo test --locked --release
$env:DUST_TEST_DEMO = 'D:\Demos\dust2.dem'
$env:CS2_GAME_DIR = 'D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo'
$env:DUST_MUTE = '1'
cargo test --locked --release -- --ignored
.\target\release\dust-replay.exe --benchmark --window-pos '-1900,380' "$env:DUST_TEST_DEMO"
```

The benchmark disables VSync, waits for GPU completion each frame, discards 90 warmup
frames and measures the following 900 frames across several player perspectives.
The example position is for a secondary display to the left of the primary. Adjust it for your desktop.
The benchmark exercises the renderer, HUD and a silent 48 kHz stereo mixer. It reports
the number of cues mixed and never opens an audio device. The ignored tests check demo parsing,
animation sound markers and muted audio decoding separately.
It prints load times, frame times and window dimensions to stderr. Interactive playback
uses VSync and stops continuous rendering when paused.

## What the viewer reconstructs

Awpy decodes the demo into per-player tracks, rounds, events, item drops and projectile
positions. The viewer interpolates recorded position and eye angles between ticks.
True view also reads eye height, crouch amount, zoom levels and view punch from
the recorded player and camera fields. Zoom uses the recorded start, target and
duration with a smooth interpolation curve. Missing fields fall back to estimated
eye height, a single zoom level and event-based camera motion.

**Models and animation.** Players use the recorded character definition for each round, resolved
through the installed item catalog. Missing definitions use Phoenix for T or SAS for CT.
The bodies, first-person sleeves and gloves are skinned on the GPU, driven by CS2's AnimGraph 2 locomotion graphs from demo velocity, stance,
air time and aim pitch, with draw, reload and shoot layers timed from demo events. True view
shows the first-person arms, gloves and viewmodel animations. Weapons use the game's
models, including knife variants and Dual Berettas, without skins. Dead players play one
of CS2's death clips, chosen by the direction of the fatal hit, at ragdoll pace and stay down
until the round ends.
Dropped weapons and grenades, defuse kits from dead CTs and the dropped or planted C4 lie
on the ground with their game models until picked up or the next round.

**Grenades.** Projectiles fly with their game models, interpolated per tick. Smoke
fills the 32x32x32 voxel grid (20 units per cell) that CS2 records on the smoke
projectile: its open cells and emission seeds. Demos without that data fall back to a
grid flood-filled from the map's triangles. A ray marcher uses the
installed smoke material and its 3D noise texture, with a procedural fallback. Scene
depth clips the smoke at walls and players. Spectator X-ray outlines remain visible
through dense smoke. Growth, fading and disturbance are reconstructed from demo time,
so seeking directly to a tick produces the same cloud. HE grenades leave
a brief wake in smoke. At detonation a flash lights the cloud before a larger gap
opens and sunlight reaches the floor through it. The gap closes after about three seconds, with the top of the cloud recovering
last. Smoke reaches cells behind a corner only by flowing around it. A short march towards the sun
shades each billow and the folds between them. Gunfire leaves channels that stay open for about half a second, based on recorded impacts near the shooter's
aim, or the aim direction when impacts are missing. The recorded fade flag ends the cloud. The simulation approximates CS2's
flow, team tint, lighting and timing. The demo records which cells smoke may reach, not
a density field for each frame. Flashbangs flare and a flashed POV fades back in using the recorded blind
duration. Deployed decoys emit sparks and wisps of smoke. Their simulated bursts use an
estimated cadence because the demo omits individual decoy shots.

Molotovs and incendiaries use separate flame sheets from the installed game. The viewer
reads where and when each patch of fire ignited from the demo and estimates the spread
when those fields are missing. HE blasts and ground fire light nearby surfaces and leave
scorch marks. Individual particles are reconstructed from demo time so seeking back
repeats the same effect.

**Shots and damage.** Shots show muzzle
flashes and tracers. Sparks and wall marks use recorded impact coordinates when available,
otherwise a ray from the player's recorded aim. The fallback misses spread and penetration.
Hit spray and nearby stains follow damage events. Punch recovery, damage shake
and the scope mask are approximations.

**Spectator overlays.** As in CS2's demo spectator view, living players glow in their team color
through walls, with hidden parts darkened, and carry a tag with weapon icon, name and health.
Grenades leave a thin trajectory trail in the thrower's team color for 2.5 s. A hit shows a red glow
on the screen edge facing the attacker. After the spectated player dies, the camera orbits their
corpse, turning with their recorded view, for 3.09 s after the kill. Follow alive then cuts to the
killer, or the next living player if the killer is dead, as CS2's spectator does.
First-person arms wear the player's recorded gloves, without paint kits.

**Lighting.** Dust II uses the map's baked irradiance and shadow masks, sun and
tunnel lamps, vertex-painted materials, cubemap fog and miniature skyline.
Moving models sample local ambient light probes. A static depth map shadows
models and props, and a per-frame player depth map casts shadows onto the map.
The renderer applies the map's filmic curve and colour correction with a fixed
exposure calibrated against demo frames. Freeze time adds a desaturated grade.

**HUD.** The score bar, player plate and Tab scoreboard share the game's offline replacement
avatars. The viewer never requests Steam profile photos. The HUD shows health, armor, money,
equipment, the round clock and plant or defuse progress. The radar shows positions, facing,
deaths, the C4, smoke and fire. The ammo counter uses recorded post-shot magazine counts.
Before the first shot and after a reload it assumes a full magazine, so partial pickups can
read high. The kill feed uses Panorama icons for weapons, headshots, wallbangs, noscopes,
through-smoke kills, blinded attackers and flash assists. Tab shows K/A/D, ADR, headshot
percentage, money and equipment. ADR counts enemy health actually lost, excluding
overkill and friendly damage. Its denominator advances when the next round goes live.
Text uses the bundled Noto Sans Bold.

**Audio.** The viewer resolves installed sound events for shots, distant variants, surface-specific footsteps,
jumps, landings, hits, deaths, grenade bounces and detonations, planting, defusing, explosions
and accelerating C4 beeps. Draw and reload sounds follow markers in viewmodel clips.
Short Valve CS2 music cues mark round starts and results. World sounds use distance falloff
and stereo pan. Burning areas track camera movement until the recorded end tick.
Seeking into a fire resumes the loop at the matching sample. Smoke and fire have
separate end cues. Pausing holds active sounds and speeds above 2× mute playback.

**Limitations.** The viewer omits client prediction, audio reverb and occlusion,
moving map objects and translucent
overlays. Timers assume standard competitive settings.
Older demos use the currently installed map layout.

## Test switches

These environment variables are for development:

| Variable | Effect |
| --- | --- |
| `--window-pos X,Y` / `DUST_REPLAY_POS` | Place the window (e.g. on a second monitor) |
| `--size WxH` | Window inner size in points, e.g. `1600x900` |
| `--player NAME` | Open in this player's eyes (name or SteamID64) |
| `DUST_SHOTS=<dir>`, `DUST_SHOT_TICKS=a,b,c` | Paused True view of `--player` at each tick, following kills like CS2 (death cam, then the killer) (effects at their age then), whole-window PNG with HUD to `<dir>/shot_<tick>.png`, then exit; window opens without focus |
| `DUST_SHOT_CAM=x,y,z,pitch,yaw` | With `DUST_SHOTS`: a fixed free camera (eye position) instead of True view |
| `DUST_SHOT_CAMS=name=tick:x,y,z,pitch,yaw[:player[:from]];...` | With `DUST_SHOTS`: named shots, each with its own camera (and optionally the spectated player for the HUD and `from` below), saved as `shot_<name>.png` |
| `DUST_SHOT_FROM=<tick>` | With `DUST_SHOTS`: the tick the CS2 reference recording started from, for HUD that CS2 replays after a demo skip (the round-1 alert) |
| `DUST_SHOT_CINEMA=1` | With `DUST_SHOTS`: hide the viewer's own bars (like CS2 with `demo_ui_mode 0`) |
| `DUST_FPS_CAP=<fps>` | Frame-rate cap (0 = off). Benchmark and screenshot runs default to 60; benchmark times count only work, not the cap's sleep |
| `DUST_CAPTURE=<dir>` | Benchmark: dump 3D frames as raw RGBA |
| `DUST_CAPTURE_UI=<dir>` | Benchmark: dump whole-window screenshots, HUD included |
| `DUST_BENCH_CHASE=1\|top\|victim\|hit\|nade\|fire` | Benchmark behind the killer, overhead, at a body, in slow motion on hit, following grenades or looking at fire |
| `DUST_BENCH_CHASE=burst\|smoke` | Slow-motion grenade bursts or matching views before, during and after a blast in smoke |
| `DUST_BENCH_CHASE=zoom` | Replay transitions into high magnification in True view |
| `DUST_BENCH_LANDED=1` | With `nade`, hold on where the grenade lands |
| `DUST_SCOREBOARD=1` | Always show the scoreboard |
| `DUST_AUTOPLAY=1` | Start playing without taking focus |
| `DUST_MUTE=1`, `DUST_AUDIO_LOG=1` | Decode sounds silently, log each cue |

On Windows, `%LOCALAPPDATA%\DustReplay\cache` stores decoded match data, including
player names and IDs. It also holds one compressed cache of the processed Dust II
geometry (about 101 MiB). The viewer rebuilds it when the map or package index changes.
You can delete the cache with the viewer closed. The installed game files stay in place.

## Comparing with CS2

`tools/cmp/` records reference clips in CS2 (through HLAE, window on the secondary monitor) and builds
side-by-side frames against the viewer. See `tools/cmp/README.md`.
