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
| Drag the timeline | Scrub within the round |
| Click a gold tick | Go to the attacker's POV two seconds before the kill |
| 1 through 0 | Choose a player in dropdown order |
| Tab / Shift + Tab | Next or previous living player |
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

Awpy decodes the demo into per-player tracks, rounds, events and projectile positions.
The viewer interpolates recorded position and eye angles between ticks. True view uses
the server demo's perspective. Client prediction, recoil animation, exact eye-height
transitions, zoom levels, first-person hands, audio and exact smoke or fire simulation
are outside this version. Player figures and effects are simplified. Timers assume
standard competitive round and bomb settings.

Heatel reads the installed Dust II world, material UVs, base colors, irradiance and
direct shadow textures. The viewer batches static triangles by location, culls batches
outside the camera and reuses the GPU map across demos. It uses 512-pixel texture layers
and simplified shading. It omits translucent overlays, some material layers and moving
map objects. Older demos use the currently installed layout.

The viewer stores decoded match data, including player names and IDs, in
`%LOCALAPPDATA%\DustReplay\cache` on Windows. You can delete this cache with the
viewer closed. Files are rebuilt on demand. Game assets stay in the local installation.
