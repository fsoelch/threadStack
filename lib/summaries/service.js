'use strict';
const { KINDS, FEATURE_BY_KIND, PROGRESS_MIN_ENTRIES, DESCRIPTION_MIN_PLAIN_CHARS } = require('./constants');
const queries = require('./queries');
const { htmlToText } = require('../sanitize');
const { placeholders: placeholdersFor } = require('../http');
const { dataRefOf } = require('../links/canon');

let aiOverride;
function getAi() {
  if (aiOverride !== undefined) return aiOverride;
  return require('../../ai');
}

let archiveOverride;
function getArchive() {
  if (archiveOverride !== undefined) return archiveOverride;
  try { return require('../archive'); } catch (_) { return null; }
}

// Batch statt je Topic-Ref eine Query (kein N+1). Fail-open wie zuvor:
// fehlendes Archiv-Modul oder Fehler -> nichts gilt als archiviert.
function archivedTopicSet(db, topicIds) {
  if (!topicIds.length) return new Set();
  const mod = getArchive();
  if (!mod || typeof mod.archivedTopicIds !== 'function') return new Set();
  try { return mod.archivedTopicIds(db, topicIds); } catch (_) { return new Set(); }
}

function emptyView() {
  return { status: 'not_applicable', text: null, generatedAt: null, model: null, errorCode: null };
}
function disabledView() {
  return { status: 'disabled', text: null, generatedAt: null, model: null, errorCode: null };
}

// Batch-Lookup von {done, description} je Ref, eine Query je vorkommendem
// refType (kein N+1).
function loadRefRows(db, userId, items) {
  const todoIds = [];
  const topicIds = [];
  for (const it of items) {
    if (!it) continue;
    if (it.refType === 'todo') todoIds.push(it.refId);
    else if (it.refType === 'topic') topicIds.push(it.refId);
  }
  const byKey = new Map();
  if (todoIds.length) {
    const uniq = [...new Set(todoIds)];
    const placeholders = placeholdersFor(uniq.length);
    const rows = db.prepare(
      `SELECT id, done, description FROM todos WHERE user_id=? AND id IN (${placeholders})`
    ).all(userId, ...uniq);
    for (const r of rows) byKey.set(`todo:${r.id}`, { done: !!r.done, description: r.description });
  }
  if (topicIds.length) {
    const uniq = [...new Set(topicIds)];
    const placeholders = placeholdersFor(uniq.length);
    const rows = db.prepare(
      `SELECT t.id AS id, t.done AS done, t.description AS description
         FROM topics t JOIN meetings m ON m.id=t.meeting_id
        WHERE m.user_id=? AND t.id IN (${placeholders})`
    ).all(userId, ...uniq);
    for (const r of rows) byKey.set(`topic:${r.id}`, { done: !!r.done, description: r.description });
  }
  return byKey;
}

/**
 * forRefs(db, userId, items, { settings, scheduler }) → Map<`${refType}:${refId}`, SummaryView>
 * SummaryView = { progress: {status,text,generatedAt,model,errorCode}, description: {...} }
 *
 * Verarbeitet ALLE übergebenen items (keine interne Größenbegrenzung) — die
 * 50er-Obergrenze aus MAX_REFS_PER_READ gilt gemäß Vertrag ausschließlich für
 * die Größenvalidierung des öffentlichen `refs`-Query-Parameters in routes.js,
 * nicht für interne Batch-Anreicherung von Listen-Endpunkten (Schnittstelle 9,
 * z. B. 200 Todos). Siehe Abschlussbericht.
 *
 * Löst NIEMALS einen KI-Aufruf aus — reine Lesefunktion.
 */
