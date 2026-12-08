// Runner dei test — nessun framework.  node tests/run.mjs  (oppure: npm test)
//
// Perche' esiste: il valore di questo strumento e' un database curato a mano di 19
// tumori, 12 farmaci e un centinaio di indicazioni. Una riga incoerente — un metodo
// che l'interfaccia non sa disegnare, una soglia senza cutoff, un'indicazione con
// score ma clone "Non richiesto" — non produce un errore: produce un campo che non
// compare, o un referto senza il numero. Questi test guardano il database riga per riga.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const E = require('../engine.js');
const { clinicalDatabase, cloneInterchangeability, labConfig, METHOD_LABELS,
        SCORE_METHODS, maxForMethod, isValidScoreValue,
        getCloneName, getCloneAvailability, getOptionalScoreMethod, checkInterchangeability,
        LAST_VERIFIED_ISO, LAST_VERIFIED_IT } = E;

let pass = 0, fail = 0; const failures = [];
const check = (n, c, d = '') => c ? pass++ : (fail++, failures.push(n + (d ? ` — ${d}` : '')));
const eq = (n, a, b) => check(n, a === b, `atteso ${JSON.stringify(b)}, ottenuto ${JSON.stringify(a)}`);
const section = t => console.log(`\n• ${t}`);

// tutte le indicazioni, appiattite
const TUTTE = [];
for (const [tk, tumor] of Object.entries(clinicalDatabase))
  for (const [dk, drug] of Object.entries(tumor.drugs))
    for (const [ik, ind] of Object.entries(drug.indications))
      TUTTE.push({ tk, dk, ik, tumor, drug, ind,
                   via: `${tk} › ${dk} › ${ik}`,
                   clone: ind.indicationClone || drug.clone });

// ══════════════════════════════════════════════════════════════════════════
section('struttura del database');
{
  console.log(`  (${Object.keys(clinicalDatabase).length} tumori, ` +
    `${new Set(TUTTE.map(x => x.dk)).size} farmaci, ${TUTTE.length} indicazioni)`);
  check('almeno 19 tumori', Object.keys(clinicalDatabase).length >= 19);
  check("almeno 85 indicazioni", TUTTE.length >= 85, String(TUTTE.length));
  TUTTE.forEach(x => {
    check(`${x.via}: ha un nome`, typeof x.ind.name === 'string' && x.ind.name.length > 3);
    check(`${x.via}: ha le note`, typeof x.ind.notes === 'string' && x.ind.notes.length > 10);
    check(`${x.via}: dichiara lo studio registrativo`, typeof x.ind.trial === 'string' && x.ind.trial.length > 2);
  });
  Object.entries(clinicalDatabase).forEach(([k, t]) => {
    check(`${k}: ha un nome esteso`, typeof t.name === 'string' && t.name.length > 3);
    check(`${k}: ha almeno un farmaco`, Object.keys(t.drugs).length > 0);
  });
}

section('metodi di score: solo quelli che l interfaccia sa disegnare');
{
  const usati = [...new Set(TUTTE.map(x => x.ind.method))];
  usati.forEach(m => check(`il metodo "${m}" è fra quelli previsti`, SCORE_METHODS.includes(m)));
  usati.forEach(m => check(`il metodo "${m}" ha un'etichetta per il referto`, !!METHOD_LABELS[m]));

  // L'invariante che conta: la pagina deve avere un ramo per ogni metodo.
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const disegnati = [...html.matchAll(/indication\.method === '([^']+)'/g)].map(m => m[1]);
  const perTcic = /indication\.tcic/.test(html);
  usati.filter(m => m !== 'TC/IC' && m !== 'Non richiesto').forEach(m =>
    check(`createScoreInputs disegna un campo per "${m}"`, disegnati.includes(m),
      `rami presenti: ${[...new Set(disegnati)].join(', ')}`));
  check('il metodo TC/IC è gestito dal ramo indication.tcic', perTcic);
  check('nessun metodo dichiarato ma mai usato',
    SCORE_METHODS.every(m => usati.includes(m)),
    SCORE_METHODS.filter(m => !usati.includes(m)).join(','));
}

