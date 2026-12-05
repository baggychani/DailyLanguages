// 단어 선택 · 메모 칸(칩 편집기) · 끌어다 넣기
import { chipHTML, chipMarkup, chipLabel, bulHTML, arrHTML, cfxHTML, esc } from './shared.js';
import { BOOT_LANG } from './boot.js';
import { langOf } from './lang.js';
import { drawBand } from './marks.js';
import { $, $$ } from './dom.js';


const FORMATS = [
  ['bold', '굵게 (Ctrl+B)', '<b>B</b>'],
  ['italic', '기울임 (Ctrl+I)', '<i>I</i>'],
  ['underline', '밑줄 (Ctrl+U)', '<u>U</u>'],
  ['highlight', '형광펜 (Ctrl+Shift+H)', '<mark>형광펜</mark>'],
  ['bullet', '현재 줄 글머리', '• 목록'],
];

export function memoToolbarHTML() {
  return `<div class="note-tools"><div class="memo-formats" role="group" aria-label="메모 서식">${FORMATS.map(([cmd, label, html]) =>
    `<button type="button" data-format="${cmd}" title="${label}" aria-label="${label}" aria-pressed="false">${html}</button>`).join('')}</div></div>`;
}

function selectionIn(note) {
  const sel = getSelection();
  if (!sel.rangeCount || !note.contains(sel.anchorNode) || !note.contains(sel.focusNode)) return null;
  return sel.getRangeAt(0);
}

// 입력·붙여넣기의 BR, 개행, 문단을 줄 경계로 쓴다. 글머리 안은 같은 항목이다.
function noteLineRanges(note) {
  const lines = [];
  const next = document.createRange();
  next.selectNodeContents(note);
  const append = (end, endOffset, start, startOffset) => {
    const line = next.cloneRange();
    line.setEnd(end, endOffset);
    lines.push(line);
    next.setStart(start, startOffset);
  };
  const visit = (parent) => [...parent.childNodes].forEach((node, index) => {
    if (node.nodeType === Node.TEXT_NODE) {
      for (let i = node.data.indexOf('\n'); i >= 0; i = node.data.indexOf('\n', i + 1)) append(node, i, node, i + 1);
    } else if (node.nodeName === 'BR') {
      append(parent, index, parent, index + 1);
    } else if (node.nodeType === Node.ELEMENT_NODE && !node.matches('.li, [contenteditable="false"]')) {
      const block = node.matches('div, p');
      if (block) append(parent, index, node, 0);
      visit(node);
      if (block) append(node, node.childNodes.length, parent, index + 1);
    }
  });
  visit(note);
  lines.push(next);
  return lines;
}

