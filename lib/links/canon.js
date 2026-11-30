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

module.exports = { makeCanon };