section('ogni metodo porta con sé i propri cutoff');
{
  TUTTE.forEach(({ via, ind }) => {
    if (ind.method === 'Non richiesto') {
      eq(`${via}: agnostica → cutoff 0`, ind.cutoff, 0);
    } else if (ind.method === 'TC/IC' || ind.tcic) {
      check(`${via}: TC/IC → tcic true`, ind.tcic === true);
      check(`${via}: TC/IC → cutoffTC numerico`, typeof ind.cutoffTC === 'number');
      check(`${via}: TC/IC → cutoffIC numerico`, typeof ind.cutoffIC === 'number');
    } else if (ind.method === 'IC') {
      check(`${via}: IC → cutoffIC numerico`, typeof ind.cutoffIC === 'number');
    } else {
      check(`${via}: ${ind.method} → cutoff numerico > 0`,
        typeof ind.cutoff === 'number' && ind.cutoff > 0, String(ind.cutoff));
      check(`${via}: cutoff dentro il massimo del metodo`,
        ind.cutoff <= maxForMethod(ind.method));
    }
  });
}

section('cloni');
{
  TUTTE.forEach(({ via, ind, clone }) => {
    check(`${via}: il clone è dichiarato`, typeof clone === 'string' && clone.length > 0);
    const avail = getCloneAvailability(clone);
    check(`${via}: la disponibilità del clone è classificata`,
      ['none','inhouse','service','validated_generic'].includes(avail), `${clone} → ${avail}`);
    if (avail === 'unknown') check(`${via}: clone non riconosciuto`, false, clone);
  });

  // La trappola: se il clone è "Non richiesto" la pagina mostra "PD-L1 NON RICHIESTO"
  // e non disegna il campo, qualunque cosa dica il metodo.
  TUTTE.filter(x => x.ind.method !== 'Non richiesto').forEach(({ via, clone, ind }) =>
    check(`${via}: indicazione con score (${ind.method}) → il clone non può essere "Non richiesto"`,
      clone !== 'Non richiesto'));

  // ...e il verso opposto: un clone dichiarato su un'indicazione agnostica va bene
  // (serve per il PD-L1 documentale), ma allora dev'esserci un metodo opzionale o una nota.
  eq('getCloneName riconosce i cloni noti',
    ['22C3','28-8','73-10','SP142','SP263'].map(c => getCloneName(`${c} (X)`)).join(','),
    '22C3,28-8,73-10,SP142,SP263');
  eq('getCloneName su clone ignoto', getCloneName('QR1 (Diagnostic BioSystems)'), null);
  eq('SP263 è in-house', getCloneAvailability('SP263 (Ventana)'), 'inhouse');
  eq('22C3 è service', getCloneAvailability('22C3 (Dako)'), 'service');
  eq('"Non richiesto" non è un clone', getCloneAvailability('Non richiesto'), 'none');
}

section('intercambiabilità dei cloni');
{
  Object.entries(cloneInterchangeability).forEach(([clone, info]) => {
    check(`${clone}: l'alternativa è in-house`, labConfig.inHouseClones.includes(info.alternative));
    info.tumors.forEach(t =>
      check(`${clone}: il tumore "${t}" esiste nel database`, !!clinicalDatabase[t]));
  });
  // evidenza per sede: SPEC = letture PubMed dell'08/12/2026
  const stato = (c, t) => (checkInterchangeability(c, t) || {}).stato;
  eq('22C3: nsclc e hnscc supportata; uc ed escc limitata', ['nsclc','hnscc','uc','escc'].map(t => stato('22C3', t)).join(), 'supportata,supportata,limitata,limitata');
  eq('22C3 non stabilita: gastric, tnbc, cervical', ['gastric','tnbc','cervical'].map(t => stato('22C3', t)).join(), 'non_stabilita,non_stabilita,non_stabilita');
  eq('28-8: nsclc, hnscc, uc, melanoma', ['nsclc','hnscc','uc','melanoma'].map(t => stato('28-8', t)).join(), 'supportata,supportata,non_stabilita,limitata');
  Object.entries(cloneInterchangeability).forEach(([clone, info]) => Object.entries(info.evidenze).forEach(([t, ev]) => {
    check(`${clone}/${t}: Blueprint citato solo per il polmone`, t === 'nsclc' || !/Hirsch|Tsao|Blueprint/.test(ev.testo + ev.fonti.join()));
    check(`${clone}/${t}: se supportata ha una fonte con doi`, ev.stato === 'non_stabilita' || (ev.fonti.length > 0 && ev.fonti.every(f => /doi:10\./.test(f))));
  }));
  const note = JSON.stringify(clinicalDatabase) + JSON.stringify(cloneInterchangeability);
  check('nessuna nota propone SP142 come alternativa', !/usa SP142|oppure SP142/.test(note));
  // il TAP non è intercambiabile: è una misura diversa, non un altro clone
  const tap = TUTTE.filter(x => x.ind.method === 'TAP');
  check('esistono indicazioni con metodo TAP', tap.length >= 2, String(tap.length));
  tap.forEach(({ via, clone, tk }) =>
    check(`${via}: il TAP non passa dal meccanismo di clone alternativo`,
      checkInterchangeability(clone, tk) === null));
}

