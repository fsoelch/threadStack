'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { stripDisallowedMediaTags, sanitizeProgressHtml } = require('../lib/progress/sanitize');

test('Media-Strip: unvollständige Tags laufen linear und werden entfernt', () => {
  const evil = '<video '.repeat(7000);
  const t0 = Date.now();
  const out = sanitizeProgressHtml(evil);
  assert.ok(Date.now() - t0 < 500, 'darf nicht quadratisch laufen');
  assert.equal(out.includes('video'), false);
});

test('Media-Strip: Container samt Inhalt, Bilder und Quellen werden entfernt, Text bleibt', () => {
  const out = sanitizeProgressHtml('<p>a</p><video src="x"><source src="y">weg</video><img alt=">" src="z"><p>b</p>');
  assert.equal(out.includes('weg'), false);
  assert.equal(out.includes('<img'), false);
  assert.match(out, /<p>a<\/p>/);
  assert.match(out, /<p>b<\/p>/);
});

test('stripUnsafeHtml-Pfad: Entity-kodiertes javascript:-Schema und viele <embed-Präfixe', () => {
  const { sanitizeKnowledgeHtml } = require('../lib/sanitize');
  const out = sanitizeKnowledgeHtml('<a href="java&#x73;cript:alert(1)">x</a>');
  assert.equal(/href="\s*javascript:/i.test(out), false, 'Schema darf nicht ausfuehrbar bleiben');
  const t0 = Date.now();
  sanitizeKnowledgeHtml('<embed '.repeat(20000));
  assert.ok(Date.now() - t0 < 1000);
});
