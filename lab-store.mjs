import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LANGS, LANG_IDS } from './public/lang.js';
import { validMinute } from './public/lab-plan.js';

const idPattern = /^(?:\d{4}-\d\d-\d\d_\d{6}-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fail = message => { throw Object.assign(Error(message), { status: 400 }); };
const prefs = obj => Object.fromEntries(['theme', 'theme-sched', 'show-rom', 'show-stress', 'hint-word', 'help-tab', 'pdf-opts', 'vocab-ui', 'ai-w']
  .filter(k => typeof obj?.[k] === 'string' && obj[k].length <= 64000).map(k => [k, obj[k]]));

function plain(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) fail('연결된 파일이나 폴더는 보관할 수 없어요.');
  return st;
}
function read(dir, name) {
  const file = path.join(dir, name);
  if (plain(file)?.isFile()) return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function copyState(from, to) {
  for (const name of ['config.json', 'profile.json', 'pdf', 'audio', ...LANG_IDS.map(id => LANGS[id].db)]) {
    const src = path.join(from, name);
    if (plain(src)) fs.cpSync(src, path.join(to, name), { recursive: true, filter: file => !!plain(file) });
  }
}

export function labStore(root, data, writeAtomic) {
  const folder = type => {
    const dir = path.join(root, type);
    if (!plain(dir)) fs.mkdirSync(dir);
    return dir;
  };
  function entry(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) fail('저장 지점을 다시 선택하세요.');
    const dir = path.join(folder(id.length === 36 ? 'snapshots' : 'previous'), id);
    if (!plain(dir)?.isDirectory()) fail('저장 지점을 찾지 못했어요.');
    return dir;
  }
  function describe(dir, name, settings, sentences) {
    writeAtomic(path.join(dir, 'lab-state.json'), JSON.stringify({
      name, saved: Date.now(), settings: prefs(settings), sentences,
    }));
  }
  function list() {
    const items = [];
    for (const type of ['snapshots', 'previous']) {
      for (const id of fs.readdirSync(folder(type))) {
        if (!idPattern.test(id) || (type === 'snapshots') !== (id.length === 36)) continue;
        try {
          const dir = entry(id);
          const config = read(dir, 'config.json');
          if (!config) continue;
          const info = read(dir, 'lab-state.json');
          items.push({ id, name: info?.name || '자동 보관', saved: info?.saved || fs.statSync(dir).mtimeMs,
            lang: LANGS[config.lang]?.name || '언어 선택 전', time: config.labTime || null,
            sentences: info?.sentences, auto: type === 'previous' });
        } catch { /* 읽을 수 없는 항목 때문에 다른 저장 지점을 숨기지 않는다. */ }
      }
    }
    return items.sort((a, b) => b.saved - a.saved);
  }
  function save(body, sentences) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) fail('저장 이름은 1~60자로 입력해 주세요.');
    const id = randomUUID();
    const stage = fs.mkdtempSync(path.join(root, 'saving-'));
    try {
      copyState(data, stage);
      describe(stage, name, body.settings, sentences);
      fs.renameSync(stage, path.join(folder('snapshots'), id));
    } catch (e) { // 복사 도중 실패하면 반쯤 복사된 임시 폴더를 남기지 않음
      fs.rmSync(stage, { recursive: true, force: true });
      throw e;
    }
    return { id };
  }
  function restore(id, next) {
    const dir = entry(id);
    copyState(dir, next);
    const config = read(next, 'config.json');
    if (!config || !Array.isArray(config.langs) || config.langs.some(x => !LANG_IDS.includes(x))
      || (config.lang && !LANG_IDS.includes(config.lang)) || (config.labTime && !validMinute(config.labTime)))
      fail('저장된 설정을 읽지 못했어요. 현재 기록을 유지해요.');
    delete config.dataDir;
    delete config.codeSeen;
    config.machineId = randomUUID();
    return { config, settings: prefs(read(dir, 'lab-state.json')?.settings) };
  }
  function remove(id) {
    const dir = entry(id);
    fs.renameSync(dir, path.join(folder('removed'), id));
    return { ok: true };
  }
  return { list, save, restore, remove, describe };
}
