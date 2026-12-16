// CS2 crosshair codes, as read from demos (the controller's crosshair_code), turned into the few settings
// needed to draw the crosshair. Works in the renderer too (no Node APIs).
//
// Two formats exist:
// - classic share codes "CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" (18 bytes), what demos held until the
//   2026-11 update; layout as in CS:GO's share code (same as akiver/csgo-sharecode);
// - "CS" + 44 characters (32 bytes), the newer pixel-based crosshair. Its layout is not documented: the
//   fields below were matched against a known config (screen height 1440, gap 4, length 6, colour
//   0/255/246, black outline) and against the spread of 183 codes from recent lobbies. Colour, outline,
//   gap, length and screen height are certain; thickness, split distance and the dot / T flags are
//   best guesses.
// Both use the share-code alphabet (57 characters) and byte 0 is a checksum of the others.

const DICT = 'ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789';
const COLORS = [[250, 50, 50], [50, 250, 50], [250, 250, 50], [50, 50, 250], [50, 250, 250]]; // red, green, yellow, blue, cyan

function bytesOf(chars, size) {
  let big = 0n;
  for (let i = chars.length - 1; i >= 0; i--) {
    const d = DICT.indexOf(chars[i]);
    if (d < 0) return null;
    big = big * 57n + BigInt(d);
  }
  const hex = big.toString(16).padStart(size * 2, '0');
  if (hex.length > size * 2) return null;
  const out = [];
  for (let i = 0; i < size; i++) out.push(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  const sum = out.slice(1).reduce((a, b) => (a + b) & 255, 0);
  return sum === out[0] ? out : null;
}
const int8 = b => (b > 127 ? b - 256 : b);

// -> { format, gap, length, thickness, dot, tStyle, outline, outlineThickness, color: [r, g, b, a],
//      outlineColor: [r, g, b, a], style, splitDistance, recoil, raw } with sizes in pixels at a 1080p screen
//      (raw: gap, length and thickness as the game's settings show them), or null when the code can't be read.
function decodeCrosshair(code) {
  if (typeof code !== 'string') return null;
  const classic = /^CSGO(-[A-Za-z0-9]{5}){5}$/.exec(code);
  if (classic) {
    const b = bytesOf(code.slice(5).replace(/-/g, ''), 18);
    // Byte 1 is the layout version. Codes from late 2025 carry 3 or 4 there with the fields shifted in a
    // way nobody has documented; reading them as version 1 gives absurd sizes, so they are left out.
    if (!b || b[1] !== 1) return null;
    const style = (b[13] & 0xf) >> 1;
    const colorIdx = b[10] & 7;
    const alphaOn = ((b[13] >> 4) & 4) === 4;
    const color = colorIdx === 5 || !COLORS[colorIdx] ? [b[4], b[5], b[6]] : COLORS[colorIdx];
    // CS:GO sizes are in 1/480 of the screen height ("YRES"); the static gap sits 4 units out.
    const k = 1080 / 480;
    return {
      format: 'classic', style,
      gap: Math.round(k * (int8(b[2]) / 10 + 4)) - 4,
      length: Math.max(1, Math.round(k * (b[14] / 10))),
      thickness: Math.max(1, Math.round(k * (b[12] / 10))),
      outline: (b[10] & 8) === 8, outlineThickness: Math.max(1, Math.round(b[3] / 2)),
      dot: ((b[13] >> 4) & 1) === 1, tStyle: ((b[13] >> 4) & 8) === 8, recoil: (b[8] >> 7) === 1,
      splitDistance: b[8] & 0x7f,
      raw: { gap: int8(b[2]) / 10, length: b[14] / 10, thickness: b[12] / 10 },
      color: [...color, alphaOn ? b[7] : 255], outlineColor: [0, 0, 0, 255],
    };
  }
  if (!/^CS[A-Za-z0-9]{44}$/.test(code)) return null;
  const b = bytesOf(code.slice(2), 32);
  if (!b || b[1] !== 1) return null;
  const height = b[2] | (b[3] << 8) || 1080;
  const k = 1080 / height; // these sizes are pixels at the player's own screen height
  const g = b[4] & 0x1f;
  return {
    format: 'pixel', style: null, screenHeight: height,
    gap: Math.round((g >= 16 ? g - 32 : g) * k),
    length: Math.max(1, Math.round(b[16] * k)),
    thickness: Math.max(1, Math.round(b[14] * k)),
    outline: (b[13] & 1) === 1, outlineThickness: 1,
    dot: (b[4] & 64) === 64, tStyle: (b[4] & 128) === 128, recoil: (b[4] & 32) === 32,
    splitDistance: b[18],
    raw: { gap: g >= 16 ? g - 32 : g, length: b[16], thickness: b[14] },
    color: [b[5], b[6], b[7], b[8]], outlineColor: [b[9], b[10], b[11], b[12]],
  };
}

// The same crosshair, ignoring what can't be seen (so a re-saved identical crosshair isn't a "change").
function crosshairKey(x) {
  if (!x) return '';
  return [x.gap, x.length, x.thickness, x.outline ? x.outlineThickness : 0, +x.dot, +x.tStyle, ...x.color, ...(x.outline ? x.outlineColor : [])].join(',');
}

// Draws the crosshair centred in a canvas 2D context at (cx, cy); zoom multiplies the 1080p pixel sizes.
function drawCrosshair(ctx, x, cx, cy, zoom = 1) {
  if (!x) return;
  const px = v => Math.round(v * zoom);
  const t = Math.max(1, px(x.thickness)), len = px(x.length), gap = px(x.gap), o = x.outline ? Math.max(1, px(x.outlineThickness)) : 0;
  const rgba = c => `rgba(${c[0]},${c[1]},${c[2]},${(c[3] ?? 255) / 255})`;
  const half = Math.floor(t / 2);
  const bars = [];
  if (len > 0) {
    bars.push([cx + gap + half + 1, cy - half, len, t], [cx - gap - half - 1 - len + (t % 2 ? 0 : 1), cy - half, len, t], [cx - half, cy + gap + half + 1, t, len]);
    if (!x.tStyle) bars.push([cx - half, cy - gap - half - 1 - len + (t % 2 ? 0 : 1), t, len]);
  }
  if (x.dot) bars.push([cx - half, cy - half, t, t]);
  if (o) { ctx.fillStyle = rgba(x.outlineColor); for (const [bx, by, bw, bh] of bars) ctx.fillRect(bx - o, by - o, bw + 2 * o, bh + 2 * o); }
  ctx.fillStyle = rgba(x.color);
  for (const [bx, by, bw, bh] of bars) ctx.fillRect(bx, by, bw, bh);
}

if (typeof module !== 'undefined') module.exports = { decodeCrosshair, crosshairKey, drawCrosshair };
