import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '../public/icons');

// CRC32 table for PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function signedDistRoundedRect(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - halfW + radius;
  const qy = Math.abs(py - cy) - halfH + radius;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius;
}

function blendPixel(rgba, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, Math.max(0, a));
  const dstA = rgba[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;

  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
  rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

function smoothAlpha(dist, aa = 0.015) {
  if (dist <= -aa) return 1;
  if (dist >= aa) return 0;
  return 0.5 - dist / (2 * aa);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = Math.max(0.01, 1.1 / size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const idx = (y * size + x) * 4;

      // Rounded dark card background
      const cardDist = signedDistRoundedRect(u, v, 0.5, 0.5, 0.45, 0.45, 0.2);
      const cardAlpha = smoothAlpha(cardDist, aa);
      if (cardAlpha > 0) {
        // Deep slate-emerald gradient
        const grad = (u * 0.4 + v * 0.6);
        const bgR = Math.round(10 + grad * 10);
        const bgG = Math.round(24 + grad * 22);
        const bgB = Math.round(32 + grad * 18);
        blendPixel(rgba, idx, bgR, bgG, bgB, cardAlpha);
      }

      // Emerald border ring
      const borderWidth = Math.max(0.04, 1.15 / size);
      const outerBorder = smoothAlpha(cardDist, aa);
      const innerCard = smoothAlpha(cardDist + borderWidth, aa);
      const borderAlpha = Math.max(0, outerBorder - innerCard);
      if (borderAlpha > 0) {
        const t = u * 0.65 + (1 - v) * 0.35;
        const br = Math.round(16 + t * 24);
        const bg = Math.round(185 + t * 35);
        const bb = Math.round(129 - t * 25);
        blendPixel(rgba, idx, br, bg, bb, borderAlpha * 0.95);
      }

      // Subtitle speech bubble outline/fill
      const bubbleDist = signedDistRoundedRect(u, v, 0.5, 0.47, 0.30, 0.22, 0.08);
      const bubbleAlpha = smoothAlpha(bubbleDist, aa);
      if (bubbleAlpha > 0) {
        blendPixel(rgba, idx, 18, 48, 44, bubbleAlpha * 0.92);
      }

      // Bubble emerald highlight frame
      const bFrame = Math.max(0, bubbleAlpha - smoothAlpha(bubbleDist + Math.max(0.032, 0.8 / size), aa));
      if (bFrame > 0) {
        blendPixel(rgba, idx, 52, 211, 153, bFrame * 0.9);
      }

      // Speech bubble tail (triangle pointing bottom-left)
      if (u >= 0.29 && u <= 0.44 && v >= 0.66 && v <= 0.79) {
        const progress = (v - 0.66) / 0.13;
        const leftEdge = 0.32 - progress * 0.02;
        const rightEdge = 0.43 - progress * 0.12;
        if (u >= leftEdge && u <= rightEdge) {
          blendPixel(rgba, idx, 52, 211, 153, 0.95);
        }
      }

      // Top subtitle bar (golden Brazilian yellow)
      const bar1Dist = signedDistRoundedRect(u, v, 0.47, 0.41, 0.17, 0.042, 0.028);
      const bar1Alpha = smoothAlpha(bar1Dist, aa);
      if (bar1Alpha > 0) {
        blendPixel(rgba, idx, 250, 204, 21, bar1Alpha);
      }

      // Bottom subtitle bar (crisp off-white)
      const bar2Dist = signedDistRoundedRect(u, v, 0.50, 0.54, 0.20, 0.038, 0.026);
      const bar2Alpha = smoothAlpha(bar2Dist, aa);
      if (bar2Alpha > 0) {
        blendPixel(rgba, idx, 241, 245, 249, bar2Alpha * 0.96);
      }

      // Small green diamond accent on top-right (subtle PT-BR flag nod)
      const dx = Math.abs(u - 0.77);
      const dy = Math.abs(v - 0.23);
      const dotDist = Math.hypot(dx, dy) - 0.065;
      const dotAlpha = smoothAlpha(dotDist, aa);
      if (dotAlpha > 0) {
        blendPixel(rgba, idx, 16, 185, 129, dotAlpha);
        const coreDist = Math.hypot(dx, dy) - 0.032;
        const coreAlpha = smoothAlpha(coreDist, aa);
        if (coreAlpha > 0) {
          blendPixel(rgba, idx, 250, 204, 21, coreAlpha);
        }
      }
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(outDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  const filePath = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(filePath, png);
  console.log(`Generated ${path.relative(process.cwd(), filePath)} (${png.length} bytes)`);
}
