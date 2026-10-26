'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sniff, familyOf, MEDIA_LIMITS } = require('../server/services/mediaFormat');

const ascii = (s) => Buffer.from(s, 'latin1');
const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

function png(w, h) {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32be(13), ascii('IHDR'), u32be(w), u32be(h), Buffer.from([8, 6, 0, 0, 0])]);
}
function jpeg(w, h, { sof = 0xc0, before = [] } = {}) {
  const sofSeg = Buffer.from([0xff, sof, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...before, sofSeg, Buffer.from([0xff, 0xd9])]);
}
function riff(fourcc, chunk) {
  const body = Buffer.concat([ascii('WEBP'), ascii(fourcc), (() => { const b = Buffer.alloc(4); b.writeUInt32LE(chunk.length); return b; })(), chunk]);
  const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
  return Buffer.concat([ascii('RIFF'), size, body]);
}
const webpLossy = (w, h) => { const c = Buffer.alloc(10); c[0] = 0x10; c[3] = 0x9d; c[4] = 0x01; c[5] = 0x2a; c.writeUInt16LE(w, 6); c.writeUInt16LE(h, 8); return riff('VP8 ', c); };
const webpLossless = (w, h) => { const c = Buffer.alloc(5); c[0] = 0x2f; c.writeUInt32LE((((h - 1) & 0x3fff) << 14 | ((w - 1) & 0x3fff)) >>> 0, 1); return riff('VP8L', c); };
const webpExt = (w, h) => { const c = Buffer.alloc(10); c.writeUIntLE(w - 1, 4, 3); c.writeUIntLE(h - 1, 7, 3); return riff('VP8X', c); };
function gif(w, h, v = 'GIF89a') { const b = Buffer.alloc(13); b.write(v, 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; }
function mp4(brand = 'isom') { return Buffer.concat([u32be(24), ascii('ftyp'), ascii(brand), u32be(0), ascii('isom'), ascii('mp42')]); }

test('detects each allowed type and its dimensions', () => {
  assert.deepEqual(sniff(png(640, 480)), { mime: 'image/png', ext: 'png', width: 640, height: 480 });
  assert.deepEqual(sniff(jpeg(1024, 768)), { mime: 'image/jpeg', ext: 'jpg', width: 1024, height: 768 });
  assert.deepEqual(sniff(jpeg(300, 200, { sof: 0xc1 })), { mime: 'image/jpeg', ext: 'jpg', width: 300, height: 200 });
  assert.deepEqual(sniff(jpeg(300, 200, { sof: 0xc2 })), { mime: 'image/jpeg', ext: 'jpg', width: 300, height: 200 });
  assert.deepEqual(sniff(gif(32, 16)), { mime: 'image/gif', ext: 'gif', width: 32, height: 16 });
  assert.deepEqual(sniff(gif(32, 16, 'GIF87a')), { mime: 'image/gif', ext: 'gif', width: 32, height: 16 });
  for (const brand of ['isom', 'mp41', 'mp42', 'avc1', 'M4V ']) {
    assert.deepEqual(sniff(mp4(brand)), { mime: 'video/mp4', ext: 'mp4', width: null, height: null });
  }
});
test('WebP VP8, VP8L and VP8X dimensions', () => {
  assert.deepEqual(sniff(webpLossy(800, 600)), { mime: 'image/webp', ext: 'webp', width: 800, height: 600 });
  assert.deepEqual(sniff(webpLossless(801, 599)), { mime: 'image/webp', ext: 'webp', width: 801, height: 599 });
  assert.deepEqual(sniff(webpExt(1920, 1080)), { mime: 'image/webp', ext: 'webp', width: 1920, height: 1080 });
});
test('JPEG with APP0/EXIF segment and fill bytes before SOF', () => {
  const app0 = Buffer.from([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 10]), ascii('Exif\0\0ab')]);
  const fill = Buffer.from([0xff, 0xff, 0xff]);
  assert.deepEqual(sniff(jpeg(1600, 900, { before: [app0, exif, fill] })), { mime: 'image/jpeg', ext: 'jpg', width: 1600, height: 900 });
  // DHT (FFC4) is not a SOF and must be skipped
  const dht = Buffer.from([0xff, 0xc4, 0, 4, 0, 0]);
  assert.equal(sniff(jpeg(10, 20, { before: [dht] })).width, 10);
});
test('rejects SVG even when declared as image/png', () => {
  assert.equal(sniff(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>alert(1)</script></svg>')), null);
  assert.equal(sniff(ascii('<?xml version="1.0"?><svg></svg>')), null);
});
test('rejects HTML, PDF, EXE (MZ), ZIP and truncated headers', () => {
  assert.equal(sniff(ascii('<!doctype html><html><body>x</body></html>')), null);
  assert.equal(sniff(ascii('%PDF-1.7\n1 0 obj')), null);
  assert.equal(sniff(Buffer.concat([ascii('MZ'), Buffer.alloc(64)])), null);
  assert.equal(sniff(Buffer.concat([ascii('PK\x03\x04'), Buffer.alloc(32)])), null);
  const nullBelow = [[png(10, 10), 24], [gif(10, 10), 10], [mp4(), 12], [webpLossy(10, 10), 30], [webpLossless(10, 10), 25], [webpExt(10, 10), 30], [jpeg(10, 10), 11]];
  for (const [f, min] of nullBelow) for (let n = 0; n < min; n++) assert.equal(sniff(f.subarray(0, n)), null, 'truncation at ' + n);
  for (const bad of [null, undefined, 'png', 5, {}, Buffer.alloc(0)]) assert.equal(sniff(bad), null);
});
test('truncated IHDR, wrong chunk type and truncated JPEG/WebP return null', () => {
  assert.equal(sniff(png(10, 10).subarray(0, 20)), null);
  const badChunk = png(10, 10); badChunk.write('IDAT', 12, 'latin1');
  assert.equal(sniff(badChunk), null);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])), null);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0])), null);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff])), null);
  const badStart = webpLossy(10, 10); badStart[23] = 0; // corrupt start code
  assert.equal(sniff(badStart), null);
  assert.equal(sniff(mp4('qt  ')), null);
});
test('dimension bounds: 0 and over 20000 are rejected', () => {
  assert.equal(sniff(png(0, 10)), null);
  assert.equal(sniff(png(10, 0)), null);
  assert.equal(sniff(png(20001, 10)), null);
  assert.equal(sniff(png(10, 20001)), null);
  assert.equal(sniff(png(20000, 20000)).width, 20000);
  assert.equal(sniff(gif(0, 5)), null);
  assert.equal(sniff(jpeg(5, 0)), null);
  assert.equal(sniff(jpeg(30000, 5)), null);
  assert.equal(sniff(webpExt(20001, 5)), null);
});
test('limits and familyOf', () => {
  assert.deepEqual(MEDIA_LIMITS, { image: 5 * 1024 * 1024, video: 25 * 1024 * 1024 });
  assert.equal(familyOf('image/png'), 'image');
  assert.equal(familyOf('image/webp'), 'image');
  assert.equal(familyOf('video/mp4'), 'video');
  assert.equal(familyOf('image/svg+xml'), null);
  assert.equal(familyOf('application/pdf'), null);
  assert.equal(familyOf(undefined), null);
});
