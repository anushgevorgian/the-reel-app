{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ico = (n, cls = '') => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'K' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n);
const ago = t => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };

/* ---------- storage (per phone) ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('rr_' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('rr_' + k, JSON.stringify(v)); } catch {} }
};
let history = store.get('history', []);       // [{id, t}] newest first
let likes = new Set(store.get('likes', []));
let saves = new Set(store.get('saves', []));
let follows = new Set(store.get('follows', []));
let myComments = store.get('comments', {});
const log = (type, d = {}) => { const l = store.get('log', []); l.push({ type, t: Date.now(), ...d }); store.set('log', l.slice(-500)); };

/* ---------- state ---------- */
let reels = [], byId = new Map(), index = null;
let order = [], active = -1, soundOn = true, started = false;
const mkVideo = () => { const v = document.createElement('video'); v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.loop = true; v.preload = 'auto'; return v; };
const video = mkVideo();          // the Reels feed player
const viewerVideo = mkVideo();    // the player for reels opened from Search
const track = $('track');

/* ---------- prefetch: whole reels as blobs, so playback never waits ---------- */
const blobs = new Map(), pending = new Map();
let queue = [], running = 0;
const MAX_KEEP = 10, PARALLEL = 2;
function want(ids) {
  queue = ids.filter(id => !blobs.has(id) && !pending.has(id));
  pump();
  const keep = new Set(ids);
  if (blobs.size > MAX_KEEP) for (const [id, u] of blobs) { if (!keep.has(id) && blobs.size > MAX_KEEP && video.dataset.id !== id && viewerVideo.dataset.id !== id) { URL.revokeObjectURL(u); blobs.delete(id); } }
}
function pump() {
  while (running < PARALLEL && queue.length) {
    const id = queue.shift(); if (blobs.has(id) || pending.has(id)) continue;
    running++;
    const p = fetchWithRetry(byId.get(id).src).then(b => { const u = URL.createObjectURL(b); blobs.set(id, u); return u; })
      .catch(() => null).finally(() => { pending.delete(id); running--; pump(); });
    pending.set(id, p);
  }
}
async function fetchWithRetry(url, n = 3) {
  for (let i = 0; i < n; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.blob(); } catch {}
    await new Promise(r => setTimeout(r, 400 * (i + 1)));
  }
  throw new Error('fetch failed');
}
function srcFor(id) {
  if (blobs.has(id)) return Promise.resolve(blobs.get(id));
  if (!pending.has(id)) { queue.unshift(id); pump(); }
  const p = pending.get(id) || Promise.resolve(null);
  return p.then(u => u || byId.get(id).src);
}

