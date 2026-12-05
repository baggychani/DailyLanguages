import { esc, validDisplayName } from './shared.js';
import { $, ask } from './dom.js';
import { syncBadgeHTML } from './sync.js';

let profile = { nickname: '', photo: '' };
export const currentNickname = () => profile.nickname;
let revision = 0;
const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const person = icon('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>');
const devices = {
  desktop: ['데스크톱', icon('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M8 21h8"/>')],
  laptop: ['노트북', icon('<rect x="4" y="4" width="16" height="13" rx="1.5"/><path d="M2 20h20"/>')],
  other: ['기타', icon('<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/>')],
};
function avatar({ nickname, photo }) {
  return `<span class="profile-avatar" aria-hidden="true">${photo ? `<img alt="" src="${esc(photo)}">` : esc(Array.from(nickname.trim())[0]) || person}</span>`;
}
export function profileButton() {
  return `<button type="button" class="profile-link" title="프로필 설정">
    ${avatar(profile)}<span>${esc(profile.nickname || '내 프로필')}</span>
    ${syncBadgeHTML()}${icon('<path d="m9 6 6 6-6 6"/>')}</button>`;
}
// 사이드바 맨 아래: 프로필 바로가기 + 그 옆 설정 바로가기 (위쪽 공부 메뉴와 나눔). 둘 다 따로 있는 버튼 — 합치지 않기
const GEAR = '<svg viewBox="0 0 16 16" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.1"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.15 1.15M11.25 11.25l1.15 1.15M3.6 12.4l1.15-1.15M11.25 4.75l1.15-1.15"/></svg>';
let settingsOn = false;
export function footButtons() {
  return `<div class="me">${profileButton()}<button type="button" class="set-link hastip${settingsOn ? ' on' : ''}" data-tip="설정" aria-label="설정">${GEAR}</button></div>`;
}
/** 설정 화면(TTS 파일 관리 포함)을 보고 있으면 설정 버튼을 눌린 모양으로 */
export function markSettings(on) {
  settingsOn = on;
  $('#foot .set-link')?.classList.toggle('on', on);
}
function updateProfile(next) {
  if (profile.nickname === next.nickname && profile.photo === next.photo) return;
  profile = next;
  const el = $('#foot .profile-link');
  if (el) el.outerHTML = profileButton();
}
export async function loadProfile(api) {
  const seq = ++revision;
  try {
    const next = await api('GET', '/api/profile');
    if (seq === revision) updateProfile(next);
  } catch { /* 다음 조회 때 다시 시도 */ }
}

