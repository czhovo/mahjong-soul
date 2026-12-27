import {readFile, writeFile, mkdir, access} from 'node:fs/promises';
import {dirname, join, resolve, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseResidentArgs} from '../resident-args.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const INTERFACE_DIR = resolve(UI_DIR, '..');
export const PRESETS_PATH = join(UI_DIR, 'user-presets.json');
export const CONFIGS_DIR = join(UI_DIR, 'configs');

const ROOM_FLAGS = {
  bronze: '-b',
  silver: '-s',
  gold: '-g',
  jade: '-t',
};

export const BUILTIN_PRESETS = Object.freeze([
  {
    id: 'builtin-yonma-wait',
    name: '四麻 · 等待进局',
    description: '启动自检后仅等待进入对局，适合手动选房或友人场',
    builtin: true,
    options: {players: 4, scheduledWinds: 1, room: null, fastStart: false, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-yonma-gold',
    name: '四麻 · 金之间东风',
    description: '启动自检完成后自动进入段位场金之间四人东，支持续战',
    builtin: true,
    options: {players: 4, scheduledWinds: 1, room: 'gold', fastStart: false, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-yonma-gold-south',
    name: '四麻 · 金之间半庄',
    description: '启动自检完成后自动进入段位场金之间四人南，支持续战',
    builtin: true,
    options: {players: 4, scheduledWinds: 2, room: 'gold', fastStart: false, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-yonma-jade-short',
    name: '四麻 · 玉之间短预算',
    description: '自动开玉之间四人东并使用短预算档位（-l：3p5 → 2p2）',
    builtin: true,
    options: {players: 4, scheduledWinds: 1, room: 'jade', fastStart: false, shortOnly: true, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-sanma-gold',
    name: '三麻 · 金之间东风（听元）',
    description: '三人场自动开局金之间三人东，启动后检验三麻标定与拔北',
    builtin: true,
    options: {players: 3, scheduledWinds: 1, room: 'gold', fastStart: false, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-sanma-gold-south',
    name: '三麻 · 金之间半庄（听元）',
    description: '三人场自动开局金之间三人南，启动后检验三麻标定与拔北',
    builtin: true,
    options: {players: 3, scheduledWinds: 2, room: 'gold', fastStart: false, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
  {
    id: 'builtin-fast-takeover',
    name: '紧急接管模式 (-f)',
    description: '跳过启动自检与初始开局流程，立即接管当前对局',
    builtin: true,
    options: {players: 4, scheduledWinds: 1, room: null, fastStart: true, shortOnly: false, saveAllScreenshots: false, naku: false, configPath: ''},
  },
]);

export function normalizeLaunchOptions(input = {}) {
  const players = Number(input.players) === 3 ? 3 : 4;
  const scheduledWinds = Number(input.scheduledWinds) === 2 || input.south === true ? 2 : 1;
  const room = input.room && ROOM_FLAGS[input.room] ? input.room : null;
  const configPath = typeof input.configPath === 'string' ? input.configPath.trim() : '';
  const rawWindowId = Number(input.windowId);
  const windowId = Number.isSafeInteger(rawWindowId) && rawWindowId > 0 ? rawWindowId : null;
  return {
    players,
    scheduledWinds,
    room,
    fastStart: Boolean(input.fastStart),
    shortOnly: Boolean(input.shortOnly),
    saveAllScreenshots: Boolean(input.saveAllScreenshots),
    naku: Boolean(input.naku),
    configPath,
    windowId,
  };
}

export function buildResidentArgs(input = {}) {
  const opt = normalizeLaunchOptions(input);
  const args = [opt.players === 3 ? '-3' : '-4'];
  if (opt.scheduledWinds === 2) args.push('-h');
  if (opt.configPath) {
    if (!isAbsolute(opt.configPath)) {
      throw new Error('配置文件路径必须是绝对路径');
    }
    args.push(opt.configPath);
  }
  if (opt.room) args.push(ROOM_FLAGS[opt.room]);
  if (opt.saveAllScreenshots) args.push('-d');
  if (opt.fastStart) args.push('-f');
  if (opt.shortOnly) args.push('-l');
  if (opt.naku) args.push('--naku');
  if (opt.windowId !== null) args.push('--window', String(opt.windowId));

  // Authoritative validation through resident-args.mjs itself
  const parsed = parseResidentArgs(args);
  const quoted = args.map(a => (/\s/.test(a) ? `"${a}"` : a));
  const commandPreview = `node resident.mjs ${quoted.join(' ')}`;
  return {options: opt, args, parsed, commandPreview, cwd: INTERFACE_DIR};
}

export function validateConfigJsonObject(data, players = 4) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('配置文件根节点必须是 JSON 对象');
  }
  const warnings = [];
  if (data.scheduledWinds !== undefined) {
    if (![1, 2].includes(data.scheduledWinds)) {
      throw new Error('scheduledWinds 必须为 1（东风）或 2（半庄）');
    }
  }
  if (data.initialScores !== undefined) {
    const expected = players === 3 ? 3 : 4;
    if (!Array.isArray(data.initialScores) || data.initialScores.length !== expected || data.initialScores.some(v => !Number.isInteger(v) || v < 0)) {
      throw new Error(`initialScores 必须是 ${expected} 个非负整数`);
    }
  }
  if (data.autoRematch !== undefined && typeof data.autoRematch !== 'boolean') {
    throw new Error('autoRematch 必须为布尔值');
  }
  if (data.pollMs !== undefined && (!Number.isFinite(data.pollMs) || data.pollMs < 50 || data.pollMs > 5000)) {
    warnings.push('pollMs 建议设置在 50~5000 毫秒之间');
  }
  return {valid: true, warnings};
}

export async function inspectConfigFile(filePath, players = 4) {
  if (!filePath || typeof filePath !== 'string') {
    return {exists: false, valid: false, error: '未提供路径'};
  }
  const trimmed = filePath.trim();
  if (!isAbsolute(trimmed)) {
    return {exists: false, valid: false, error: '必须填写配置文件的绝对路径'};
  }
  try {
    await access(trimmed);
  } catch {
    return {exists: false, valid: false, error: '文件不存在或无法访问'};
  }
  try {
    const raw = await readFile(trimmed, 'utf8');
    const data = JSON.parse(raw);
    const check = validateConfigJsonObject(data, players);
    return {exists: true, valid: true, data, warnings: check.warnings};
  } catch (err) {
    return {exists: true, valid: false, error: err.message};
  }
}

export async function saveManagedConfig(name, data, players = 4, targetDir = CONFIGS_DIR) {
  const stem = String(name ?? '').trim().replace(/\.json$/i, '');
  const safeName = stem.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
  if (!safeName) throw new Error('配置文件名称不能为空');
  validateConfigJsonObject(data, players);
  await mkdir(targetDir, {recursive: true});
  const target = join(targetDir, `${safeName}.json`);
  await writeFile(target, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return {path: target, data};
}

export async function loadPresets(filePath = PRESETS_PATH) {
  let custom = [];
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      custom = parsed
        .filter(item => item && typeof item.id === 'string' && typeof item.name === 'string')
        .map(item => ({
          id: item.id,
          name: item.name.slice(0, 40),
          description: String(item.description ?? '').slice(0, 120),
          builtin: false,
          options: normalizeLaunchOptions(item.options),
        }));
    }
  } catch {
    custom = [];
  }
  return [...BUILTIN_PRESETS, ...custom];
}

export async function saveCustomPreset({id, name, description = '', options = {}}, filePath = PRESETS_PATH) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('预设名称不能为空');
  const norm = normalizeLaunchOptions(options);
  // Validate args before saving
  buildResidentArgs(norm);

  const all = await loadPresets(filePath);
  const custom = all.filter(p => !p.builtin);
  const presetId = id && !String(id).startsWith('builtin-')
    ? String(id)
    : `custom-${Date.now().toString(36)}`;
  const entry = {
    id: presetId,
    name: cleanName.slice(0, 40),
    description: String(description ?? '').trim().slice(0, 120),
    builtin: false,
    options: norm,
  };
  const idx = custom.findIndex(p => p.id === presetId);
  if (idx >= 0) custom[idx] = entry;
  else custom.unshift(entry);
  await writeFile(filePath, JSON.stringify(custom, null, 2) + '\n', 'utf8');
  return entry;
}

export async function deleteCustomPreset(id, filePath = PRESETS_PATH) {
  if (!id || String(id).startsWith('builtin-')) {
    throw new Error('内置预设不可删除');
  }
  const all = await loadPresets(filePath);
  const custom = all.filter(p => !p.builtin && p.id !== id);
  await writeFile(filePath, JSON.stringify(custom, null, 2) + '\n', 'utf8');
  return {deleted: id};
}
