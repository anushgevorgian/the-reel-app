/* Reel Recall search: runs fully on the phone, over watched reels only.
   Each reel is indexed from what was seen (visual description), heard (speech/audio),
   read (on-screen text, caption, hashtags) and from "recall phrases": short paraphrases
   of how people describe a reel from memory. Queries are expanded with related concepts,
   tolerate typos, and are ranked with field-weighted BM25. */
(function () {
  const STOP = new Set(('a an the and or but of to in on at for from by with without about into over under ' +
    'is are was were be been being am do does did done have has had this that these those it its it\'s ' +
    'i me my we our you your he she they them his her their there here then than so very just really ' +
    'one ones some any thing things stuff kind sort video videos reel reels clip clips post saw see seen ' +
    'watched watch watching remember remembered think thought find show looking look looked like liked ' +
    'where who what which when while how was someone somebody something guy\'s also maybe probably ' +
    'can could would should will shall may might must got get getting into onto up down out off again ' +
    'not no yes all both each few more most other such only own same too s t don didn doing').split(/\s+/));

  // Concept groups: any word in a group pulls in the others with a lower weight.
  let GROUPS = [];

  const FIELDS = { recall: 1.0, visual: 1.0, caption: 0.85, tags: 0.9, speech: 0.8, text: 0.75, creator: 1.3, music: 0.5, category: 0.7 };

  function stem(w) {
    if (w.length <= 3) return w;
    if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
    if (w.endsWith('ing') && w.length > 5) { w = w.slice(0, -3); if (/(.)\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1); return w; }
    if (w.endsWith('ed') && w.length > 4) { w = w.slice(0, -2); if (/(.)\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1); return w; }
    if (w.endsWith('es') && /(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
    if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
    if (w.endsWith('ly') && w.length > 5) return w.slice(0, -2);
    return w;
  }
  function words(s) {
    return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[’']/g, '').split(/[^a-z0-9\u0400-\u04ff\u0530-\u058f]+/).filter(Boolean);
  }
  function terms(s) { return words(s).filter(w => !STOP.has(w)).map(stem); }

  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  function build(reels, concepts) {
    GROUPS = (concepts || []).map(g => g.split(/\s*,\s*/));
    const docs = reels.map(r => {
      const f = {};
      for (const k in FIELDS) {
        const v = Array.isArray(r[k]) ? r[k].join(' . ') : r[k];
        const t = terms(k === 'creator' ? String(v || '').replace(/[._]/g, ' ') + ' ' + (v || '') : v);
        const tf = new Map(); t.forEach(w => tf.set(w, (tf.get(w) || 0) + 1));
        f[k] = { tf, len: t.length || 1, seq: t };
      }
      return { id: r.id, f };
    });
    const avg = {}, df = new Map();
    for (const k in FIELDS) avg[k] = docs.reduce((s, d) => s + d.f[k].len, 0) / Math.max(1, docs.length);
    docs.forEach(d => { const seen = new Set(); for (const k in FIELDS) d.f[k].tf.forEach((_, w) => seen.add(w)); seen.forEach(w => df.set(w, (df.get(w) || 0) + 1)); });
    const conceptOf = new Map();
    GROUPS.forEach((g, gi) => g.forEach(p => { const t = terms(p); if (t.length === 1) { const arr = conceptOf.get(t[0]) || []; arr.push(gi); conceptOf.set(t[0], arr); } }));
    const groupTerms = GROUPS.map(g => [...new Set(g.flatMap(p => terms(p)))]);
    // multi-word concept phrases ("golden hour") map to their group too
    const phrases = []; GROUPS.forEach((g, gi) => g.forEach(p => { const t = terms(p); if (t.length > 1) phrases.push([t, gi]); }));
    return { docs, avg, df, N: docs.length, vocab: [...df.keys()], conceptOf, groupTerms, phrases };
  }

  function expand(idx, q) {
    const base = terms(q);
    const weights = new Map(); const origin = new Map();
    const add = (w, x, from) => { if (!w) return; if ((weights.get(w) || 0) < x) { weights.set(w, x); origin.set(w, from); } };
    base.forEach(w => add(w, 1, w));
    // phrase concepts
    idx.phrases.forEach(([t, gi]) => {
      for (let i = 0; i + t.length <= base.length; i++) if (t.every((w, j) => base[i + j] === w)) idx.groupTerms[gi].forEach(w => add(w, 0.6, t.join(' ')));
    });
    base.forEach(w => {
      let cands = [w];
      if (!idx.df.has(w) && !idx.conceptOf.has(w) && w.length >= 4) {
        // typo tolerance and prefixes
        const max = w.length >= 7 ? 2 : 1;
        idx.vocab.forEach(v => {
          if (v.length >= 4 && (v.startsWith(w) || w.startsWith(v))) add(v, 0.55, w);
          else if (lev(w, v, max) <= max) { add(v, 0.75, w); cands.push(v); }
        });
      }
      cands.forEach(c => (idx.conceptOf.get(c) || []).forEach(gi => idx.groupTerms[gi].forEach(t => add(t, c === w ? 0.5 : 0.4, w))));
    });
    return { base, weights, origin };
  }

  function score(idx, q, allowed, topK) {
    const { base, weights, origin } = expand(idx, q);
    if (!weights.size) return [];
    const k1 = 1.2, b = 0.7, out = [];
    for (const d of idx.docs) {
      if (allowed && !allowed.has(d.id)) continue;
      let s = 0; const hits = new Map();
      weights.forEach((qw, w) => {
        const n = idx.df.get(w); if (!n) return;
        const idf = Math.log(1 + (idx.N - n + 0.5) / (n + 0.5));
        let wtf = 0;
        for (const k in FIELDS) {
          const f = d.f[k]; const tf = f.tf.get(w); if (!tf) continue;
          wtf += FIELDS[k] * tf / (1 - b + b * f.len / idx.avg[k]);
        }
        if (!wtf) return;
        const c = qw * idf * (wtf * (k1 + 1)) / (wtf + k1);
        s += c;
        const o = origin.get(w); const h = hits.get(o);
        if (!h || h.c < c) hits.set(o, { w, c, q: Math.max(qw, h ? h.q : 0) }); else h.q = Math.max(h.q, qw);
      });
      if (!s) continue;
      // reward covering more of what the person typed, and adjacent word pairs
      const covered = base.reduce((n, w) => n + (hits.has(w) ? (hits.get(w).q >= 1 ? 1 : 0.4) : 0), 0);
      if (base.length) s *= 0.6 + 0.4 * (covered / base.length) + 0.25 * Math.max(0, covered - 1) / base.length;
      for (let i = 0; i + 1 < base.length; i++) {
        for (const k of ['recall', 'visual', 'caption', 'speech', 'text']) {
          const seq = d.f[k].seq; let found = false;
          for (let j = 0; j + 1 < seq.length; j++) if (seq[j] === base[i] && seq[j + 1] === base[i + 1]) { found = true; break; }
          if (found) { s += 0.8; break; }
        }
      }
      out.push({ id: d.id, score: s, matched: [...hits.values()].sort((a, b) => b.c - a.c).map(h => h.w) });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, topK || 5);
  }

  window.ReelSearch = { build, search: score, terms };
})();
