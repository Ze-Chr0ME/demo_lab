"""CS2 vs viewer side-by-side frames for the reference scenes.

usage: python tools/cmp/cmp.py <outdir> <scene>=<tick>,<tick>... [...]
       [--ref <dir>]     reference clips + scenes.json (default: replay/reference)
       [--exe <path>]    viewer to test (default: target/release/dust-replay.exe of THIS checkout)

Scenes come from <ref>/scenes.json (see cs2rec.js). "cam" scenes use the same fixed camera in both;
"player" scenes use that player's True view. CS2 frame for tick T = video frame T - start - 6.
Writes <outdir>/<scene>_<tick>.png (CS2 left, viewer right, half size), sheet_<scene>.png (all ticks
stacked) and the raw full-size frames cs2_<scene>_<tick>.png / shot_<scene>_<tick>.png.
Viewer windows run on a hidden desktop (hidden.ps1), muted, capped at 60 FPS.
"""
import sys, os, json, subprocess
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))  # replay/
DEMO = r'D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo\replays\match730_003859792538030309380_0286489986_447.dem'
OFFSET = 6

args = sys.argv[1:]
def opt(name, default):
    if name in args:
        i = args.index(name); v = args[i + 1]; del args[i:i + 2]; return v
    return default
ref = os.path.abspath(opt('--ref', os.path.join(ROOT, 'reference')))
exe = os.path.abspath(opt('--exe', os.path.join(ROOT, 'target', 'release', 'dust-replay.exe')))
out = os.path.abspath(args[0]); os.makedirs(out, exist_ok=True)
scenes = {s['name']: s for s in json.load(open(os.path.join(ref, 'scenes.json')))}
want = [(a.split('=')[0], [int(t) for t in a.split('=')[1].split(',')]) for a in args[1:]]

def viewer(extra_env, extra_args):
    env = dict(os.environ, DUST_MUTE='1', DUST_SHOT_CINEMA='1', DUST_SHOTS=out, **extra_env)
    # On a hidden desktop (hidden.ps1): nothing shows on the user's screens.
    subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', os.path.join(HERE, 'hidden.ps1'),
                    exe, DEMO, '--size', '1600x900', *extra_args], env=env,
                   cwd=ROOT, stdout=subprocess.DEVNULL, stderr=open(os.path.join(out, 'viewer.log'), 'a'))

cams = {}  # spectated player -> named free-camera shots
for name, ticks in want:
    s = scenes[name]
    video = os.path.join(ref, name, 'take0000', 'video.mp4')
    for t in ticks:
        subprocess.run(['C:/ffmpeg/ffmpeg.exe', '-v', 'error', '-y', '-i', video, '-vf',
                        f'select=eq(n\\,{t - s["start"] - OFFSET})', '-vframes', '1',
                        os.path.join(out, f'cs2_{name}_{t}.png')], check=True)
    if 'cam' in s:
        x, y, z, p, yw = s['cam']
        # CS2 spectated the scene's player: it gets no X-ray, everyone else does.
        cams.setdefault(s.get('player'), []).extend(f'{name}_{t}={t}:{x},{y},{z},{p},{yw}' for t in ticks)
    else:
        viewer({'DUST_SHOT_TICKS': ','.join(map(str, ticks))}, ['--player', s['player']])
        for t in ticks:
            src = os.path.join(out, f'shot_{t}.png')
            if os.path.exists(src): os.replace(src, os.path.join(out, f'shot_{name}_{t}.png'))
for player, shots in cams.items():
    viewer({'DUST_SHOT_CAMS': ';'.join(shots)}, ['--player', player] if player else [])

for name, ticks in want:
    rows = []
    for t in ticks:
        a = Image.open(os.path.join(out, f'cs2_{name}_{t}.png')).convert('RGB')
        bp = os.path.join(out, f'shot_{name}_{t}.png')
        b = Image.open(bp).convert('RGB').resize(a.size) if os.path.exists(bp) else Image.new('RGB', a.size)
        w, h = a.size
        s = Image.new('RGB', (w * 2, h)); s.paste(a, (0, 0)); s.paste(b, (w, 0))
        s = s.resize((w, h // 2))
        ImageDraw.Draw(s).text((6, 6), f'{name} tick {t}   CS2 | viewer', fill=(255, 40, 40))
        s.save(os.path.join(out, f'{name}_{t}.png')); rows.append(s)
    sheet = Image.new('RGB', (rows[0].width, rows[0].height * len(rows)))
    for i, r in enumerate(rows): sheet.paste(r, (0, i * r.height))
    sheet.save(os.path.join(out, f'sheet_{name}.png'))
print('wrote', out)
