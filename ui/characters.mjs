import {readdir, readFile, stat} from 'node:fs/promises';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(UI_DIR, '../../..');
const ASSETS_ROOT = join(REPO_ROOT, 'assets', 'majsoul-official');
const CHARACTOR_DIR = join(ASSETS_ROOT, 'charactor');
const EMO_DIR = join(ASSETS_ROOT, 'emo');
const CHARACTERS_JSON_PATH = join(ASSETS_ROOT, 'characters.json');

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_CHAR_ID_RE = /^\d{4,10}$/;
const ALLOWED_EXT = new Set(['.png', '.webp', '.jpg', '.jpeg']);

const ASSET_SLOTS = Object.freeze([
  ['full', 'full.png'],
  ['half', 'half.png'],
  ['bighead', 'bighead.png'],
  ['smallhead', 'smallhead.png'],
  ['waitingroom', 'waitingroom.png'],
]);

let catalogCache = null;
let catalogPromise = null;

function classifySkinTags(skin, charNameChs) {
  const name = String(skin?.name_chs ?? '');
  const folder = String(skin?.folder ?? '').toLowerCase();
  const tags = [];
  if (name === charNameChs || (!folder.includes('_') && name !== '契约')) {
    tags.push('original');
  }
  if (name === '契约' || folder.endsWith('_0')) {
    tags.push('bond');
  }
  if (/夏|海滩|滨|泳|浪|风吹拂|花火|夏日/.test(name) || /_(yz|haitanpaidui|xr|yy)$/.test(folder)) {
    tags.push('summer');
  }
  if (/春|年|岁|贺|今朝|初诣|瑞雪|迎新|元宵|昭华|万象|芳意/.test(name) || /_(cj|xn|yd|xinnianchuzhi)$/.test(folder)) {
    tags.push('festival');
  }
  if (/圣诞|冬|雪|暖冬|白/.test(name) || /_(sd|sdj)$/.test(folder)) {
    tags.push('winter');
  }
  if (/万圣|暗夜|魇魔|舞会|怪盗|兔耳|派对|霓虹|夜|华尔兹|礼颂|罗裳|霓裳/.test(name) || /_(ws|wsj|lf|bunny|phantom|dress)$/.test(folder)) {
    tags.push('party');
  }
  return [...new Set(tags)];
}