/* ---------- reel slide (used by the feed and by search results) ---------- */
function shuffle(a) { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function avatar(r) { return `<span class="avatar" style="background:${esc(r.color)}">${esc(r.creator[0].toUpperCase())}</span>`; }
function slideEl(r, i) {
  const el = document.createElement('div');
  el.className = 'slide'; el.dataset.i = i; el.dataset.id = r.id;
  const liked = likes.has(r.id), saved = saves.has(r.id);
  el.innerHTML = `
    <img class="poster" loading="lazy" decoding="async" alt="" src="${esc(r.poster)}">
    <div class="shade"></div>
    ${r.hook ? `<p class="hook">${esc(r.hook)}</p>` : ''}
    <div class="rail">
      <button type="button" data-act="like" class="${liked ? 'liked' : ''}" aria-label="Like">${ico(liked ? 'heart-f' : 'heart')}<span>${fmt(r.likes + (liked ? 1 : 0))}</span></button>
      <button type="button" data-act="comment" aria-label="Comments">${ico('comment')}<span>${fmt(r.comments + (myComments[r.id]?.length || 0))}</span></button>
      <button type="button" data-act="share" aria-label="Share">${ico('send')}<span>${fmt(r.shares)}</span></button>
      <button type="button" data-act="save" aria-label="Save">${ico(saved ? 'save-f' : 'save')}</button>
      <button type="button" data-act="more" aria-label="More">${ico('more')}</button>
      <img class="thumb" alt="" src="${esc(r.poster)}" loading="lazy">
    </div>
    <div class="info">
      <div class="who">${avatar(r)}<strong>${esc(r.creator)}</strong><button type="button" data-act="follow" class="follow ${follows.has(r.creator) ? 'on' : ''}">${follows.has(r.creator) ? 'Following' : 'Follow'}</button></div>
      <p class="cap" data-act="cap">${esc(r.caption)} <b>${esc(r.tags.map(t => '#' + t).join(' '))}</b></p>
      <div class="music">${ico('music')}<div class="mq"><span>${esc(r.music)}</span></div></div>
    </div>
    <div class="bar"><i></i></div>`;
  return el;
}

/* ---------- feed ---------- */
function extend() {
  const last = order[order.length - 1];
  const next = shuffle(reels.map(r => r.id));
  if (next[0] === last) next.push(next.shift());
  const start = order.length; order.push(...next);
  const frag = document.createDocumentFragment();
  next.forEach((id, k) => frag.appendChild(slideEl(byId.get(id), start + k)));
  track.appendChild(frag);
  track.querySelectorAll('.slide:not([data-obs])').forEach(el => { el.dataset.obs = 1; io.observe(el); });
}
const io = new IntersectionObserver(es => {
  es.forEach(e => { if (e.isIntersecting && e.intersectionRatio >= 0.6) activate(+e.target.dataset.i); });
}, { root: track, threshold: [0.6] });

/* watch-time tracking per player: a reel counts as watched after 2 seconds */
function tracker(v, isOn) {
  const st = { watched: 0, last: null, counted: false, bar: null };
  v.addEventListener('timeupdate', () => {
    if (st.bar && v.duration) st.bar.style.width = (v.currentTime / v.duration * 100) + '%';
    if (v.paused || document.hidden || !isOn()) { st.last = null; return; }
    const now = v.currentTime;
    if (st.last !== null) { const d = now - st.last; if (d > 0 && d < 1.5) st.watched += d; }
    st.last = now;
    const r = byId.get(v.dataset.id);
    if (!st.counted && r && st.watched >= Math.min(2, (r.duration || 10) * 0.8)) { st.counted = true; addHistory(r.id); }
  });
  v.addEventListener('pause', () => { st.last = null; });
  v.addEventListener('seeking', () => { st.last = null; });
  return st;
}
const feedSt = tracker(video, () => tab === 'feed' && $('viewer').hidden);
const viewSt = tracker(viewerVideo, () => !$('viewer').hidden);
function addHistory(id) {
  history = [{ id, t: Date.now() }, ...history.filter(h => h.id !== id)];
  store.set('history', history); log('watched', { id });
}

let gen = 0;
function activate(i) {
  if (i === active || !started) return;
  active = i; gen++; const g = gen;
  const id = order[i], slide = track.querySelector(`.slide[data-i="${i}"]`);
  if (!slide) return;
  if (i > order.length - 6) extend();
  video.pause();
  slide.querySelector('.paused-ind')?.remove();
  slide.insertBefore(video, slide.querySelector('.shade'));
  video.dataset.id = id; Object.assign(feedSt, { watched: 0, last: null, counted: false, bar: slide.querySelector('.bar i') });
  feedSt.bar.style.width = '0';
  want([order[i], order[i + 1], order[i + 2], order[i + 3], order[i - 1], order[i + 4]].filter(Boolean));
  if (blobs.has(id)) { video.src = blobs.get(id); video.muted = !soundOn; play(video, g); return; }
  const spin = document.createElement('div'); spin.className = 'spinner'; slide.appendChild(spin);
  srcFor(id).then(src => { spin.remove(); if (g !== gen) return; video.src = src; video.muted = !soundOn; play(video, g); });
}
function play(v, g) {
  v.muted = !soundOn;
  v.play().catch(() => {
    if (g !== undefined && g !== gen) return;
    v.muted = true; soundOn = false; soundIcon();
    v.play().catch(() => {});
  });
}

/* taps on a reel: single tap pauses, double tap likes; buttons do their action */
function wireSlides(container, player, getActiveSlide, ctx) {
  let tapTimer = null, lastTap = 0;
  container.addEventListener('click', e => {
    const slide = e.target.closest('.slide'); if (!slide) return;
    const r = byId.get(slide.dataset.id);
    const act = e.target.closest('[data-act]');
    if (act) return action(act.dataset.act, r, act, ctx());
    const now = Date.now();
    if (now - lastTap < 300) { clearTimeout(tapTimer); lastTap = 0; bigHeart(slide); if (!likes.has(r.id)) action('like', r, null, ctx()); return; }
    lastTap = now;
    tapTimer = setTimeout(() => {
      if (slide !== getActiveSlide()) return;
      if (player.paused) { slide.querySelector('.paused-ind')?.remove(); play(player); }
      else { player.pause(); const p = document.createElement('div'); p.className = 'paused-ind'; p.innerHTML = ico('play'); slide.appendChild(p); }
    }, 260);
  });
}
wireSlides(track, video, () => track.querySelector(`.slide[data-i="${active}"]`), () => 'feed');
wireSlides($('viewer-stage'), viewerVideo, () => $('viewer-stage').querySelector(`.slide[data-i="${vActive}"]`), () => viewerCtx);

function bigHeart(slide) { const h = document.createElement('div'); h.innerHTML = ico('heart-f', 'bigheart'); const s = h.firstChild; slide.appendChild(s); setTimeout(() => s.remove(), 850); }
function syncRail(id) {
  const r = byId.get(id);
  document.querySelectorAll(`.slide[data-id="${CSS.escape(id)}"]`).forEach(sl => {
    const lb = sl.querySelector('[data-act=like]'), on = likes.has(id);
    lb.className = on ? 'liked' : ''; lb.innerHTML = ico(on ? 'heart-f' : 'heart') + `<span>${fmt(r.likes + (on ? 1 : 0))}</span>`;
    sl.querySelector('[data-act=save]').innerHTML = ico(saves.has(id) ? 'save-f' : 'save');
    sl.querySelector('[data-act=comment] span').textContent = fmt(r.comments + (myComments[id]?.length || 0));
    sl.querySelectorAll('[data-act=follow]').forEach(f => { const fo = follows.has(r.creator); f.className = 'follow' + (fo ? ' on' : ''); f.textContent = fo ? 'Following' : 'Follow'; });
  });
}
function action(a, r, btn, ctx) {
  const from = ctx && ctx.query ? { from: 'search', q: ctx.query } : { from: 'feed' };
  if (a === 'like') { likes.has(r.id) ? likes.delete(r.id) : likes.add(r.id); store.set('likes', [...likes]); log('like', { id: r.id, on: likes.has(r.id), ...from }); syncRail(r.id); }
  else if (a === 'save') { const on = !saves.has(r.id); on ? saves.add(r.id) : saves.delete(r.id); store.set('saves', [...saves]); log('save', { id: r.id, on, ...from }); syncRail(r.id); toast(on ? 'Saved' : 'Removed from saved'); }
  else if (a === 'follow') { follows.has(r.creator) ? follows.delete(r.creator) : follows.add(r.creator); store.set('follows', [...follows]); reels.filter(x => x.creator === r.creator).forEach(x => syncRail(x.id)); }
  else if (a === 'cap') btn.classList.toggle('open');
  else if (a === 'comment') openComments(r);
  else if (a === 'share') openShare(r, from);
  else if (a === 'more') openMore(r);
}

/* ---------- sheets ---------- */
function sheet(title, html) { $('sheet-title').textContent = title; $('sheet-body').innerHTML = html; $('sheet-wrap').hidden = false; }
function closeSheet() { $('sheet-wrap').hidden = true; }
$('sheet-wrap').addEventListener('click', e => { if (e.target === $('sheet-wrap')) closeSheet(); });
const BEST = ['your best friend', '#f2437d'];
const PEOPLE = [['mila.k', '#7c5cff'], ['arman_v', '#16a085'], ['sona.art', '#e67e22'], ['davit.g', '#2d7ff9'], ['lusine', '#d64570'], ['nare_m', '#00a86b'], ['tigran', '#8e6c4e'], ['ani.p', '#c0392b']];
function openComments(r) {
  const list = [...(r.thread || []).map((c, k) => ({ u: PEOPLE[(k + r.id.length) % PEOPLE.length], text: c, when: (k + 1) * 3 + 'h' })), ...(myComments[r.id] || []).map(c => ({ u: ['you', '#ff5a36'], text: c, when: 'now' }))];
  sheet('Comments', `<div id="cm-list">${list.map(c => `<div class="cm"><span class="avatar" style="background:${c.u[1]}">${esc(c.u[0][0].toUpperCase())}</span><div><b>${esc(c.u[0])}</b><small>${esc(c.when)}</small><p>${esc(c.text)}</p></div></div>`).join('') || '<p class="hint">No comments yet. Start the conversation.</p>'}</div>
    <form class="cm-form" id="cm-form"><input id="cm-input" maxlength="200" placeholder="Add a comment…" autocomplete="off" aria-label="Add a comment"><button type="submit">Post</button></form>`);
  $('cm-form').addEventListener('submit', e => {
    e.preventDefault(); const v = $('cm-input').value.trim(); if (!v) return;
    (myComments[r.id] ||= []).push(v); store.set('comments', myComments); log('comment', { id: r.id }); syncRail(r.id); openComments(r);
    const l = $('cm-list'); l.scrollTop = l.scrollHeight;
  });
}
function openShare(r, from) {
  const found = from && from.from === 'search';
  const people = [BEST, ...PEOPLE.slice(0, 7)];
  sheet('Share', `${found ? `<p class="found-tag">${ico('sparkle')}Found with Watched Reels</p>` : ''}<div class="share-row">${people.map((p, k) => `<button type="button" data-k="${k}"><span class="avatar ${k === 0 ? 'bf' : ''}" style="background:${p[1]}">${k === 0 ? ico('heart-f') : esc(p[0][0].toUpperCase())}</span><span class="nm">${esc(p[0])}</span></button>`).join('')}</div>
    <button type="button" class="list-btn" id="copy-link">${ico('link')}Copy link</button>`);
  $('sheet-body').querySelectorAll('.share-row button').forEach(b => b.addEventListener('click', () => { b.classList.add('sent'); b.querySelector('.nm').textContent = 'Sent'; log('share', { id: r.id, to: people[+b.dataset.k][0], ...from }); }));
  $('copy-link').addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href.split('#')[0]); toast('Link copied'); } catch { toast('Link ready to share'); } closeSheet(); });
}
function openMore(r) {
  sheet('Reel options', `<button type="button" class="list-btn" id="m-log">${ico('link')}Copy my session log (for research)</button>
    <button type="button" class="list-btn" id="m-reset">${ico('close')}Start over as a new viewer</button>
    <p class="hint" style="font-size:12.5px;margin-top:12px">The Reel App is a student product prototype, not affiliated with any social network. Reels belong to the creators named on them and are shown only for this class demo. Counts and comments are sample content.</p>`);
  $('m-log').onclick = async () => { const data = JSON.stringify({ history, log: store.get('log', []) }); try { await navigator.clipboard.writeText(data); toast('Session log copied'); } catch { toast('Copy not allowed here'); } closeSheet(); };
  $('m-reset').onclick = () => { ['history', 'likes', 'saves', 'follows', 'comments', 'log'].forEach(k => store.set(k, k === 'comments' ? {} : [])); history = []; likes = new Set(); saves = new Set(); follows = new Set(); myComments = {}; reels.forEach(x => syncRail(x.id)); closeSheet(); toast('Watch history cleared'); };
}
let toastT;
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1700); }