function deviceRow(d, current) {
  const [type, image] = devices[d.type];
  const when = current ? '' : ' · 마지막 사용 ' + new Date(d.at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  return `<div class="device-row">${image}<div><strong>${esc(d.name)}</strong><small>${type}${when}</small></div>
    ${current ? '<span>이 기기</span><button class="btn ghost" type="button" data-edit>수정</button>' : ''}</div>`;
}
function deviceHTML({ current, others }) {
  return `<div class="device-list">${deviceRow(current, true)}
    <form class="profile-actions" hidden>
      <select aria-label="기기 종류" name="kind">${Object.entries(devices).map(([k, [label]]) => `<option value="${k}" ${current.type === k ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <input required maxlength="60" aria-label="기기 이름" name="device" value="${esc(current.name)}">
      <button class="btn primary">저장</button><button type="button" class="btn ghost" data-cancel>취소</button>
    </form>${others.map(d => deviceRow(d, false)).join('')}</div>`;
}
export function identitySettings(info) {
  if (!info) return '<section class="set"><h2>프로필과 기기 정보를 불러오지 못했어요.</h2></section>';
  return `<section class="set" id="set-profile"><h2>내 프로필</h2>
    <p>${info.synced ? '사진과 닉네임은 같은 폴더에 연동한 기기에서 함께 사용해요.' : '사진과 닉네임은 이 기기에만 저장돼요.'}</p>
    <form class="profile-form">
      ${avatar(profile)}
      <div><div class="profile-actions">
        <input type="file" hidden accept="image/jpeg,image/png,image/webp">
        <button type="button" class="btn" data-pick>사진 변경</button>
        <button type="button" class="btn ghost" data-clear ${profile.photo ? '' : 'hidden'}>사진 삭제</button>
      </div>
      <div class="profile-actions"><input name="nickname" aria-label="닉네임" aria-describedby="nick-count" maxlength="30" placeholder="닉네임" value="${esc(profile.nickname)}">
        <small id="nick-count">${profile.nickname.length}/30</small>
        <button class="btn primary" disabled>저장</button></div></div>
    </form></section>
    <section class="set" id="set-devices"><h2>내 기기</h2>
    <p>${info.synced ? '같은 폴더에 연동한 기기와 마지막 사용 시간을 표시해요.' : '기기 이름과 종류는 이 앱에서만 바뀌어요.'}</p>
    ${deviceHTML(info)}</section>`;
}

// 원본과 메타데이터를 보내지 않고 중앙의 정사각형만 축소해서 저장한다.
async function thumbnail(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error();
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 256, 256);
    const { width, height } = image, side = Math.min(width, height);
    ctx.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 256, 256);
    return canvas.toDataURL('image/jpeg', 0.87);
  } finally { image.close(); }
}

export function bindIdentity(main, { api, toast }) {
  const form = $('.profile-form', main);
  if (!form) return;
  const nick = form.elements.nickname, file = $('input[type=file]', form), clear = $('[data-clear]', form);
  const save = $('.primary', form);
  let original = profile, photo = original.photo;
  function preview() {
    $('#nick-count', form).textContent = nick.value.length + '/30';
    nick.setCustomValidity(nick.value === '' || validDisplayName(nick.value, 30) ? '' : '공백이나 보이지 않는 문자만 입력할 수 없어요. 특수 제어 문자도 빼 주세요.');
    $('.profile-avatar', form).outerHTML = avatar({ nickname: nick.value, photo });
    clear.hidden = !photo;
    save.disabled = nick.value.trim() === original.nickname && photo === original.photo;
  }
  nick.oninput = preview;
  $('[data-pick]', form).onclick = () => file.click();
  clear.onclick = async () => {
    const confirmed = await ask('프로필 사진을 삭제할까요?', {
      sub: '사진을 지운 뒤 저장을 눌러야 변경 사항이 적용돼요.',
      ok: '사진 삭제', danger: true, focusCancel: true,
    });
    if (!confirmed) return;
    photo = '';
    preview();
  };
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    file.value = '';
    form.inert = true;
    try { photo = await thumbnail(selected); preview(); }
    catch { toast('10MB 이하의 JPG, PNG, WebP 사진을 선택해 주세요.'); }
    finally { form.inert = false; }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (save.disabled) return;
    form.inert = true;
    try {
      const next = await api('POST', '/api/profile', { nickname: nick.value, photo });
      revision++;
      updateProfile(next);
      original = next;
      nick.value = next.nickname;
      preview();
      toast('프로필을 저장했어요');
    } catch { /* api에서 안내 */ } finally { form.inert = false; }
  };
  const section = $('#set-devices', main);
  function bindDevices() {
    const editor = $('form', section);
    const device = editor.elements.device;
    device.oninput = () => device.setCustomValidity(validDisplayName(device.value, 60) ? '' : '기기 이름을 60자 이내로 입력해 주세요. 공백만 있는 이름이나 제어 문자는 사용할 수 없어요.');
    $('[data-edit]', section).onclick = () => { editor.hidden = false; editor.elements.device.select(); };
    $('[data-cancel]', editor).onclick = () => { editor.reset(); device.setCustomValidity(''); editor.hidden = true; };
    editor.onsubmit = async e => {
      e.preventDefault();
      editor.inert = true;
      try {
        const info = await api('POST', '/api/devices', { name: editor.elements.device.value, type: editor.elements.kind.value });
        $('.device-list', section).outerHTML = deviceHTML(info);
        bindDevices();
        toast('기기 정보를 저장했어요');
      } catch { /* api에서 안내 */ } finally { editor.inert = false; }
    };
  }
  bindDevices();
}