async function inspectSkinFolder(folder) {
  if (!folder || !SAFE_SEGMENT_RE.test(folder)) {
    return {assets: {}, hasSpine: false};
  }
  const dir = join(CHARACTOR_DIR, folder);
  let entries;
  try {
    entries = await readdir(dir, {withFileTypes: true});
  } catch {
    return {assets: {}, hasSpine: false};
  }
  const fileSet = new Set();
  let hasSpine = false;
  for (const e of entries) {
    if (e.isFile()) fileSet.add(e.name.toLowerCase());
    else if (e.isDirectory() && e.name.toLowerCase() === 'spine') hasSpine = true;
  }
  const assets = {};
  for (const [slot, filename] of ASSET_SLOTS) {
    if (fileSet.has(filename)) {
      assets[slot] = `/api/char-asset/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
    }
  }
  return {assets, hasSpine};
}

async function inspectEmoteFolder(charId) {
  const idStr = String(charId ?? '');
  if (!SAFE_CHAR_ID_RE.test(idStr)) return [];
  const dir = join(EMO_DIR, `e${idStr}`);
  let entries;
  try {
    entries = await readdir(dir, {withFileTypes: true});
  } catch {
    return [];
  }
  const classifyEmote = name => {
    if (/^l_\d+\.png$/i.test(name)) return 'hd_sticker';
    const numMatch = /^(\d+)\.png$/i.exec(name);
    if (numMatch && Number(numMatch[1]) <= 12) return 'sticker';
    return 'event';
  };
  const catRank = {hd_sticker: 0, sticker: 1, event: 2};

  const files = entries
    .filter(e => e.isFile() && extname(e.name).toLowerCase() === '.png' && SAFE_SEGMENT_RE.test(e.name))
    .map(e => ({name: e.name, category: classifyEmote(e.name)}))
    .sort((a, b) => {
      if (catRank[a.category] !== catRank[b.category]) return catRank[a.category] - catRank[b.category];
      const na = Number.parseInt(a.name.replace(/^l_/i, ''), 10);
      const nb = Number.parseInt(b.name.replace(/^l_/i, ''), 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return a.name.localeCompare(b.name);
    });
  return files.map(({name, category}) => ({
    name,
    category,
    url: `/api/char-emote/${encodeURIComponent(idStr)}/${encodeURIComponent(name)}`,
  }));
}

async function buildCatalog() {
  let raw;
  try {
    raw = await readFile(CHARACTERS_JSON_PATH, 'utf8');
  } catch {
    return {available: false, totalCharacters: 0, totalSkins: 0, totalSpineSkins: 0, characters: []};
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {available: false, totalCharacters: 0, totalSkins: 0, totalSpineSkins: 0, characters: []};
  }
  if (!Array.isArray(parsed)) {
    return {available: false, totalCharacters: 0, totalSkins: 0, totalSpineSkins: 0, characters: []};
  }

  let totalSkins = 0;
  let totalSpineSkins = 0;
  const characters = await Promise.all(parsed.map(async entry => {
    const id = Number(entry.id);
    const skinsRaw = Array.isArray(entry.skins) ? entry.skins : [];
    const [skins, emotes] = await Promise.all([
      Promise.all(skinsRaw.map(async s => {
        const {assets, hasSpine} = await inspectSkinFolder(s.folder);
        if (!assets.full && !assets.bighead && !assets.half) return null;
        const tags = classifySkinTags(s, entry.name_chs);
        if (hasSpine) tags.push('spine');
        return {
          skinId: Number(s.skin_id),
          nameChs: s.name_chs || entry.name_chs || s.folder,
          nameJp: s.name_jp || '',
          nameEn: s.name_en || '',
          folder: s.folder,
          isBond: tags.includes('bond'),
          hasSpine,
          tags,
          assets,
        };
      })),
      inspectEmoteFolder(id),
    ]);

    const validSkins = skins.filter(Boolean);
    if (!validSkins.length) return null;
    totalSkins += validSkins.length;
    totalSpineSkins += validSkins.filter(s => s.hasSpine).length;

    const defaultSkin = validSkins[0];
    return {
      id,
      nameChs: entry.name_chs || defaultSkin.nameChs,
      nameJp: entry.name_jp || '',
      nameEn: entry.name_en || '',
      defaultFolder: defaultSkin.folder,
      skinCount: validSkins.length,
      hasSpine: validSkins.some(s => s.hasSpine),
      emoteCount: emotes.length,
      emotes,
      skins: validSkins,
    };
  }));

  const validChars = characters.filter(Boolean);
  return {
    available: validChars.length > 0,
    totalCharacters: validChars.length,
    totalSkins,
    totalSpineSkins,
    characters: validChars,
  };
}

export async function getCharacterCatalog() {
  if (catalogCache) return catalogCache;
  if (!catalogPromise) {
    catalogPromise = buildCatalog().then(res => {
      catalogCache = res;
      catalogPromise = null;
      return res;
    }).catch(err => {
      catalogPromise = null;
      throw err;
    });
  }
  return catalogPromise;
}

export function resolveSafeCharacterAsset(folder, filename) {
  if (typeof folder !== 'string' || typeof filename !== 'string') return null;
  if (!SAFE_SEGMENT_RE.test(folder) || !SAFE_SEGMENT_RE.test(filename)) return null;
  if (folder.includes('..') || filename.includes('..')) return null;
  if (!ALLOWED_EXT.has(extname(filename).toLowerCase())) return null;

  const full = resolve(CHARACTOR_DIR, folder, filename);
  const baseWithSep = CHARACTOR_DIR.endsWith(sep) ? CHARACTOR_DIR : CHARACTOR_DIR + sep;
  if (!full.startsWith(baseWithSep)) return null;
  return full;
}

export function resolveSafeEmoteAsset(charId, filename) {
  const idStr = String(charId ?? '');
  if (!SAFE_CHAR_ID_RE.test(idStr) || typeof filename !== 'string') return null;
  if (!SAFE_SEGMENT_RE.test(filename) || filename.includes('..')) return null;
  if (!ALLOWED_EXT.has(extname(filename).toLowerCase())) return null;

  const full = resolve(EMO_DIR, `e${idStr}`, filename);
  const baseWithSep = EMO_DIR.endsWith(sep) ? EMO_DIR : EMO_DIR + sep;
  if (!full.startsWith(baseWithSep)) return null;
  return full;
}

export async function checkCharacterAssetsExist() {
  try {
    const st = await stat(CHARACTERS_JSON_PATH);
    return st.isFile();
  } catch {
    return false;
  }
}