section('score opzionale');
{
  TUTTE.forEach(({ via, ind }) => {
    const opt = getOptionalScoreMethod(ind);
    if (opt !== null)
      check(`${via}: optionalScoreMethod "${opt}" è un metodo valido`,
        SCORE_METHODS.includes(opt) && opt !== 'Non richiesto', String(opt));
    if (opt !== null && ind.method !== 'Non richiesto')
      check(`${via}: uno score opzionale ha senso solo su indicazione agnostica`, false,
        `metodo ${ind.method} + opzionale ${opt}`);
  });
  eq('senza la chiave, nessuno score opzionale', getOptionalScoreMethod({}), null);
  eq('null esplicito resta null', getOptionalScoreMethod({ optionalScoreMethod: null }), null);
}

section('contesto clinico');
{
  const ids = [];
  TUTTE.forEach(({ via, ind }) => {
    (ind.clinicalContext || []).forEach(c => {
      check(`${via}: la voce di contesto ha id ed etichetta`,
        typeof c.id === 'string' && c.id.length > 2 && typeof c.label === 'string' && c.label.length > 5);
      ids.push({ id: c.id, via });
    });
  });
  const dup = ids.map(x => x.id).filter((v, i, a) => a.indexOf(v) !== i);
  eq('gli id di contesto sono unici (diventano id del DOM)', [...new Set(dup)].join(','), '');
  check('almeno venti voci di contesto clinico', ids.length >= 20, String(ids.length));
}

section('validazione dei valori di score');
{
  eq('il CPS può superare 100', maxForMethod('CPS'), 400);
  eq('il TPS no', maxForMethod('TPS'), 100);
  eq('il TAP no', maxForMethod('TAP'), 100);
  // Il difetto della 3.5.0: la formula diceva che il CPS può superare 100 e la
  // validazione lo rifiutava.
  check('CPS 120 è accettato', isValidScoreValue(120, maxForMethod('CPS')));
  check('TPS 120 è rifiutato', !isValidScoreValue(120, maxForMethod('TPS')));
  check('TAP 120 è rifiutato', !isValidScoreValue(120, maxForMethod('TAP')));
  check('i decimali sono rifiutati', !isValidScoreValue(34.7, 100));
  check('i negativi sono rifiutati', !isValidScoreValue(-1, 100));
  check('il campo vuoto è ammesso', isValidScoreValue('', 100));
  check('0 è ammesso', isValidScoreValue(0, 100));
  check('100 è ammesso', isValidScoreValue(100, 100));
}

