// 설정 > TTS: 엔진 고르기(Azure · Google 번역 · 브라우저) → 문장 TTS 파일은 이 엔진으로 만듦 (브라우저는 파일 없이 읽기만)
// 카드: [Azure: 연결 정보·키와 음성 카드 두 장] · 속도 조절 · 미리 듣기 · 캐시 지우기 · [Azure: 연결 끊기]
// 머리 오른쪽 "파일 관리" → TTS 파일 관리 화면(#/settings/ai/tts/files)
// Azure 연결: 지역·키 (서버가 음성 목록을 받아 보며 확인). 키는 서버로 한 번 보내고 끝 (화면에는 끝 4자리만). 서버는 금고로 암호화해 data/tts.json에
import { esc } from './shared.js';
import { loadTTS, speak, stopSpeak } from './tts.js';

const PORTAL = 'https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices';
// Azure Speech 지역 (포털 '키 및 엔드포인트'의 위치/지역 값)
const REGIONS = [
  ['아시아·태평양', ['koreacentral', 'japaneast', 'japanwest', 'eastasia', 'southeastasia', 'centralindia', 'jioindiawest', 'australiaeast']],
  ['미국', ['eastus', 'eastus2', 'centralus', 'northcentralus', 'southcentralus', 'westcentralus', 'westus', 'westus2', 'westus3']],
  ['유럽', ['westeurope', 'northeurope', 'uksouth', 'francecentral', 'germanywestcentral', 'italynorth', 'norwayeast', 'swedencentral', 'switzerlandnorth', 'switzerlandwest']],
  ['기타', ['canadacentral', 'brazilsouth', 'southafricanorth', 'uaenorth', 'qatarcentral']],
];
const regionOptions = (cur) => {
  const known = REGIONS.some(([, list]) => list.includes(cur));
  return (cur && !known ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : '')
    + REGIONS.map(([g, list]) => `<optgroup label="${g}">${list.map((r) => `<option value="${r}" ${r === cur ? 'selected' : ''}>${r}</option>`).join('')}</optgroup>`).join('');
};
// 키 칸 자물쇠: 고리(.vk-sh)가 올라가 있으면 열림, 키 형식이 맞으면 내려와 잠김
const LOCK = '<svg class="vk-lock" viewBox="0 0 16 16" aria-hidden="true"><path class="vk-sh" d="M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7"/><rect x="3.4" y="7" width="9.2" height="7" rx="1.6"/><path class="vk-hole" d="M8 9.6v1.8"/></svg>';
const KEY_OK = /^[A-Za-z0-9]{20,100}$/;
const storedKey = ({ keyTail, encrypted }) => `<span class="vk sealed" ${encrypted ? 'data-ok' : ''} title="Azure 키">${LOCK}<code>•••• •••• •••• ${esc(keyTail)}</code><span class="vk-tag">${encrypted ? '암호화됨' : '암호화 안 됨'}</span></span>`;
const MARK = '<svg class="tts-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6v4h2.6L8.5 13V3L5.1 6z" fill="currentColor"/><path d="M10.6 5.6a3.4 3.4 0 0 1 0 4.8M12.4 3.8a6 6 0 0 1 0 8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const PLAY = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 3.2v9.6L12.6 8z" fill="currentColor"/></svg>';
const STOP = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/></svg>';
const HELP = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6.2 6.3a1.85 1.85 0 1 1 2.7 1.65c-.55.3-.9.7-.9 1.3v.35" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="11.4" r=".85" fill="currentColor"/></svg>';
/** 도움말 아이콘 (마우스를 올리면 말풍선) */
const tip = (t) => `<span class="qtip hastip" data-tip="${esc(t)}" aria-label="${esc(t)}">${HELP}</span>`;
const ENGINES = [['azure', 'Azure', ''], ['google', 'Google 번역', ''], ['browser', '브라우저', '파일을 만들지 않고 읽기만 해요']];
const SLOTS = [['m', '남성'], ['f', '여성']];
const GENDER_OF = { f: 'Female', m: 'Male' };
const speed = (r) => `${(1 + r / 100).toFixed(1)}×`;
const mb = (b) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))}KB` : `${(b / 1024 / 1024).toFixed(1)}MB`);
const EQ = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

export function ttsSettingsHTML() {
  return `<section class="set" id="set-tts">
    <div class="set-h"><h2>TTS</h2><a href="#/settings/ai/tts/files">파일 관리</a></div>
    <div class="seg tts-eng" role="group" aria-label="TTS 엔진">${ENGINES.map(([k, t, h]) => `<button data-eng="${k}">${t}${h ? tip(h) : ''}</button>`).join('')}</div>
    <div class="ai-card"></div>
  </section>`;
}

/** ctx: { api, L } — api는 app.js의 것(오류는 알림으로) */
export function bindTTSSettings(root, { api, L }) {
  const card = root.querySelector('#set-tts .ai-card'), seg = root.querySelector('#set-tts .tts-eng');
  if (!card) return;
  let cur = null; // 지금 상태 (미리 듣기·음성 바꾸기에 씀)
  let rateWrites = Promise.resolve();
  const q = (s) => card.querySelector(s);
  const msg = (t) => { const m = q('.ai-msg'); if (m) { m.hidden = !t; m.textContent = t || ''; } };

  /** 엔진에 맞는 카드 */
  function draw(st, voices) {
    cur = st;
    seg.querySelectorAll('[data-eng]').forEach((b) => b.classList.toggle('on', b.dataset.eng === st.provider));
    if (st.provider === 'azure' && !st.azure.connected) return drawForm(st);
    drawOn(st, voices);
  }

  // 음성 카드 두 장: 쓰는 쪽은 강조 테두리 + 소리 막대가 움직임, 다른 쪽은 흐리게. 카드를 누르면 그쪽으로
  const voiceCards = (st) => SLOTS.map(([vs, t]) => {
    const on = st.azure.use === vs;
    return `<div class="vcard${on ? ' on' : ''}" data-use="${vs}" role="radio" aria-checked="${on}" tabindex="0">
      <div class="vcard-h"><span class="vdot"></span>${t}${EQ}</div>
      <select data-tts="voice" data-slot="${vs}" aria-label="${t} 화자" disabled><option>불러오는 중…</option></select>
    </div>`;
  }).join('');
  // 속도: 0.5× ~ 1.5× (Google 번역은 빠르게가 안 돼서 1.0×까지)
  const rateOptions = (st) => {
    const rates = st.provider === 'google' ? st.rates.filter((r) => r <= 0) : st.rates;
    return { rates, index: rates.indexOf(Math.min(st.rate, rates.at(-1))) };
  };
  const rateRow = () => `<span class="ai-lab" id="tts-rate-label">속도</span>
    <div class="tts-rate" role="group" aria-labelledby="tts-rate-label">
      <button type="button" data-tts="slower" aria-label="속도 낮추기">−</button>
      <output>${speed(0)}</output>
      <button type="button" data-tts="faster" aria-label="속도 높이기">+</button>
    </div>`;
  const paintRate = (st) => {
    const { rates, index } = rateOptions(st);
    q('.tts-rate output').textContent = speed(rates[index]);
    q('[data-tts="slower"]').setAttribute('aria-disabled', String(index === 0));
    q('[data-tts="faster"]').setAttribute('aria-disabled', String(index === rates.length - 1));
  };
  const tryRow = () => `<label class="ai-lab" for="tts-try">미리 듣기</label>
    <div class="tts-try"><input id="tts-try" lang="${L.html}" placeholder="${esc(L.tts.sample)}" maxlength="300" spellcheck="false" autocomplete="off" /><button class="tts-play" data-tts="play" title="듣기" aria-label="듣기">${PLAY}</button></div>`;
  function drawOn(st, voices) {
    const a = st.azure, az = st.provider === 'azure';
    const cache = st.provider !== 'browser' && st.cache?.files
      ? `<button class="btn ghost" data-tts="cache">캐시 지우기 · ${mb(st.cache.bytes)}</button>` : '';
    card.innerHTML = `
      ${az ? `<div class="ai-who">${MARK}<div><b>Azure</b><span>${esc(a.region)} · 이번 달 ${(st.usage?.chars || 0).toLocaleString()}자</span></div></div>` : ''}
      <div class="ai-opts tts-opts">
        ${az ? `<span class="ai-lab">키</span>${storedKey(a)}
        <span class="ai-lab">음성</span><div class="tts-vc" role="radiogroup" aria-label="음성">${voiceCards(st)}</div>` : ''}
        ${rateRow()}
        ${tryRow()}
      </div>
      <p class="ai-msg" hidden></p>
      ${cache || az ? `<div class="ai-links">${cache}<span class="sp"></span>${az ? '<button class="btn ghost danger-text" data-tts="off">연결 끊기</button>' : ''}</div>` : ''}`;
    paintRate(st);
    q('#tts-try').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); q('[data-tts="play"]').click(); } });
    if (!az) return;
    // 카드마다 그 성별 음성만 (지금 고른 것이 목록에 없으면 맨 위에)
    const fill = (all) => {
      for (const [vs] of SLOTS) {
        const sel = q(`[data-tts="voice"][data-slot="${vs}"]`), now = a.voices?.[vs] || '';
        if (!sel) return;
        let list = all.filter((v) => v.gender === GENDER_OF[vs]);
        if (now && !list.some((v) => v.id === now)) list = [{ id: now, name: now.replace(/^[a-z]{2,3}-[A-Z]{2}-/, '').replace(/Neural$/, '') }, ...list];
        const opts = (vs2) => vs2.map((v) => `<option value="${esc(v.id)}" ${v.id === now ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
        const groups = L.tts.variants; // 지역이 여럿이면 (스페인어) 지역별로 묶음
        sel.innerHTML = !groups ? opts(list)
          : opts(list.filter((v) => !(v.locale in groups)))
            + Object.entries(groups).map(([loc, label]) => {
              const g = list.filter((v) => v.locale === loc);
              return g.length ? `<optgroup label="${esc(label)}">${opts(g)}</optgroup>` : '';
            }).join('');
        sel.disabled = list.length < 2;
      }
    };
    if (voices) fill(voices);
    else fetch(`/api/tts/voices?lang=${encodeURIComponent(L.id)}`).then(async (r) => {
      if (!r.ok) throw new Error(await r.text());
      fill((await r.json()).voices);
    }).catch((e) => { fill([]); msg(e.message || '음성 목록을 불러오지 못했어요.'); });
  }

  function drawForm(st) {
    card.innerHTML = `
      <div class="ai-opts">
        <label class="ai-lab" for="tts-region">지역</label>
        <select id="tts-region">${regionOptions(st.azure.region || 'koreacentral')}</select>
        <label class="ai-lab" for="tts-key">키</label>
        <span class="vk">${LOCK}<input id="tts-key" type="password" autocomplete="off" spellcheck="false" data-1p-ignore data-lpignore="true" /></span>
      </div>
      <p class="ai-msg" hidden></p>
      <p class="tts-key-note">Azure 키는 이 기기에만 저장돼요. 다른 기기에서는 지역과 키를 따로 입력해 주세요.</p>
      <div class="ai-links"><a href="${PORTAL}" target="_blank" rel="noopener">키 받기</a><button class="btn primary" data-tts="connect">연결</button></div>`;
    const go = q('[data-tts="connect"]'), keyIn = q('#tts-key'), vk = keyIn.parentElement;
    // 키는 넣기(붙여넣기)만: 복사·잘라내기·끌어내기·오른쪽 메뉴 막음 (password 칸이라 화면에도 안 보임)
    for (const ev of ['copy', 'cut', 'dragstart', 'contextmenu']) keyIn.addEventListener(ev, (e) => e.preventDefault());
    keyIn.addEventListener('input', () => vk.toggleAttribute('data-ok', KEY_OK.test(keyIn.value.trim())));
    const submit = async () => {
      const region = q('#tts-region').value, key = keyIn.value.trim();
      if (!region || !key) { msg('지역과 키를 넣어 주세요.'); return; }
      go.disabled = true;
      go.textContent = '확인 중…';
      msg('');
      try {
        const r = await fetch('/api/tts/azure', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ region, key, lang: L.id }) });
        if (!r.ok) throw new Error((await r.text()) || '연결하지 못했어요.');
        const st2 = await r.json();
        keyIn.value = ''; // 화면에 남기지 않음
        await loadTTS(L.id);
        draw(st2, st2.voices);
      } catch (e) {
        msg(e.message);
        go.disabled = false;
        go.textContent = '연결';
      }
    };
    go.addEventListener('click', submit);
    card.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
  }

  const save = async (body) => {
    const st = await api('PUT', '/api/tts', { lang: L.id, ...body });
    await loadTTS(L.id);
    return st;
  };
  function stepRate(delta) {
    const st = cur;
    // 빠르게 여러 번 눌러도 저장된 값부터 한 단계씩 이동.
    rateWrites = rateWrites.then(async () => {
      if (!card.isConnected || cur !== st) return;
      const { rates, index } = rateOptions(st);
      const next = rates[index + delta];
      if (next === undefined) return;
      st.rate = (await save({ rate: next })).rate;
      if (cur === st) paintRate(st);
    }).catch(() => {});
  }
  async function useVoice(c) {
    if (c.classList.contains('on')) return;
    stopSpeak();
    card.querySelectorAll('.vcard').forEach((x) => { const on = x === c; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    try { cur.azure = (await save({ azure: { use: c.dataset.use } })).azure; } catch {}
  }
  seg.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-eng]');
    if (!b || b.classList.contains('on')) return;
    stopSpeak();
    await rateWrites;
    try { draw(await save({ provider: b.dataset.eng })); } catch {}
  });
  card.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.tts === 'voice') await save({ azure: { voice: t.value, slot: t.dataset.slot } }).then((st) => { cur.azure = st.azure; }).catch(() => {});
  });
  card.addEventListener('keydown', (e) => {
    const c = e.target.closest?.('.vcard');
    if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); useVoice(c); }
  });
  card.addEventListener('click', async (e) => {
    // 음성 카드: 카드 어디를 눌러도(화자 고르기 포함) 그쪽 음성을 씀
    const c = e.target.closest('.vcard');
    if (c) { useVoice(c); return; }
    const b = e.target.closest('[data-tts]');
    const t = b?.dataset.tts;
    if (t === 'slower' || t === 'faster') return stepRate(t === 'slower' ? -1 : 1);
    if (t === 'play') {
      await rateWrites;
      if (!b.isConnected) return;
      const text = q('#tts-try')?.value.trim() || L.tts.sample;
      speak(text, {
        lang: L.id,
        provider: cur.provider,
        voice: cur.provider === 'azure' ? cur.azure.use : undefined,
        onState: (s, err) => {
          b.innerHTML = s === 'loading' || s === 'playing' ? STOP : PLAY;
          b.classList.toggle('busy', s === 'loading');
          if (s === 'error') msg(err?.message || '소리를 받지 못했어요.');
          else if (s !== 'idle') msg('');
        },
      }).catch(() => {});
    }
    if (t === 'cache') {
      try { await api('DELETE', '/api/tts/cache'); b.hidden = true; } catch {}
    }
    if (t === 'off') {
      stopSpeak();
      try { draw(await api('DELETE', `/api/tts/azure?lang=${encodeURIComponent(L.id)}`)); await loadTTS(L.id); } catch {}
    }
  });

  return fetch(`/api/tts?lang=${encodeURIComponent(L.id)}`).then((r) => r.json()).then((st) => {
    if (!card.isConnected) return;
    draw(st);
  }).catch(() => { card.textContent = '불러오지 못했어요.'; });
}

/** 날짜 화면 "TTS 생성" 옆 표시: 지금 만들 음성 { name: 짧은 이름, full: 말풍선 } (못 만들면 null) */
export function makeLabel(st) {
  const v = st?.make;
  if (!v) return null;
  const sp = speed(st.rateNow ?? st.rate ?? 0); // Google은 빠르게가 안 돼서 1.0×까지 (서버가 실제로 쓰는 값)
  if (v === 'g') return { name: 'Google', full: `Google 번역 · ${sp}` };
  const name = String(st.azure.voices?.[v] || '').replace(/^[a-z]{2,3}-[A-Z]{2}-/, '').replace(/Neural$/, '');
  return { name, full: `Azure · ${v === 'm' ? '남성' : '여성'} ${name} · ${sp}` };
}
