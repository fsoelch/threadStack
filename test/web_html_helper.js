'use strict';
// Zentraler Test-Helfer: index.html wird in jsdom-Tests mit inline eingebettetem
// public/links.js geladen (app.js nutzt window.ThreadLinks fuer ALLE Link-Texte
// und -Regeln; jsdom laedt externe <script src> nicht).
const fs = require('fs');
const path = require('path');

const LINKS_JS = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'links.js'), 'utf8');
const LINKS_TAG = '<script defer src="/assets/links.js"></script>';

function withLinks(html) {
  if (!html.includes(LINKS_TAG)) throw new Error('links.js-Tag fehlt in index.html');
  return html.replace(LINKS_TAG, () => `<script>${LINKS_JS}</script>`);
}

module.exports = { withLinks, LINKS_JS };