section('regressioni NSCLC: backbone, trial, adiuvante e assay');
{
  const drugs = clinicalDatabase.nsclc.drugs;
  const sq = drugs.pembrolizumab.indications['first-combo-chemo-sq'];
  eq('squamoso pembrolizumab: KEYNOTE-407', sq.trial, 'KEYNOTE-407');
  check('KEYNOTE-407: carboplatino con entrambi i taxani',
    sq.notes.includes('carboplatino + paclitaxel') && sq.notes.includes('carboplatino + nab-paclitaxel'));
  check('KEYNOTE-407: nessuna gemcitabina/cisplatino', !/gemcitabina|cisplatino/i.test(sq.notes));
  const adj = drugs.pembrolizumab.indications.adjuvant;
  check('adiuvante pembrolizumab presente', !!adj);
  eq('adiuvante: KEYNOTE-091 / PEARLS', adj?.trial, 'KEYNOTE-091 / PEARLS');
  check('adiuvante: resezione completa e successiva chemioterapia al platino',
    /resecato completamente/.test(adj?.notes || '') && /dopo chemioterapia a base di platino/.test(adj?.notes || ''));
  check('adiuvante: nota descrittiva distinta dal perioperatorio',
    /descrittivi\/documentali/.test(adj?.guidelineNote || '') && /KEYNOTE-671/.test(adj?.guidelineNote || ''));
  eq('perioperatorio pembrolizumab preservato', drugs.pembrolizumab.indications.perioperative.trial, 'KEYNOTE-671');
  for (const [key, ind] of [['KEYNOTE-407', sq], ['KEYNOTE-091', adj]]) {
    eq(`${key}: PD-L1 non richiesto`, ind?.method, 'Non richiesto');
    eq(`${key}: cutoff 0`, ind?.cutoff, 0);
    eq(`${key}: TPS opzionale`, ind?.optionalScoreMethod, 'TPS');
  }
  const nivo = drugs.nivolumab.indications['first-combo-ipi'];
  eq('nivolumab + ipi + chemio: CheckMate-9LA', nivo.trial, 'CheckMate-9LA');
  check('CheckMate-9LA: due cicli e nessun riferimento a 227',
    /2 cicli/.test(nivo.notes) && /CheckMate-9LA/.test(nivo.notes) && !/CheckMate-227/.test(JSON.stringify(nivo)));
  eq('CheckMate-9LA: PD-L1 non richiesto', nivo.method, 'Non richiesto');
  eq('CheckMate-9LA: cutoff 0', nivo.cutoff, 0);
  eq('cemiplimab: riferimento 22C3', drugs.cemiplimab.clone, '22C3 (Dako)');
  for (const [key, cutoff] of [['first-mono', 50], ['first-combo-chemo', 1]]) {
    const ind = drugs.cemiplimab.indications[key];
    eq(`cemiplimab ${key}: TPS`, ind.method, 'TPS');
    eq(`cemiplimab ${key}: cutoff preservato`, ind.cutoff, cutoff);
    check(`cemiplimab ${key}: nota su SP263 e bridging`,
      /SP263/.test(ind.guidelineNote || '') && /bridging/.test(ind.guidelineNote || ''));
  }
  check('cemiplimab combinazione: bridging 50% non esteso automaticamente',
    /non è automaticamente estendibile/.test(drugs.cemiplimab.indications['first-combo-chemo'].guidelineNote));
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  check('README: data di ultima verifica coerente con il motore',
    readme.includes(`Ultima verifica regolatoria del database: ${LAST_VERIFIED_IT}`));
  check('README: nessun database congelato a dicembre 2025',
    !/congelamento \(Dicembre 2025\)|Ultimo aggiornamento: Dicembre 2025/i.test(readme));
}