function toggleBullet(note) {
  const caret = selectionIn(note);
  if (!caret) return;
  const bullet = liOf(note);
  const line = bullet ? document.createRange() : noteLineRanges(note).find((range) => range.comparePoint(caret.startContainer, caret.startOffset) === 0);
  if (!line) return;
  if (bullet) line.selectNode(bullet);
  const box = document.createElement('div');
  box.append(line.cloneContents());
  const previous = box.querySelector('.li');
  let html;
  if (previous) {
    previous.querySelector('.bul')?.remove();
    html = previous.innerHTML || ZW;
  } else {
    html = `<span class="li" data-new-bullet>${bulHTML}${box.innerHTML || ZW}</span>`;
  }
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(line);
  document.execCommand('insertHTML', false, html);
  const inserted = note.querySelector('[data-new-bullet]');
  if (inserted) {
    inserted.removeAttribute('data-new-bullet');
    const range = document.createRange();
    range.selectNodeContents(inserted);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function syncFormats(note) {
  const toolbar = note.closest('.note-wrap')?.querySelector('.memo-formats');
  if (!toolbar || !selectionIn(note)) return;
  const anchor = getSelection().anchorNode;
  const element = anchor.nodeType === Node.ELEMENT_NODE ? anchor : anchor.parentElement;
  $$('[data-format]', toolbar).forEach((button) => {
    const cmd = button.dataset.format;
    const pressed = cmd === 'highlight' ? !!element.closest('mark') : cmd === 'bullet' ? !!liOf(note) : document.queryCommandState(cmd);
    button.setAttribute('aria-pressed', String(pressed));
  });
}

function applyFormat(note, cmd) {
  if (cmd === 'highlight') toggleMark(note);
  else if (cmd === 'bullet') toggleBullet(note);
  else document.execCommand(cmd);
  syncFormats(note);
}

// ───────────────────────── 형광펜 (메모 글씨): 선택 부분을 <mark>로 감싸거나, 이미 형광펜 안이면 풂
function toggleMark(note) {
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  const anc = r.commonAncestorContainer;
  const mk = (anc.nodeType === 1 ? anc : anc.parentElement)?.closest('mark');
  if (mk && note.contains(mk)) { mk.replaceWith(...mk.childNodes); note.dispatchEvent(new Event('input', { bubbles: true })); return; }
  if (r.collapsed) return;
  const box = document.createElement('div');
  box.appendChild(r.cloneContents());
  document.execCommand('insertHTML', false, `<mark>${box.innerHTML}</mark>`);
}

// ───────────────────────── 자동 서식 (쓰는 중): 줄 맨 앞 "- " → •, -> <- => → 화살표, cf. ex. → 강조
// 바뀐 바로 뒤에 Backspace를 누르면 쓴 글자 그대로 되돌림 (Ctrl+Z도 됨)
let lastAuto = null; // { el, literal }
function lineStartAt(node, i) {
  if (i > 0) return node.nodeValue[i - 1] === '\n';
  const p = node.previousSibling;
  return !p || p.nodeName === 'BR' || (p.nodeType === 3 && p.nodeValue.endsWith('\n'));
}
function autoFormat(note, e) {
  if (e.inputType !== 'insertText' || e.isComposing || !e.data) return;
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const node = sel.anchorNode, off = sel.anchorOffset;
  if (node?.nodeType !== 3 || !note.contains(node)) return;
  const t = node.nodeValue.slice(0, off);
  const before = (n) => t[t.length - n - 1] ?? ''; // 바꿀 글자 바로 앞 글자
  let literal = '', html = '';
  if (e.data === ' ' && t.endsWith('- ') && lineStartAt(node, off - 2) && !node.parentElement.closest('.li')) { makeBullet(note, node, off); return; }
  if (/^[>-]$/.test(e.data) && /(?:->|=>|<-)$/.test(t) && before(2) !== '\\') { literal = t.slice(-2); html = arrHTML(literal); }
  else if (e.data === '.' && /(?:cf|ex)\.$/i.test(t) && !/[A-Za-z0-9\\]/.test(before(3))) { literal = t.slice(-3); html = cfxHTML(literal); }
  if (!html) return;
  const r = document.createRange();
  r.setStart(node, off - literal.length);
  r.setEnd(node, off);
  sel.removeAllRanges();
  sel.addRange(r);
  document.execCommand('insertHTML', false, html.replace('<span ', '<span data-auto="1" '));
  const el = note.querySelector('[data-auto]');
  el?.removeAttribute('data-auto');
  if (el) caretAfter(el);
  lastAuto = el ? { el, literal } : null;
}

// 칸 안에서 못 고치는 span(→, cf.) 바로 뒤나 글머리 바로 뒤에는 브라우저가 커서를 못 둬서,
// 보이지 않는 글자(\u200B)를 하나 두고 그 뒤에 커서. 저장할 때는 뺌
const ZW = '\u200B';
function caretIn(node, off) {
  const r = document.createRange();
  r.setStart(node, off);
  r.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}
function caretAfter(el) {
  let t = el.nextSibling;
  if (t?.nodeType !== 3) { t = document.createTextNode(ZW); el.after(t); }
  else if (!t.nodeValue.startsWith(ZW)) t.nodeValue = ZW + t.nodeValue;
  caretIn(t, 1);
}
const liOf = (note) => {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const n = sel.getRangeAt(0).startContainer;
  const li = (n.nodeType === 1 ? n : n.parentElement)?.closest('.li');
  return li && note.contains(li) ? li : null;
};
const liBlank = (frag) => !frag.textContent.replace(/[•\u200B\s]/g, '') && !frag.querySelector?.('.mchip');

/** "- " 를 글머리로: 그 줄의 나머지 글까지 .li 하나로 감쌈 */
function makeBullet(note, node, off) {
  const r = document.createRange();
  r.setStart(node, off - 2);
  r.setEnd(node, off);
  r.deleteContents();
  // 줄 끝(다음 줄바꿈)까지 옮겨 담기
  const end = document.createRange();
  end.setStart(node, off - 2);
  let last = node, p = node.parentNode;
  const nl = node.nodeValue.indexOf('\n', off - 2);
  if (nl >= 0) end.setEnd(node, nl);
  else {
    while (last.nextSibling && last.nextSibling.nodeName !== 'BR' && !(last.nextSibling.nodeType === 3 && last.nextSibling.nodeValue.includes('\n'))) last = last.nextSibling;
    const nx = last.nextSibling;
    if (nx?.nodeType === 3) end.setEnd(nx, nx.nodeValue.indexOf('\n'));
    else end.setEndAfter(last);
  }
  const rest = end.extractContents();
  const li = document.createElement('span');
  li.className = 'li';
  li.innerHTML = bulHTML;
  const z = document.createTextNode(ZW);
  li.append(z, rest);
  end.insertNode(li);
  caretIn(z, 1);
  lastAuto = { el: li, literal: '- ' };
  note.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 글머리 안 Enter: 글이 있으면 다음 글머리, 빈 글머리면 글머리 끝내기 */
function listEnter(note) {
  const li = liOf(note);
  if (!li) return false;
  const sel = getSelection(), r = sel.getRangeAt(0);
  if (!r.collapsed) r.deleteContents();
  if (liBlank(li)) {
    const t = document.createTextNode(ZW);
    li.replaceWith(t);
    caretIn(t, 1);
  } else {
    const tail = document.createRange();
    tail.setStart(r.startContainer, r.startOffset);
    tail.setEnd(li, li.childNodes.length);
    const rest = tail.extractContents();
    const nli = document.createElement('span');
    nli.className = 'li';
    nli.innerHTML = bulHTML;
    const z = document.createTextNode(ZW);
    nli.append(z, rest);
    li.after(document.createElement('br'), nli);
    caretIn(z, 1);
  }
  note.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** 글머리 바로 뒤(글 시작)에서 Backspace: 글머리만 빼고 글은 그대로 (방금 바뀐 거면 "- " 로 되돌림) */
function listBackspace(note) {
  const li = liOf(note);
  if (!li) return false;
  const r = getSelection().getRangeAt(0);
  if (!r.collapsed) return false;
  const head = document.createRange();
  head.setStart(li, 0);
  head.setEnd(r.startContainer, r.startOffset);
  if (!liBlank(head.cloneContents())) return false;
  const literal = lastAuto?.el === li ? '- ' : '';
  li.querySelector(':scope > .bul')?.remove();
  const t = document.createTextNode(literal || ZW);
  li.replaceWith(t, ...li.childNodes);
  caretIn(t, t.nodeValue.length);
  lastAuto = null;
  note.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
/** 방금 바뀐 자동 서식 바로 뒤에서 Backspace → 쓴 글자로 되돌림 */
function undoAuto(e) {
  const a = lastAuto;
  lastAuto = null;
  if (e.key !== 'Backspace' || !a?.el.isConnected) return false;
  const sel = getSelection();
  if (!sel.isCollapsed) return false;
  const n = sel.anchorNode, o = sel.anchorOffset;
  const after = (n === a.el.parentNode && n.childNodes[o - 1] === a.el) || (n.nodeType === 3 && o === 0 && n.previousSibling === a.el);
  if (!after) return false;
  e.preventDefault();
  const r = document.createRange();
  r.selectNode(a.el);
  sel.removeAllRanges();
  sel.addRange(r);
  document.execCommand('insertText', false, a.literal);
  return true;
}

// ───────────────────────── 직렬화
const WRAP = { B: '**', STRONG: '**', I: '*', EM: '*', U: '__', MARK: '==' };
export function serializeNote(el) {
  let out = '';
  const walk = (node) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeName === 'BR') out += '\n';
      else if (c.classList?.contains('mchip')) {
        const [sid, idx] = c.dataset.ref.split(':');
        out += chipMarkup(c.dataset.w, sid, idx);
      } else if (c.classList?.contains('bul')) out += '\uE000';
      else if (c.classList?.contains('arr')) out += { '->': '\uE001', '<-': '\uE002', '=>': '\uE003' }[c.dataset.k] || c.textContent;
      else if (c.classList?.contains('cfx')) out += c.textContent.replace(/\./g, '\uE005');
      else if (WRAP[c.nodeName]) {
        // 굵게·기울임·밑줄·형광펜 → 기호. 줄이 바뀌면 줄마다 따로 감쌈
        const at = out.length, k = WRAP[c.nodeName];
        walk(c);
        const inner = out.slice(at);
        out = out.slice(0, at) + inner.split('\n').map((x) => (x.trim() ? k + x + k : x)).join('\n');
      } else {
        if (/^(DIV|P)$/.test(c.nodeName) && out && !out.endsWith('\n')) out += '\n';
        walk(c);
      }
    }
  };
  walk(el);
  // 자동 서식이 아닌 그냥 글자로 쓴 "- " "->" "cf." 는 \ 를 붙여 저장 (다시 열어도 글자 그대로)
  out = out.replace(/(^|\n)- /g, '$1\\- ').replace(/->|<-|=>/g, '\\$&').replace(/(^|[^A-Za-z0-9\\])((?:cf|ex)\.)/gi, '$1\\$2')
    .replace(/\uE000/g, '- ').replace(/\uE001/g, '->').replace(/\uE002/g, '<-').replace(/\uE003/g, '=>').replace(/\uE005/g, '.');
  return out.replace(/\u200B/g, '').replace(/ /g, ' ').replace(/\s+$/, '');
}

const isEmpty = (ed) => !ed.textContent.trim() && !ed.querySelector('.mchip');
export const refreshEmpty = (ed) => ed.classList.toggle('is-empty', isEmpty(ed));

// ───────────────────────── 위치 계산
function endRange(ed) {
  const r = document.createRange();
  r.selectNodeContents(ed);
  r.collapse(false);
  return r;
}

/** 텍스트 한가운데 떨어지면 가까운 단어 경계(공백)로 붙인다 */
function snapToWord(r) {
  const n = r.startContainer;
  if (n.nodeType !== 3) return;
  const t = n.nodeValue, o = r.startOffset, sp = /\s/;
  if (o === 0 || o === t.length || sp.test(t[o - 1]) || sp.test(t[o])) return;
  let L = o; while (L > 0 && !sp.test(t[L - 1])) L--;
  let R = o; while (R < t.length && !sp.test(t[R])) R++;
  r.setStart(n, o - L <= R - o ? L : R);
  r.collapse(true);
}

function contentBottom(ed) {
  const all = document.createRange();
  all.selectNodeContents(ed);
  const rects = [...all.getClientRects()].filter((r) => r.height > 0);
  return rects.length ? Math.max(...rects.map((r) => r.bottom)) : ed.getBoundingClientRect().top;
}

/** 포인터 위치 → 삽입 위치. mode: inline | newline(마지막 줄 아래) | end(빈 메모) */
function dropAt(ed, x, y, precise) {
  if (isEmpty(ed)) return { range: endRange(ed), mode: 'end' };
  if (y > contentBottom(ed) + 3) return { range: endRange(ed), mode: 'newline' };
  let r = document.caretRangeFromPoint(x, y);
  if (!r || !ed.contains(r.startContainer)) return { range: endRange(ed), mode: 'inline' };
  const chip = r.startContainer.parentElement?.closest('.mchip') || (r.startContainer.classList?.contains('mchip') && r.startContainer);
  if (chip) {
    const cr = chip.getBoundingClientRect();
    r = document.createRange();
    x < cr.left + cr.width / 2 ? r.setStartBefore(chip) : r.setStartAfter(chip);
    r.collapse(true);
  } else if (!precise) snapToWord(r);
  return { range: r, mode: 'inline' };
}

function edgeRect(node, side) {
  if (!node) return null;
  if (node.nodeType === 1 && node.nodeName !== 'BR') {
    const b = node.getBoundingClientRect();
    return { x: side === 'end' ? b.right : b.left, top: b.top, h: b.height };
  }
  if (node.nodeType === 3 && node.length) {
    const rr = document.createRange();
    side === 'end' ? (rr.setStart(node, node.length - 1), rr.setEnd(node, node.length)) : (rr.setStart(node, 0), rr.setEnd(node, 1));
    const rs = rr.getClientRects();
    const b = side === 'end' ? rs[rs.length - 1] : rs[0];
    if (b) return { x: side === 'end' ? b.right : b.left, top: b.top, h: b.height };
  }
  return null;
}

/** 삽입 위치의 화면 좌표 (드롭 막대·날아가는 애니메이션 목표) */
function caretRect(ed, { range, mode }) {
  const cs = getComputedStyle(ed);
  const eb = ed.getBoundingClientRect();
  const lh = parseFloat(cs.lineHeight) || 24;
  const startX = eb.left + parseFloat(cs.paddingLeft);
  if (mode === 'end' && isEmpty(ed)) return { x: startX, top: eb.top + parseFloat(cs.paddingTop), h: lh };
  if (mode === 'newline') return { x: startX, top: contentBottom(ed) + 2, h: lh };
  const n = range.startContainer, o = range.startOffset;
  let b = null;
  if (n.nodeType === 3) {
    const rr = document.createRange();
    if (o > 0) { rr.setStart(n, o - 1); rr.setEnd(n, o); const rs = rr.getClientRects(); const r = rs[rs.length - 1]; if (r) b = { x: r.right, top: r.top, h: r.height }; }
    if (!b && o < n.length) { rr.setStart(n, o); rr.setEnd(n, o + 1); const r = rr.getClientRects()[0]; if (r) b = { x: r.left, top: r.top, h: r.height }; }
  } else {
    b = edgeRect(n.childNodes[o - 1], 'end') || edgeRect(n.childNodes[o], 'start');
  }
  return b || { x: startX, top: eb.top + parseFloat(cs.paddingTop), h: lh };
}

function adjChar(r, dir) {
  const n = dir < 0 ? r.startContainer : r.endContainer;
  const o = dir < 0 ? r.startOffset : r.endOffset;
  const edge = (c) => {
    if (!c) return '';
    if (c.nodeName === 'BR') return '\n';
    if (c.classList?.contains('mchip')) return 'x';
    const t = c.textContent;
    return t ? (dir < 0 ? t[t.length - 1] : t[0]) : edge(dir < 0 ? c.previousSibling : c.nextSibling);
  };
  if (n.nodeType === 3) {
    if (dir < 0 && o > 0) return n.nodeValue[o - 1];
    if (dir > 0 && o < n.length) return n.nodeValue[o];
    return edge(dir < 0 ? n.previousSibling : n.nextSibling);
  }
  return edge(dir < 0 ? n.childNodes[o - 1] : n.childNodes[o]);
}

/** 칩 삽입 (execCommand라서 Ctrl+Z로 되돌릴 수 있음). 앞뒤 띄어쓰기는 자동 */
function insertChip(ed, { range, mode }, frag) {
  ed.focus({ preventScroll: true });
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const before = adjChar(range, -1), after = adjChar(range, 1);
  let pre = '', post = '';
  if (mode === 'newline') pre = '<br>';
  else if (before && !/\s/.test(before)) pre = ' ';
  if (!after || !/[\s.,!?।)\]]/.test(after)) post = ' ';
  document.execCommand('insertHTML', false, pre + chipHTML(frag.text, frag.sid, frag.idxs.join(','), ' data-new="1"') + post);
  refreshEmpty(ed);
}

