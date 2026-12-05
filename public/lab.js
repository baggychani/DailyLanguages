// 개발실에서만 불러옴. 일반 앱의 언어 선택 가림막 위에서도 도구를 열 수 있다.
import { jump, minute, plan, presets, validMinute } from './lab-plan.js';
import { LANGS } from './lang.js';
import { labTools } from './lab-tools.js';
import { reviewTools } from './lab-review.js';
import { uxTools } from './lab-ux.js';
import { syncTools } from './lab-sync.js';
import * as BOOT from './boot.js';
import { safeReload } from './reload.js';

const svg = d => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="${d}"/></svg>`;

export function initLab(headers, fixed, withSavedNotes, simulate) {
  const icon = document.querySelector('link[rel=icon]');
  icon.type = 'image/x-icon';
  icon.href = '/lab.ico';
  const session = headers['x-dl-lab'];
  document.title = '개발실 · ' + document.title;
  document.body.classList.add('lab-mode');
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/lab.css';
  document.head.append(css);
  const bar = document.createElement('header');
  bar.id = 'lab-bar';
  bar.innerHTML = `<strong>개발실</strong><span>테스트 기록만 사용 중</span>
    <button id="lab-now"></button>
    <button aria-haspopup="dialog">개발자 도구 <b>${svg('M2.5 4h11M2.5 8h11M2.5 12h11')}</b></button>`;
  const clock = bar.querySelector('#lab-now');
  if (BOOT.STAGE) {
    document.title = '배포 검수 · ' + document.title;
    bar.querySelector('strong').textContent = '배포 검수';
    bar.querySelector('span').textContent = '테스트 전용 · ' + BOOT.STAGE;
    bar.classList.add('stage');
  }
  if (BOOT.LAB_PC) { // 기기 연동 연습용 두 번째 컴퓨터: 창을 헷갈리지 않게 이름·색을 다르게
    document.title = document.title.replace('개발실 · ', '개발실 B · ');
    bar.querySelector('strong').textContent = '개발실 B';
    bar.querySelector('span').textContent = '연습 컴퓨터 B · 테스트 기록만 사용 중';
    bar.classList.add('pc-b');
  }
  clock.textContent = fixed ? '가상 · ' + fixed.replace('T', ' ') : '실제 시간';
  bar.classList.toggle('is-fixed', !!fixed);
  const panel = document.createElement('dialog');
  panel.id = 'lab-panel';
  panel.setAttribute('aria-labelledby', 'lab-title');
  panel.innerHTML = `
    <header><strong id="lab-title">개발자 도구</strong><button id="lab-close" aria-label="닫기">${svg('M4 4l8 8M12 4l-8 8')}</button></header>
    <nav aria-label="개발실 메뉴"><button data-page="home">내 개발실</button><button data-page="time">시간 여행</button><button data-page="user">가상 사용자</button><button data-page="sync">기기 연동</button>
      <button data-page="saves">저장·불러오기</button><button data-page="tests">오류 실험</button><button data-page="review">화면 검수</button></nav>
    <div id="lab-home">
    <section class="lab-intro">
      <h2>개발실에 오신 걸 환영해요</h2>
      <p>여기서 쓴 문장과 프로필은 따로 저장돼요. 창을 닫았다가 다시 열어도 이어서 연습할 수 있어요.</p>
      <button id="lab-start">연습 시작하기</button>
      <button id="lab-help">개발실 사용 설명서</button>
    </section>
    <section>
      <div class="lab-row"><h2>지금 내 개발실</h2><button id="lab-refresh">다시 확인</button></div>
      <dl><dt>프로필</dt><dd>—</dd><dt>현재 언어</dt><dd>—</dd>
      <dt>현재 언어 학습일</dt><dd>—</dd><dt>내 언어 전체 문장</dt><dd>—</dd></dl>
      <a href="#/settings/profile" hidden>테스트 프로필 바꾸기 →</a>
    </section>
    <details open><summary>처음이라면 이렇게 해 보세요</summary>
      <ol><li>패널을 닫고 연습할 언어를 하나 고르세요.</li>
      <li>왼쪽 아래 <b>내 프로필</b>에서 별명을 바꿔 보세요.</li>
      <li><b>오늘</b>에 문장을 추가한 뒤 오른쪽 위 <b>개발자 도구</b>에서 문장 수를 확인하세요.</li></ol>
      <p>평소처럼 공부하려면 이 창을 닫고 기존 DailyLanguages 바로가기를 여세요.</p>
    </details>
    <details><summary>어떤 기능이 꺼져 있나요?</summary>
      <p>ChatGPT, Azure·Google TTS는 꺼 두었어요. TTS는 브라우저 음성만, 기기 연동은 연습 드라이브로만 돼요. 실제 계정이나 API 키는 필요 없어요.</p>
      <p>테스트 파일은 프로젝트의 sandbox/data 폴더에 저장돼요. 두 앱이 코드를 공유하므로 코드 변경은 양쪽에 반영돼요.</p>
    </details>
    <section>
      <h2>첫 화면 다시 보기</h2>
      <p>가상 시간을 끄고 언어를 고르기 전으로 돌아가요. 실제 학습 기록은 그대로예요.</p>
      <button id="lab-reset">테스트 환경 초기화…</button>
      <div id="lab-confirm" hidden>
        <b>새 테스트를 시작할까요?</b>
        <p>테스트 기록과 프로필, PDF는 저장·불러오기 → 자동 보관에서 다시 열 수 있어요. 저장하지 않은 입력은 사라지고 다른 개발실 창도 초기화돼요.</p>
        <div class="lab-row"><button id="lab-cancel">취소</button><button id="lab-new">초기화하고 시작</button></div>
      </div>
    </section>
    </div>
    <div id="lab-time" hidden>
      <section><h2>학습 시계</h2><p id="lab-current"></p>
        <p>버튼을 누르면 해당 시각의 오늘 화면이 열려요. 가상 시계는 직접 움직일 때까지 멈춰 있어요. 컴퓨터 시계는 그대로예요.</p>
        <div class="lab-grid">
          <button data-jump="-1">어제로</button><button data-jump="1">내일로</button>
          <button data-jump="7">일주일 후</button><button data-jump="month">한 달 후</button>
          <button data-jump="monday">다음 월요일</button><button data-jump="minute">1분 후</button>
          <button data-jump="20:59">밤 8시 59분</button><button data-jump="21:00">밤 9시</button>
          <button data-jump="23:59">자정 직전</button><button data-jump="00:00">오늘 0시</button>
        </div>
        <p>밤 8시 59분으로 이동한 뒤 1분을 더해 보세요. 내일 학습이 열리는 순간을 볼 수 있어요.</p>
      </section>
      <section><label for="lab-date">날짜와 시각 직접 지정</label>
        <input type="datetime-local" id="lab-date" min="1900-01-01T00:00" max="2099-12-31T23:59">
        <button class="lab-primary" id="lab-go">이 시각으로 이동</button>
        <button id="lab-real">실제 시간으로 돌아가기</button>
        <p>시간을 바꿔도 작성한 기록은 남아요. 미래에 쓴 문장은 그 날짜가 열리면 다시 볼 수 있어요. 이동 전에 편집 중인 내용을 저장하세요.</p>
      </section>
    </div>
    <div id="lab-user" hidden>
      <section><h2>다른 사용자로 시작하기</h2>
        <p>현재 학습 시계를 기준으로 예문을 채워요. 개인 학습 기록은 복사하지 않아요.</p>
        <label>사용자 유형<select id="lab-preset">${Object.entries(presets).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></label>
        <label id="lab-lang-label">시작 언어<select id="lab-lang">${Object.values(LANGS).map(l => `<option value="${l.id}">${l.name}</option>`).join('')}</select></label>
        <div id="lab-custom" hidden>
          <label>학습 기간 (일)<input type="number" id="lab-days" min="1" max="1000" value="100"></label>
          <label>하루 문장 수<input type="number" id="lab-count" min="1" max="20" value="5"></label>
          <label>학습 참여율 (%)<input type="number" id="lab-rate" min="1" max="100" value="85"></label>
          <div class="lab-row"><label><input type="checkbox" id="lab-notes" checked> 메모</label>
          <label><input type="checkbox" id="lab-vocab" checked> 단어장</label>
          <label><input type="checkbox" id="lab-tags" checked> 태그</label></div>
        </div>
        <output id="lab-preview"></output>
        <button class="lab-primary" id="lab-create">이 사용자로 시작…</button>
        <div id="lab-replace" hidden>
          <b>현재 테스트 기록을 교체할까요?</b>
          <p>기존 기록은 저장·불러오기 → 자동 보관에서 다시 열 수 있어요. 다른 개발실 창도 바뀌고 저장하지 않은 입력은 사라져요. 가상 시각은 유지돼요.</p>
          <div class="lab-row"><button id="lab-back">취소</button><button id="lab-apply">교체하고 시작</button></div>
        </div>
      </section>
    </div>
    <div id="lab-saves" hidden></div><div id="lab-tests" hidden></div><div id="lab-review" hidden></div><div id="lab-sync" hidden></div>
    <p role="alert"></p>`;
  document.body.append(bar, panel);
  const get = selector => panel.querySelector(selector);
  const error = get('[role=alert]');
  const guide = document.createElement('dialog');
  guide.id = 'lab-guide';
  guide.setAttribute('aria-label', '개발실 사용 설명서');
  guide.innerHTML = `<header><b>개발실 사용 설명서</b><button>닫기</button></header>
    <h3>처음이라면 3분 연습</h3>
    <ol><li>개발실 상단의 초록색 띠를 확인하세요. 실사용 앱은 검은색 D, 개발실은 초록색 플라스크 아이콘이에요.</li>
    <li>언어를 하나 고르고 오늘에 예문을 추가해 보세요. 스페인어라면 아래 두 줄을 함께 붙여넣으세요.<pre>안녕하세요.\nHola.</pre></li>
    <li>저장·불러오기에서 ‘첫날’로 저장하세요. 이제 아래 실험을 하고 나서 같은 상태로 돌아올 수 있어요.</li></ol>
    <h3>해 보고 싶은 일을 고르세요</h3>
    <button data-open="time">밤 9시 규칙 확인하기</button><p>밤 8시 59분을 누르고 상단 시계에서 1분 후를 누르세요. 내일 버튼이 열려요. 마치면 실제 시간으로 돌아가세요.</p>
    <button data-open="user">1년치 기록 채우기</button><p>365일 연속 학습과 시작 언어를 선택하세요. 교체하면 이전 테스트 기록은 자동 보관돼요.</p>
    <button data-open="saves">이전 상태로 돌아가기</button><p>저장한 이름이나 자동 보관 항목에서 불러오기를 누르세요. 작성 중인 내용은 먼저 저장하세요. 다른 개발실 창도 함께 바뀌어요.</p>
    <button data-open="tests">저장 실패 연습하기</button><p>저장 실패를 켜고 문장을 추가해 보세요. 갈색 띠에서 종료한 뒤 다시 추가하세요. 실제 계정이나 API 키는 필요 없어요.</p>
    <button data-open="review">화면 크기와 변경점 살펴보기</button><p>같은 날짜와 기록으로 기준 화면을 저장하고 변경 후 다시 비교하세요. 길게 붙여넣은 문장과 이모지도 시험할 수 있어요.</p>
    <button data-open="sync">두 컴퓨터 연동 연습하기</button><p>컴퓨터 B를 열고 양쪽에서 연습 드라이브에 연결하세요. 한쪽 창을 닫으면 다른 쪽에서 이어서 쓸 수 있어요.</p>
    <h3>문제가 생겼다면</h3>
    <p>버튼이 비활성화돼 있으면 언어를 먼저 고르세요. 화면이 멈추면 작성 중인 내용을 복사해 두고 개발실을 다시 여세요. 처음부터 다시 하려면 내 개발실 → 테스트 환경 초기화를 누르세요.</p>
    <p>평소 공부할 때는 개발실을 닫고 기존 DailyLanguages를 여세요. 두 앱은 코드를 공유하지만 학습 기록은 따로 저장돼요.</p>`;
  document.body.append(guide);
  get('#lab-help').onclick = () => { guide.showModal(); guide.scrollTop = 0; };
  guide.querySelector('header button').onclick = () => guide.close();
  guide.onkeydown = e => e.stopPropagation();
  for (const b of guide.querySelectorAll('[data-open]')) b.onclick = () => { guide.close(); page(b.dataset.open); };
  const tools = labTools({ get, bar, panel, change, simulate, error });
  reviewTools(get, headers, withSavedNotes, () => {
    get('#lab-preset').value = 'stress';
    page('user');
  });
  tools.ready(null);
  const syncPage = syncTools({ get, headers, withSavedNotes, panel, error });
  syncPage.ready(null);
  uxTools(get('#lab-review'), bar);
  const reset = get('#lab-reset');
  const confirm = get('#lab-confirm');
  const start = get('#lab-start');
  const close = () => panel.close();
  // auto: 사용자가 누르지 않은 새로고침(다른 창이 바꿈·서버 상태가 다름)은 반복 막기를 거침
  function restart(auto) {
    history.replaceState(null, '', '/');
    if (auto) safeReload(); else location.reload();
  }
  function ask(value) {
    reset.hidden = value;
    confirm.hidden = !value;
    if (value) get('#lab-cancel').focus();
  }
  let initialized = false;
  async function refresh() {
    error.textContent = '';
    try {
      const r = await fetch('/api/lab', { cache: 'no-store' });
      if (!r.ok) throw Error();
      const s = await r.json();
      if (s.session !== session || (s.fixed ? s.time : null) !== fixed) return restart(true);
      if (!initialized) {
        get('#lab-lang').value = s.lang || 'hi';
        get('#lab-preset').value = 'week';
        initialized = true;
      }
      get('#lab-date').value = s.time;
      get('#lab-current').textContent = (s.fixed ? '가상 시간 · ' : '실제 시간 · ') + s.time.replace('T', ' ');
      get('#lab-real').disabled = !s.fixed;
      tools.ready(s.lang);
      syncPage.ready(s);
      preview();
      const fields = [s.nickname || '별명 없음', s.language || '선택 전', s.days + '일',
        s.languages + '개 언어 · ' + s.sentences.toLocaleString('ko-KR') + '문장'];
      panel.querySelectorAll('dd').forEach((el, i) => el.textContent = fields[i]);
      get('a').hidden = !s.language;
      start.textContent = s.language ? '학습 화면으로 돌아가기' : '언어 고르러 가기';
    } catch { error.textContent = '상태를 읽지 못했어요. 개발실을 다시 열어 주세요.'; }
  }
  function page(name) {
    tools.page(name);
    for (const button of panel.querySelectorAll('[data-page]')) {
      const active = button.dataset.page === name;
      button.setAttribute('aria-pressed', String(active));
      get('#lab-' + button.dataset.page).hidden = !active;
    }
    error.textContent = '';
    panel.scrollTop = 0;
    ask(false);
    preview();
  }
  function open(name = 'home') {
    page(name);
    ask(false);
    panel.showModal();
    panel.scrollTop = 0;
    refresh();
  }
  bar.querySelector('[aria-haspopup]').onclick = () => open();
  clock.onclick = () => open('time');
  for (const b of panel.querySelectorAll('[data-page]')) b.onclick = () => page(b.dataset.page);
  panel.onclose = () => { try { localStorage.setItem('lab-guide', 'seen'); } catch {} };
  panel.onkeydown = e => e.stopPropagation();
  get('#lab-close').onclick = start.onclick = get('a').onclick = close;
  get('#lab-refresh').onclick = refresh;
  reset.onclick = () => ask(true);
  get('#lab-cancel').onclick = () => { ask(false); reset.focus(); };
  const value = id => get('#lab-' + id).value;
  const scenario = () => ({
    preset: value('preset'), lang: value('lang'), days: +value('days'), count: +value('count'), rate: +value('rate'),
    notes: get('#lab-notes').checked, vocab: get('#lab-vocab').checked,
    tags: get('#lab-vocab').checked && get('#lab-tags').checked,
  });
  function preview() {
    const input = scenario();
    get('#lab-replace').hidden = true;
    get('#lab-create').hidden = false;
    get('#lab-custom').hidden = input.preset !== 'custom';
    get('#lab-lang-label').hidden = input.preset === 'fresh';
    get('#lab-tags').disabled = !input.vocab;
    const output = get('#lab-preview');
    try {
      const { dates, langs, total } = plan(input, fixed ? new Date(fixed) : new Date());
      output.textContent = dates.length ? dates[0] + ' ~ ' + dates.at(-1) + '\n' +
        langs.length + '개 언어 · 각 ' + dates.length + '일 · 총 ' + total.toLocaleString('ko-KR') + '문장'
        : langs.length ? '연습생 프로필 · 문장 0개' : '프로필과 기록 없이 언어 선택부터 시작해요.';
      get('#lab-create').disabled = false;
    } catch (e) { output.textContent = e.message; get('#lab-create').disabled = true; }
  }
  get('#lab-user').oninput = preview;
  get('#lab-create').onclick = () => {
    get('#lab-create').hidden = true;
    get('#lab-replace').hidden = false;
    get('#lab-back').focus();
  };
  get('#lab-back').onclick = preview;
  let busy = false;
  async function change(action, body) {
    if (busy) return;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    error.textContent = '';
    try {
      if (action === 'save' || action === 'reset') {
        body.settings = {};
        try {
          for (const k of ['theme', 'theme-sched', 'show-rom', 'show-stress', 'hint-word', 'help-tab', 'pdf-opts', 'vocab-ui', 'ai-w']) {
            const value = localStorage.getItem(k);
            if (value !== null) body.settings[k] = value;
          }
        } catch {}
      }
      const r = await withSavedNotes(() => fetch('/api/lab/' + action, { method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      if (!r.ok) { error.textContent = await r.text(); return; }
      const result = await r.json();
      if (action === 'save' || action === 'remove') return result;
      try {
        if (action === 'reset') {
          localStorage.clear();
          sessionStorage.clear();
          localStorage.setItem('lab-guide', 'seen');
          for (const [key, value] of Object.entries(result.settings || {})) localStorage.setItem(key, value);
        }
        localStorage.setItem('lab-change', String(Date.now()));
      } catch {}
      restart();
    } catch { error.textContent = '메모 저장과 서버 연결을 확인한 뒤 다시 시도해 주세요.'; }
    finally { busy = false; panel.removeAttribute('aria-busy'); }
  }
  get('#lab-new').onclick = () => change('reset', { confirm: 'new' });
  get('#lab-apply').onclick = () => change('reset', { confirm: 'new', scenario: scenario() });
  function move(time) {
    if (time !== null && !validMinute(time)) { error.textContent = '1900~2099년 사이의 날짜와 시각을 선택하세요.'; return; }
    change('time', { time });
  }
  for (const b of panel.querySelectorAll('[data-jump]')) b.onclick = () => move(jump(fixed || minute(new Date()), b.dataset.jump));
  get('#lab-go').onclick = () => move(value('date'));
  get('#lab-real').onclick = () => move(null);
  window.addEventListener('storage', e => {
    if (e.key === 'lab-change') {
      try { sessionStorage.clear(); } catch {}
      restart(true);
    }
  });
  if (!BOOT.STAGE) {
    try { if (!localStorage.getItem('lab-guide')) open(); } catch { open(); }
  }
}