section('le voci che la v3.6.0 ha cambiato');
{
  const trova = (t, d, i) => clinicalDatabase[t]?.drugs?.[d]?.indications?.[i];
  // aggiunte
  eq('NSCLC pembrolizumab monoterapia 2L: TPS >=1',
    `${trova('nsclc','pembrolizumab','second-mono')?.method} ${trova('nsclc','pembrolizumab','second-mono')?.cutoff}`, 'TPS 1');
  eq('NSCLC nivolumab perioperatorio: TPS >=1',
    `${trova('nsclc','nivolumab','perioperative')?.method} ${trova('nsclc','nivolumab','perioperative')?.cutoff}`, 'TPS 1');
  eq('NSCLC sugemalimab stadio III: TPS >=1',
    `${trova('nsclc','sugemalimab','stage3-consolidation')?.method} ${trova('nsclc','sugemalimab','stage3-consolidation')?.cutoff}`, 'TPS 1');
  eq('NSCLC tislelizumab non squamoso: TPS >=50',
    `${trova('nsclc','tislelizumab','first-combo-nonsq')?.method} ${trova('nsclc','tislelizumab','first-combo-nonsq')?.cutoff}`, 'TPS 50');
  eq('gastrico tislelizumab: TAP >=5',
    `${trova('gastric','tislelizumab','first-combo')?.method} ${trova('gastric','tislelizumab','first-combo')?.cutoff}`, 'TAP 5');
  eq('esofago squamoso tislelizumab: TAP >=5',
    `${trova('escc','tislelizumab','first-combo')?.method} ${trova('escc','tislelizumab','first-combo')?.cutoff}`, 'TAP 5');
  check('rinofaringe presente', !!clinicalDatabase.npc);

  // rimozioni: non sono indicazioni EMA
  check('esofago: nessuna seconda linea di pembrolizumab', !trova('escc','pembrolizumab','second'));
  check('cervice: nessuna seconda linea di pembrolizumab', !trova('cervical','pembrolizumab','second'));
  // ...ma la seconda linea della cervice esiste, con un altro farmaco e senza PD-L1
  eq('cervice: la seconda linea è cemiplimab, agnostica',
    trova('cervical','cemiplimab','second-mono')?.method, 'Non richiesto');

  // tre metodi diversi nello stesso istotipo: e' il punto che il tool deve rendere evidente
  const escc = clinicalDatabase.escc.drugs;
  eq('esofago squamoso: pembrolizumab CPS', escc.pembrolizumab.indications['first-combo'].method, 'CPS');
  eq('esofago squamoso: nivolumab TPS',      escc.nivolumab.indications['first-combo'].method, 'TPS');
  eq('esofago squamoso: tislelizumab TAP',   escc.tislelizumab.indications['first-combo'].method, 'TAP');
}

section('le voci rimaste ferme ad aprile 2026, riviste nella 3.6.0');
{
  const trova = (t, d, i) => clinicalDatabase[t]?.drugs?.[d]?.indications?.[i];
  const farmaco = (t, d) => clinicalDatabase[t]?.drugs?.[d]?.indications || {};

  // Nessuna monoterapia gastrica esiste nella SmPC, ne' di Keytruda ne' di Opdivo.
  check('gastrico: nessuna monoterapia di pembrolizumab', !trova('gastric','pembrolizumab','second'));
  check('gastrico: nessuna terza linea di nivolumab', !trova('gastric','nivolumab','third'));
  check('gastrico: restano solo combinazioni',
    Object.values(farmaco('gastric','pembrolizumab')).concat(Object.values(farmaco('gastric','nivolumab')))
      .every(i => /combo|chemio|trastuzumab/i.test(i.name)));

  // Uroteliale: lo schema di prima linea di riferimento non richiede PD-L1.
  eq('uroteliale: pembrolizumab + enfortumab vedotin 1L è agnostica',
    trova('uc','pembrolizumab','first-combo-ev')?.method, 'Non richiesto');
  eq('uroteliale: perioperatorio con enfortumab vedotin è agnostico',
    trova('uc','pembrolizumab','perioperative-ev')?.method, 'Non richiesto');
  eq('uroteliale: la monoterapia cisplatino-unfit resta CPS >=10',
    `${trova('uc','pembrolizumab','first-cisplatin-unfit')?.method} ${trova('uc','pembrolizumab','first-cisplatin-unfit')?.cutoff}`, 'CPS 10');
  eq('uroteliale: nivolumab 1L + cis/gem è agnostica',
    trova('uc','nivolumab','first-combo-cisgem')?.method, 'Non richiesto');

  check('melanoma: adiuvante di pembrolizumab presente', !!trova('melanoma','pembrolizumab','adjuvant'));
  check('rene: adiuvante di pembrolizumab presente', !!trova('rcc','pembrolizumab','adjuvant'));
  check('rene: avelumab + axitinib presente', !!trova('rcc','avelumab','first-combo-axi'));
  check('carcinoma a cellule di Merkel presente', !!clinicalDatabase.mcc);
  check('colon-retto: le due linee sono distinte per entrambi i farmaci',
    !!trova('crc','pembrolizumab','first-line-dmmr') && !!trova('crc','pembrolizumab','pretreated-dmmr') &&
    !!trova('crc','nivolumab','first-line-dmmr') && !!trova('crc','nivolumab','pretreated-dmmr'));
}

