'use strict';
// Makes the icon of T-Agent Browser: scales the master picture icon.png down to the ten PNG files of an .iconset (no tool beyond Node: PNG is read
// and written here with zlib), for scripts/build-browser-app.js, which turns the folder into AppIcon.icns with `iconutil -c icns`. Same file
// names as the Mac app's icon (ICON_FILES of scripts/build-mac-app.js).
// The source of the picture is icon.svg (the owner's drawing, a rounded square that fills its 1024px box). icon.png is that SVG rendered by
// Chromium at 824px inside a transparent 1024px square, the macOS icon grid: render it again after a change of icon.svg.
//   node scripts/browser-app/make-icon.js <folder.iconset>
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ICON_FILES = [
  ['icon_16x16', 16], ['icon_16x16@2x', 32], ['icon_32x32', 32], ['icon_32x32@2x', 64], ['icon_128x128', 128],
  ['icon_128x128@2x', 256], ['icon_256x256', 256], ['icon_256x256@2x', 512], ['icon_512x512', 512], ['icon_512x512@2x', 1024],
];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6; // 8 bits, RGBA
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// The pixels of an 8-bit RGBA PNG without interlacing (what icon.png is).
function decodePng(png) {
  let size = 0;
  const data = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      size = body.readUInt32BE(0);
      if (body.readUInt32BE(4) !== size || body[8] !== 8 || body[9] !== 6 || body[12] !== 0) throw new Error('icon.png must be a square 8-bit RGBA PNG without interlacing');
    } else if (type === 'IDAT') data.push(body);
    at += length + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(data)), stride = size * 4;
  const rgba = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const at = y * stride + x;
      const a = x >= 4 ? rgba[at - 4] : 0, b = y ? rgba[at - stride] : 0, c = x >= 4 && y ? rgba[at - stride - 4] : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      rgba[at] = (raw[y * (stride + 1) + 1 + x] + guess) & 255;
    }
  }
  return { size, rgba };
}

let master;

// The picture at size x size pixels as RGBA: each pixel is the average of the master's area under it, weighted by coverage and alpha.
function render(size) {
  if (!master) master = decodePng(fs.readFileSync(path.join(__dirname, 'icon.png')));
  const scale = master.size / size;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = Math.floor(py * scale); y < (py + 1) * scale; y += 1) {
        const high = Math.min(y + 1, (py + 1) * scale) - Math.max(y, py * scale);
        for (let x = Math.floor(px * scale); x < (px + 1) * scale; x += 1) {
          const wide = Math.min(x + 1, (px + 1) * scale) - Math.max(x, px * scale);
          const from = (y * master.size + x) * 4;
          const weight = high * wide * master.rgba[from + 3];
          r += master.rgba[from] * weight; g += master.rgba[from + 1] * weight; b += master.rgba[from + 2] * weight; a += weight;
        }
      }
      const at = (py * size + px) * 4;
      if (a) { out[at] = Math.round(r / a); out[at + 1] = Math.round(g / a); out[at + 2] = Math.round(b / a); }
      out[at + 3] = Math.round(a / (scale * scale));
    }
  }
  return out;
}

function writeIconset(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const cache = new Map();
  for (const [name, size] of ICON_FILES) {
    if (!cache.has(size)) cache.set(size, encodePng(size, render(size)));
    fs.writeFileSync(path.join(folder, `${name}.png`), cache.get(size));
  }
}

if (require.main === module) {
  if (!process.argv[2]) { console.error('Usage: node make-icon.js <folder.iconset>'); process.exit(2); }
  writeIconset(path.resolve(process.argv[2]));
}

module.exports = { ICON_FILES, writeIconset, encodePng, render };
