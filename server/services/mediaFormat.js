'use strict';
/**
 * Media sniffing (pure). Identifies an upload by its magic bytes and reads image
 * dimensions from the header. The caller's claimed type is never consulted.
 * Anything unrecognised, truncated or malformed (including SVG, HTML, PDF, EXE, ZIP)
 * returns null; this module never throws.
 */
const MEDIA_LIMITS = { image: 5 * 1024 * 1024, video: 25 * 1024 * 1024 };
const MAX_DIMENSION = 20000;
const MP4_BRANDS = new Set(['isom', 'mp41', 'mp42', 'avc1', 'M4V ']);
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function image(mime, ext, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  return { mime, ext, width, height };
}

function sniffPng(b) {
  if (b.length < 24 || !b.subarray(0, 8).equals(PNG_SIG)) return null;
  if (b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return image('image/png', 'png', b.readUInt32BE(16), b.readUInt32BE(20));
}

function sniffJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++; // fill bytes
    if (i >= b.length) return null;
    const m = b[i++];
    if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue; // standalone markers
    if (m === 0xd9 || m === 0xda) return null; // EOI / SOS before any SOF
    if (i + 2 > b.length) return null;
    const len = b.readUInt16BE(i);
    if (len < 2) return null;
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (len < 8 || i + 7 > b.length) return null;
      return image('image/jpeg', 'jpg', b.readUInt16BE(i + 5), b.readUInt16BE(i + 3));
    }
    i += len;
  }
  return null;
}

function sniffWebp(b) {
  if (b.length < 25 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('latin1', 12, 16);
  const d = 20; // chunk payload start
  if (kind === 'VP8 ') {
    if (b.length < d + 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
    return image('image/webp', 'webp', b.readUInt16LE(d + 6) & 0x3fff, b.readUInt16LE(d + 8) & 0x3fff);
  }
  if (kind === 'VP8L') {
    if (b.length < d + 5 || b[d] !== 0x2f) return null;
    const bits = b.readUInt32LE(d + 1);
    return image('image/webp', 'webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (kind === 'VP8X') {
    if (b.length < d + 10) return null;
    return image('image/webp', 'webp', b.readUIntLE(d + 4, 3) + 1, b.readUIntLE(d + 7, 3) + 1);
  }
  return null;
}

function sniffGif(b) {
  if (b.length < 10) return null;
  const sig = b.toString('latin1', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  return image('image/gif', 'gif', b.readUInt16LE(6), b.readUInt16LE(8));
}

function sniffMp4(b) {
  if (b.length < 12 || b.toString('latin1', 4, 8) !== 'ftyp') return null;
  if (!MP4_BRANDS.has(b.toString('latin1', 8, 12))) return null;
  return { mime: 'video/mp4', ext: 'mp4', width: null, height: null };
}

function sniff(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) return null;
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    return sniffPng(b) || sniffJpeg(b) || sniffWebp(b) || sniffGif(b) || sniffMp4(b) || null;
  } catch (_) {
    return null;
  }
}

function familyOf(mime) {
  if (typeof mime !== 'string') return null;
  if (/^image\/(png|jpeg|webp|gif)$/.test(mime)) return 'image';
  if (mime === 'video/mp4') return 'video';
  return null;
}

module.exports = { sniff, familyOf, MEDIA_LIMITS };
