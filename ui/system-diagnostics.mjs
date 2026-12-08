import {readFile, stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {VERSIONS} from '../version-info.mjs';
import {WindowDiscovery} from '../window-discovery.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const YONMA_ROOT = resolve(UI_DIR, '..');
const SANMA_ROOT = resolve(UI_DIR, '../sanma');

const hashCache = new Map();

async function fileSha256Cached(filePath) {
  const st = await stat(filePath);
  const cached = hashCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return {size: st.size, sha256: cached.sha256};
  }
  const buf = await readFile(filePath);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  hashCache.set(filePath, {mtimeMs: st.mtimeMs, size: st.size, sha256});
  return {size: st.size, sha256};
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function readLockInfo(lockPath) {
  try {
    const raw = (await readFile(lockPath, 'utf8')).trim();
    let pid = null;
    let meta = null;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'number') pid = parsed;
      else if (parsed && typeof parsed === 'object') {
        pid = Number.isInteger(parsed.pid) ? parsed.pid : null;
        meta = parsed;
      }
    } catch {
      const n = Number(raw);
      if (Number.isInteger(n)) pid = n;
    }
    const alive = isPidAlive(pid);
    return {exists: true, path: lockPath, pid, alive, meta};
  } catch {
    return {exists: false, path: lockPath, pid: null, alive: false, meta: null};
  }
}

async function readLatestStatus(root) {
  try {
    const statusPath = join(root, 'test-evidence', 'resident', 'status.json');
    const raw = await readFile(statusPath, 'utf8');
    const data = JSON.parse(raw);
    return {
      pid: data.pid ?? null,
      updatedAt: data.updatedAt ?? null,
      message: data.message ?? '',
      status: data.status ?? null,
      engineVersion: data.engine?.version ?? null,
    };
  } catch {
    return null;
  }
}

async function inspectEngineSet(game, release, pins) {
  const profiles = ['5p5', '3p5', '2p2'];
  const rows = [];
  for (const profile of profiles) {
    const exePath = game === 'sanma'
      ? join(SANMA_ROOT, 'engines', `tingyuan-${release}-${profile}.exe`)
      : join(YONMA_ROOT, 'engines', `${release}-${profile}`, 'bot.exe');
    const engineKey = game === 'sanma' ? 'tingyuan' : 'tingfeng';
    const expected = pins?.[engineKey]?.[release]?.[profile] ?? pins?.[release]?.[profile] ?? null;
    try {
      const {size, sha256} = await fileSha256Cached(exePath);
      rows.push({
        game,
        release,
        profile,
        searchSeconds: Number(profile.replace('p', '.')),
        exists: true,
        sizeMB: Number((size / (1024 * 1024)).toFixed(2)),
        sha256Short: sha256.slice(0, 12),
        pinned: expected !== null,
        verified: expected !== null && sha256 === expected,
        path: exePath,
      });
    } catch {
      rows.push({
        game,
        release,
        profile,
        searchSeconds: Number(profile.replace('p', '.')),
        exists: false,
        sizeMB: null,
        sha256Short: null,
        pinned: expected !== null,
        verified: false,
        path: exePath,
      });
    }
  }
  return rows;
}

export async function getSystemDiagnostics({managedPid = null} = {}) {
  let pins = {};
  try {
    pins = JSON.parse(await readFile(join(YONMA_ROOT, 'engine-pins.json'), 'utf8'));
  } catch {}

  let sanmaLayout = {verified: false, kitaComplete: false, note: null};
  try {
    const raw = JSON.parse(await readFile(join(SANMA_ROOT, 'layout.json'), 'utf8'));
    const kitaComplete = ['self', 'right', 'opposite', 'left'].every(p => raw.kita_boxes?.[p]?.length === 4);
    sanmaLayout = {
      verified: raw.verified === true,
      kitaComplete,
      reference: raw.reference ?? null,
      note: raw.note ?? null,
    };
  } catch {}

  const [
    yonmaEngines,
    sanmaEngines,
    yonmaLock,
    yonmaLiveLock,
    sanmaLock,
    sanmaLiveLock,
    yonmaStatus,
    sanmaStatus,
  ] = await Promise.all([
    inspectEngineSet('yonma', VERSIONS.tingfeng, pins),
    inspectEngineSet('sanma', VERSIONS.tingyuan, pins),
    readLockInfo(join(YONMA_ROOT, 'queue', 'resident.lock')),
    readLockInfo(join(YONMA_ROOT, 'queue', 'live-run.lock')),
    readLockInfo(join(SANMA_ROOT, 'queue', 'resident.lock')),
    readLockInfo(join(SANMA_ROOT, 'queue', 'live-run.lock')),
    readLatestStatus(YONMA_ROOT),
    readLatestStatus(SANMA_ROOT),
  ]);

  const externalRunning = [];
  for (const [game, lock, st] of [
    ['yonma', yonmaLock, yonmaStatus],
    ['sanma', sanmaLock, sanmaStatus],
  ]) {
    if (lock.exists && lock.alive && lock.pid !== managedPid) {
      externalRunning.push({game, pid: lock.pid, lockPath: lock.path, latestStatus: st});
    }
  }

  return {
    versions: {...VERSIONS},
    nodeVersion: process.version,
    platform: process.platform,
    engines: {
      yonma: yonmaEngines,
      sanma: sanmaEngines,
    },
    sanmaLayout,
    locks: {
      yonma: {resident: yonmaLock, liveRun: yonmaLiveLock},
      sanma: {resident: sanmaLock, liveRun: sanmaLiveLock},
    },
    externalRunning,
    lastStatus: {
      yonma: yonmaStatus,
      sanma: sanmaStatus,
    },
    checkedAt: new Date().toISOString(),
  };
}

export async function probeGameWindows({timeoutMs = 5000} = {}) {
  let discovery = null;
  try {
    discovery = new WindowDiscovery();
    const windows = await Promise.race([
      discovery.discover(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('窗口探测超时')), timeoutMs)),
    ]);
    const list = Array.isArray(windows) ? windows : [];
    const usable = list.length === 1 && !list[0].minimized;
    return {
      ok: true,
      count: list.length,
      usable,
      hint: list.length === 0
        ? '未检测到雀魂窗口，请先打开雀魂客户端'
        : list.length > 1
          ? `检测到 ${list.length} 个雀魂窗口，请手动选择目标窗口`
          : list[0].minimized
            ? '检测到雀魂窗口处于最小化状态（启动后将自动后台恢复）'
            : '雀魂窗口已就绪，支持静默后台操作',
      windows: list.map(w => ({
        id: w.id,
        title: w.title ?? '',
        app: w.app ?? '',
        minimized: Boolean(w.minimized),
        foreground: Boolean(w.foreground),
      })),
      probedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      usable: false,
      hint: `窗口探测失败：${err.message}`,
      windows: [],
      probedAt: new Date().toISOString(),
    };
  } finally {
    try {
      discovery?.close();
    } catch {}
  }
}
