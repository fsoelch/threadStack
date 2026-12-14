'use strict';
// Regressionstests fuer die Findings des Security-Reviews (Commit 5d56134):
//   AXET-4affed50  requireAdmin bindet die Sitzung an den Passwort-Fingerprint (pwv)
//   AXET-6319cd82  Login-Drosselung zusaetzlich pro Konto (nicht nur pro IP)
//   AXET-e4f88061  async bcrypt mit Concurrency-Limit + Eingabelimits
//   AXET-2dffd7b9  Initial-Passwort nicht im Log, sondern in Datei mit 0600
//   AXET-9df3e0b3  Admin-Rolle/-Konto: Selbst-Herabstufung/-Loeschung abgelehnt
//   AXET-07793193  SSRF ueber den Azure-Endpoint (Settings + Laufzeit)
// Die Sanitizer-Findings (AXET-3877ef01, AXET-2a8f1f99) decken
// test/security_legacy_html.test.js und test/security_sanitizer_dos.test.js ab;
// den Backup-Upload (AXET-35aa071e) test/backup_routes.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const dns = require('node:dns');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const { setupEnv, loadServer, ensureTestAdmin, cleanup, REPO_ROOT } = require('./helpers');

const IS_POSIX = process.platform !== 'win32';

// Laedt den Server frisch. `trustProxy` erlaubt es, per X-Forwarded-For
// unterschiedliche Client-IPs zu simulieren (IP-Drosselung greift dann nicht
// stellvertretend fuer die Konto-Drosselung).
function boot(t, { trustProxy = false } = {}) {
  const dir = setupEnv();
  const prev = process.env.TRUST_PROXY;
  if (trustProxy) process.env.TRUST_PROXY = '1'; else delete process.env.TRUST_PROXY;
  const server = loadServer(REPO_ROOT);
  t.after(() => {
    if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev;
    cleanup(dir);
  });
  return { dir, ...server };
}