/* ---------- sound ---------- */
function soundIcon() { $('sound-icon').setAttribute('href', soundOn ? '#i-sound' : '#i-muted'); $('sound-btn').setAttribute('aria-label', soundOn ? 'Sound on' : 'Sound off'); }
$('sound-btn').addEventListener('click', () => { soundOn = !soundOn; video.muted = !soundOn; viewerVideo.muted = !soundOn; soundIcon(); if (video.paused) play(video); });

/* ---------- tabs ---------- */
let tab = 'feed';
const PAGES = ['home', 'feed', 'directs', 'search', 'account'];
function go(t) {
  if ($('viewer').hidden === false) closeViewer();
  tab = t;
  PAGES.forEach(p => $(p).hidden = p !== t);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'feed') { if (video.src) play(video); } else video.pause();
  if (t === 'search') renderSearch();
  if (t === 'home') renderHome();
  if (t === 'directs') renderDirects();
  if (t === 'account') renderAccount();
  log('tab', { tab: t });
}
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { if (b.dataset.tab === tab && tab === 'feed') return; go(b.dataset.tab); }));
document.addEventListener('visibilitychange', () => { if (document.hidden) { video.pause(); viewerVideo.pause(); } else if (!$('viewer').hidden) play(viewerVideo); else if (tab === 'feed') play(video); });

