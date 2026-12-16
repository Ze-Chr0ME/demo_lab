# CS2 comparison tools

Reference clips live in `replay/reference/` (git-ignored): one folder per scene with
`take0000/video.mp4` (1600x900, 64 fps, CS2 with the user's video settings, demo UI hidden,
spectator HUD on), plus `scenes.json` describing each scene.

- `cmp.py <outdir> <scene>=<tick>,...` renders the viewer at the same ticks and camera and writes
  side-by-side PNGs (CS2 left, viewer right). Use `--exe` to test a viewer built in another checkout.
- `hidden.ps1 <exe> [args]` runs a program on a hidden Windows desktop (nothing on the user's screens).
  cmp.py launches every viewer this way. Use it for any viewer run, benchmarks included.
- `cs2rec.js` is disabled unless `DUST_ALLOW_CS2=1` (the user wants CS2 closed; work from the existing
  clips). It records new reference scenes. It drives the CS2 that HLAE
  started (console port 2121) and launches one if none is running. Only one caller at a time (lock).
  Add new scenes to `reference/scenes.json` and copy their folders into `reference/`.
- `console.js "cmd" ...` sends console commands to that CS2 and prints the reply.

CS2 frame i of a scene shows demo tick `start + i + 6` (calibrated: HUD ammo vs weapon_fire).
The test demo is `match730_003859792538030309380_0286489986_447.dem` (Dust II).
Grenade events: HE F3D3_C4RDY 2191 (-1915,1286,35); CT incendiary F3D3_C4RDY 2346 (-1993,1458,32);
smoke Ze-Chrome- 13176 (386,-522,3).