async function loginAgent(app, username, password, ip) {
  const agent = request.agent(app);
  const req = agent.post('/api/login');
  if (ip) req.set('X-Forwarded-For', ip);
  const res = await req.send({ username, password });
  assert.equal(res.status, 200, `Login ${username}: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

// Wie ensureTestAdmin, aber mit billigem bcrypt-Kostenfaktor (haelt die CPU-Last der
// parallel laufenden Testprozesse niedrig; geprueft wird das Verhalten, nicht die Hash-Staerke).
function fastAdmin(db, password) {
  const a = ensureTestAdmin(db, password);
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 4), a.id);
  return a;
}

function addUser(db, username, password, role) {
  const id = 'u-' + username;
  db.prepare('INSERT INTO users(id,username,password_hash,role,created_at,last_active_at) VALUES (?,?,?,?,?,?)')
    .run(id, username, bcrypt.hashSync(password, 4), role, new Date().toISOString(), '');
  return { id, username, password };
}

// ── AXET-2dffd7b9: Initial-Passwort nur in Datei (0600), nie im Log ──────────
test('Erststart: Initial-Admin-Passwort steht nur in Datei mit 0600, nicht im Log', async (t) => {
  const dir = setupEnv();
  const logged = [];
  const origLog = console.log;
  console.log = (...args) => { logged.push(args.map(String).join(' ')); };
  let db, app;
  try {
    ({ app, db } = loadServer(REPO_ROOT));
  } finally {
    console.log = origLog;
  }
  t.after(() => cleanup(dir));

  const file = path.join(process.env.DATA_DIR, 'initial-admin-password.txt');
  assert.ok(fs.existsSync(file), 'Datei mit Initial-Passwort fehlt');
  if (IS_POSIX) assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const content = fs.readFileSync(file, 'utf8');
  const pw = /^password: (.+)$/m.exec(content)?.[1];
  assert.ok(pw && pw.length >= 12, 'Passwort in Datei nicht gefunden');
  assert.match(content, /^username: admin$/m);

  const admin = db.prepare("SELECT password_hash FROM users WHERE username='admin'").get();
  assert.equal(bcrypt.compareSync(pw, admin.password_hash), true, 'Datei-Passwort passt nicht zum Admin');
  assert.equal(logged.join('\n').includes(pw), false, 'Passwort darf nicht im Log stehen');
  assert.ok(logged.join('\n').includes('initial-admin-password.txt'), 'Log soll auf die Datei verweisen');

  // Nach Passwortwechsel des Admins wird die Datei entfernt.
  const agent = await loginAgent(app, 'admin', pw);
  const res = await agent.put('/api/password').send({ current: pw, next: 'ein-neues-passwort-1' });
  assert.equal(res.status, 200);
  assert.equal(fs.existsSync(file), false, 'Datei muss nach Passwortwechsel geloescht sein');
});

// ── AXET-4affed50: Sitzungsbindung an Passwort-Fingerprint ───────────────────
test('requireAdmin: Passwort-Reset durch anderen Admin macht die alte Sitzung ungueltig', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const b = addUser(db, 'zweiter-admin', 'zweiter-pw-123', 'admin');

  const agentA = await loginAgent(app, a.username, a.password);
  const agentB = await loginAgent(app, b.username, b.password);
  assert.equal((await agentA.get('/api/users')).status, 200);

  const reset = await agentB.put(`/api/users/${a.id}`).send({ password: 'neues-passwort-99' });
  assert.equal(reset.status, 200);

  // Altes Cookie von A darf weder Admin- noch Standard-Routen erreichen.
  assert.equal((await agentA.get('/api/users')).status, 401);
  assert.equal((await agentA.get('/api/me')).status, 401);
  // B bleibt angemeldet; A kann sich mit dem neuen Passwort wieder anmelden.
  assert.equal((await agentB.get('/api/users')).status, 200);
  const again = await loginAgent(app, a.username, 'neues-passwort-99');
  assert.equal((await again.get('/api/users')).status, 200);
});

test('requireAdmin: direkter Passwort-Hash-Wechsel in der DB invalidiert die Sitzung', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);
  assert.equal((await agent.get('/api/users')).status, 200);
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync('anderes-pw-123', 4), a.id);
  assert.equal((await agent.get('/api/users')).status, 401);
});

test('requireAdmin: eigener Passwortwechsel haelt die (rotierte) Sitzung gueltig', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);
  const res = await agent.put('/api/password').send({ current: a.password, next: 'frisches-passwort-1' });
  assert.equal(res.status, 200);
  assert.equal((await agent.get('/api/users')).status, 200);
});

test('requireAdmin: Nicht-Admin -> 403, ohne Sitzung -> 401, geloeschtes Konto -> 401', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const u = addUser(db, 'normaler-user', 'user-passwort-1', 'user');

  assert.equal((await request(app).get('/api/users')).status, 401);
  const userAgent = await loginAgent(app, u.username, u.password);
  assert.equal((await userAgent.get('/api/users')).status, 403);

  const adminAgent = await loginAgent(app, a.username, a.password);
  const second = addUser(db, 'wegwerf-admin', 'wegwerf-pw-123', 'admin');
  const secondAgent = await loginAgent(app, second.username, second.password);
  assert.equal((await adminAgent.delete(`/api/users/${second.id}`)).status, 200);
  assert.equal((await secondAgent.get('/api/users')).status, 401);
});

// ── AXET-9df3e0b3: Selbst-Herabstufung / letzter Admin ───────────────────────
test('Admin-Verwaltung: Selbst-Herabstufung und Selbst-Loeschung werden abgelehnt, ohne zu schreiben', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);
  const hashBefore = db.prepare('SELECT password_hash FROM users WHERE id=?').get(a.id).password_hash;

  // Auch mit gleichzeitigem Passwort-Reset darf nichts geschrieben werden.
  const demote = await agent.put(`/api/users/${a.id}`).send({ role: 'user', password: 'sollte-nicht-gelten-1' });
  assert.equal(demote.status, 400);
  const row = db.prepare('SELECT role, password_hash FROM users WHERE id=?').get(a.id);
  assert.equal(row.role, 'admin');
  assert.equal(row.password_hash, hashBefore, 'abgelehnter Request darf das Passwort nicht aendern');

  const del = await agent.delete(`/api/users/${a.id}`);
  assert.equal(del.status, 400);
  assert.ok(db.prepare('SELECT 1 FROM users WHERE id=?').get(a.id));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin'").get().n, 1);
});

test('Admin-Verwaltung: mit zwei Admins duerfen andere herabgestuft/geloescht werden, der letzte bleibt', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const b = addUser(db, 'zweiter-admin', 'zweiter-pw-123', 'admin');
  const agent = await loginAgent(app, a.username, a.password);

  assert.equal((await agent.put(`/api/users/${b.id}`).send({ role: 'user' })).status, 200);
  assert.equal(db.prepare('SELECT role FROM users WHERE id=?').get(b.id).role, 'user');
  assert.equal((await agent.delete(`/api/users/${b.id}`)).status, 200);

  // Jetzt ist A der letzte Admin: jede Selbst-Aenderung der Rolle bleibt abgelehnt.
  assert.equal((await agent.put(`/api/users/${a.id}`).send({ role: 'user' })).status, 400);
  assert.equal((await agent.delete(`/api/users/${a.id}`)).status, 400);
  assert.equal(db.prepare('SELECT role FROM users WHERE id=?').get(a.id).role, 'admin');

  // Unbekannte Konten: 404 bei PUT, kein Fehler/kein Effekt bei DELETE.
  assert.equal((await agent.put('/api/users/gibt-es-nicht').send({ role: 'user' })).status, 404);
});

// ── AXET-6319cd82 / AXET-e4f88061: Login-Drosselung & Eingabelimits ──────────
test('Login: Konto-Drosselung greift auch bei wechselnden IPs und Schreibweisen', async (t) => {
  const { app, db } = boot(t, { trustProxy: true });
  const a = fastAdmin(db, 'admin-passwort-1');
  const other = addUser(db, 'bob', 'bobs-passwort-1', 'user');

  for (let i = 0; i < 10; i++) {
    // Schreibweise/Whitespace/Unicode-Normalisierung teilen sich EINEN Zaehler.
    const name = ['admin', ' ADMIN ', 'Admin', '\uFF41dmin'][i % 4]; // \uFF41 = fullwidth "a" (NFKC -> a)
    const res = await request(app).post('/api/login').set('X-Forwarded-For', `203.0.113.${i + 1}`)
      .send({ username: name, password: 'falsch-falsch' });
    assert.equal(res.status, 401, `Versuch ${i + 1}`);
  }
  // 11. Versuch von neuer IP, sogar mit KORREKTEM Passwort: gesperrt.
  const blocked = await request(app).post('/api/login').set('X-Forwarded-For', '198.51.100.77')
    .send({ username: a.username, password: a.password });
  assert.equal(blocked.status, 429);

  // Anderes Konto von neuer IP bleibt nutzbar (keine Kollateral-Sperre).
  const ok = await request(app).post('/api/login').set('X-Forwarded-For', '198.51.100.78')
    .send({ username: other.username, password: other.password });
  assert.equal(ok.status, 200);
});

test('Login: erfolgreicher Login setzt den Konto-Zaehler zurueck', async (t) => {
  const { app, db } = boot(t, { trustProxy: true });
  const a = fastAdmin(db, 'admin-passwort-1');
  let n = 0;
  const attempt = (pw) => request(app).post('/api/login').set('X-Forwarded-For', `192.0.2.${++n}`)
    .send({ username: a.username, password: pw });

  for (let i = 0; i < 9; i++) assert.equal((await attempt('falsch-falsch')).status, 401);
  assert.equal((await attempt(a.password)).status, 200); // 10. Versuch, noch nicht gesperrt
  for (let i = 0; i < 9; i++) assert.equal((await attempt('falsch-falsch')).status, 401, `nach Reset ${i + 1}`);
});

test('Login: unbekannte Benutzernamen werden ebenfalls pro Konto gedrosselt (kein Enumeration-Unterschied)', async (t) => {
  const { app } = boot(t, { trustProxy: true });
  for (let i = 0; i < 10; i++) {
    const res = await request(app).post('/api/login').set('X-Forwarded-For', `192.0.2.${i + 1}`)
      .send({ username: 'gibt-es-nicht', password: 'falsch-falsch' });
    assert.equal(res.status, 401);
  }
  const res = await request(app).post('/api/login').set('X-Forwarded-For', '192.0.2.200')
    .send({ username: 'gibt-es-nicht', password: 'falsch-falsch' });
  assert.equal(res.status, 429);
});

test('Login: IP-Drosselung nach 10 Fehlversuchen bleibt bestehen (auch fuer andere Konten)', async (t) => {
  const { app, db } = boot(t); // ohne trust proxy: immer dieselbe IP
  const a = fastAdmin(db, 'admin-passwort-1');
  for (let i = 0; i < 10; i++) {
    const res = await request(app).post('/api/login').send({ username: `nutzer-${i}`, password: 'falsch-falsch' });
    assert.equal(res.status, 401);
  }
  const res = await request(app).post('/api/login').send({ username: a.username, password: a.password });
  assert.equal(res.status, 429);
});

test('Login: ungueltige/uebergrosse Eingaben -> 400 ohne bcrypt-Arbeit', async (t) => {
  const { app } = boot(t);
  const cases = [
    { username: 'a'.repeat(129), password: 'x' },
    { username: 'admin', password: 'p'.repeat(1025) },
    { username: { $ne: '' }, password: 'x' },
    { username: 'admin', password: ['x'] },
    { username: 'admin' },
    {},
  ];
  for (const body of cases) {
    const t0 = Date.now();
    const res = await request(app).post('/api/login').send(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.ok(Date.now() - t0 < 1000, 'Validierung muss vor dem Hashing abbrechen');
  }
});

test('Login: Concurrency-Limit liefert 503 + Retry-After statt den Server zu blockieren', async (t) => {
  const { app } = boot(t, { trustProxy: true });
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    request(app).post('/api/login').set('X-Forwarded-For', `192.0.2.${i + 1}`)
      .send({ username: `nutzer-${i}`, password: 'falsch-falsch' })));
  const statuses = results.map(r => r.status);
  assert.ok(statuses.includes(503), `erwartet mind. ein 503, erhalten: ${statuses}`);
  assert.ok(statuses.includes(401), `erwartet mind. ein 401, erhalten: ${statuses}`);
  assert.ok(statuses.every(s => s === 401 || s === 503), `unerwartete Status: ${statuses}`);
  const busy = results.find(r => r.status === 503);
  assert.equal(busy.headers['retry-after'], '5');
});

test('Login: ein einzelner Hash blockiert den Event-Loop nicht am Stueck (async bcrypt)', async (t) => {
  const { app } = boot(t);
  // Unbekannter Benutzer => bcrypt gegen DUMMY_HASH (Kosten 12, ~400 ms CPU). Mit
  // compareSync waere der Loop so lange am Stueck blockiert; bcryptjs async gibt ihn
  // in Scheiben von ~100 ms frei. Hinweis: bcryptjs ist reines JS - die CPU-Last
  // bleibt, bei N parallelen Hashes (max. 4) addieren sich die Scheiben.
  let maxGap = 0;
  let last = Date.now();
  const timer = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
  try {
    const res = await request(app).post('/api/login').send({ username: 'gibt-es-nicht', password: 'falsch-falsch' });
    assert.equal(res.status, 401);
  } finally {
    clearInterval(timer);
  }
  assert.ok(maxGap < 250, `Event-Loop-Pause von ${maxGap} ms (compareSync wuerde ~400 ms am Stueck blockieren)`);
});

// ── AXET-07793193: SSRF ueber den Azure-Endpoint ─────────────────────────────
test('AI-Settings: unsichere Azure-Endpoints werden abgelehnt und nicht gespeichert', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);

  const unsafe = [
    'http://example.openai.azure.com',        // kein https
    'ftp://example.openai.azure.com',
    'https://127.0.0.1',
    'https://127.0.0.1:8443/openai',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5',
    'https://192.168.1.10',
    'https://[::1]',
    'https://localhost',
    'https://localhost:3000',
    'https://user:pw@example.openai.azure.com', // Credentials in der URL
    'https://2130706433',                        // dezimale Loopback-IP
    'https://0x7f000001',                        // hexadezimale Loopback-IP
    'not a url',
  ];
  for (const endpoint of unsafe) {
    const res = await agent.put('/api/ai/settings').send({ provider: 'azure', azure_endpoint: endpoint });
    assert.equal(res.status, 400, `sollte abgelehnt werden: ${endpoint} (Status ${res.status})`);
    assert.equal(/127\.0\.0\.1|169\.254|stack/i.test(JSON.stringify(res.body)), false, 'keine internen Details');
  }
  const stored = await agent.get('/api/ai/settings');
  assert.equal(stored.body.azure_endpoint, '', 'abgelehnter Endpoint darf nicht gespeichert werden');
});

test('AI-Settings: oeffentlicher https-Endpoint wird akzeptiert, leerer Endpoint loescht ihn', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);

  const ok = await agent.put('/api/ai/settings').send({ provider: 'azure', azure_endpoint: 'https://meine-ressource.openai.azure.com' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.azure_endpoint, 'https://meine-ressource.openai.azure.com');

  const cleared = await agent.put('/api/ai/settings').send({ azure_endpoint: '' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.azure_endpoint, '');
});

test('AI-Settings: Endpoint-Wechsel ohne neuen Key verwirft den gespeicherten Key (Key-Bindung)', async (t) => {
  const { app, db } = boot(t);
  const a = fastAdmin(db, 'admin-passwort-1');
  const agent = await loginAgent(app, a.username, a.password);

  const first = await agent.put('/api/ai/settings').send({
    provider: 'azure', azure_endpoint: 'https://erste.openai.azure.com', api_key: 'geheimer-schluessel-1234',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.api_key_last4, '1234');

  // Gleicher Endpoint erneut gesetzt: Key bleibt.
  const same = await agent.put('/api/ai/settings').send({ azure_endpoint: 'https://erste.openai.azure.com' });
  assert.equal(same.body.api_key_last4, '1234');

  // Anderer Endpoint ohne neuen Key: Key wird verworfen.
  const moved = await agent.put('/api/ai/settings').send({ azure_endpoint: 'https://zweite.openai.azure.com' });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.api_key_last4, '');
  const row = db.prepare('SELECT api_key_encrypted FROM ai_settings WHERE user_id=?').get(a.id);
  assert.equal(row.api_key_encrypted, '');

  // Anderer Endpoint MIT neuem Key: Key gesetzt.
  const rekey = await agent.put('/api/ai/settings').send({ azure_endpoint: 'https://dritte.openai.azure.com', api_key: 'neuer-schluessel-9999' });
  assert.equal(rekey.body.api_key_last4, '9999');
});

test('Azure-Provider (Laufzeit): unsichere/aufgeloeste interne Endpoints werden vor dem Request abgelehnt', async (t) => {
  setupEnv();
  const azure = require(path.join(REPO_ROOT, 'ai', 'providers', 'azure.js'));
  const base = { apiKey: 'k', model: 'gpt-x', azureApiVersion: '2024-02-01' };
  const rejects = (endpoint) => assert.rejects(
    azure.callModel({ ...base, azureEndpoint: endpoint }),
    (err) => { assert.equal(err.httpStatus, 400, endpoint); return true; },
  );

  // Bereits gespeicherte, inzwischen unsichere Werte werden zur Laufzeit erneut geprueft.
  await rejects('http://meine-ressource.openai.azure.com');
  await rejects('https://127.0.0.1');
  await rejects('https://169.254.169.254');
  await rejects('https://localhost');

  // DNS-Rebinding: Hostname sieht oeffentlich aus, loest aber intern auf.
  const lookup = t.mock.method(dns.promises, 'lookup', async () => [{ address: '10.1.2.3', family: 4 }]);
  await rejects('https://rebind.example.com');
  assert.equal(lookup.mock.callCount() > 0, true, 'DNS-Aufloesung muss geprueft werden');
  // Auch wenn nur EINE von mehreren Adressen intern ist.
  lookup.mock.restore();
  t.mock.method(dns.promises, 'lookup', async () => [
    { address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 },
  ]);
  await rejects('https://mixed.example.com');
});

test('Azure-Provider: fehlender Key/Modell/Endpoint liefert 409 statt eines Netzwerkaufrufs', async () => {
  setupEnv();
  const azure = require(path.join(REPO_ROOT, 'ai', 'providers', 'azure.js'));
  await assert.rejects(azure.callModel({ model: 'm', azureEndpoint: 'https://a.openai.azure.com', azureApiVersion: 'v' }), (e) => e.httpStatus === 409);
  await assert.rejects(azure.callModel({ apiKey: 'k', azureEndpoint: 'https://a.openai.azure.com', azureApiVersion: 'v' }), (e) => e.httpStatus === 409);
  await assert.rejects(azure.callModel({ apiKey: 'k', model: 'm', azureApiVersion: 'v' }), (e) => e.httpStatus === 409);
});