function forRefs(db, userId, items, { settings, scheduler } = {}) {
  const result = new Map();
  const safeItems = (Array.isArray(items) ? items : [])
    .filter(it => it && (it.refType === 'todo' || it.refType === 'topic') && typeof it.refId === 'string' && it.refId);
  if (!safeItems.length) return result;

  const ai = getAi();
  const disabledByKind = {};
  for (const kind of KINDS) {
    try { ai.assertActive(settings, FEATURE_BY_KIND[kind]); disabledByKind[kind] = false; }
    catch (_) { disabledByKind[kind] = true; }
  }

  const refRows = loadRefRows(db, userId, safeItems);
  // Refs, die nicht existieren oder nicht dem Nutzer gehören: kommentarlos
  // weglassen (keine Existenz-Enumeration) — nicht Teil des Ergebnisses.
  const existingItems = safeItems.filter(it => refRows.has(`${it.refType}:${it.refId}`));
  if (!existingItems.length) return result;

  // Verlinkungskonzept (B3): optional tragen Items `dataRefType`/`dataRefId`
  // (kanonischer Anker-Ref, vom Aufrufer per Batch aufgeloest - kein
  // Resolver-Aufruf pro Item). Done-/Beschreibungs-/Archiv-Pruefung bleibt am
  // ANGEFRAGTEN Ref; Zwischenstand-Versionen, KI-Artefakte und Scheduler-Status
  // liegen am Daten-Ref. Das Ergebnis bleibt nach dem angefragten Ref
  // geschluesselt. Ohne die Felder: Identitaet.
  const dataRefs = new Map(existingItems.map(it => [`${it.refType}:${it.refId}`, dataRefOf(it)]));
  const dataItems = [...new Map([...dataRefs.values()].map(d => [`${d.refType}:${d.refId}`, d])).values()];

  const progressVersions = queries.progressSourceVersions(db, userId, dataItems);
  const proposalSnapshots = disabledByKind.next_step ? new Map() : queries.proposalSnapshots(db, userId, dataItems);

  // Archiv-Pruefung nur, wenn sie ueberhaupt gebraucht wird (mind. eine Art
  // aktiv, Thema nicht erledigt) - wie zuvor kein DB-Zugriff bei disabled.
  const anyKindActive = KINDS.some(kind => !disabledByKind[kind]);
  const archivedTopics = archivedTopicSet(db, anyKindActive
    ? existingItems.filter(it => it.refType === 'topic' && !refRows.get(`${it.refType}:${it.refId}`).done).map(it => it.refId)
    : []);

  const artifactLookupItems = [];
  const applicability = new Map(); // `${kind}:${refType}:${refId}` -> {applicable, currentSourceVersion}

  for (const it of existingItems) {
    const refKey = `${it.refType}:${it.refId}`;
    const row = refRows.get(refKey);
    result.set(refKey, { progress: emptyView(), description: emptyView() });

    for (const kind of KINDS) {
      const artKey = `${kind}:${refKey}`;

      // "Ist KI deaktiviert: forRefs liefert ohne DB-Zugriff auf ai_artifacts
      // sofort disabled" — disabled hat Vorrang vor not_applicable und spart
      // zusätzlich die Schwellwert-/Archiv-Prüfung (kein weiterer DB-Zugriff).
      if (disabledByKind[kind]) {
        applicability.set(artKey, { disabled: true, applicable: false, currentSourceVersion: null });
        continue;
      }

      let applicable = true;
      let currentSourceVersion = null;

      if (row.done) applicable = false;
      if (applicable && it.refType === 'topic' && archivedTopics.has(it.refId)) applicable = false;

      if (applicable && kind === 'progress') {
        const d = dataRefs.get(refKey);
        const v = progressVersions.get(`${d.refType}:${d.refId}`) || { entryCount: 0, sourceVersion: null };
        if (v.entryCount < PROGRESS_MIN_ENTRIES) applicable = false;
        else currentSourceVersion = v.sourceVersion;
      } else if (applicable && kind === 'description') {
        const plain = htmlToText(row.description || '');
        if (plain.length < DESCRIPTION_MIN_PLAIN_CHARS) applicable = false;
        else currentSourceVersion = queries.descriptionSourceVersion(plain);
      } else if (applicable && kind === 'next_step') {
        const d = dataRefs.get(refKey);
        const proposalKey = `${d.refType}:${d.refId}`;
        const snapshot = proposalSnapshots.get(proposalKey);
        if (!snapshot) applicable = false;
        else currentSourceVersion = snapshot.version;
      }

      applicability.set(artKey, { disabled: false, applicable, currentSourceVersion });
      if (applicable) artifactLookupItems.push(dataRefs.get(refKey));
    }
  }

  const artifacts = artifactLookupItems.length
    ? queries.loadArtifacts(db, userId, artifactLookupItems)
    : new Map();

  for (const it of existingItems) {
    const refKey = `${it.refType}:${it.refId}`;
    const view = result.get(refKey);

    for (const kind of KINDS) {
      const artKey = `${kind}:${refKey}`;
      const info = applicability.get(artKey);
      if (info.disabled) { view[kind] = disabledView(); continue; }
      if (!info.applicable) { if (kind === 'next_step') view[kind] = emptyView(); continue; }

      const d = dataRefs.get(refKey);
      const schedStatus = scheduler ? scheduler.status(userId, kind, d.refType, d.refId) : null;
      if (schedStatus && schedStatus.state === 'pending') {
        view[kind] = { status: 'pending', text: null, generatedAt: null, model: null, errorCode: null };
        continue;
      }
      if (schedStatus && schedStatus.state === 'error') {
        view[kind] = { status: 'error', text: null, generatedAt: null, model: null, errorCode: schedStatus.errorCode || 'generation_failed' };
        continue;
      }

      const artifact = artifacts.get(`${kind}:${d.refType}:${d.refId}`);
      if (!artifact) { if (kind === 'next_step') view[kind] = emptyView(); continue; }

      if (artifact.sourceVersion && artifact.sourceVersion === info.currentSourceVersion) {
        view[kind] = { status: 'ready', text: artifact.summary, generatedAt: artifact.createdAt, model: artifact.model, errorCode: null };
        if (kind === 'next_step') {
          view[kind].sourceVersion = artifact.sourceVersion;
          view[kind].proposalId = artifact.id;
        }
      } else {
        view[kind] = { status: 'stale', text: artifact.summary, generatedAt: artifact.createdAt, model: artifact.model, errorCode: null };
      }
    }
  }

  return result;
}

