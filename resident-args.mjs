const ROOM_BY_FLAG = {'-b': 'bronze', '-s': 'silver', '-g': 'gold', '-t': 'jade'};
const KNOWN_FLAGS = new Set(['-b', '-s', '-g', '-t', '-d', '-f', '-l', '-3', '-4', '--naku']);

export function parseResidentArgs(args) {
  let windowId = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--window') {
      const raw = args[++i];
      if (!raw || !/^\d+$/.test(raw) || Number(raw) <= 0) {
        throw Error('无效的窗口句柄：--window 需要正整数 HWND');
      }
      windowId = Number(raw);
    } else if (a.startsWith('--window=')) {
      const raw = a.slice(9);
      if (!raw || !/^\d+$/.test(raw) || Number(raw) <= 0) {
        throw Error('无效的窗口句柄：--window 需要正整数 HWND');
      }
      windowId = Number(raw);
    } else {
      rest.push(a);
    }
  }
  const tables = rest.filter(a => ['-3', '-4'].includes(a));
  if (tables.length > 1) throw Error('场次人数最多只能选择一个：-3 三人场 / -4 四人场');
  const modes = rest.filter(a => ['-b', '-s', '-g', '-t'].includes(a));
  if (modes.length > 1) throw Error('场次参数最多只能选择一个：-b 铜之间 / -s 银之间 / -g 金之间 / -t 玉之间');
  const paths = rest.filter(a => !KNOWN_FLAGS.has(a));
  if (paths.length > 1 || paths.some(a => a.startsWith('-'))) {
    throw Error('用法：node resident.mjs [-3|-4] [配置文件绝对路径] [-b|-s|-g|-t] [-d] [-f] [-l] [--naku] [--window <HWND>]');
  }
  const roomFlag = modes[0] ?? null;
  const fastStart = rest.includes('-f');
  return {
    ...(tables.length ? {players: tables[0] === '-3' ? 3 : 4} : {}),
    ...(rest.includes('--naku') ? {naku: true} : {}),
    ...(windowId !== null ? {windowId} : {}),
    configPath: paths[0] ?? null,
    room: roomFlag ? ROOM_BY_FLAG[roomFlag] : null,
    autoStart: roomFlag !== null,
    fastStart,
    briefPostMatch: roomFlag === '-b',
    singleMatch: fastStart,
    ...(rest.includes('-l') ? {shortOnly: true} : {}),
    saveAllScreenshots: rest.includes('-d'),
    ...(roomFlag === '-g' ? {goldRoom: true} : {}),
    ...(roomFlag === '-t' ? {jadeRoom: true} : {}),
  };
}