/* ---------- mock screens: Home, Directs, Account (look real, no backend) ---------- */
const soon = () => toast('Not part of this prototype');
function renderHome() {
  const ppl = [BEST, ...PEOPLE];
  const posts = reels.slice(0, 6);
  $('home-body').innerHTML = `<div class="stories">${ppl.map(p => `<button type="button" class="story"><span class="ring"><span class="avatar" style="background:${p[1]}">${p === BEST ? ico('heart-f') : esc(p[0][0].toUpperCase())}</span></span><span>${esc(p[0])}</span></button>`).join('')}</div>
    ${posts.map(r => `<article class="post"><div class="who">${avatar(r)}<strong>${esc(r.creator)}</strong></div><img loading="lazy" alt="" src="${esc(r.poster)}"><div class="post-acts">${ico('heart')}${ico('comment')}${ico('send')}<span></span>${ico('save')}</div><p><b>${fmt(r.likes)} likes</b></p><p><b>${esc(r.creator)}</b> ${esc(r.caption)}</p></article>`).join('')}`;
  $('home-body').querySelectorAll('button,svg').forEach(b => b.addEventListener('click', soon));
}
function renderDirects() {
  const msgs = [[BEST, 'sent a reel · 2m', true], [PEOPLE[0], 'haha that one was so good', true], [PEOPLE[1], 'are you coming tonight?', false], [PEOPLE[2], 'sent a reel · 1h', false], [PEOPLE[3], 'Seen yesterday', false], [PEOPLE[4], 'ok 👍', false], [PEOPLE[5], 'sent a reel · 2d', false]];
  $('directs-body').innerHTML = `<label class="field mock-field">${ico('search')}<span>Search</span></label><div class="sub" style="padding:0 16px">Messages</div>
    ${msgs.map(([p, m, unread]) => `<button type="button" class="dm"><span class="avatar" style="background:${p[1]}">${p === BEST ? ico('heart-f') : esc(p[0][0].toUpperCase())}</span><span class="dm-t"><b>${esc(p[0])}</b><small class="${unread ? 'unread' : ''}">${esc(m)}</small></span>${unread ? '<i class="dot"></i>' : ''}</button>`).join('')}`;
  $('directs-body').querySelectorAll('button,label').forEach(b => b.addEventListener('click', soon));
}
function renderAccount() {
  $('account-body').innerHTML = `<div class="prof"><span class="avatar big" style="background:#ff5a36">Y</span><div class="stats"><div><b>12</b><span>posts</span></div><div><b>348</b><span>followers</span></div><div><b>402</b><span>following</span></div></div></div>
    <p class="bio"><b>You</b><br>Watching reels between classes ✨</p>
    <div class="row-btns" style="padding:0 16px"><button type="button" class="btn">Edit profile</button><button type="button" class="btn">Share profile</button></div>
    <div class="grid" style="margin-top:14px">${shuffle(reels).slice(0, 9).map(r => `<button type="button" class="tile"><img loading="lazy" alt="" src="${esc(r.poster)}"></button>`).join('')}</div>`;
  $('account-body').querySelectorAll('button').forEach(b => b.addEventListener('click', soon));
}

