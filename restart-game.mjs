import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const run = promisify(execFile);

function resolveAppBundleFromExecutable(exePath) {
  const idx = exePath.indexOf('.app/');
  if (idx > 0) return exePath.slice(0, idx + 4);
  return null;
}

async function restartGameDarwin(window, {execute = run} = {}) {
  const executable = window?.app?.startsWith('process:') ? window.app.slice(8) : '';
  if (!Number.isSafeInteger(window?.id) || window.id <= 0 || !executable) {
    throw Error('Verified Mahjong Soul window required for restart');
  }
  const lower = executable.toLowerCase();
  const isVerifiedClient =
    /(?:^|[\\/])(?:jantama_mahjongsoul(?:\.exe)?|mahjongsoul|majsoul|雀魂麻将|雀魂麻將)$/i.test(executable) ||
    lower.includes('mahjongsoul') ||
    lower.includes('jantama');
  if (!isVerifiedClient) {
    throw Error('Verified Mahjong Soul standalone client required for restart');
  }

  let pids = [];
  if (Number.isSafeInteger(window?.pid) && window.pid > 0) {
    pids = [window.pid];
  } else {
    try {
      const psOut = await execute('/bin/ps', ['-axo', 'pid=,comm='], {timeout: 5000});
      for (const line of psOut.stdout.split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(.+)$/.exec(line);
        if (!m) continue;
        const pid = Number(m[1]);
        const comm = m[2].trim();
        if (pid > 0 && (comm === executable || comm.endsWith('/' + executable.split('/').at(-1)))) {
          pids.push(pid);
        }
      }
    } catch {}
  }

  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && pids.length > 0) {
    pids = pids.filter(pid => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    });
    if (pids.length === 0) break;
    await delay(150);
  }
  for (const pid of pids) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  const killDeadline = Date.now() + 2000;
  while (Date.now() < killDeadline && pids.length > 0) {
    pids = pids.filter(pid => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    });
    if (pids.length === 0) break;
    await delay(100);
  }

  const appBundle = resolveAppBundleFromExecutable(executable);
  const steamUrl = process.env.MAJSOUL_STEAM_URL ?? 'steam://rungameid/1329410';
  const reqW = process.env.MAJSOUL_LAUNCH_WIDTH ?? '1600';
  const reqH = process.env.MAJSOUL_LAUNCH_HEIGHT ?? '900';
  let launchedVia = 'executable';
  if (appBundle && existsSync(appBundle)) {
    await execute(
      '/usr/bin/open',
      ['-g', '-a', appBundle, '--args', '-screen-width', reqW, '-screen-height', reqH, '-screen-fullscreen', '0'],
      {timeout: 10000},
    );
    launchedVia = appBundle;
  } else if (existsSync(executable)) {
    await execute('/usr/bin/open', ['-g', executable], {timeout: 10000});
    launchedVia = executable;
  } else {
    await execute('/usr/bin/open', [steamUrl], {timeout: 10000});
    launchedVia = steamUrl;
  }
  return {restarted: true, windowId: window.id, executable, launchedVia};
}

export async function restartGame(window, {execute = run} = {}) {
  if (process.platform === 'darwin') {
    return restartGameDarwin(window, {execute});
  }
  const executable = window?.app?.startsWith('process:') ? window.app.slice(8) : '';
  if (!Number.isSafeInteger(window?.id) || window.id <= 0 || !/(?:^|[\\/])Jantama_MahjongSoul\.exe$/i.test(executable)) {
    throw Error('Verified Mahjong Soul window required for restart');
  }
  const result = await execute(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      fileURLToPath(new URL('./restart-game.ps1', import.meta.url)),
      '-WindowId',
      String(window.id),
      '-Executable',
      executable,
    ],
    {windowsHide: true, timeout: 20000},
  );
  return JSON.parse(result.stdout.trim());
}
