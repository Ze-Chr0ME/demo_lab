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
cargo test --locked --release -- --ignored
.\target\release\dust-replay.exe --benchmark "$env:DUST_TEST_DEMO"
```

The benchmark disables VSync, waits for GPU completion each frame, discards 90 warmup
frames and measures the following 900 frames across several player perspectives.
It prints load times, frame times and window dimensions to stderr. Interactive playback
uses VSync and stops continuous rendering when paused.

## What the viewer reconstructs

Awpy decodes the demo into per-player tracks, rounds, events, item drops and projectile
positions. The viewer interpolates recorded position and eye angles between ticks.

**Models and animation.** Players use the recorded character definition for each round, resolved
through the installed item catalog. Missing definitions use Phoenix for T or SAS for CT.
The bodies, first-person sleeves and gloves are skinned on the GPU, driven by CS2's AnimGraph 2 locomotion graphs from demo velocity, stance,
air time and aim pitch, with draw, reload and shoot layers timed from demo events. True view
shows the first-person arms, gloves and viewmodel animations. Weapons are the game's models
(no skins). Dead players play one of CS2's death clips and stay down until the round ends.
Dropped weapons and grenades, defuse kits from dead CTs and the dropped or planted C4 lie
on the ground with their game models until picked up or the next round.

**Grenades.** Projectiles fly with their game models, interpolated per tick. Smokes are
raymarched volumes that sit on the ground and hide players. Molotovs and incendiaries burn
with procedural flames over a growing area; HE grenades flash and leave smoke puffs; flashbangs
burst, and a flashed POV whites out. Shots show muzzle flashes.

**Lighting.** The map combines baked irradiance and sun shadows with material normals
and roughness. An ACES-like curve uses the global post-process white point and a fixed
exposure within the map's range. Distance fog uses the map's cubemap fog settings. Players, arms, bodies and items get a sun shadow map: a static map depth
pass, rendered once, shades them, and a per-frame player depth pass casts their shadows
onto the map. The sun comes from Dust II's `light_environment`.

**HUD.** A CS2-style spectator HUD: score bar with alive pips and the round timer (a pulsing
C4 when planted), health and armor, money, the spectated player's plate, an estimated ammo
count (the demo has no clip value, so it counts shots since the last reload) and the weapon
column, plus a kill feed with assists and the game's weapon, headshot, wallbang, noscope,
through-smoke and flash-assist icons. Hold Tab for the scoreboard. Icons are the installed
Panorama SVGs; text uses the game's bundled Noto Sans Bold, because Stratum2 ships encrypted.

**Audio.** Sounds are the game's own, resolved through `soundevents/*.vsndevts_c`: each
weapon's fire (including distant variants), surface-specific footsteps and landings, deaths, headshot dinks, HE, flash and molotov
detonations, bomb plant, defuse and explosion, and C4 beeps that speed up. Short Valve CS2 music cues mark round starts and results. World sounds play with
distance falloff and stereo pan from the camera. Seeking stops playing sounds; above 2×
playback is silent.

**Not reconstructed.** Client prediction, recoil and view punch, exact eye-height transitions,
zoom levels, reverb and occlusion, impact decals, tracers,
moving map objects and translucent overlays. Timers assume standard competitive settings.
Older demos use the currently installed map layout.

## Test switches

These environment variables are for development:

| Variable | Effect |
| --- | --- |
| `--window-pos X,Y` / `DUST_REPLAY_POS` | Place the window (e.g. on a second monitor) |
| `DUST_CAPTURE=<dir>` | Benchmark: dump 3D frames as raw RGBA |
| `DUST_CAPTURE_UI=<dir>` | Benchmark: dump whole-window screenshots, HUD included |
| `DUST_BENCH_CHASE=1\|top\|victim\|nade` | Benchmark camera: behind the killer, above, at the body, following grenades |
| `DUST_BENCH_LANDED=1` | With `nade`, hold on where the grenade lands |
| `DUST_SCOREBOARD=1` | Always show the scoreboard |
| `DUST_AUTOPLAY=1` | Start playing without taking focus |
| `DUST_MUTE=1`, `DUST_AUDIO_LOG=1` | Decode sounds silently, log each cue |

The viewer stores decoded match data, including player names and IDs, in
`%LOCALAPPDATA%\DustReplay\cache` on Windows. You can delete this cache with the
viewer closed. Files are rebuilt on demand. Game assets stay in the local installation.
