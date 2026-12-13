'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../public/progress.js'), 'utf8');

test('Timeline zeigt einen Vorschlag als Klartext und übernimmt ihn mit erwarteter Version', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', runScripts: 'dangerously' });
  const calls = [];
  const proposal = { status: 'ready', text: '<img src=x onerror=alert(1)>', sourceVersion: 'v1', proposalId: 'p1' };
  dom.window.TSHost = { api: async (method, url, body) => {
    calls.push({ method, url, body });
    if (url.startsWith('/api/summaries?')) return { summaries: { 'todo:t1': { next_step: proposal } } };
    if (method === 'POST') return { ok: true };
    return { entries: [], page: { limit: 3, hasMore: false }, nextStep: 'Alt' };
  } };
  dom.window.eval(source);
  const root = dom.window.document.getElementById('root');
  const instance = dom.window.TSProgress.mountTimeline(root, { refType: 'todo', refId: 't1' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(root.textContent, /KI-Vorschlag/);
  assert.equal(root.querySelector('img'), null);
  root.querySelector('[data-action="accept-proposal"]').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  const call = calls.find(item => item.url.endsWith('/accept'));
  assert.equal(call.body.sourceVersion, 'v1');
  assert.equal(call.body.proposalId, 'p1');
  assert.equal(call.body.expectedNextStep, 'Alt');
  instance.destroy();
  dom.window.close();
});

test('Ladefehler erneut laden löst keinen Generierungsauftrag aus', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', runScripts: 'dangerously' });
  const calls = [];
  let count = 0;
  dom.window.TSHost = { api: async (method, url) => {
    calls.push({ method, url });
    if (url.startsWith('/api/summaries?')) {
      if (++count === 1) throw new Error('offline');
      return { summaries: { 'todo:t1': { next_step: { status: 'disabled' } } } };
    }
    return { entries: [], page: { limit: 3, hasMore: false }, nextStep: '' };
  } };
  dom.window.eval(source);
  const root = dom.window.document.getElementById('root');
  const instance = dom.window.TSProgress.mountTimeline(root, { refType: 'todo', refId: 't1' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(root.textContent, /konnte nicht geladen werden/);
  root.querySelector('[data-action="retry-proposal"]').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(count, 2);
  assert.equal(calls.some(call => call.method === 'POST'), false);
  instance.destroy();
  dom.window.close();
});