/* ---------- search ---------- */
let sTab = 'foryou', topQuery = '', watchedQuery = '', results = [];
const examples = () => {
  const h = history.filter(x => byId.has(x.id));
  return shuffle(h).slice(0, 3).map(x => { const r = byId.get(x.id); return (r.recall && r.recall[0]) || r.caption; });
};
function renderSearch() {
  $('s-back').hidden = !topQuery; $('s-tabs').hidden = false;
  $('s-tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.st === sTab));
  if (sTab === 'watched') return renderWatched();
  return renderMockTab();
}
function renderMockTab() {
  const q = topQuery.trim(), t = ReelSearch.terms(q);
  const body = $('search-body');
  if (sTab === 'foryou' && !q) {
    body.innerHTML = `<div class="sub">Recent</div>${['travel vlog', 'pasta recipe', 'gym motivation', 'funny cats'].map(x => `<button type="button" class="dm recent"><span class="avatar" style="background:#262626">${ico('search')}</span><span class="dm-t"><b>${esc(x)}</b></span></button>`).join('')}`;
    body.querySelectorAll('.recent').forEach(b => b.addEventListener('click', () => { $('query').value = b.querySelector('b').textContent; $('clear-q').hidden = false; topQuery = $('query').value; renderSearch(); }));
    return;
  }
  if (sTab === 'foryou') {
    const hits = reels.filter(r => t.some(w => (r.caption + ' ' + r.tags.join(' ') + ' ' + r.creator).toLowerCase().includes(w)));
    body.innerHTML = hits.length ? `<div class="grid">${hits.map(r => `<button type="button" class="tile" data-id="${esc(r.id)}"><img loading="lazy" alt="" src="${esc(r.poster)}">${ico('reels', 'tile-ico')}</button>`).join('')}</div>`
      : `<div class="empty">${ico('search')}<h3>No results for "${esc(q)}"</h3><p>Search here only looks at captions, hashtags and accounts. Looking for something you watched? Try <button type="button" class="link" id="go-w">Watched Reels</button>.</p></div>`;
    body.querySelectorAll('.tile').forEach(x => x.addEventListener('click', () => openViewer(x.dataset.id, null)));
    $('go-w')?.addEventListener('click', () => { sTab = 'watched'; renderSearch(); });
  } else {
    const label = { profiles: 'accounts', audio: 'audio', tags: 'tags' }[sTab];
    const rows = sTab === 'profiles' ? [...new Set(reels.map(r => r.creator))].filter(c => !t.length || t.some(w => c.includes(w))).slice(0, 8) : sTab === 'tags' ? [...new Set(reels.flatMap(r => r.tags))].filter(c => !t.length || t.some(w => c.includes(w))).slice(0, 8) : sTab === 'audio' && !t.length ? [...new Set(reels.map(r => r.music))].slice(0, 6) : [];
    body.innerHTML = rows.length ? rows.map(x => `<div class="dm"><span class="avatar" style="background:#333">${sTab === 'tags' ? '#' : esc(x[0].toUpperCase())}</span><span class="dm-t"><b>${sTab === 'tags' ? '#' : ''}${esc(x)}</b><small>${sTab === 'tags' ? fmt(1000 + x.length * 9731) + ' posts' : sTab === 'audio' ? fmt(500 + x.length * 1371) + ' reels' : 'Creator'}</small></span></div>`).join('')
      : `<div class="empty">${ico('search')}<h3>No ${label} found</h3><p>Try <button type="button" class="link" id="go-w">Watched Reels</button> to describe a reel you've seen.</p></div>`;
    $('go-w')?.addEventListener('click', () => { sTab = 'watched'; renderSearch(); });
  }
}
function renderWatched() {
  const h = history.filter(x => byId.has(x.id));
  const body = $('search-body');
  body.innerHTML = `<div class="watched-head"><h2>Find a Reel you've watched</h2><p>Describe what you remember about the Reel.</p>
    <form id="describe-form" autocomplete="off"><label class="field big">${ico('search')}<input id="describe" type="search" enterkeyhint="search" maxlength="200" placeholder="A golden dog playing in the snow..." aria-label="Describe what you remember about the Reel"></label></form></div>
    <div id="w-results"></div>`;
  $('describe').value = watchedQuery;
  $('describe-form').addEventListener('submit', e => { e.preventDefault(); watchedQuery = $('describe').value.trim(); runWatched(); $('describe').blur(); });
  if (!h.length) { $('w-results').innerHTML = `<div class="empty">${ico('history')}<h3>No watched reels yet</h3><p>Reels you watch for 2 seconds or more become searchable here.</p></div>`; return; }
  if (watchedQuery) return runWatched(true);
  $('w-results').innerHTML = `<div class="sub">Try something like</div><div class="chips">${examples().map(q => `<button type="button" class="chip">${esc(q)}</button>`).join('')}</div>`;
  $('w-results').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => { watchedQuery = c.textContent; $('describe').value = watchedQuery; runWatched(); }));
}
function runWatched(silent) {
  const q = watchedQuery; if (!q) return renderWatched();
  const h = history.filter(x => byId.has(x.id));
  const allowed = new Set(h.map(x => x.id));
  const ranked = ReelSearch.search(index, q, allowed, 50);
  const strong = ranked.filter((m, i) => i === 0 || m.score >= ranked[0].score * 0.35);
  const rest = h.map(x => x.id).filter(id => !strong.some(m => m.id === id));
  results = [...strong.map(m => m.id), ...rest];
  if (!silent) log('search', { q, results: results.slice(0, 5), matches: strong.length });
  const tile = (id, best) => { const r = byId.get(id), w = h.find(x => x.id === id); return `<button type="button" class="tile${best ? ' best' : ''}" data-id="${esc(id)}"><img loading="lazy" alt="" src="${esc(r.poster)}">${best ? `<em>${ico('sparkle')}Best match</em>` : ''}<span>${esc(ago(w.t))}</span></button>`; };
  $('w-results').innerHTML = (strong.length ? `<div class="sub">${strong.length === 1 ? 'Best match' : 'Matches'} for "${esc(q)}"</div><div class="grid">${strong.map((m, i) => tile(m.id, i === 0)).join('')}</div>` : `<p class="hint">No close match for "${esc(q)}". Try other details: a place, an animal, what someone was doing, or words you heard or read.</p>`)
    + (rest.length ? `<div class="sub">Other reels you watched</div><div class="grid">${rest.map(id => tile(id, false)).join('')}</div>` : '');
  $('w-results').querySelectorAll('.tile').forEach(t => t.addEventListener('click', () => openViewer(t.dataset.id, { query: q, rank: results.indexOf(t.dataset.id) + 1 })));
}
$('search-form').addEventListener('submit', e => { e.preventDefault(); const q = $('query').value.trim(); if (!q) return; topQuery = q; log('top_search', { q }); $('query').blur(); renderSearch(); });
$('query').addEventListener('input', () => { $('clear-q').hidden = !$('query').value; });
$('clear-q').addEventListener('click', () => { $('query').value = ''; $('clear-q').hidden = true; $('query').focus(); });
$('s-back').addEventListener('click', () => { topQuery = ''; $('query').value = ''; $('clear-q').hidden = true; renderSearch(); });
$('s-tabs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { sTab = b.dataset.st; log('search_tab', { tab: sTab }); renderSearch(); }));

/* ---------- viewer: a reel opened from Search, then keep scrolling to new reels ---------- */
let viewerCtx = null, vOrder = [], vActive = -1, vGen = 0, askState = 'none';
const vStage = $('viewer-stage');
const vio = new IntersectionObserver(es => {
  es.forEach(e => { if (e.isIntersecting && e.intersectionRatio >= 0.6) vActivate(+e.target.dataset.i); });
}, { root: vStage, threshold: [0.6] });
function vExtend() {
  const seen = new Set(vOrder);
  const next = shuffle(reels.map(r => r.id).filter(id => !seen.has(id)));
  const fresh = next.length ? next : shuffle(reels.map(r => r.id).filter(id => id !== vOrder[vOrder.length - 1]));
  const start = vOrder.length, add = fresh.slice(0, 20); vOrder.push(...add);
  add.forEach((id, k) => { const el = slideEl(byId.get(id), start + k); vStage.appendChild(el); vio.observe(el); });
}
function vActivate(i) {
  if (i === vActive || $('viewer').hidden) return;
  vActive = i; vGen++; const g = vGen;
  const id = vOrder[i], slide = vStage.querySelector(`.slide[data-i="${i}"]`);
  if (!slide) return;
  if (i > vOrder.length - 5) vExtend();
  viewerVideo.pause();
  slide.querySelector('.paused-ind')?.remove();
  slide.insertBefore(viewerVideo, slide.querySelector('.shade'));
  viewerVideo.dataset.id = id; Object.assign(viewSt, { watched: 0, last: null, counted: false, bar: slide.querySelector('.bar i') });
  viewSt.bar.style.width = '0';
  // the "is this the one?" card belongs to the reel that was opened from Search
  $('ask').hidden = !(i === 0 && askState === 'open');
  if (i > 0) viewerCtx = null; else viewerCtx = vFirstCtx;
  want([vOrder[i], vOrder[i + 1], vOrder[i + 2], vOrder[i + 3]].filter(Boolean));
  if (blobs.has(id)) { viewerVideo.src = blobs.get(id); play(viewerVideo); return; }
  const spin = document.createElement('div'); spin.className = 'spinner'; slide.appendChild(spin);
  srcFor(id).then(src => { spin.remove(); if (g !== vGen) return; viewerVideo.src = src; play(viewerVideo); });
}
let vFirstCtx = null;
function openViewer(id, ctx) {
  viewerCtx = ctx; vFirstCtx = ctx;
  video.pause();
  vio.disconnect(); vStage.innerHTML = ''; vStage.scrollTop = 0;
  vOrder = [id]; vActive = -1;
  const first = slideEl(byId.get(id), 0); vStage.appendChild(first);
  vExtend(); vio.observe(first);
  $('viewer-title').textContent = 'Reels';
  const ask = $('ask');
  if (ctx && ctx.query) {
    askState = 'open';
    ask.innerHTML = `<span>Is this the Reel you were looking for?</span><button type="button" id="a-no">No</button><button type="button" id="a-yes" class="yes">This is the one</button>`;
    $('a-yes').onclick = () => { log('found', { q: ctx.query, id, rank: ctx.rank }); askState = 'done'; ask.innerHTML = `<span>${ico('sparkle')} Great, glad you found it! Swipe up for more Reels</span>`; setTimeout(() => { ask.hidden = true; }, 2200); };
    $('a-no').onclick = () => { log('not_it', { q: ctx.query, id, rank: ctx.rank }); askState = 'done'; closeViewer(); toast('Try another one, or describe it differently'); };
  } else askState = 'none';
  ask.hidden = true;
  $('viewer').hidden = false;
  log('open', { id, from: ctx && ctx.query ? 'search' : 'browse', q: ctx?.query, rank: ctx?.rank });
  vActivate(0);
}
function closeViewer() { vGen++; vio.disconnect(); viewerVideo.pause(); viewerVideo.removeAttribute('src'); viewerVideo.load(); viewerVideo.dataset.id = ''; $('viewer').hidden = true; vActive = -1; if (tab === 'search' && sTab === 'watched' && watchedQuery) runWatched(true); }
$('viewer-close').addEventListener('click', closeViewer);

/* ---------- boot ---------- */
async function boot() {
  try {
    const data = await (await fetch('reels.json')).json();
    reels = data.reels;
    reels.forEach(r => byId.set(r.id, r));
    index = ReelSearch.build(reels, data.concepts || []);
    extend();
    want(order.slice(0, 3));
    await srcFor(order[0]);
    $('start-status').textContent = `${reels.length} reels ready`;
  } catch (e) {
    $('start-status').textContent = 'Could not load reels. Check the connection and reload.';
    console.error(e);
  }
}
$('start-btn').addEventListener('click', () => {
  if (!reels.length) return;
  started = true;
  $('start').hidden = true; $('feed').hidden = false; $('tabs').hidden = false;
  // unlock sound for the second player inside this tap
  viewerVideo.muted = true; viewerVideo.play().catch(() => {});
  log('start');
  activate(0);
});
boot();
}