section('i gate su MMR corrispondono a quello che la SmPC richiede davvero');
{
  // Il difetto trovato nell'endometrio: la combinazione con lenvatinib esigeva
  // dMMR/MSI-H come requisito BLOCCANTE, mentre la SmPC non lo prevede — ed e'
  // anzi la strada per i casi MMR-proficienti. Il gate impediva di produrre il
  // referto proprio per la popolazione a cui l'indicazione si rivolge.
  const gateMMR = ind => (ind.clinicalContext || []).some(c => c.required && /MSI-H|dMMR|MMR/i.test(c.label));
  const parlaDiMMR = ind => /MSI-H|dMMR/i.test(`${ind.name} ${ind.notes}`);
  TUTTE.forEach(({ via, ind }) => {
    if (gateMMR(ind))
      check(`${via}: gate MMR bloccante → l'indicazione deve essere davvero MMR-ristretta`,
        parlaDiMMR(ind), `nome: ${ind.name}`);
  });
  const lenv = clinicalDatabase.endometrium.drugs.pembrolizumab.indications['advanced-lenvatinib'];
  check('endometrio + lenvatinib: nessun gate MMR bloccante', lenv && !gateMMR(lenv));
  check('endometrio + lenvatinib: la correzione è documentata nella voce', /CORREZIONE/.test(lenv.guidelineNote || ''));
  const mono = clinicalDatabase.endometrium.drugs.pembrolizumab.indications['advanced-dmmr-mono'];
  check('endometrio monoterapia MSI-H: il gate MMR c\'è', mono && gateMMR(mono));
  // e nessuna indicazione MMR-ristretta deve restare senza gate
  TUTTE.filter(({ ind }) => /\b(MSI-H|dMMR)\b/.test(ind.name)).forEach(({ via, ind }) =>
    check(`${via}: indicazione MMR-ristretta → gate presente`, gateMMR(ind)));
}

