'use strict';
// Loads the shared site content model (ES modules under public/) into CommonJS, once.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ENTRY = path.join(__dirname, '../../public/js/site/content/index.js');
let cached;

/**
 * Resolves to the content module namespace: validateDocument, siteDiff, diffSummary, collectMediaRefs,
 * documentWarnings, defaultSite, SECTION_TYPES, COPY_KEYS and the rest of content/index.js.
 * A failed import is not cached, so the next call tries again.
 */
function loadContent() {
  if (!cached) cached = import(pathToFileURL(ENTRY).href).catch((e) => { cached = undefined; throw e; });
  return cached;
}

module.exports = { loadContent };
