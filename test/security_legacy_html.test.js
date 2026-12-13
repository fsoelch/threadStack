'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// stripUnsafeHtml ist nicht exportiert: Funktionen aus server.js extrahieren.
const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const start = src.indexOf('// Endkontrolle fuer URL-Attribute');
const end = src.indexOf('// ── Middleware ─');
const ctx = { normalizeInlineColorsInHtml: (x) => x, String, Math, parseInt, Set, Map };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.stripUnsafeHtml = stripUnsafeHtml;', ctx);
const strip = ctx.stripUnsafeHtml;

test('Entity-kodierte javascript:-Schemata werden neutralisiert', () => {
  for (const evil of ['java&#x73;cript:alert(1)', '&#106;avascript:alert(1)', 'jav&#x09;ascript:alert(1)', 'javascript&colon;alert(1)']) {
    for (const html of [`<a href="${evil}">x</a>`, `<a href='${evil}'>x</a>`, `<a href=${evil.replace(/ /g, '')}>x</a>`,
      `<a title='x href="' href="${evil}" x='">x</a>`, `<a href="${evil}${'a'.repeat(5000)}">x</a>`]) {
      const out = strip(html);
      assert.match(out, /href="#"/, html.slice(0, 80));
      assert.equal(/href=("|'|)\s*(?:j|&#)/i.test(out.replace(/title='[^']*'/, '')), false, html.slice(0, 80));
    }
  }
});

test('Harmlose Links und Text mit "]]>" bleiben unverändert', () => {
  assert.equal(strip('<a href="https://example.org/a?b=1&amp;c=2">x</a>'), '<a href="https://example.org/a?b=1&amp;c=2">x</a>');
  assert.equal(strip('Code: if (a]]>b) { }'), 'Code: if (a]]>b) { }');
});

test('Viele unvollständige Tags laufen linear', () => {
  for (const tag of ['<embed ', '<base ', '<meta ', '<script ', '<iframe ']) {
    const t0 = Date.now();
    strip(tag.repeat(100000));
    assert.ok(Date.now() - t0 < 1000, tag);
  }
});

test('Tokenizer-Desync (Kommentar/Raw-Text) und SVG-SMIL können kein javascript: einschleusen', () => {
  const payloads = [
    '<!-- <a x=" --><a href="&#106;avascript:alert(1)">c</a><!-- " -->',
    '<textarea><a x="</textarea><a href="&#106;avascript:alert(1)">x</a>',
    '<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a></svg>',
    '<a><set attributeName="href" to="javascript:alert(1)"/>x</a>',
  ];
  for (const html of payloads) {
    const out = strip(html);
    assert.equal(/javascript:|&#106;avascript/i.test(out), false, html);
  }
});

test('href= mit sehr vielen Leerzeichen läuft linear', () => {
  const t0 = Date.now();
  strip('href=' + ' '.repeat(200000));
  assert.ok(Date.now() - t0 < 1000);
});