let _scheduler = null;
/**
 * Nicht Teil des dokumentierten S3-Vertrags für service.js (der onXChanged
 * ohne scheduler-Parameter beschreibt), aber notwendig, damit
 * onProgressEntriesChanged/onDescriptionChanged als fertig gebundene
 * (ctx) => {enqueued} Hooks — z. B. direkt als
 * createProgressRouter({ onProgressEntriesChanged }) — weitergereicht werden
 * können. Muss vor Nutzung der Hooks einmalig aufgerufen werden
 * (server.js-Wiring). Siehe Abschlussbericht.
 */
function configure({ scheduler } = {}) {
  _scheduler = scheduler || null;
}

// (ctx: {userId, refType:'todo'|'topic', refId, reason:'created'|'updated'|'deleted'}) => {enqueued:boolean}
// Muss synchron zurückkehren und darf nie werfen (Vertrag von Paket S1).
function onProgressEntriesChanged(ctx) {
  try {
    if (!_scheduler || !ctx) return { enqueued: false };
    const ok = _scheduler.enqueue({
      userId: ctx.userId, kind: 'progress', refType: ctx.refType, refId: ctx.refId,
      reason: ctx.reason, confirmed: false,
    });
    if (ctx.reason === 'created') {
      _scheduler.enqueue({ userId: ctx.userId, kind: 'next_step', refType: ctx.refType,
        refId: ctx.refId, reason: ctx.reason, confirmed: false });
    }
    return { enqueued: !!ok };
  } catch (_) {
    return { enqueued: false };
  }
}

function onDescriptionChanged(ctx) {
  try {
    if (!_scheduler || !ctx) return { enqueued: false };
    const ok = _scheduler.enqueue({
      userId: ctx.userId, kind: 'description', refType: ctx.refType, refId: ctx.refId,
      reason: ctx.reason || 'updated', confirmed: false,
    });
    return { enqueued: !!ok };
  } catch (_) {
    return { enqueued: false };
  }
}

module.exports = {
  forRefs,
  onProgressEntriesChanged,
  onDescriptionChanged,
  configure,
  // Test-Seams (nicht Teil des dokumentierten Vertrags)
  _setAiForTests(mod) { aiOverride = mod; },
  _setArchiveForTests(mod) { archiveOverride = mod; },
  _resetSchedulerForTests() { _scheduler = null; },
};
