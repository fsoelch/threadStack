'use strict';
// lib/uploads.js: gemeinsamer Helfer zum Entfernen gespeicherter Dateien.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { removeStoredFiles } = require('../lib/uploads');

test('removeStoredFiles: loescht nur Dateien unterhalb des Upload-Verzeichnisses, ignoriert Fehlendes/Ungueltiges', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
  const uploads = path.join(root, 'uploads');
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'a.bin'), 'x');
  const outside = path.join(root, 'outside.bin');
  fs.writeFileSync(outside, 'x');
  try {
    removeStoredFiles(['a.bin', 'fehlt.bin', '../outside.bin', '', null, 42], uploads);
    assert.equal(fs.existsSync(path.join(uploads, 'a.bin')), false);
    assert.equal(fs.existsSync(outside), true, 'Pfad-Guard verhindert Traversal');
    removeStoredFiles(undefined, uploads); // kein Fehler
    assert.throws(() => removeStoredFiles(['a'], ''), TypeError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
