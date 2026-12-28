'use strict';
const $ = (id) => document.getElementById(id);
const CATEGORIES = { all: '전체', essay: '에세이', tax: '절세', policy: '정책', asset: '새자산', mindset: '원리' };
const STORAGE_KEY = 'money-master-saved';
const DATA_URL = new URL('./data/insights.json', location.href).href;
const CACHE_NAME = 'money-master-v15';   // sw.js의 CACHE와 같은 이름(다르면 기사 자료가 두 벌 저장된다)
const DISCLAIMER = '교육·정보 목적이며 투자·세무 자문이 아닙니다. 세법은 수시로 바뀌니 시행 전 국세청·전문가로 확인하세요.';
let threads = [], items = [], category = 'all', savedOnly = false, currentItem = null, installPrompt = null;
let saved = new Set(), triggerElement = null, touchStart = null;
let authorFilter = '';
// A reload starts on the feed, without leaving a stale detail history entry.
if (history.state?.moneyMasterDetail) {
  const state = { ...history.state }; delete state.moneyMasterDetail;
  history.replaceState(state, '', location.href);
}
try {
  const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  if (Array.isArray(stored)) saved = new Set(stored.map(String));
} catch { /* Saving remains available for this session. */ }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function safeURL(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, location.href);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
// 해설 본문에 섞여 나온 내부 기사 번호 "(d6aa1c654a9d)"는 지운다.
const ID_REF = /\s*[([]\s*(?:id\s*:?\s*)?[0-9a-f]{12}(?:\s*[,·/]\s*(?:id\s*:?\s*)?[0-9a-f]{12})*\s*[)\]]/g;
function textValue(value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value).replace(ID_REF, '').trim();
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join('\n');
  return '';
}
// 긴 글은 두 문장씩 끊어 문단으로 나눈다.
function paragraphs(value) {
  return textValue(value).split(/\n+/).flatMap((block) => {
    const sentences = block.split(/(?<=[가-힣)'"’”][.?!]['"’”]?)\s+/).filter(Boolean), out = [];
    if (sentences.length <= 3) return sentences.length ? [sentences.join(' ')] : [];
    for (let i = 0; i < sentences.length; i += 2) out.push(sentences.slice(i, i + 2).join(' '));
    return out;
  });
}
function categoryName(item) { return CATEGORIES[item.category] || '돈 이야기'; }
function sourceName(item) {
  return textValue(item.source) || (Array.isArray(item.sources) && textValue(item.sources[0]?.name)) || '돈의 달인';
}
function authorName(item) { return textValue(item.author) || '필자 미상'; }
function essayByline(item) { const a = authorName(item), s = sourceName(item); return s && !a.includes(s) && !s.includes(a) ? `${a} · ${s}` : a; }
function displayTitle(item) { return item.category === 'essay' ? textValue(item.title_ko) || item.title : item.title; }
function dateObject(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}
function dateLabel(value) {
  const date = dateObject(value);
  if (!date) return '날짜 미상';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  if (date.getTime() === today.getTime()) return '오늘';
  if (date.getTime() === yesterday.getTime()) return '어제';
  return `${date.getFullYear() === today.getFullYear() ? '' : `${date.getFullYear()}년 `}${date.getMonth() + 1}월 ${date.getDate()}일`;
}
function dividerLabel(value) {
  const date = dateObject(value), label = dateLabel(value);
  if (!date) return label;
  const day = `${date.getMonth() + 1}월 ${date.getDate()}일`, week = date.toLocaleDateString('ko-KR', { weekday: 'long' });
  return label === '오늘' || label === '어제' ? `${label}, ${day} ${week}` : `${label} ${week}`;
}
function syncSaved() {
  $('saved-badge').textContent = String(saved.size);
  $('saved-badge').hidden = saved.size === 0;
  $('saved-toggle').setAttribute('aria-pressed', String(savedOnly));
  $('saved-toggle').setAttribute('aria-label', `저장 ${saved.size}개, ${savedOnly ? '전체 기사 보기' : '저장한 기사만 보기'}`);
  document.querySelectorAll('[data-save]').forEach((button) => {
    const active = saved.has(button.dataset.save);
    button.setAttribute('aria-pressed', String(active)); button.textContent = active ? '저장됨' : '저장';
    button.setAttribute('aria-label', `${active ? '저장 해제' : '기사 저장'}: ${button.dataset.title}`);
  });
  if (currentItem) {
    const active = saved.has(currentItem.id);
    $('detail-save').setAttribute('aria-pressed', String(active)); $('detail-save').textContent = active ? '저장됨' : '저장';
    $('detail-save').setAttribute('aria-label', active ? '기사 저장 해제' : '기사 저장');
  }
}
function toggleSave(item) {
  if (saved.has(item.id)) saved.delete(item.id); else saved.add(item.id);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved])); }
  catch { $('status').textContent = '브라우저 저장이 제한되어 이번 이용 중에만 저장됩니다.'; $('status').hidden = false; }
  if (savedOnly) renderFeed();
  syncSaved();
}
// kind: 'lead' 머리기사(큰 사진·한 줄 설명), 'half' 두 칸 기사(글만), '' 보통 줄
/* 목록의 작은 그림(84px)은 원본 대신 작은 판을 받는다(네이버 블로그·서브스택만 주소로 크기를 고를 수 있음) */
function smallImage(url) {
  if (/^https:\/\/blogthumb\.pstatic\.net\//.test(url)) return url.replace(/\?type=s3$/, '?type=s2');
  if (/^https:\/\/substackcdn\.com\/image\/fetch\//.test(url)) return url.replace(/([,/])w_\d+/, '$1w_320');
  return url;
}
function makeRow(item, kind = '') {
  const title = displayTitle(item);
  const imageURL = kind === 'half' ? null : safeURL(item.image);
  const row = el('article', `feed-row ${kind}${imageURL ? ' has-image' : ''}`);
  const open = el('button', 'article-open'); open.type = 'button';
  open.setAttribute('aria-label', `${title}, 상세 보기`);
  open.append(el('h3', 'article-title', title));
  if (kind === 'lead' && textValue(item.oneliner)) open.append(el('span', 'article-oneliner', textValue(item.oneliner)));
  open.addEventListener('click', () => openDetail(item, open));
  row.append(open);
  if (imageURL) {
    const thumbButton = el('button', 'thumbnail-button'); thumbButton.type = 'button';
    thumbButton.setAttribute('aria-label', `${title}, 상세 보기`);
    const img = el('img', 'thumbnail'); img.alt = ''; img.loading = kind ? 'eager' : 'lazy'; img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => { thumbButton.remove(); row.classList.remove('has-image'); }, { once: true });
    // 작은 사진을 머리기사 폭으로 늘리면 흐려지므로 보통 줄처럼 옆에 둔다.
    if (kind) img.addEventListener('load', () => row.classList.toggle('small-image', img.naturalWidth < 480), { once: true });
    // 빙 뉴스 사진 주소는 320px로 잘려 있어 머리기사만 자르지 않은 원본(700px 안팎)을 받는다.
    img.src = kind && /^https:\/\/www\.bing\.com\/th\?/.test(imageURL) ? imageURL.replace(/&w=.*$/, '&w=960&c=0') : kind ? imageURL : smallImage(imageURL);
    thumbButton.append(img); thumbButton.addEventListener('click', () => openDetail(item, thumbButton)); row.append(thumbButton);
  }
  const foot = el('div', 'row-foot');
  const save = el('button', 'save-button', '저장'); save.type = 'button'; save.dataset.save = item.id; save.dataset.title = title;
  save.addEventListener('click', () => toggleSave(item));
  const source = item.category === 'essay' && kind !== 'half' ? essayByline(item) : sourceName(item);
  foot.append(el('span', 'article-meta', [source, category === 'all' && kind !== 'half' ? categoryName(item) : '', kind ? dateLabel(item.date) : ''].filter(Boolean).join(' · ')), save);
  row.append(foot);
  row.addEventListener('click', (event) => {
    if (!event.target.closest('button')) openDetail(item, open);
  });
  return row;
}
// 머리기사: 최근 기사 가운데 사진 있는 절세·정책 글, 없으면 사진 있는 글, 그것도 없으면 맨 앞 글
function pickLead(list) {
  const recent = list.slice(0, 16);
  return recent.find((item) => ['tax', 'policy'].includes(item.category) && safeURL(item.image)) || recent.find((item) => safeURL(item.image)) || list[0];
}
function makeThreads() {
  const box = el('section', 'threads');
  box.append(el('h2', 'threads-title', '묶어 읽기'));
  threads.forEach((t) => {
    const d = el('details', 'thread'), body = el('div', 'thread-body');
    paragraphs(t.thesis).forEach((text) => body.append(el('p', '', text)));
    [['생각해 볼 점', t.question], ['이번 주에 해 볼 일', t.action], ['지켜볼 것', t.watch]].forEach(([name, value]) => {
      if (textValue(value)) body.append(el('h3', '', name), el('p', '', textValue(value)));
    });
    const related = (t.ids || []).map((id) => items.find((x) => x.id === id)).filter(Boolean);
    if (related.length) body.append(el('h3', '', '관련 기사'));
    related.forEach((item) => {
      const b = el('button', 'thread-item', displayTitle(item)); b.type = 'button'; b.addEventListener('click', () => openDetail(item, b)); body.append(b);
    });
    d.append(el('summary', '', textValue(t.title)), body); box.append(d);
  });
  return box;
}
// 600개를 한꺼번에 그리면 느려서 40개씩, 목록 끝이 가까워지면 이어 그린다.
const PAGE = 40;
let moreObserver = null;
function appendRows(rows, start, lastDate, showThreads) {
  const fragment = document.createDocumentFragment(), end = Math.min(rows.length, start + PAGE);
  for (let index = start; index < end; index += 1) {
    const item = rows[index];
    if (showThreads && index === 3) fragment.append(makeThreads());
    if (item.date !== lastDate) { fragment.append(el('h2', 'date-divider', dividerLabel(item.date))); lastDate = item.date; }
    fragment.append(makeRow(item));
  }
  $('feed').append(fragment); syncSaved();
  if (end >= rows.length) return;
  const mark = el('div', 'feed-more'); mark.setAttribute('aria-hidden', 'true'); mark.style.height = '1px'; $('feed').append(mark);
  moreObserver = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    moreObserver.disconnect(); mark.remove(); appendRows(rows, end, lastDate, showThreads);
  }, { rootMargin: '1500px' });
  moreObserver.observe(mark);
}
function renderFeed() {
  moreObserver?.disconnect();
  syncAuthorChips();
  const query = $('query').value.trim().toLocaleLowerCase('ko');
  const visible = items.filter((item) => item.category !== 'world' && (category === 'all' || category === item.category)
    && (category !== 'essay' || !authorFilter || authorName(item) === authorFilter)
    && (!savedOnly || saved.has(item.id))
    && (!query || [item.title, item.title_ko, item.author, item.oneliner, item.summary].map(textValue).join(' ').toLocaleLowerCase('ko').includes(query)));
  $('feed-label').textContent = `${savedOnly ? '저장한 기사' : '전체 기사'}${category !== 'all' ? ` · ${CATEGORIES[category]}` : ''}${query ? ' · 검색 결과' : ''}`;
  $('count').textContent = `${visible.length}개`;
  $('feed-summary').hidden = !savedOnly && !query;
  const fragment = document.createDocumentFragment();
  let lastDate = null, rows = visible;
  if (!query && !savedOnly && visible.length > 2) {
    const lead = pickLead(visible); rows = visible.filter((item) => item !== lead);
    const pair = el('div', 'pair'); pair.append(...rows.slice(0, 2).map((item) => makeRow(item, 'half')));
    fragment.append(makeRow(lead, 'lead'), pair); lastDate = rows[1].date; rows = rows.slice(2);
  }
  const showThreads = category === 'all' && !query && !savedOnly && threads.length;
  if (showThreads && rows.length < 3) fragment.append(makeThreads());
  if (!visible.length) {
    const empty = el('div', 'empty');
    empty.append(el('p', '', savedOnly ? '저장한 기사가 없습니다.' : '표시할 기사가 없습니다.'), el('p', '', savedOnly ? '기사 아래 저장을 누르면 여기에 모입니다.' : '검색어나 카테고리를 바꿔보세요.'));
    if (category !== 'all' || query || savedOnly) {
      const reset = el('button', '', '전체 기사 보기'); reset.type = 'button';
      reset.addEventListener('click', () => { category = 'all'; authorFilter = ''; savedOnly = false; $('query').value = ''; syncChips(); renderFeed(); }); empty.append(reset);
    }
    fragment.append(empty);
  }
  $('feed').replaceChildren(fragment); appendRows(rows, 0, lastDate, showThreads);
}
function syncChips() {
  document.querySelectorAll('[data-category]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.category === category)));
}
function syncAuthorChips() {
  const bar = $('authors'); bar.hidden = category !== 'essay';
  if (bar.hidden) return;
  const names = [...new Set(items.filter((item) => item.category === 'essay').map(authorName))];
  if (authorFilter && !names.includes(authorFilter)) authorFilter = '';
  const labels = ['전체 필자', ...names];
  const values = ['', ...names];
  // Keep focused chips and the horizontal scroll position while filtering.
  if (bar.children.length !== labels.length || values.some((value, index) => bar.children[index]?.dataset.author !== value)) {
    bar.replaceChildren(...labels.map((label, index) => {
      const button = el('button', 'chip author-chip', label); button.type = 'button'; button.dataset.author = values[index];
      button.addEventListener('click', () => { authorFilter = button.dataset.author; renderFeed(); }); return button;
    }));
  }
  [...bar.children].forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.author === authorFilter)));
}
Object.entries(CATEGORIES).forEach(([key, label]) => {
  const button = el('button', 'chip', label); button.type = 'button'; button.dataset.category = key;
  button.setAttribute('aria-pressed', String(key === category));
  button.addEventListener('click', () => { if (category !== key) authorFilter = ''; category = key; syncChips(); renderFeed(); }); $('categories').append(button);
});
// 피드를 좌우로 밀면 분류가 옆 칸으로 이동 (칩 줄·상세 시트·검색창에서 시작한 터치는 제외)
// 안드로이드가 터치를 스크롤로 가로채 touchcancel이 와도 마지막 위치로 판정한다.
(() => {
  const keys = Object.keys(CATEGORIES); let sx = null, sy = 0, lx = 0, ly = 0, done = false;
  const go = () => {
    if (sx === null || done) return; done = true;
    const dx = lx - sx, dy = ly - sy; sx = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
    const next = keys.indexOf(category) + (dx < 0 ? 1 : -1);
    if (next < 0 || next >= keys.length) return;
    authorFilter = ''; category = keys[next]; syncChips(); renderFeed();
    document.querySelector(`[data-category="${category}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    $('feed').animate([{ opacity: 0.4, transform: `translateX(${dx < 0 ? 24 : -24}px)` }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
  };
  document.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1 || event.target.closest('#categories, #authors, #detail-sheet, input')) { sx = null; return; }
    sx = lx = event.touches[0].clientX; sy = ly = event.touches[0].clientY; done = false;
  }, { passive: true });
  document.addEventListener('touchmove', (event) => {
    if (sx === null) return; lx = event.touches[0].clientX; ly = event.touches[0].clientY;
  }, { passive: true });
  document.addEventListener('touchend', (event) => { if (sx !== null) { lx = event.changedTouches[0].clientX; ly = event.changedTouches[0].clientY; } go(); }, { passive: true });
  document.addEventListener('touchcancel', go, { passive: true });
})();
function section(title, value, className = '') {
  const text = textValue(value); if (!text) return null;
  const block = el('section', `detail-section ${className}`); if (title) block.append(el('h2', '', title)); paragraphs(value).forEach((part) => block.append(el('p', '', part))); return block;
}
function externalLink(label, url, className = '') {
  const href = safeURL(url); if (!href) return null;
  const link = el('a', className, label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
}
function populateDetail(item) {
  const essay = item.category === 'essay';
  const content = $('detail-content'); content.replaceChildren();
  const title = el('h1', '', displayTitle(item)); title.id = 'detail-title'; content.append(title);
  if (essay && textValue(item.title) !== displayTitle(item)) content.append(el('p', 'detail-original-title', item.title));
  content.append(el('p', 'detail-meta', `${essay ? essayByline(item) : sourceName(item)} · ${dateLabel(item.date)}`));
  if (textValue(item.oneliner)) content.append(el('p', 'detail-lead', textValue(item.oneliner)));
  const appendSection = (name, value, className) => { const block = section(name, value, className); if (block) content.append(block); };
  const listSection = (name, className, values) => {
    if (!values.length) return;
    const block = el('section', 'detail-section'); block.append(el('h2', '', name));
    const list = el('ol', className); values.forEach((value) => list.append(el('li', '', value)));
    block.append(list); content.append(block);
  };
  const steps = (Array.isArray(item.steps) ? item.steps : [item.steps || item.apply]).map(textValue).filter(Boolean)
    .map((step) => step.replace(/^\s*\d+\s*(?:단계\s*[:：.]|[.)])\s*/, ''));
  appendSection('', item.summary);
  if (essay) {
    listSection('글의 요점', 'ideas-list', (Array.isArray(item.facts) ? item.facts : [item.facts])
      .map((fact) => (fact ? textValue(fact) || textValue(fact.value) || textValue(fact.label) : '')).filter(Boolean));
    appendSection('글에 나온 사례', item.example);
    appendSection('해설', item.insight);
    listSection('생각해 볼 점', 'steps-list', steps);
    appendSection('필자', item.when);
  } else {
    if (Array.isArray(item.facts) && item.facts.some((fact) => fact && (textValue(fact.label) || textValue(fact.value)))) {
      const block = el('section', 'detail-section'); block.append(el('h2', '', '주요 수치와 조건'));
      const table = el('table', 'facts-table'); const body = el('tbody');
      item.facts.forEach((fact) => {
        if (!fact || (!textValue(fact.label) && !textValue(fact.value))) return;
        const row = el('tr'); const label = el('th', '', textValue(fact.label)); label.scope = 'row';
        row.append(label, el('td', '', textValue(fact.value))); body.append(row);
      }); table.append(body); block.append(table); content.append(block);
    }
    appendSection('누구에게 해당되나', item.who);
    appendSection('언제', item.when);
    listSection('할 일', 'steps-list', steps);
    appendSection('계산해 보면', item.example);
    appendSection('해설', item.insight);
  }
  appendSection('주의할 점', item.caution);
  const extra = [['흔한 오해', item.twist], ['함께 볼 이야기', item.connect], ['상황에 맞춰 보면', item.scenario], [essay ? '이런 분께' : '', essay ? item.who : '']]
    .map(([name, value]) => section(name, value)).filter(Boolean);
  if (extra.length) { const more = el('details', 'more'); more.append(el('summary', '', '더 읽기'), ...extra); content.append(more); }
  const original = externalLink(essay && item.lang !== 'ko' ? '원문 읽기 (영어)' : '원문 읽기', item.url, 'primary-button'); if (original) content.append(original);
  if (Array.isArray(item.sources)) {
    const links = item.sources.map((source) => source && safeURL(source.url) !== safeURL(item.url) && externalLink(textValue(source.name) || '출처 보기', source.url)).filter(Boolean);
    if (links.length) {
      const block = el('section', 'detail-section'); block.append(el('h2', '', '출처')); const list = el('ul', 'sources-list');
      links.forEach((link) => { const li = el('li'); li.append(link); list.append(li); }); block.append(list); content.append(block);
    }
  }
  content.append(el('p', 'detail-disclaimer', DISCLAIMER));
}
function openDetail(item, trigger) {
  currentItem = item; triggerElement = trigger; populateDetail(item); syncSaved();
  history.pushState({ moneyMasterDetail: item.id }, '', location.href);
  $('detail-sheet').showModal(); document.body.classList.add('sheet-open'); $('detail-scroll').scrollTop = 0; $('detail-back').focus();
}
function hideDetail() {
  if (!$('detail-sheet').open) return;
  $('detail-sheet').close(); document.body.classList.remove('sheet-open'); currentItem = null;
  if (triggerElement?.isConnected) triggerElement.focus({ preventScroll: true }); else $('saved-toggle').focus({ preventScroll: true });
}
function closeDetail() {
  if (!$('detail-sheet').open) return;
  if (history.state?.moneyMasterDetail) history.back(); else hideDetail();
}
window.addEventListener('popstate', (event) => {
  const item = items.find((candidate) => candidate.id === event.state?.moneyMasterDetail);
  if (!item) { hideDetail(); return; }
  currentItem = item; populateDetail(item); syncSaved();
  if (!$('detail-sheet').open) $('detail-sheet').showModal();
  document.body.classList.add('sheet-open'); $('detail-scroll').scrollTop = 0;
});
$('detail-back').addEventListener('click', closeDetail);
$('detail-sheet').addEventListener('cancel', (event) => { event.preventDefault(); closeDetail(); });
$('detail-save').addEventListener('click', () => { if (currentItem) toggleSave(currentItem); });
// A downward swipe at the top or on the toolbar dismisses the sheet.
$('detail-sheet').addEventListener('touchstart', (event) => {
  const touch = event.touches[0];
  touchStart = event.touches.length === 1 && (event.target.closest('#detail-toolbar') || $('detail-scroll').scrollTop <= 0)
    ? { x: touch.clientX, y: touch.clientY } : null;
}, { passive: true });
$('detail-sheet').addEventListener('touchmove', (event) => {
  if (!touchStart || event.touches.length !== 1) return;
  const touch = event.touches[0];
  if (touch.clientY - touchStart.y > 14 && Math.abs(touch.clientX - touchStart.x) < 50) event.preventDefault();
}, { passive: false });
$('detail-sheet').addEventListener('touchend', (event) => {
  if (!touchStart) return;
  const touch = event.changedTouches[0];
  if (touch.clientY - touchStart.y > 90 && Math.abs(touch.clientX - touchStart.x) < 70) closeDetail();
  touchStart = null;
}, { passive: true });
$('detail-sheet').addEventListener('touchcancel', () => { touchStart = null; });
$('search-toggle').addEventListener('click', () => {
  const open = $('search-panel').hidden; $('search-panel').hidden = !open;
  $('search-toggle').setAttribute('aria-expanded', String(open)); $('search-toggle').setAttribute('aria-label', open ? '검색창 닫기' : '검색창 열기');
  if (open) $('query').focus(); else { $('query').value = ''; renderFeed(); }
});
$('query').addEventListener('input', renderFeed);
$('search-clear').addEventListener('click', () => { $('query').value = ''; renderFeed(); $('query').focus(); });
$('saved-toggle').addEventListener('click', () => { savedOnly = !savedOnly; renderFeed(); });
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  try { const value = JSON.parse(event.newValue || '[]'); saved = new Set(Array.isArray(value) ? value.map(String) : []); renderFeed(); } catch { /* Ignore invalid storage. */ }
});
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function syncInstall() { $('install-button').hidden = standalone(); }
window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); installPrompt = event; syncInstall(); });
window.addEventListener('appinstalled', () => { installPrompt = null; $('install-button').hidden = true; });
matchMedia('(display-mode: standalone)').addEventListener('change', syncInstall);
$('install-button').addEventListener('click', async () => {
  if (!installPrompt) { $('install-sheet').showModal(); return; }
  const prompt = installPrompt; installPrompt = null;
  try { await prompt.prompt(); await prompt.userChoice; } catch { $('install-sheet').showModal(); }
  syncInstall();
});
$('install-sheet').setAttribute('closedby', 'any');
if (!('closedBy' in HTMLDialogElement.prototype)) $('install-sheet').addEventListener('click', (event) => {
  if (event.target !== $('install-sheet')) return;
  const box = $('install-sheet').getBoundingClientRect();
  if (event.clientY < box.top || event.clientX < box.left || event.clientX > box.right) $('install-sheet').close();
});
function readItems(data) {
  const list = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(list)) throw new Error('Invalid data');
  const ids = new Set();
  return list.filter((item) => item && typeof item === 'object' && item.id != null && textValue(item.title))
    .map((item) => ({ ...item, id: String(item.id), title: textValue(item.title), date: dateObject(item.date) ? item.date : '' }))
    .filter((item) => { if (ids.has(item.id)) return false; ids.add(item.id); return true; })
    .sort((a, b) => b.date.localeCompare(a.date));
}
async function loadData() {
  let offline = false;
  try {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 10000);
    let response;
    try { response = await fetch(DATA_URL, { cache: 'no-store', signal: controller.signal }); }
    finally { clearTimeout(timer); }
    if (!response.ok) throw new Error('Network response');
    { const j = await response.clone().json(); items = readItems(j); threads = Array.isArray(j?.threads?.items) ? j.threads.items : []; }
    offline = response.headers.get('X-Money-Master-Cache') === '1';
    if ('caches' in window && !offline) {
      try { const cache = await caches.open(CACHE_NAME); await cache.put(DATA_URL, response); } catch { /* Caching is optional. */ }
    }
  } catch {
    try {
      const cached = 'caches' in window ? await caches.match(DATA_URL) : null;
      if (!cached) throw new Error('No cache');
      { const j = await cached.json(); items = readItems(j); threads = Array.isArray(j?.threads?.items) ? j.threads.items : []; offline = true; }
    } catch {
      $('status').replaceChildren(document.createTextNode('기사를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요. '));
      const retry = el('button', '', '다시 시도'); retry.type = 'button'; retry.addEventListener('click', () => { $('status').textContent = '기사를 불러오는 중입니다…'; loadData(); }); $('status').append(retry);
      $('status').hidden = false; renderFeed(); return;
    }
  }
  $('status').textContent = offline ? '오프라인 · 마지막으로 저장된 기사를 보여드립니다.' : '';
  $('status').hidden = !offline; renderFeed();
}
$('today').textContent = new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
syncSaved(); syncInstall(); loadData();
if ('serviceWorker' in navigator && ['https:', 'http:'].includes(location.protocol)) {
  const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('./sw.js').catch(() => { /* The feed works without installation. */ });
}
