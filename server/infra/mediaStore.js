'use strict';
// Where uploaded media files live. Files are addressed only by StoredName, which the server
// generates as `<32 hex>.<ext>`; a name that does not have that exact form is refused, so no
// path built here can leave the root. The disk root is created on the first write.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const STORED_NAME = /^[0-9a-f]{32}\.(png|jpg|webp|gif|mp4)$/;
const EXTS = new Set(['png', 'jpg', 'webp', 'gif', 'mp4']);

/** A fresh random StoredName for the given extension (from the sniffer, never from the client). */
function newStoredName(ext) {
  if (!EXTS.has(ext)) throw new Error(`Unsupported media extension: ${ext}`);
  return `${crypto.randomBytes(16).toString('hex')}.${ext}`;
}

function checkName(name) {
  if (typeof name !== 'string' || !STORED_NAME.test(name)) throw new Error('Invalid stored media name.');
  return name;
}

function createDiskStore(root) {
  const full = (name) => path.join(root, checkName(name));
  return {
    /** Writes a new file; refuses to overwrite one that exists. */
    async put(name, buffer) {
      const file = full(name);
      await fsp.mkdir(root, { recursive: true });
      await fsp.writeFile(file, buffer, { flag: 'wx' });
    },
    /**
     * A readable stream with `bytes` (the whole file size), or null when the file is missing.
     * `{ start, end }` (inclusive byte offsets, already checked against the size) reads a slice.
     */
    async stream(name, { start, end } = {}) {
      const file = full(name);
      let st;
      try { st = await fsp.stat(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      if (!st.isFile()) return null;
      const stream = fs.createReadStream(file, start === undefined ? {} : { start, end });
      stream.bytes = st.size;
      return stream;
    },
    /** Size in bytes, or null when the file is missing. */
    async fileSize(name) {
      try { const st = await fsp.stat(full(name)); return st.isFile() ? st.size : null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    async exists(name) {
      try { return (await fsp.stat(full(name))).isFile(); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    },
    /** Idempotent: removing a missing file is not an error. */
    async remove(name) {
      try { await fsp.unlink(full(name)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
  };
}

/** Same interface, held in memory. Used by tests and the preview server. */
function createMemoryStore() {
  const files = new Map();
  return {
    async put(name, buffer) {
      checkName(name);
      if (files.has(name)) throw new Error('A media file with that name already exists.');
      files.set(name, Buffer.from(buffer));
    },
    async stream(name, { start, end } = {}) {
      checkName(name);
      const buf = files.get(name);
      if (!buf) return null;
      const stream = Readable.from([start === undefined ? buf : buf.subarray(start, end + 1)]);
      stream.bytes = buf.length;
      return stream;
    },
    async fileSize(name) { checkName(name); const buf = files.get(name); return buf ? buf.length : null; },
    async exists(name) { checkName(name); return files.has(name); },
    async remove(name) { checkName(name); files.delete(name); },
    /** Test helper: how many files are held. */
    size() { return files.size; },
  };
}

module.exports = { createDiskStore, createMemoryStore, newStoredName, STORED_NAME };
