'use strict';
// Gemeinsamer Wrapper um den injizierten `canonicalRef(refType, refId)`-Resolver
// (Verlinkungskonzept, Paket B3). Eine einzige Stelle fuer Default und
// Validierung, damit progress/assignments/summaries nicht divergieren.
//
//  - Ohne Resolver: Identitaet.
//  - 'contact'-Refs (und alles ausser todo/topic) werden NIE an den Resolver
//    gegeben, sondern unveraendert zurueckgegeben.
//  - Rueckgabe des Resolvers wird validiert (refType todo/topic, String-ID
//    1..100 Zeichen); eine ungueltige Rueckgabe ist ein Programmierfehler und
//    wirft.
//  - Fehler des Resolvers werden NICHT geschluckt (-> 500 ueber die
//    bestehenden Fehlerpfade der Router).

const MAX_ID_LEN = 100;

function makeCanon(canonicalRef) {
  if (typeof canonicalRef !== 'function') {
    return (refType, refId) => ({ refType, refId });
  }
  return (refType, refId) => {
    if (refType !== 'todo' && refType !== 'topic') return { refType, refId };
    const c = canonicalRef(refType, refId);
    if (!c || (c.refType !== 'todo' && c.refType !== 'topic') ||
        typeof c.refId !== 'string' || c.refId.length === 0 || c.refId.length > MAX_ID_LEN) {
      throw new TypeError('canonicalRef: ungueltige Rueckgabe');
    }
    return { refType: c.refType, refId: c.refId };
  };
}

function validCanon(c) {
  return !!c && (c.refType === 'todo' || c.refType === 'topic') &&
    typeof c.refId === 'string' && c.refId.length > 0 && c.refId.length <= MAX_ID_LEN;
}

/**
 * Batch-Variante: `canonicalRefs(refs) -> Map<'type:id', Ref>` (z. B.
 * links/read.canonicalRefs) wird EINMAL je Aufruf gerufen. Ergebnis:
 * dieselben Items, angereichert um `dataRefType`/`dataRefId`.
 * Regeln: ohne Resolver Identitaet; fehlender Map-Eintrag = Identitaet
 * (Item unveraendert); kaputter Eintrag (ungueltiger Ref) = Fehler (wirft).
 * Items mit anderem refType als todo/topic werden nicht angereichert.
 */
function makeCanonBatch(canonicalRefs) {
  if (typeof canonicalRefs !== 'function') return (items) => items;
  return (items) => {
    const list = Array.isArray(items) ? items : [];
    const map = canonicalRefs(list);
    if (!map || typeof map.get !== 'function') throw new TypeError('canonicalRefs: ungueltige Rueckgabe');
    return list.map((it) => {
      if (!it || (it.refType !== 'todo' && it.refType !== 'topic')) return it;
      const c = map.get(`${it.refType}:${it.refId}`);
      if (c === undefined || c === null) return it;
      if (!validCanon(c)) throw new TypeError('canonicalRefs: ungueltiger Eintrag');
      return { ...it, dataRefType: c.refType, dataRefId: c.refId };
    });
  };
}

/** Daten-Ref eines Items: dataRefType/dataRefId falls gueltig, sonst der Ref selbst. */
function dataRefOf(it) {
  const d = { refType: it.dataRefType, refId: it.dataRefId };
  return validCanon(d) ? d : { refType: it.refType, refId: it.refId };
}

module.exports = { makeCanon, makeCanonBatch, dataRefOf };