// @ 뒤의 입력만 단어 칩으로 바꾼다. 후보를 고르기 전에는 일반 메모 글자다.
let picker = null;

function pickerRange(note) {
  const caret = selectionIn(note);
  if (!caret?.collapsed || caret.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const node = caret.startContainer;
  const match = node.data.slice(0, caret.startOffset).match(/(?:^|[\s([{\u200B])@([^\s@<>]*)$/u);
  if (!match) return null;
  const range = caret.cloneRange();
  range.setStart(node, caret.startOffset - match[1].length - 1);
  const preceding = adjChar(range, -1);
  if (preceding && !/[\s([{\u200B]/u.test(preceding)) return null;
  return { range, query: match[1].normalize('NFC').toLowerCase() };
}

function closePicker() {
  if (!picker) return;
  picker.panel.remove();
  picker.note.removeAttribute('aria-controls');
  picker.note.removeAttribute('aria-activedescendant');
  picker = null;
}

function positionPicker() {
  if (!picker) return;
  const { note, panel, range } = picker;
  if (!note.isConnected || document.activeElement !== note) return closePicker();
  const caret = range.cloneRange();
  caret.collapse(false);
  const { x, top, h } = caretRect(note, { range: caret, mode: 'inline' });
  if (top + h < 0 || top > innerHeight) return closePicker();
  const left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8));
  const below = top + h + 5;
  const y = below + panel.offsetHeight <= innerHeight - 8 ? below : Math.max(8, top - panel.offsetHeight - 5);
  Object.assign(panel.style, { left: `${left}px`, top: `${y}px` });
}

function selectPickerWord(index) {
  if (!picker?.choices.length) return;
  picker.index = (index + picker.choices.length) % picker.choices.length;
  const options = $$('[role="option"]', picker.panel);
  options.forEach((option, i) => option.setAttribute('aria-selected', String(i === picker.index)));
  const selected = options[picker.index];
  picker.note.setAttribute('aria-activedescendant', selected.id);
  selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function updatePicker(note) {
  const typed = pickerRange(note);
  const sent = note.closest('.sent');
  if (!typed || !sent) return closePicker();
  if (picker && picker.note !== note) closePicker();
  if (!picker) {
    const panel = document.createElement('div');
    panel.id = 'memo-word-options';
    panel.className = 'memo-words';
    panel.setAttribute('role', 'listbox');
    panel.setAttribute('aria-label', '현재 문장의 단어');
    note.closest('.note-wrap').append(panel);
    note.setAttribute('aria-controls', panel.id);
    picker = { note, panel };
  }
  picker.range = typed.range;
  if (picker.query !== typed.query || picker.sid !== sent.dataset.id) {
    const words = $$('.hi .w[data-i]', sent).map((word) => ({
      text: wordText(word), idx: Number(word.dataset.i),
      gloss: word.classList.contains('hasgl') ? $('.gt', word).textContent : '',
    }));
    const choices = words.filter(({ text, gloss }) => [text, gloss].some((value) => value.normalize('NFC').toLowerCase().includes(typed.query)));
    Object.assign(picker, { choices, query: typed.query, sid: sent.dataset.id, index: 0 });
    picker.panel.innerHTML = choices.length ? choices.map(({ text, idx, gloss }, i) => {
      const repeated = words.some((word) => word.idx !== idx && word.text === text);
      return `<button type="button" id="memo-word-${i}" role="option" aria-selected="false" tabindex="-1" data-word-choice="${i}">
        <span lang="${langOf(BOOT_LANG).html}">${esc(text)}</span>${gloss ? `<small>${esc(gloss)}</small>` : ''}${repeated ? `<small class="word-position">${idx + 1}번째</small>` : ''}</button>`;
    }).join('') : '<small class="no-words" role="status">일치하는 단어가 없어요.</small>';
    note.removeAttribute('aria-activedescendant');
    positionPicker();
    if (choices.length) selectPickerWord(0);
  } else {
    positionPicker();
  }
}

function insertPickerWord(index) {
  const word = picker?.choices[index];
  if (!word) return;
  const { note, range, sid } = picker;
  closePicker();
  insertChip(note, { range, mode: 'inline' }, { text: word.text, sid, idxs: [word.idx] });
}

// ───────────────────────── 단어 선택
// sel: { sid, idxs:Set, anchor } — 한 문장 안에서만
let sel = null;
let root;
let pinnedChip = null;
let pinnedSource = null;

// 단어 글자(뜻 줄 .gl 제외) — 강세 점 span이 끼어 있어도 전체 글자
const wordText = (w) => [...w.querySelector('.wt').childNodes].filter((n) => !(n.nodeType === 1 && n.classList.contains('gl'))).map((n) => n.textContent).join('');
const sentOf = (sid) => $(`.sent[data-id="${sid}"]`, root);

function chipReference(chip) {
  const [sid, list] = chip.dataset.ref.split(':');
  return { sid: Number(sid), idxs: list.split(',').map(Number) };
}

export function refreshMemoLinks() {
  const previous = pinnedSource;
  if (!pinnedChip?.isConnected) pinnedChip = null;
  pinnedSource = pinnedChip ? chipReference(pinnedChip) : null;
  for (const sid of new Set([previous?.sid, pinnedSource?.sid])) {
    if (sid == null) continue;
    const sent = sentOf(sid);
    if (sent) drawBand($('.hi', sent), sid === pinnedSource?.sid ? pinnedSource.idxs : [], 'ref');
  }
  const source = pinnedSource || sel;
  const indices = new Set(source?.idxs);
  const notes = new Map();
  for (const chip of $$('.sent .note .mchip', root)) {
    const reference = chipReference(chip);
    const linked = source?.sid === reference.sid && reference.idxs.some((idx) => indices.has(idx));
    chip.classList.toggle('memo-linked', linked);
    if (linked) {
      const note = chip.closest('.note');
      if (!notes.has(note)) notes.set(note, []);
      notes.get(note).push(chip);
    }
  }
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  const lines = [...notes].flatMap(([note, chips]) =>
    noteLineRanges(note).filter((line) => chips.some((chip) => line.intersectsNode(chip))));
  if (lines.length) CSS.highlights.set('memo-reference', new Highlight(...lines));
  else CSS.highlights.delete('memo-reference');
}

/** 선택한 단어들 → 칩 글자. 이어진 단어는 공백, 떨어진 단어는 " … " */
function fragmentOf(sid, idxs) {
  const s = sentOf(sid);
  const list = [...idxs].sort((a, b) => a - b);
  let text = '';
  list.forEach((i, k) => {
    const w = $(`.hi .w[data-i="${i}"]`, s);
    if (!w) return;
    if (k) text += list[k - 1] === i - 1 ? ' ' : ' … ';
    text += wordText(w);
  });
  return { sid, idxs: list, text };
}

/** 선택 표시 + 그 문장 메모 칸 오른쪽 위에 작은 "메모에 넣기" 버튼 */
export function reapplySelection() {
  $$('.sent .hi .w.picked', root).forEach((w) => w.classList.remove('picked'));
  $$('.sent .hi > svg.bd-sel', root).forEach((b) => b.remove());
  $$('.memo-ins', root).forEach((b) => { b.closest('.note-wrap').classList.remove('has-ins'); b.remove(); });
  refreshMemoLinks();
  emitSelect();
  if (!sel) return;
  const s = sentOf(sel.sid);
  if (!s || !$('.hi', s)) { sel = null; emitSelect(); return; }
  for (const i of sel.idxs) $(`.hi .w[data-i="${i}"]`, s)?.classList.add('picked'); // 표시는 띠로, 클래스는 끌기 대상 찾기용
  drawBand($('.hi', s), [...sel.idxs], 'sel');
  const wrap = $('.note-wrap', s);
  if (!wrap) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'memo-ins';
  b.textContent = sel.idxs.size > 1 ? `${sel.idxs.size}개 메모에 넣기` : '메모에 넣기';
  $('.note-tools', wrap).append(b);
  wrap.classList.add('has-ins');
}

/** 선택이 바뀌면 앱에 알림 (펜 도구 막대). 끌거나 영역 선택 중에는 null */
function emitSelect() {
  hooks.onSelect?.(sel && !drag?.started && !marquee ? { sid: sel.sid, idxs: [...sel.idxs].sort((a, b) => a - b) } : null);
}

// ───────────────────────── 영역 선택 (러버밴드)
// 힌디어 문장의 빈 곳에서 끌면 사각형이 생기고, 사각형에 걸친 단어가 바로바로 선택됨. 한 문장 안에서만.
// Ctrl·Shift를 누른 채 시작하면 기존 선택에 더함
let marquee = false;

function startMarquee(e, hi) {
  const sid = Number(hi.closest('.sent').dataset.id);
  const add = e.ctrlKey || e.metaKey || e.shiftKey;
  const base = add && sel && sel.sid === sid ? [...sel.idxs] : [];
  const sx = e.clientX, sy = e.clientY;
  let box = null;

  const move = (ev) => {
    if (!marquee) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      marquee = true;
      hooks.onDragStart?.();
      box = document.createElement('div');
      box.className = 'marquee';
      document.body.appendChild(box);
      document.body.classList.add('is-marquee');
    }
    ev.preventDefault();
    // 사각형은 이 문장 영역 안으로만 (조금 여유)
    const area = hi.getBoundingClientRect();
    const cx = Math.min(Math.max(ev.clientX, area.left - 12), area.right + 12);
    const cy = Math.min(Math.max(ev.clientY, area.top - 12), area.bottom + 12);
    const r = { l: Math.min(sx, cx), r: Math.max(sx, cx), t: Math.min(sy, cy), b: Math.max(sy, cy) };
    Object.assign(box.style, { transform: `translate(${r.l}px, ${r.t}px)`, width: `${r.r - r.l}px`, height: `${r.b - r.t}px` });
    // 사각형에 조금이라도 걸친 단어 (스크롤해도 맞게 매번 다시 잼)
    const hit = new Set(base);
    for (const w of $$('.w[data-i]', hi)) {
      const q = w.getBoundingClientRect();
      if (q.right > r.l && q.left < r.r && q.bottom > r.t && q.top < r.b) hit.add(Number(w.dataset.i));
    }
    sel = hit.size ? { sid, idxs: hit, anchor: Math.max(...hit) } : null;
    reapplySelection();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (!marquee) return; // 그냥 클릭 → 빈 곳 클릭(선택 해제)으로 처리됨
    marquee = false;
    box?.remove();
    document.body.classList.remove('is-marquee');
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    reapplySelection(); // 끝나면 펜 도구 막대
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

export function clearSelection() {
  sel = null;
  pinnedChip = null;
  reapplySelection();
}

/** 줄 간격·위치가 바뀌어 다시 그릴 때: 이 문장에 선택이 있으면 띠도 다시 */
export function refreshSelBand(hi, sid) {
  drawBand(hi, sel && sel.sid === sid ? [...sel.idxs] : [], 'sel');
  if (pinnedSource?.sid === sid) drawBand(hi, pinnedSource.idxs, 'ref');
}

function selectWord(w, mode) {
  const sid = Number(w.closest('.sent').dataset.id);
  const i = Number(w.dataset.i);
  if (!sel || sel.sid !== sid || mode === 'single') sel = { sid, idxs: new Set([i]), anchor: i };
  else if (mode === 'toggle') {
    sel.idxs.has(i) ? sel.idxs.delete(i) : sel.idxs.add(i);
    sel.anchor = i;
    if (!sel.idxs.size) sel = null;
  } else if (mode === 'range') {
    const [a, b] = [Math.min(sel.anchor, i), Math.max(sel.anchor, i)];
    for (let k = a; k <= b; k++) sel.idxs.add(k);
  }
  reapplySelection();
}

// ───────────────────────── 끌기
let drag = null;
let suppressClick = false;
let hooks = {};
let caretEl, scrollVel = 0, scrollRAF = 0;

function ghostFor(text, rect, fontSize) {
  const g = document.createElement('div');
  if (fontSize) g.style.fontSize = fontSize; // 원래 글자 크기 그대로
  g.className = 'drag-ghost';
  g.lang = 'hi';
  g.textContent = text;
  document.body.appendChild(g);
  g.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
  return g;
}

function flyTo(g, x, y, done, landing = true) {
  g.classList.add(landing ? 'landing' : 'returning');
  requestAnimationFrame(() => {
    g.style.transform = `translate(${x}px, ${y}px) scale(${landing ? 0.8 : 1})`;
  });
  let finished = false;
  const fin = () => { if (finished) return; finished = true; g.remove(); done?.(); };
  g.addEventListener('transitionend', fin, { once: true });
  setTimeout(fin, landing ? 260 : 420);
}

function showCaret(ed, drop) {
  const c = caretRect(ed, drop);
  caretEl.style.transform = `translate(${c.x - 1}px, ${c.top}px)`;
  caretEl.style.height = `${c.h}px`;
  caretEl.classList.toggle('nl', drop.mode === 'newline');
  caretEl.hidden = false;
}

function setTarget(ed) {
  if (drag.target && drag.target !== ed) drag.target.classList.remove('drop-on');
  drag.target = ed;
  if (ed) ed.classList.add('drop-on');
  else caretEl.hidden = true;
}

function autoScroll(scroller) {
  cancelAnimationFrame(scrollRAF);
  const step = () => {
    if (!drag || !scrollVel) return;
    scroller.scrollBy(0, scrollVel);
    scrollRAF = requestAnimationFrame(step);
  };
  if (scrollVel) scrollRAF = requestAnimationFrame(step);
}

/** 화살표 끝: 단어(.w)면 그 단어, 구 뜻(.phg)이면 그 구 전체 */
const linkEnd = (el) => (el.classList.contains('phg')
  ? { idxs: Array.from({ length: Number(el.dataset.b) - Number(el.dataset.a) + 1 }, (_, k) => Number(el.dataset.a) + k), ph: true }
  : { idxs: [Number(el.dataset.i)], ph: false });
const linkOf = (d) => {
  const b = linkEnd(d.linkTo);
  return { a: d.frag.idxs, b: b.idxs, aPh: d.kind === 'phrase', bPh: b.ph };
};

function setLinkTarget(w) {
  if (drag.linkTo === w) return;
  drag.linkTo?.classList.remove('lk-target');
  drag.linkTo = w;
  w?.classList.add('lk-target');
  drag.ghost?.classList.toggle('linking', !!w);
  hooks.onLinkPreview?.(drag.frag.sid, w ? linkOf(drag) : null);
}

function endDrag() {
  if (drag.linkTo) setLinkTarget(null);
  window.removeEventListener('pointermove', drag.onMove);
  window.removeEventListener('pointerup', drag.onUp);
  window.removeEventListener('pointercancel', drag.onCancel);
  drag.target?.classList.remove('drop-on');
  drag.srcEls.forEach((el) => el.classList.remove('drag-src'));
  document.body.classList.remove('is-dragging');
  caretEl.hidden = true;
  scrollVel = 0;
  const was = drag.started;
  drag = null;
  if (was) emitSelect(); // 끌기를 취소해서 선택이 남았으면 도구 막대 다시
}

function cancelDrag() {
  if (!drag) return;
  const d = drag;
  if (d.ghost) {
    const r = d.srcEls[0].getBoundingClientRect();
    flyTo(d.ghost, r.left, r.top, null, false);
  }
  endDrag();
}

/** 그 문장 메모에 커서가 있으면 커서 자리, 아니면 메모 끝 */
function caretTarget(sid) {
  const ed = $('.note', sentOf(sid));
  if (!ed) return null;
  const s = getSelection();
  if (document.activeElement === ed && s.rangeCount && ed.contains(s.anchorNode)) {
    const r = s.getRangeAt(0).cloneRange();
    r.collapse(false);
    return { ed, drop: { range: r, mode: 'inline' } };
  }
  return { ed, drop: { range: endRange(ed), mode: isEmpty(ed) ? 'end' : 'inline' } };
}

function insertSelection() {
  if (!sel) return;
  const frag = fragmentOf(sel.sid, sel.idxs);
  const t = caretTarget(sel.sid);
  if (!t) return;
  const firstW = $(`.hi .w[data-i="${frag.idxs[0]}"] .wt`, sentOf(sel.sid));
  const c = caretRect(t.ed, t.drop);
  const g = ghostFor(frag.text, firstW.getBoundingClientRect(), getComputedStyle(firstW).fontSize);
  g.classList.add('lift');
  clearSelection();
  flyTo(g, c.x, c.top, () => insertChip(t.ed, t.drop, frag));
}

export function initMemo({ root: r, scroller, onDragStart, onLinkPreview, onLink, onSelect }) {
  root = r;
  hooks = { onLinkPreview, onLink, onSelect, onDragStart };
  caretEl = document.createElement('div');
  caretEl.className = 'drop-caret';
  caretEl.hidden = true;
  document.body.appendChild(caretEl);
  let toolbarSelection = null;
  let composing = false;

  // 드래그 직후의 click은 무시 / "메모에 넣기" 버튼
  root.addEventListener('click', (e) => {
    if (suppressClick) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    if (e.target.closest('.memo-ins')) insertSelection();
    const option = e.target.closest('[data-word-choice]');
    if (option) insertPickerWord(Number(option.dataset.wordChoice));
    const format = e.target.closest('.memo-formats button');
    if (format) {
      const note = $('.note', format.closest('.note-wrap'));
      const range = selectionIn(note) || (toolbarSelection?.note === note && toolbarSelection.range);
      note.focus({ preventScroll: true });
      if (range && note.contains(range.startContainer) && note.contains(range.endContainer)) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      applyFormat(note, format.dataset.format);
    }
  }, true);

  // 단어·칩·버튼을 눌러도 메모의 포커스와 커서가 그대로 남게
  root.addEventListener('mousedown', (e) => {
    if (e.target.closest('.sent .hi .w, .note .mchip, .memo-ins, .memo-formats button, .memo-words button')) e.preventDefault();
    else if ((sel || pinnedChip) && !e.target.closest('.note-wrap, #pop')) clearSelection(); // 빈 곳 클릭 → 선택 해제
  });

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || marquee) return;
    const w = e.target.closest('.sent .hi .w');
    const chip = e.target.closest('.note .mchip');
    // 힌디어 문장의 빈 곳(단어·화살표 밖)에서 시작 → 영역 선택
    const hiEl = !w && !e.target.closest('.lk, .phg, .gap') ? e.target.closest('.sent .hi') : null;
    if (hiEl) { startMarquee(e, hiEl); return; }
    // 구 뜻 글자: 클릭은 구 팝업(app.js), 끌면 그 구에서 나가는 화살표 · 메모 칩
    const pg = !w && !chip ? e.target.closest('.sent .hi .phg') : null;
    if (!w && !chip && !pg) return;

    const sx = e.clientX, sy = e.clientY;
    const mods = { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey };
    drag = { started: false, target: null, drop: null, srcEls: [] };

    drag.onMove = (ev) => {
      if (!drag.started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        drag.started = true;
        onDragStart?.();
        if (w) {
          const sid = Number(w.closest('.sent').dataset.id), i = Number(w.dataset.i);
          // 선택된 단어를 잡으면 선택 전체, 아니면 그 단어만
          if (!(sel && sel.sid === sid && sel.idxs.has(i))) { sel = { sid, idxs: new Set([i]), anchor: i }; reapplySelection(); }
          drag.frag = fragmentOf(sid, sel.idxs);
          drag.kind = 'word';
          drag.srcEls = $$('.hi .w.picked', sentOf(sid));
        } else if (pg) {
          drag.frag = fragmentOf(Number(pg.closest('.sent').dataset.id), linkEnd(pg).idxs);
          drag.kind = 'phrase';
          drag.srcEls = [pg];
        } else {
          const [sid, list] = chip.dataset.ref.split(':');
          drag.frag = { sid, idxs: list.split(',').map(Number), text: chip.dataset.w };
          drag.kind = 'chip';
          drag.srcEls = [chip];
        }
        const src = w ? w.querySelector('.wt') : pg ? $(`.hi .w[data-i="${drag.frag.idxs[0]}"] .wt`, sentOf(drag.frag.sid)) : chip;
        const r = (pg || src).getBoundingClientRect();
        drag.off = { x: sx - r.left, y: sy - r.top };
        drag.ghost = ghostFor(drag.frag.text, r, getComputedStyle(src).fontSize);
        requestAnimationFrame(() => drag?.ghost?.classList.add('lift'));
        drag.srcEls.forEach((el) => el.classList.add('drag-src'));
        document.body.classList.add('is-dragging');
      }
      ev.preventDefault();
      drag.ghost.style.transform = `translate(${ev.clientX - drag.off.x}px, ${ev.clientY - drag.off.y}px)`;
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      // 같은 문장의 다른 단어 위 → 연결 화살표 (메모 칩과 같은 끌기 한 번으로)
      // 구 뜻 글자 위 → 그 구로 가는 화살표
      const tw = drag.kind !== 'chip' ? under?.closest('.sent .hi .w, .sent .hi .phg') : null;
      const ok = !!tw && Number(tw.closest('.sent').dataset.id) === drag.frag.sid && !linkEnd(tw).idxs.some((i) => drag.frag.idxs.includes(i));
      setLinkTarget(ok ? tw : null);
      const ed = ok ? null : under?.closest('.note');
      setTarget(ed || null);
      if (ed) {
        drag.drop = dropAt(ed, ev.clientX, ev.clientY, ev.shiftKey);
        showCaret(ed, drag.drop);
      } else drag.drop = null;
      const edge = 70;
      const v = ev.clientY < edge ? -(edge - ev.clientY) / 3 : ev.clientY > innerHeight - edge ? (ev.clientY - (innerHeight - edge)) / 3 : 0;
      const wasZero = !scrollVel;
      scrollVel = Math.round(v);
      if (wasZero && scrollVel) autoScroll(scroller);
    };

    drag.onUp = () => {
      if (!drag.started) {
        endDrag();
        if (pg) return; // 구 뜻 클릭 → 팝업은 app.js의 click에서
        // 그냥 클릭: 단어는 선택 (Ctrl = 추가/해제, Shift = 범위), 칩은 클릭한 쪽(앞/뒤)에 커서
        if (w) {
          closePicker();
          pinnedChip = null;
          selectWord(w, mods.ctrl ? 'toggle' : mods.shift ? 'range' : 'single');
        } else {
          closePicker();
          pinnedChip = pinnedChip === chip ? null : chip;
          caretBeside(chip, sx);
          refreshMemoLinks();
        }
        return;
      }
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      const d = drag;
      if (d.linkTo) {
        const sid = d.frag.sid, link = linkOf(d);
        const g = d.ghost;
        endDrag();
        clearSelection();
        g.classList.add('vanish');
        setTimeout(() => g.remove(), 160);
        hooks.onLink?.(sid, link);
        return;
      }
      if (!d.target || !d.drop) { cancelDrag(); return; }
      const ed = d.target, drop = d.drop;
      const c = caretRect(ed, drop);
      const g = d.ghost;
      endDrag();
      if (d.kind === 'word') clearSelection();
      flyTo(g, c.x, c.top, () => {
        insertChip(ed, drop, d.frag);
        if (d.kind === 'chip' && d.srcEls[0].isConnected) removeChip(d.srcEls[0]);
      });
    };
    drag.onCancel = () => cancelDrag();

    window.addEventListener('pointermove', drag.onMove);
    window.addEventListener('pointerup', drag.onUp);
    window.addEventListener('pointercancel', drag.onCancel);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (drag?.started) cancelDrag();
    else if (sel || pinnedChip) clearSelection();
  });

  // 메모 안: Enter는 줄바꿈, 붙여넣기는 일반 텍스트로
  root.addEventListener('keydown', (e) => {
    if (!e.target.classList?.contains('note')) return;
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (picker?.note === e.target) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); return; }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && picker.choices.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          selectPickerWord(picker.index + (e.key === 'ArrowDown' ? 1 : -1));
          return;
        }
        if (e.key === 'Enter') { e.preventDefault(); insertPickerWord(picker.index); return; }
      }
    }
    if (e.key === 'Backspace' && listBackspace(e.target)) { e.preventDefault(); return; }
    if (undoAuto(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); if (!e.shiftKey && listEnter(e.target)) return; document.execCommand('insertLineBreak'); }
    // 글씨 서식 (한글 자판이어도 되게 e.code로)
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const cmd = !e.shiftKey && { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' }[e.code];
      if (cmd) { e.preventDefault(); applyFormat(e.target, cmd); }
      else if (e.shiftKey && e.code === 'KeyH') { e.preventDefault(); applyFormat(e.target, 'highlight'); }
    }
  });
  root.addEventListener('input', (e) => {
    const note = e.target;
    if (!note.classList?.contains('note')) return;
    autoFormat(note, e);
    if (!composing && !e.isComposing) updatePicker(note);
    if (pinnedChip || sel) refreshMemoLinks();
  });
  root.addEventListener('compositionstart', (e) => { if (e.target.matches('.note')) composing = true; });
  root.addEventListener('compositionend', (e) => {
    if (!e.target.matches('.note')) return;
    composing = false;
    if (document.activeElement === e.target) updatePicker(e.target);
  });
  root.addEventListener('focusout', (e) => {
    if (!e.target.matches('.note')) return;
    composing = false;
    if (picker?.note === e.target) closePicker();
  });
  document.addEventListener('selectionchange', () => {
    const note = document.activeElement;
    if (!note?.matches('.note')) return;
    const range = selectionIn(note);
    if (range) {
      toolbarSelection = { note, range: range.cloneRange() };
      syncFormats(note);
    }
    if (picker?.note === note && !composing) updatePicker(note);
  });
  scroller.addEventListener('scroll', positionPicker, { passive: true });
  window.addEventListener('resize', positionPicker);
  root.addEventListener('mousedown', () => { lastAuto = null; });
  root.addEventListener('paste', (e) => {
    if (!e.target.closest?.('.note')) return;
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });

  // 칩 더블클릭 → 칩 위에 같은 모양의 입력칸을 띄워 수정
  root.addEventListener('dblclick', (e) => {
    const chip = e.target.closest('.note .mchip');
    if (chip) editChip(chip, scroller);
  });

  // 칩에 마우스 올리면 원문 단어 강조 (칩이 지워져도 강조가 남지 않게 매번 다시 계산)
  let hoverChip = null;
  const syncHover = (chip) => {
    if (chip === hoverChip) return;
    hoverChip = chip;
    $$('.sent .hi > svg.bd-hov', root).forEach((b) => b.remove());
    if (!chip) return;
    const { sid, idxs } = chipReference(chip);
    const s = sentOf(sid);
    if (s) drawBand($('.hi', s), idxs, 'hov');
  };
  root.addEventListener('mouseover', (e) => syncHover(e.target.closest('.note .mchip')));
  root.addEventListener('mouseleave', () => syncHover(null));
  root.addEventListener('input', () => { if (hoverChip && !hoverChip.isConnected) syncHover(null); });
}

