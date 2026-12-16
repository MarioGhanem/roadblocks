#!/usr/bin/env node
// Lebanon roadblocks collector.
// Reads news feeds and public Telegram channels, picks out road-blockage reports,
// pins them to known places and writes roadblocks.json for the website.
// No dependencies: needs Node 20 or newer.  Run:  node collect.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(import.meta.url));   // every file sits in one folder
const DATA = process.env.RB_DATA_DIR ? path.resolve(process.env.RB_DATA_DIR) : ROOT;   // where the results are kept between runs
const HOUR = 3600e3;

// ───────────────────────── text normalisation ─────────────────────────
const ARTICLES = new Set(['el', 'al', 'ed', 'ad', 'ez', 'az', 'ech', 'ach', 'esh', 'ash', 'l', 'd']);

/** Lower-case, strip accents and Arabic diacritics, unify Arabic letter forms, keep letters/digits only. */
export function norm(s) {
  let t = String(s || '').toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
  t = t.replace(/ـ/g, '').replace(/[ٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  t = t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!t) return '';
  const out = [];
  for (const w of t.split(' ')) {
    if (ARTICLES.has(w)) continue;                       // Jal el-Dib = Jal al Dib = Jal Dib
    out.push(/^[a-z]/.test(w) ? w.replace(/([a-z])\1+/g, '$1') : w); // Beddawi = Bedawi
  }
  return out.join(' ');
}
const tokens = (n) => (n ? n.split(' ').length : 0);

// ───────────────────────── vocabulary ─────────────────────────
// All patterns run on norm() output (single spaces, no punctuation, ة→ه, hamza removed).
const P = '(?:^| )[وفبل]?(?:ال)?';       // Arabic: optional attached prefix
const RX = {
  closed: new RegExp(
    P + '(?:قطع|قطعت|قطعوا|يقطعون|يقطع|تقطع|قاطعين|مقطوع|مقطوعه|مقطوعا|اقفال|اقفل|اقفلت|اقفلوا|مقفل|مقفله|اغلاق|اغلق|اغلقت|اغلقوا|مغلق|مغلقه)(?= |$)' +
    '|اطارات مشتعله|اشعال (?:ال)?اطارات|حرق (?:ال)?اطارات|احراق (?:ال)?اطارات|اضرموا (?:النار|النيران)' +
    '|\\b(?:blocked|blocking|blocks?|blockade|roadblocks?|cut of|cuts of|closed|closure|closes|shut down|sealed of|impasable|burning tires|burning tyres|(?:burned|burnt|burn|burns|set fire to|torched) (?:\\w+ ){0,2}(?:tires|tyres|garbage|trash|rubish|dumpsters|bins))\\b' +
    '|\\b(?:coupe|coupes|coupent|coupure|bloque|bloques|bloquent|blocage|ferme|fermes|fermeture|barage|barages|pneus brules|pneus enflames)\\b', 'g'),
  open: new RegExp(
    P + '(?:سالك|سالكه|سالكا)(?= |$)|اعاده فتح\\S*|اعيد فتح\\S*|اعاد فتح\\S*|(?:^| )[وف]?(?:فتح|فتحت) (?:ال)?(?:طريق|طرق|طرقات|سير|اوتوستراد|جسر|نفق)|عوده (?:حركه )?السير|عادت حركه السير' +
    '|\\b(?:reopen|reopened|reopens|reopening|re open|re opened|open|opened|pasable|cleared)\\b' +
    '|\\b(?:rouvert|rouverte|rouvertes|rouverts|reouverture|rouvre|praticable|praticables|degage|degagee|ouverte|ouvertes)\\b', 'g'),
  restricted: /دفع رباعي|الدفع الرباعي|سلاسل|جنازير|\bchains?\b|\b4x4\b|\bsuvs?\b|four whel|\bchaines\b|\bequiped\b/,
  partial: /جزيي|جزييا|مسرب واحد|\bpartialy\b|\bpartial\b|\bpartielement\b|\bone lane\b/,
  both: /بالاتجاهين|في الاتجاهين|both directions|deux sens/,
  all: /(?:^| )(?:جميع|كل|كافه) (?:ال)?(?:طرق|طرقات|مسالك|مداخل)(?= |$)|\bal (?:the )?(?:roads|routes|highways|entrances)\b|\btoutes les (?:routes|voies)\b|\btous les axes\b/,
  listHead: /التاليه|الاتيه|كالاتي|كالتالي|\bfolowing\b|\bsuivantes?\b/,
  cont: /^(?:و|كما|كذلك|ايضا|and|also|as wel as|et|ainsi que|aussi)(?= |$)|^و\S/,
  dirWord: /^(?:باتجاه|نحو|الي|towards?|vers|direction)$/,
  leading: /^(?:الموديه|المودي|الموصله|الموصل|leading|menant|menent)$/,
  quiet: /(?:^| )[وفبل]?(?:ال)?(?:تجمع|تجمعا|تجمعات|وقفه|مسيره|انتشار|زحمه|ازدحام)(?= |$)|حركه المرور|حركه السير|\b(?:gathered|gathering|rally|ralied|deployed|deployment|trafic jam|congestion|rasemblement)\b/,
  notHere: /^(?:قضيه|ملف|متفجرات|جريمه|انفجار|case|afaire|explosives)$/,
  official: /التحكم المروري|قوي الامن الداخلي|trafic management cent|\btmc\b|غرفه التحكم/,
  roundup: /(?:الساعات|ساعه) (?:\S+ ){0,3}(?:الماضيه|المنصرمه|الاخيره)|ال ?24 ساعه|\b(?:past|last) 24 hours\b|\b24 dernieres heures\b|\bdernieres 24 heures\b/,
  denial: /(?:^| )(?:لا صحه|غير صحيح|غير صحيحه|شايعه|شايعات|اشاعه|اشاعات|نفي|نفت|ينفي|تنفي|مفبرك|مفبركه|خبر كاذب|اخبار كاذبه)(?= |$)|\b(?:fake|hoax|rumou?rs?|denie[sd]|false|untrue|debunk\w*|dementi\w*|rumeurs?|fause|faux|infox)\b/,
  libya: /ليبيا|\blibya\b|\blibye\b/,
  lebanon: /لبنان|بيروت|\blebanon\b|\blebanese\b|\bliban\b|\blibanais\w*|\bbeirut\b|\bbeyrouth\b/,
};
// Is this item about a road being blocked or reopened at all?
const GATE = new RegExp(
  '(?:قطع|قطعت|قطعوا|يقطعون|اقفال|اقفل|اغلاق|اغلق|فتح|مقطوع\\S*|مقفل\\S*|مغلق\\S*|سالك\\S*) (?:\\S+ ){0,6}?(?:ال)?(?:طريق|طرق|طرقات|سير|اوتوستراد|جسر|نفق|مستديره|ساحه|مسلك|مسرب)(?= |$)' +
  '|(?:طريق|طرق|طرقات|اوتوستراد|جسر|نفق)(?: \\S+){0,6}? (?:مقطوع|مقفل|مغلق|سالك|قطع)' +
  '|اطارات مشتعله|التحكم المروري|الطرق المقطوعه' +
  '|\\b(?:roads?|highways?|bridge|tunel|roundabout|square|stret|junction|intersection|entrance)\\b.{0,80}\\b(?:blocked|blocking|blocks?|cut of|closed|closure|reopen\\w*|pasable|impasable)\\b' +
  '|\\b(?:block\\w*|cut of|clos\\w+|reopen\\w*)\\b.{0,60}\\b(?:roads?|highways?|bridge|tunel|strets?|roundabout|square|junction)\\b' +
  '|burning (?:tires|tyres)|\\broadblocks?\\b|trafic management cent|\\btmc\\b' +
  '|\\b(?:routes?|autoroute|pont|tunel|voie|axe|rond point)\\b.{0,80}\\b(?:coup\\w*|bloqu\\w*|ferm\\w*|rouv\\w*)\\b' +
  '|\\b(?:coup\\w*|bloqu\\w*|ferm\\w*|rouv\\w*)\\b.{0,60}\\b(?:routes?|autoroute|pont|tunel|voie|axe)\\b|pneus (?:brul\\w*|enflam\\w*)');

const NATURE = [
  ['weather', /ثلوج|الثلوج|تراكم|جليد|سيول|فيضان|انهيار|انزلاق|صخور|\bsnow\w*|\bflod\w*|\blandslide|\brockslide|\bstorm\b|\bneige|\binondation|\beboulement|\btempete/],
  ['accident', /حادث سير|حادث مروري|حادث تصادم|حادث صدم|تصادم|انقلاب (?:شاحنه|سياره|صهريج)|\bacident\b|\bcolision|\bcrash\b|\boverturned\b|\bcarambolage/],
  ['roadworks', /اشغال|صيانه|تزفيت|تعبيد|ورشه|\broadworks?\b|\bmaintenance\b|\basphalt\w*|\bpaving\b|\btravaux\b/],
  ['protest', /احتجاج\S*|محتج\S*|اعتصام\S*|معتصم\S*|تظاهر\S*|متظاهر\S*|مناصر\S*|اطارات|اضراب|تحرك\S*|\bprotest\w*|\bdemonstrat\w*|\bsit in\b|\btires\b|\btyres\b|\bstrike\b|\bmanifest\w*|\bpneus\b|\bgreve\b|\brevolution\b/],
  ['security', /اشكال|اشتباك\S*|اطلاق نار|مداهم\S*|طوق امني|غاره|قصف|\bclashes\b|\bshoting\b|\bgunfire\b|\braid\b|\bairstrike|\bcordon\b|\bacrochages\b|\bfusilade/],
  ['event', /ماراتون|سباق|موكب|تشييع|احتفال|عرض عسكري|\bmarathon\b|\bfuneral\b|\bconvoy\b|\bprocesion\b|\bparade\b|\bcortege\b|\bfunerailes\b/],
];
export function classify(n) {
  for (const [k, rx] of NATURE) if (rx.test(n)) return k;
  return 'other';
}

// ───────────────────────── gazetteer ─────────────────────────
export function prepPlaces(places) {
  const idx = [];
  for (const p of places) {
    const seen = new Set();
    for (const raw of [...(p.ar || []), ...(p.latin || []), p.name.en, p.name.fr]) {
      const n = norm(raw);
      if (!n || seen.has(n) || n.length < 3) continue;
      seen.add(n);
      idx.push({ p, n, arabic: /[؀-ۿ]/.test(n) });
      if (n.startsWith('ال')) idx.push({ p, n: 'لل' + n.slice(2), arabic: true, exact: true }); // "للدورة"
    }
  }
  idx.sort((a, b) => b.n.length - a.n.length);
  return idx;
}

/** Find gazetteer places in a normalised clause. Longest phrases win; overlaps are dropped. */
function findPlaces(clause, idx) {
  const hay = ' ' + clause + ' ';
  const hits = [];
  for (const e of idx) {
    let from = 0;
    for (;;) {
      const i = hay.indexOf(e.n, from);
      if (i < 0) break;
      from = i + 1;
      const end = i + e.n.length;
      if (hay[end] !== ' ') continue;
      const before = hay[i - 1];
      const ok = before === ' ' || (e.arabic && !e.exact && 'وبلفك'.includes(before) && hay[i - 2] === ' ');
      if (!ok) continue;
      if (hits.some(h => i < h.end && end > h.start)) continue;
      hits.push({ p: e.p, start: i, end });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}
const ABROAD = new Set(['bdl', 'grand-serail', 'interior-ministry', 'sports-city', 'basta', 'costa-brava', 'verdun', 'palma', 'cola', 'hamra', 'saida', 'tripoli', 'tyre', 'dora', 'chevrolet', 'safra', 'barja', 'halat', 'ring', 'mathaf', 'sodeco', 'karantina', 'airport-road', 'airport-bridge', 'kuwaiti-embassy', 'martyrs-square']);
const km = (a, b) => { const x = (b.lng - a.lng) * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180), y = b.lat - a.lat; return Math.sqrt(x * x + y * y) * 111.2; };
const wordsBefore = (hay, pos, k) => hay.slice(0, pos).trim().split(' ').slice(-k);

// ───────────────────────── analysis of one item ─────────────────────────
/**
 * Reads one headline / post / article and returns the blockage events it states.
 * events: [{ placeId, status: closed|partial|restricted|open, dir?, both? }]
 */
export function analyse(text, idx) {
  text = String(text || '').replace(/https?:\/\/\S+/gi, ' ');     // web addresses carry no news and their colon would be read as a list heading
  const whole = norm(text);
  const res = { gate: GATE.test(whole), nature: classify(whole), official: RX.official.test(whole), events: [], regionOpen: [], saysClosed: false };
  if (!res.gate) return res;
  const lebanon = RX.lebanon.test(whole);
  res.lebanon = lebanon;
  res.roundup = RX.roundup.test(whole);                    // a "last 24 hours" summary, not a fresh report
  const short = whole.length < 400;                        // a headline or short post: one subject, one reason
  res.denial = RX.denial.test(whole);                      // "no truth to reports that the road is blocked"
  const libya = RX.libya.test(whole);
  if (libya && !lebanon) { res.gate = false; return res; }

  // Sentences keep their closing delimiter, so a colon that opens a list can be recognised.
  const sentences = String(text).split(/(?<=[!?؟…;؛\n•●▪|]|\.(?!\d)|:(?!\d))/u).map(s => s.trim()).filter(Boolean);
  let carry = null, carryNature = 'other', listMode = false, pending = null;
  const seen = new Map();
  const emit = (ev) => { if (ev.status === 'restricted' && ev.nature === 'other') ev.nature = 'weather'; if (!seen.has(ev.placeId)) seen.set(ev.placeId, ev); };
  const modified = (st, cl) => st === 'open' && cl.restricted ? 'restricted' : st === 'closed' && cl.partial ? 'partial' : st;

  for (const sRaw of sentences) {
    const header = /:\s*$/.test(sRaw);
    const sNorm = norm(sRaw);
    if (!sNorm) continue;
    const cls = sRaw.replace(/^\s*[-–—*]\s*/u, '').split(/[,،]/u).map(raw => {
      // remember where a dash stood between words: "A - B C - D" names two stretches, not four towns
      const segs = raw.split(/\s[-–—]+\s?|[-–—]+\s/u).map(norm).filter(Boolean), cuts = new Set();
      let n = 0; for (const sg of segs.slice(0, -1)) { n += tokens(sg); cuts.add(n); }
      return { c: segs.join(' '), cuts };
    }).filter(x => x.c).map(({ c, cuts }) => {
      const hay = ' ' + c + ' ';
      const kws = [];
      for (const [st, rx] of [['closed', RX.closed], ['open', RX.open]]) {
        rx.lastIndex = 0; let m;
        while ((m = rx.exec(hay))) { kws.push({ st, start: m.index, end: m.index + m[0].length }); if (m[0] === '') rx.lastIndex++; }
      }
      kws.sort((a, b) => a.start - b.start);
      let dir = null;
      // drop places that only give a direction ("towards Beirut") or a non-road context ("the Dahr el Baidar case")
      const hits = findPlaces(c, idx).filter(h => {
        if (libya && h.p.id === 'tripoli') return false;
        const prev = wordsBefore(hay, h.start, 3);
        if (prev.length && RX.dirWord.test(prev[prev.length - 1]) && !(prev.length > 1 && RX.leading.test(prev[prev.length - 2]))) { dir = dir || h.p.id; return false; }
        return !prev.some(w => RX.notHere.test(w));
      });
      const named = hits.reduce((n, h) => n + h.end - h.start, 0) / Math.max(1, c.length);   // how much of the clause is place names
      return { c, cuts, kws, hits, dir, both: RX.both.test(c), restricted: RX.restricted.test(c), partial: RX.partial.test(c), n: tokens(c),
        continuation: tokens(c) <= 7 || RX.cont.test(c) || named >= 0.6 };
    });
    const sentHasPoint = cls.some(cl => cl.hits.some(h => h.p.kind === 'point'));
    const sentKw = cls.some(cl => cl.kws.length);
    const sentAll = RX.all.test(sNorm);
    const own = classify(sNorm);                                   // the reason stated in this very sentence
    const natureOf = (inherited) => own !== 'other' ? own : inherited && carryNature !== 'other' ? carryNature : short ? res.nature : 'other';
    if (cls.some(cl => cl.kws.some(k => k.st === 'closed'))) res.saysClosed = true;
    if (!listMode) { carry = null; carryNature = 'other'; }        // an ordinary sentence starts clean
    // "Abdeh - Mhamra - Bebnine: roads blocked" – the places came before the colon, the statement after it
    if (pending && sentKw && !cls.some(cl => cl.hits.length)) {
      const k = cls.find(cl => cl.kws.length);
      for (const h of pending.hits) emit({ placeId: h.p.id, status: modified(k.kws[0].st, k), dir: null, both: k.both, nature: natureOf(false), quote: sRaw });
    }
    pending = null;
    let prevSt = null;

    cls.forEach((cl, i) => {
      let hits = cl.hits;
      // "Tarchich–Zahle road": two towns written side by side name the stretch between them
      const paired = [], hayc = ' ' + cl.c + ' ';
      const dashed = (x, y) => y.start - x.end <= 1 && cl.cuts.has(tokens(hayc.slice(0, y.start).trim()));
      const anyDash = hits.some((h, i) => i && dashed(hits[i - 1], h));     // where dashes join the pairs, plain neighbours are separate roads
      for (let k = 0; k < hits.length; k++) {
        const x = hits[k], y = hits[k + 1];
        const town = (h) => h.p.kind === 'area' || h.p.kind === 'city';
        const joined = y && (dashed(x, y) || (y.start - x.end <= 1 && !anyDash));
        if (joined && x.p.id === y.p.id) { paired.push({ p: x.p, start: x.start, end: y.end }); k++; continue; }   // "Wardieh – Clemenceau": one place, two names
        if (joined && town(x) && town(y) && km(x.p, y.p) <= 40) {
          paired.push({ p: { id: [x.p.id, y.p.id].sort().join('~'), kind: 'pair', ends: [x.p.id, y.p.id] }, start: x.start, end: y.end }); k++;
        } else paired.push(x);
      }
      hits = paired;
      let inherited = false;
      const put = (h, st) => {
        if (st === 'open' && (h.p.kind === 'area' || h.p.kind === 'city') && sentAll) { res.regionOpen.push(h.p.region); return; }
        if (h.p.kind === 'city') return;                                          // "roads blocked in Beirut" names no road: no pin
        if (!header) emit({ placeId: h.p.id, status: st, dir: cl.dir, both: cl.both, ends: h.p.ends, nature: natureOf(inherited), quote: sRaw });   // "Tripoli:" is a heading
      };
      if (cl.kws.length) {
        for (const h of hits) {
          let best = null, bd = 1e9;
          for (const k of cl.kws) { const d = k.end <= h.start ? h.start - k.end : k.start >= h.end ? k.start - h.end : 0; if (d < bd) { bd = d; best = k; } }
          const mixed = cl.kws.some(k => k.st !== cl.kws[0].st);
          if (best && (bd <= 90 || !mixed)) put(h, modified(best.st, cl));
        }
        prevSt = modified(cl.kws[cl.kws.length - 1].st, cl);
      } else if (hits.length) {
        let st = null;
        if (prevSt && (cl.continuation || cl.n <= 14) && !RX.quiet.test(cl.c)) st = prevSt;   // "... , and the X highway"
        else if (!prevSt && sentKw && cl.n <= 14) { const nx = cls.slice(i + 1).find(x => x.kws.length); if (nx) st = modified(nx.kws[0].st, nx); } // "A, B and C are open"
        else if (!sentKw && carry && cl.continuation) { st = carry; inherited = true; }   // a line of a list
        if (st) for (const h of hits) put(h, st);
      }
    });

    if (sentKw) { carry = prevSt; carryNature = own !== 'other' ? own : short ? res.nature : 'other'; }
    if (header && !sentKw) {
      const hs = cls.flatMap(cl => cl.hits);
      const pts = hs.filter(h => h.p.kind === 'point');
      if (pts.length) pending = { hits: pts };
    }
    if (header || RX.listHead.test(sNorm)) listMode = true;
    else if (tokens(sNorm) > 9 && (sentKw || !cls.some(cl => cl.hits.length))) listMode = false;   // ordinary prose ends a list
  }
  res.events = [...seen.values()];
  // Latin-script items that never mention Lebanon and only name places that also exist abroad are dropped.
  if (!/[\u0600-\u06FF]/.test(whole) && !lebanon && res.events.every(e => ABROAD.has(e.placeId))) { res.events = []; res.regionOpen = []; }
  return res;
}

// ───────────────────────── feeds ─────────────────────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘' };
export const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
export const stripTags = (h) => decode(decode(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const tag = (xml, name) => { const m = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i')); return m ? m[1] : ''; };

export function parseFeed(xml, label) {
  const items = [];
  for (const m of xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)) {
    const x = m[0];
    let title = stripTags(tag(x, 'title'));
    let link = stripTags(tag(x, 'link'));
    if (!link) { const l = x.match(/<link[^>]*href="([^"]+)"/i); link = l ? decode(l[1]) : ''; }
    const date = stripTags(tag(x, 'pubDate') || tag(x, 'published') || tag(x, 'updated') || tag(x, 'dc:date'));
    let source = stripTags(tag(x, 'source')) || stripTags(tag(x, 'News:Source'));
    const su = x.match(/<source[^>]*\surl="([^"]+)"/i);                       // Google News names the publisher's site here
    const body = stripTags(tag(x, 'description') || tag(x, 'summary') || tag(x, 'content:encoded') || tag(x, 'content'));
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));   // Google News style
    const time = Date.parse(date);
    if (!title || !Number.isFinite(time)) continue;
    // Google News descriptions only repeat the headline and source
    const text = body && !body.startsWith(title.slice(0, 30)) ? title + '.\n' + body : title;
    let real = link; const bm = link.match(/[?&]url=([^&]+)/);                 // Bing wraps the real link
    if (bm) { try { real = decodeURIComponent(bm[1]); } catch {} }
    const h = su ? host(decode(su[1])) : host(real);
    const pub = h && !/(^|\.)(google|bing|msn)\.com$/.test(h) ? h : norm(source || label);
    items.push({ title, text, url: /^https?:\/\//i.test(real) ? real : link, time, source: source || label, pub });
  }
  return items;
}

/** Google-News style sitemaps (e.g. lbcgroup.tv/newssitemap.xml): latest articles with title, date and direct link. */
export function parseSitemap(xml, label) {
  const items = [];
  for (const m of xml.matchAll(/<url>[\s\S]*?<\/url>/gi)) {
    const x = m[0], url = stripTags(tag(x, 'loc'));
    const time = Date.parse(stripTags(tag(x, 'news:publication_date') || tag(x, 'lastmod')));
    let title = stripTags(tag(x, 'news:title'));
    if (!title) { try { title = decodeURIComponent(url.split('/').filter(Boolean).pop() || '').replace(/[-_+]+/g, ' ').trim(); } catch {} }   // the address usually carries the headline
    if (!title || title.length < 8 || !url || !Number.isFinite(time)) continue;
    items.push({ title, text: title, url, time, source: stripTags(tag(x, 'news:name')) || label, pub: host(url) || norm(label) });
  }
  return items;
}

/** The readable text of an article page: paragraphs and headings of the story, without menus, scripts or "related news" links. */
export function articleText(html) {
  let h = String(html).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|figure)\b[\s\S]*?<\/\1>/gi, ' ');
  const arts = [...h.matchAll(/<article\b[\s\S]*?<\/article>/gi)].map(m => m[0]).sort((a, b) => b.length - a.length);
  const scoped = arts.length && arts[0].length > 400;
  if (scoped) h = arts[0];
  const out = [];
  const rx = scoped ? /<(p|li|h1|h2|h3|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi : /<(p|h1|h2|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const m of h.matchAll(rx)) {
    const inner = m[2], text = stripTags(inner);
    if (text.length < 3) continue;
    const linked = [...inner.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].reduce((n, a) => n + stripTags(a[1]).length, 0);
    if (linked > 0.6 * text.length) continue;                   // a link to another story, not this story's text
    out.push(text);
  }
  return out.join('\n').slice(0, 7000);
}

export function parseTelegram(html, channel) {
  const items = [];
  for (const blk of html.split('tgme_widget_message_wrap').slice(1)) {
    const t = blk.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<div class="tgme_widget_message_(?:footer|reactions)|<\/div>)/);
    const d = blk.match(/<time[^>]*datetime="([^"]+)"/);
    const l = blk.match(/class="tgme_widget_message_date"\s+href="([^"]+)"/) || blk.match(/href="(https:\/\/t\.me\/[^"\/]+\/\d+)"/);
    if (!t || !d) continue;
    const text = stripTags(t[1]);
    const time = Date.parse(d[1]);
    if (!text || !Number.isFinite(time)) continue;
    // a post that links to the story on a news site: the site is the publisher, and the story can be opened
    const ext = [...t[1].matchAll(/href="(https?:\/\/[^"]+)"/g)].map(m => decode(m[1])).find(u => { const h = host(u); return h && !/(^|\.)(t\.me|telegram\.(me|org)|whatsapp\.com|wa\.me|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|youtu\.be)$/.test(h); });
    const post = l ? l[1] : 'https://t.me/s/' + channel;
    const clean = text.replace(/https?:\/\/\S+/gi, ' ').replace(/[ \t]+/g, ' ').trim();
    if (!clean) continue;
    items.push({ title: clean.split('\n')[0].slice(0, 160), text: clean, url: post, link: ext || null, linkHost: ext ? host(ext) : null, time, source: 'Telegram @' + channel, pub: 't.me/' + channel.toLowerCase() });
  }
  return items;
}

async function get(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (compatible; lb-roadblocks-monitor/1.0)', 'accept-language': 'ar,en;q=0.8,fr;q=0.7' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(timer); }
}

async function gather(cfg, cache = {}, now = Date.now()) {
  const jobs = [];
  const slow = cfg.searchEveryMinutes ?? 6;                      // news searches are asked less often than the live channels
  for (const g of cfg.googleNews || []) {
    const u = 'https://news.google.com/rss/search?q=' + encodeURIComponent(g.q) + '&hl=' + g.hl + '&gl=' + g.gl + '&ceid=' + encodeURIComponent(g.ceid);
    jobs.push({ name: 'Google News: ' + g.q.slice(0, 40), key: u, every: g.every ?? slow, run: async () => parseFeed(await get(u), 'Google News') });
  }
  for (const r of cfg.rss || []) jobs.push({ name: r.name || r.url, key: r.url, every: r.every ?? (/bing\.com/.test(r.url) ? slow : 0), run: async () => parseFeed(await get(r.url), r.name || new URL(r.url).hostname).map(i => r.trusted ? { ...i, trusted: true } : i) });
  for (const r of cfg.sitemaps || []) jobs.push({ name: r.name || r.url, run: async () => parseSitemap(await get(r.url), r.name || new URL(r.url).hostname).map(i => r.trusted ? { ...i, trusted: true } : i) });
  for (const c of cfg.telegram || []) { const ch = typeof c === 'string' ? c : c.channel;
    jobs.push({ name: 'Telegram @' + ch, every: c.every ?? 0, run: async () => parseTelegram(await get('https://t.me/s/' + ch), ch).map(i => c.trusted ? { ...i, trusted: true } : i) }); }
  const items = [], ok = [], failed = [];
  const run = async (j) => {                                     // true when the source was actually asked
    const ck = j.key || j.name, c = cache[ck];
    if (j.every && c && now - c.at < j.every * 60e3 - 15e3) { items.push(...c.items.map(i => ({ ...i, feed: j.name }))); ok.push({ name: j.name, items: c.items.length, kept: true }); return false; }
    try { const got = await j.run(); if (j.every) cache[ck] = { at: now, items: got }; items.push(...got.map(i => ({ ...i, feed: j.name }))); ok.push({ name: j.name, items: got.length }); }
    catch (e) {
      failed.push({ name: j.name, error: String(e.message || e) });
      if (c && now - c.at < 30 * 60e3) items.push(...c.items.map(i => ({ ...i, feed: j.name })));      // keep the last good answer for a while
    }
    return true;
  };
  const google = jobs.filter(j => j.name.startsWith('Google News')), others = jobs.filter(j => !j.name.startsWith('Google News'));
  await Promise.all([
    Promise.all(others.map(run)),
    (async () => { for (const j of google) { if (await run(j)) await new Promise(r => setTimeout(r, cfg.googlePauseMs ?? 1500)); } })(),   // Google refuses bursts of searches
  ]);
  return { items, ok, failed };
}

/**
 * Many reports name the roads only inside the article ("the closed roads are: ..."), not in the headline.
 * For recent items that are about road blockages but whose headline pins nothing, the article itself is read.
 * `done` holds short keys of articles already read in earlier runs, so each one is fetched once.
 */
const shortKey = (u) => { let h = 5381; for (const c of String(u)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };
async function readArticles(items, idx, cfg, done, now, cache = {}) {
  const fails = cache.__fail || (cache.__fail = {}), why = [];
  const limit = cfg.articlesPerRun ?? 12, maxAge = (cfg.articleMaxAgeHours ?? 6) * HOUR, maxAgeList = (cfg.listMaxAgeHours ?? 24) * HOUR;
  const want = [], seen = new Set();
  for (const it of [...items].sort((a, b) => b.time - a.time)) {
    const target = it.link || it.url;
    if (!target || now - it.time > maxAgeList || seen.has(target)) continue;
    const h = host(target);
    if (!h || /(^|\.)(google|bing|msn)\.com$|(^|\.)t\.me$/.test(h)) continue;      // no direct link to the story
    const a = analyse(it.text, idx);
    const listLike = a.official || a.nature === 'weather';                     // Traffic Management Center and snow reports are lists: read them whole
    if (!a.gate || a.denial || (a.events.length && !listLike) || (!listLike && now - it.time > maxAge)) continue;
    it.listLike = listLike;
    seen.add(target);
    if (done.has(shortKey(target)) || fails[shortKey(target)] >= 2) continue;
    it.target = target;
    want.push(it);
    if (want.length >= limit) break;
  }
  let read = 0;
  await Promise.all(want.map(async (it) => {
    try {
      const body = articleText(await get(it.target));
      done.add(shortKey(it.target));
      // other stories: only the opening paragraphs, where the news is; later paragraphs often recall older events
      if (body.length > 80) { it.text = it.title + '.\n' + (it.listLike ? body : body.slice(0, 1500)); it.fromArticle = true; read++; }
    } catch (e) { const k = shortKey(it.target); fails[k] = (fails[k] || 0) + 1; why.push([host(it.target), String(e.message || e).slice(0, 40)]); }
  }));
  return { wanted: want.length, read, why: why.slice(0, 12) };
}

// ───────────────────────── state ─────────────────────────
const key = (r) => norm(r.title).slice(0, 80);
const DEFAULT_TTL = { protest: 4, accident: 3, security: 6, weather: 24, roadworks: 48, event: 8, other: 4 };

/**
 * Applies the items to the previous state and returns the new state. Pure: no I/O.
 *
 * Cross-checking: a blockage goes on the map ("active") only once it is confirmed, i.e.
 *   – a trusted publisher relays the Traffic Management Center / ISF, or
 *   – at least `minSources` different publishers report it and at least one of them is trusted.
 * Until then it waits in "pending". A road is taken off the map only on a trusted publisher's word.
 * Reports that call the news a rumour or deny it remove the entry instead of creating one.
 */
export const STATE_VERSION = 7;       // raised when the reading rules change, so entries made under older rules are rebuilt from the sources
export function update(prev, items, places, cfg, now) {
  const idx = prepPlaces(places);
  const byId = new Map(places.map(p => [p.id, p]));
  const ttl = { ...DEFAULT_TTL, ...(cfg.ttlHours || {}) };
  const rule = { minSources: 2, pendingHours: 3, windowHours: 3, ...(cfg.verification || {}) };
  const maxAge = (cfg.maxAgeHours || 24) * HOUR;
  const trustedDomains = (cfg.trustedDomains || []).map(d => d.toLowerCase());
  const inList = (h) => !!h && trustedDomains.some(d => h === d || h.endsWith('.' + d));
  const isTrusted = (it) => it.trusted === true || inList(it.pub) || inList(it.linkHost);     // a Telegram post linking to a trusted outlet's story counts as that outlet
  const all = new Map([...(prev.active || []), ...(prev.pending || [])].filter(b => !b.manual).map(b => [b.id, structuredClone(b)]));
  let cleared = (prev.cleared || []).map(c => ({ ...c }));
  const unlocated = new Map((prev.unlocated || []).map(u => [key(u), u]));
  const older = (b, t) => Date.parse(b.lastSeen) < t;
  const lifeOf = (b) => (b.verified ? (ttl[b.nature] ?? ttl.other) : Math.min(rule.pendingHours, ttl[b.nature] ?? ttl.other)) * HOUR;
  const check = (b) => {                                         // the cross-check itself
    // only reports close in time to the newest one count: last night's story cannot vouch for this morning's
    const newest = Math.max(...b.reports.map(r => Date.parse(r.time)));
    const recent = b.reports.filter(r => newest - Date.parse(r.time) <= rule.windowHours * HOUR);
    const pubs = new Set(recent.map(r => r.pub)), trustedPubs = new Set(recent.filter(r => r.trusted).map(r => r.pub));
    b.sources = pubs.size; b.official = b.official || recent.some(r => r.official);
    b.reported = !b.verified && trustedPubs.size >= 1;          // one established outlet so far: shown, marked as not cross-checked
    if (b.verified) return;
    if (recent.some(r => r.official)) { b.verified = true; b.confirmedBy = 'official'; }
    else if (pubs.size >= rule.minSources && trustedPubs.size >= 1) { b.verified = true; b.confirmedBy = 'sources'; }
    if (b.verified) b.reported = false;
  };
  const reopen = (b, report) => { all.delete(b.id); if (b.verified) cleared.push({ id: b.id, name: b.name, lat: b.lat, lng: b.lng, clearedAt: report.time, report }); };

  const fresh = items.filter(i => now - i.time <= maxAge && i.time <= now + 10 * 60e3).sort((a, b) => a.time - b.time);
  const done = new Set();
  let bulletin = null;                                           // the newest official list of snow-closed roads
  for (const it of fresh) {
    const pub = inList(it.linkHost) ? trustedDomains.find(d => it.linkHost === d || it.linkHost.endsWith('.' + d)) : it.pub || norm(it.source);
    const k = key(it) + '|' + pub;
    if (done.has(k)) continue; done.add(k);
    const a = analyse(it.text, idx);
    if (!a.gate) continue;
    const trusted = isTrusted(it);
    const report = { title: it.title.slice(0, 220), source: it.source, url: it.link || it.url, time: new Date(it.time).toISOString(), pub, trusted, official: a.official && trusted };

    if (a.denial) {                                               // a denial or "rumour" notice: drop, never add
      for (const ev of a.events) { const b = all.get(ev.placeId); if (b && older(b, it.time) && (trusted || !b.verified)) all.delete(b.id); }
      continue;
    }
    if (a.official && trusted) {
      const w = a.events.filter(e => e.status !== 'open' && (e.nature || a.nature) === 'weather');
      if (w.length >= 3 && (!bulletin || bulletin.time < it.time)) bulletin = { time: it.time, report, ids: new Set(w.flatMap(e => [e.placeId, ...(e.ends || e.placeId.split('~'))])) };
    }
    if (trusted) for (const region of a.regionOpen) for (const b of [...all.values()]) if (b.region === region && older(b, it.time)) reopen(b, report);

    for (const ev of a.events) {
      const nature = ev.nature || a.nature;
      if (a.roundup && ev.status !== 'open' && nature !== 'weather') continue;   // a 24-hour summary must not revive yesterday's protest or accident
      // when the place is named further down the post, keep the sentence that names it
      const q = String(ev.quote || '').replace(/\s+/g, ' ').trim();
      const rep = q.length >= 12 && !norm(it.title).includes(norm(q).slice(0, 40)) ? { ...report, quote: q.slice(0, 220) } : report;
      let p = byId.get(ev.placeId);
      if (!p && ev.placeId.includes('~')) {                       // a stretch between two towns: pin the midpoint
        const [x, y] = (ev.ends || ev.placeId.split('~')).map(i => byId.get(i));
        if (x && y) p = { id: ev.placeId, kind: 'area', region: x.region, lat: +((x.lat + y.lat) / 2).toFixed(4), lng: +((x.lng + y.lng) / 2).toFixed(4),
          name: { en: x.name.en + ' – ' + y.name.en + ' road', ar: 'طريق ' + x.name.ar + ' – ' + y.name.ar, fr: 'Route ' + x.name.fr + ' – ' + y.name.fr } };
      }
      if (!p) continue;
      const cur = all.get(p.id);
      if (ev.status === 'open') { if (cur && older(cur, it.time) && (trusted || !cur.verified)) reopen(cur, rep); continue; }
      if (cleared.some(c => c.id === p.id && Date.parse(c.clearedAt) >= it.time)) continue;      // older than the reopening
      const lapsed = cur && it.time - Date.parse(cur.lastSeen) > lifeOf(cur);     // the earlier blockage had run out: this is a new one
      const b = (!lapsed && cur) || { id: p.id, name: p.name, lat: p.lat, lng: p.lng, approx: p.kind !== 'point', region: p.region, firstSeen: report.time, reports: [], verified: false };
      if (cur && !lapsed && ev.ends) b.name = p.name;                        // name the stretch in the order the report gives
      if (Date.parse(b.firstSeen) > it.time) b.firstSeen = report.time;
      if (!b.lastSeen || Date.parse(b.lastSeen) <= it.time) {
        b.lastSeen = report.time; b.status = ev.status;
        if (nature !== 'other' || !b.nature) b.nature = nature;
        b.dir = ev.dir ? byId.get(ev.dir)?.name || null : null;
        b.both = !!ev.both;
      }
      if (p.detour) b.detour = p.detour;
      if (!b.reports.some(r => (r.pub === report.pub && key(r) === key(report)) || (r.url && r.url === report.url))) b.reports.push(rep);
      // keep the newest report of each publisher first, so the cross-check survives the trim
      b.reports.sort((x, y) => Date.parse(y.time) - Date.parse(x.time));
      const firstOfPub = new Set(), lead = [], rest = [];
      for (const r of b.reports) (firstOfPub.has(r.pub) ? rest : (firstOfPub.add(r.pub), lead)).push(r);
      b.reports = [...lead, ...rest].slice(0, 8).sort((x, y) => Date.parse(y.time) - Date.parse(x.time));
      check(b);
      all.set(p.id, b);
      cleared = cleared.filter(c => c.id !== p.id);
    }
    if (!a.events.length && !a.regionOpen.length && trusted && !it.source.startsWith('Telegram')) {
      const h = analyse(it.title, idx);
      if (h.gate && h.saysClosed && !h.denial && (a.lebanon || a.official)) unlocated.set(key(report), { ...report, nature: h.nature });
    }
  }

  // a town pin is dropped when the same report set already shows the exact stretch that starts or ends there
  for (const b of [...all.values()]) if (b.id.includes('~')) for (const end of b.id.split('~')) {
    const single = all.get(end);
    if (single && single.approx && single.nature === b.nature && (Date.parse(single.lastSeen) <= Date.parse(b.lastSeen) || (!single.verified && b.verified))) all.delete(end);
  }
  // a snow closure that the newer official list no longer names has reopened
  if (bulletin) for (const b of [...all.values()]) {
    if (b.nature !== 'weather' || !b.verified || b.status !== 'closed' || Date.parse(b.lastSeen) > bulletin.time - 2 * HOUR) continue;
    if ([b.id, ...b.id.split('~')].some(i => bulletin.ids.has(i))) continue;
    all.delete(b.id);
    cleared.push({ id: b.id, name: b.name, lat: b.lat, lng: b.lng, clearedAt: new Date(bulletin.time).toISOString(), report: bulletin.report, why: 'list' });
  }
  // cross-check, then expiry
  for (const [id, b] of all) {
    check(b);
    const life = lifeOf(b);
    if (now - Date.parse(b.lastSeen) > life) all.delete(id);
    else b.expires = new Date(Date.parse(b.lastSeen) + life).toISOString();
  }
  cleared = cleared.filter(c => now - Date.parse(c.clearedAt) <= 12 * HOUR && !all.has(c.id));
  const cl = new Map(); for (const c of cleared) if (!cl.has(c.id) || cl.get(c.id).clearedAt < c.clearedAt) cl.set(c.id, c);
  const un = [...unlocated.values()].filter(u => now - Date.parse(u.time) <= 8 * HOUR).sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).slice(0, 12);
  const byLast = (a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen);

  return {
    active: [...all.values()].filter(b => b.verified).sort(byLast),
    pending: [...all.values()].filter(b => !b.verified).sort(byLast),
    cleared: [...cl.values()].sort((a, b) => Date.parse(b.clearedAt) - Date.parse(a.clearedAt)),
    unlocated: un,
  };
}

/**
 * What the collector made of each recent item that talks about a road: which places it pinned, or why it pinned none.
 * Written to debug.json so that misses can be found and the reading rules corrected.
 */
export function explain(items, places, cfg, now) {
  const idx = prepPlaces(places);
  const trustedDomains = (cfg.trustedDomains || []).map(d => d.toLowerCase());
  const inList = (h) => !!h && trustedDomains.some(d => h === d || h.endsWith('.' + d));
  const ROAD = /(?:^| )[وبل]?(?:ال)?(?:طريق|طرق|طرقات|اوتوستراد|جسر|نفق|مستديره|دوار|تقاطع)(?= |$)|\b(?:roads?|highway|bridge|tunel|route|autoroute|pont)\b/;
  const STIR = /احتجاج|محتج|اعتصام|معتصم|اطارات|عوايق|سواتر|ردميات|تسكير|مسيره|تجمع|ثلوج|\bprotest|\bsit in\b|\bbaricad|\bmanifest|\bsnow/;
  const rows = [], near = [], seen = new Set();
  for (const it of [...items].sort((a, b) => b.time - a.time)) {
    if (now - it.time > 8 * HOUR || it.time > now + 10 * 60e3) continue;
    const k = key(it) + '|' + (it.pub || it.source);
    if (seen.has(k)) continue; seen.add(k);
    const a = analyse(it.text, idx);
    const row = { t: new Date(it.time).toISOString(), src: it.source, pub: it.linkHost || it.pub || '', tr: it.trusted === true || inList(it.pub) || inList(it.linkHost) ? 1 : 0, title: it.title.slice(0, 180) };
    if (it.fromArticle) row.art = 1;
    if (!a.gate) {
      const n = norm(it.title + ' ' + String(it.text || '').slice(0, 300));
      if (near.length < 60 && ROAD.test(n) && STIR.test(n) && (RX.lebanon.test(n) || /[\u0600-\u06FF]/.test(n))) near.push({ ...row, why: 'no closure wording' });
      continue;
    }
    if (rows.length >= 220) continue;
    row.got = a.events.map(e => e.placeId + ':' + e.status);
    const flags = [a.nature, a.official && 'official', a.roundup && 'roundup', a.denial && 'denial', a.regionOpen.length && 'region-open:' + a.regionOpen.join('+')].filter(Boolean);
    row.flags = flags.join(' ');
    if (!a.events.length && !a.regionOpen.length) {
      row.why = !a.saysClosed ? 'no closed/open statement tied to a place' : 'no known place';
      if (it.text && it.text !== it.title) row.text = String(it.text).replace(/\s+/g, ' ').slice(0, 320);
    }
    rows.push(row);
  }
  return { rows, near };
}

/** Hand-entered entries from manual.json are laid over the automatic ones. */
export function applyManual(state, manual, places, now) {
  const byId = new Map(places.map(p => [p.id, p]));
  const hide = new Set(manual.hide || []);
  state.active = state.active.filter(b => !hide.has(b.id));
  for (const m of manual.add || []) {
    if (m.until && Date.parse(m.until) < now) continue;
    const p = m.placeId ? byId.get(m.placeId) : null;
    if (!p && !(m.lat && m.lng && m.name)) continue;
    const id = m.placeId || 'manual-' + norm(m.name.en || m.name.ar || '').replace(/ /g, '-');
    state.active = state.active.filter(b => b.id !== id);
    const t = m.since || new Date(now).toISOString();
    state.active.unshift({ id, name: p ? p.name : m.name, lat: m.lat ?? p.lat, lng: m.lng ?? p.lng, approx: false, region: p?.region || '', nature: m.nature || 'other', status: m.status || 'closed',
      firstSeen: t, lastSeen: new Date(now).toISOString(), manual: true, verified: true, confirmedBy: 'manual', official: false, note: m.note || null, detour: m.detour || p?.detour, reports: [], sources: 0, expires: m.until || null });
  }
  return state;
}

// ───────────────────────── main ─────────────────────────
const readJson = async (f, dflt, dir = ROOT) => { try { return JSON.parse(await readFile(path.join(dir, f), 'utf8')); } catch { return dflt; } };

async function main() {
  const now = Date.now();
  const cfg = await readJson('sources.json', {});
  const places = await readJson('places.json', []);
  const prev = await readJson('roadblocks.json', null, DATA) || await readJson('roadblocks.json', {});
  const cache = await readJson('.rb-cache.json', {}, DATA);
  const manual = await readJson('manual.json', {});
  if (!places.length) throw new Error('places.json is missing or empty');

  const { items, ok, failed } = await gather(cfg, cache, now);
  const done = new Set(prev.v === STATE_VERSION ? prev.read || [] : []);
  const art = await readArticles(items, prepPlaces(places), cfg, done, now, cache);
  let state = update(prev.v === STATE_VERSION ? prev : {}, items, places, cfg, now);   // entries made under older rules are rebuilt
  state = applyManual(state, manual, places, now);

  const material = (s) => JSON.stringify([s.active?.map(b => [b.id, b.status, b.nature, b.lastSeen, b.reports?.length]), s.pending?.map(b => [b.id, b.lastSeen, b.reports?.length]), s.cleared?.map(c => c.id), s.unlocated?.map(u => u.title)]);
  const changed = material(state) !== material(prev) || art.wanted > 0;
  const stale = !prev.checked || prev.v !== STATE_VERSION || now - Date.parse(prev.checked) > 4 * 60e3;   // also write on a quiet run, so the site can show when the last check happened
  console.log(`sources ok: ${ok.length}, failed: ${failed.length}, items read: ${items.length}, confirmed: ${state.active.length}, awaiting confirmation: ${state.pending.length}, cleared: ${state.cleared.length}, unlocated: ${state.unlocated.length}`);
  for (const s of ok) console.log('  ok:', s.items, 'items ←', s.name, s.kept ? '(kept from an earlier cycle)' : '');
  for (const f of failed) console.log('  failed:', f.name, '→', f.error);
  console.log(`articles opened: ${art.read} of ${art.wanted} wanted`);
  for (const k of Object.keys(cache.__fail || {})) if (!done.has(k) && Object.keys(cache.__fail).length > 400) delete cache.__fail[k];
  await writeFile(path.join(DATA, '.rb-cache.json'), JSON.stringify(cache)).catch(() => {});
  if (!ok.length) { console.log('No source could be read; the data file is left as it is.'); return; }
  if (!changed && !stale && !process.env.FORCE_WRITE) { console.log('Nothing new; file left as it is.'); return; }

  const out = { v: STATE_VERSION, checked: new Date(now).toISOString(), updated: changed || !prev.updated ? new Date(now).toISOString() : prev.updated,
    sources: ok.map(s => s.name), failed: failed.map(f => f.name), ...state,
    stats: { items: items.length, perSource: ok.map(s => [s.name, s.items]), failedWhy: failed.map(f => [f.name, f.error]), articlesRead: art.read, articlesWanted: art.wanted, articleFails: art.why, kept: ok.filter(s => s.kept).length },
    read: [...done].slice(-300) };
  await writeFile(path.join(DATA, 'roadblocks.json'), JSON.stringify(out, null, 1) + '\n');
  await writeFile(path.join(DATA, 'debug.json'), JSON.stringify({ checked: out.checked, ...explain(items, places, cfg, now) }, null, 1) + '\n').catch(() => {});
  console.log('Wrote roadblocks.json');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e); process.exit(1); });
}