section('governance: una sola data di verifica');
{
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const eng  = fs.readFileSync(new URL('../engine.js',  import.meta.url), 'utf8');
  const pkg  = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const senzaCommenti = t => t.replace(/^\s*\/\/.*$/gm, '');

  check('index.html carica engine.js', /<script src="engine\.js/.test(html));
  eq('versione allineata a package.json', html.includes(`engine.js?v=${pkg.version}`), true);
  check('versione mostrata in pagina', html.includes(`v${pkg.version}`), pkg.version);
  check('il motore non tocca il DOM',
    !/document\.|getElementById|querySelector|window\./.test(senzaCommenti(eng)));
  check('il database non è duplicato nella pagina', !html.includes('const clinicalDatabase'));
  check('gli helper non sono duplicati nella pagina', !html.includes('function getCloneName'));

  // La data di verifica veniva riscritta a mano in cinque punti (banner, referto,
  // titolo del database, log). Il log versioni e' una cronologia e le date passate
  // ci stanno; ovunque altro deve venire dalla costante.
  const i0 = html.indexOf('&#x1F4CC;');
  const i1 = html.lastIndexOf('ricontrollare');
  const log = i0 >= 0 && i1 > i0 ? html.slice(i0, i1) : '';
  check('il log versioni è stato individuato', log.length > 500, String(log.length));
  const fuoriDalLog = senzaCommenti(html).replace(log, '');
  const dateSparse = [...fuoriDalLog.matchAll(/\d{2}\/\d{2}\/20\d{2}/g)].map(m => m[0]);
  eq('nessuna data scritta a mano fuori dal log versioni',
    [...new Set(dateSparse)].join(','), '');
  // La data corrente deve comparire nel log (che documenta la verifica) e in nessun
  // altro punto: banner, referto e intestazione la prendono dalla costante.
  check('il log documenta la verifica corrente', log.includes(LAST_VERIFIED_IT));
  eq('la data corrente non compare fuori dal log',
    (fuoriDalLog.match(new RegExp(LAST_VERIFIED_IT, 'g')) || []).length, 0);
  check('la data vive nel motore', /LAST_VERIFIED_IT/.test(eng));
  eq('le due forme della data coincidono',
    LAST_VERIFIED_ISO.split('-').reverse().join('/'), LAST_VERIFIED_IT);
  check('la pagina usa la costante', html.includes('LAST_VERIFIED_IT'));
}

section('clone alternativo: pagina e nota tecnica');
{
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const eng  = fs.readFileSync(new URL('../engine.js',  import.meta.url), 'utf8');
  const prova = (tumor, drug, line) => {
    const dom = new JSDOM(html.replace(/<script src="engine\.js[^>]*><\/script>/, () => `<script>${eng}</script>`),
      { runScripts: 'dangerously' });
    const w = dom.window, d = w.document, avvisi = [];
    w.alert = m => avvisi.push(m); w.HTMLElement.prototype.scrollIntoView = () => {};
    w.populateTumors();   // DOMContentLoaded è asincrono: qui il test è sincrono
    const scegli = (id, v) => { const el = d.getElementById(id); el.value = v; el.dispatchEvent(new w.Event('change')); };
    scegli('tumor', tumor); scegli('drug', drug); scegli('line', line);
    const scelto = () => d.querySelector('input[name="clone-choice"]:checked')?.value;
    const iniziale = scelto();
    d.querySelector('input[name="clone-choice"][value="alternative"]').checked = true;
    d.querySelectorAll('input[type="number"]').forEach(i => { if (/^score/.test(i.id)) i.value = '20'; });
    d.querySelectorAll('select').forEach(s => { if (!['tumor','drug','line'].includes(s.id) && !s.value && s.options.length > 1) s.value = s.options[1].value; });
    d.querySelectorAll('input[type="checkbox"][id^="ctx"]').forEach(c => { c.checked = true; });
    w.generateReport();
    return { iniziale, testo: d.getElementById('referto-container').textContent, avvisi };
  };
  const t = prova('tnbc', 'pembrolizumab', 'first-combo');
  eq('TNBC: invio esterno preselezionato', t.iniziale, 'service');
  check('TNBC con SP263: nota tecnica dichiara intercambiabilità non stabilita, cita Noske, non i Blueprint',
    /INTERCAMBIABILITA' NON STABILITA IN QUESTA SEDE\n22C3 vs SP263/.test(t.testo) && /Noske 2021/.test(t.testo) && !/Hirsch FR|Tsao 2018/.test(t.testo), t.avvisi.join(' | '));
  const u = prova('escc', Object.keys(clinicalDatabase.escc.drugs).find(k => /22C3/.test(clinicalDatabase.escc.drugs[k].clone)), 'first-combo');
  eq('esofago (studio singolo): invio esterno preselezionato', u.iniziale, 'service');
  check('esofago con SP263: la nota tecnica dichiara evidenza limitata', /EVIDENZA LIMITATA A UN SOLO STUDIO IN QUESTA SEDE\n22C3 vs SP263/.test(u.testo), u.avvisi.join(' | '));
  const n = prova('nsclc', 'pembrolizumab', 'first-mono');
  eq('NSCLC: SP263 preselezionato', n.iniziale, 'alternative');
  check('NSCLC: nota tecnica con i Blueprint e senza avviso di non stabilita',
    /Riferimenti:\n  Hirsch 2017/.test(n.testo) && !/NON STABILITA IN QUESTA SEDE\n22C3/.test(n.testo), n.avvisi.join(' | '));
}

console.log(`\n${fail === 0 ? 'OK' : 'FALLITO'} — ${pass} pass, ${fail} fail`);
if (failures.length) { console.log('\nFallimenti:'); failures.slice(0, 25).forEach(f => console.log('  ✗ ' + f)); }
if (failures.length > 25) console.log(`  … e altri ${failures.length - 25}`);
process.exit(fail === 0 ? 0 : 1);