/** 칩 클릭: 클릭한 위치가 칩 왼쪽 절반이면 칩 앞, 오른쪽이면 칩 뒤에 커서 */
function caretBeside(chip, x) {
  const ed = chip.closest('.note');
  ed.focus({ preventScroll: true });
  const cr = chip.getBoundingClientRect();
  const r = document.createRange();
  x < cr.left + cr.width / 2 ? r.setStartBefore(chip) : r.setStartAfter(chip);
  r.collapse(true);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

/**
 * 칩 글자 수정. 칩 DOM 안을 직접 편집하면 커서·한글 조합·Enter 처리가 메모 칸과 뒤엉키므로,
 * 칩과 똑같은 크기·글꼴의 <input>을 칩 위에 겹쳐 띄우고 끝나면 칩을 통째로 바꿔 넣는다.
 * - Enter / 바깥 클릭 / 스크롤: 저장 → 칩 유지 (글자 다 지우면 칩 삭제)
 * - Esc: 취소
 * - 교체는 execCommand라서 Ctrl+Z 한 번으로 되돌릴 수 있음
 */
function editChip(chip, scroller) {
  if (chip.classList.contains('is-editing')) return;
  const ed = chip.closest('.note');
  const cr = chip.getBoundingClientRect();
  const inp = document.createElement('input');
  inp.className = 'chip-edit';
  inp.lang = 'hi';
  inp.spellcheck = false;
  inp.value = chip.dataset.w;
  Object.assign(inp.style, {
    left: `${cr.left}px`, top: `${cr.top}px`, height: `${cr.height}px`,
    fontSize: getComputedStyle(chip).fontSize, width: `${cr.width}px`,
  });
  document.body.appendChild(inp);
  const fit = () => { inp.style.width = '0px'; inp.style.width = `${Math.max(cr.width, inp.scrollWidth + 4)}px`; };
  fit();
  inp.addEventListener('input', fit);
  chip.classList.add('is-editing');
  inp.focus();
  inp.select();

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    scroller.removeEventListener('scroll', onScroll);
    const text = chipLabel(inp.value);
    inp.remove();
    chip.classList.remove('is-editing');
    if (!chip.isConnected) return;
    ed.focus({ preventScroll: true });
    const s = getSelection();
    const r = document.createRange();
    if (save && text !== chip.dataset.w) {
      r.selectNode(chip);
      s.removeAllRanges();
      s.addRange(r);
      if (!text) document.execCommand('delete');
      else {
        const [sid, list] = chip.dataset.ref.split(':');
        document.execCommand('insertHTML', false, chipHTML(text, sid, list)); // 커서는 새 칩 바로 뒤
      }
      refreshEmpty(ed);
    } else {
      r.setStartAfter(chip);
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
    }
  };
  const onScroll = () => finish(true);
  scroller.addEventListener('scroll', onScroll);
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation(); // 메모 칸·앱 단축키로 새지 않게
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}

function removeChip(chip) {
  const ed = chip.closest('.note');
  ed.focus({ preventScroll: true });
  const r = document.createRange();
  r.selectNode(chip);
  // 칩 뒤 공백 하나도 같이 지워서 띄어쓰기가 두 번 남지 않게
  const nx = chip.nextSibling;
  if (nx?.nodeType === 3 && /^[  ]/.test(nx.nodeValue)) r.setEnd(nx, 1);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
  document.execCommand('delete');
}
