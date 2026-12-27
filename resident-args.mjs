const ROOM_BY_FLAG = {'-b': 'bronze', '-s': 'silver', '-g': 'gold', '-t': 'jade'};
const ROOM_TIER_BY_FLAG = {'-b': 'gold', '-s': 'gold', '-g': 'gold', '-t': 'jade'};
const ROOM_FLAGS = new Set(['-b', '-s', '-g', '-t']);
const EAST_FLAGS = new Set(['-e', '--east']);
const SOUTH_FLAGS = new Set(['-h', '--south', '--hanchan']);
const KNOWN_FLAGS = new Set(['-b', '-s', '-g', '-t', '-d', '-f', '-l', '-3', '-4', '-e', '--east', '-h', '--south', '--hanchan', '--naku', '--no-naku', '--single']);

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
  const modes = rest.filter(a => ROOM_FLAGS.has(a));
  if (modes.length > 1) throw Error('场次参数最多只能选择一个：-b 铜之间 / -s 银之间 / -g 金之间 / -t 玉之间');
  const lengths = rest.filter(a => EAST_FLAGS.has(a) || SOUTH_FLAGS.has(a));
  if (lengths.length > 1) throw Error('场次长度最多只能选择一个：-e/--east 东风 / -h/--south/--hanchan 半庄');
  const paths = rest.filter(a => !KNOWN_FLAGS.has(a));
  if (paths.length > 1 || paths.some(a => a.startsWith('-'))) {
    throw Error('用法：node resident.mjs [-3|-4] [-e|--east|-h|--south|--hanchan] [配置文件绝对路径] [-b|-s|-g|-t] [-d] [-f] [-l] [--single] [--naku|--no-naku] [--window <HWND>]');
  }
  const roomFlag = modes[0] ?? null;
  const roomTier = roomFlag ? ROOM_TIER_BY_FLAG[roomFlag] : 'unknown';
  const fastStart = rest.includes('-f');
  const lengthFlag = lengths[0] ?? null;
  const south = lengthFlag ? SOUTH_FLAGS.has(lengthFlag) : null;
  const naku = rest.lastIndexOf('--no-naku') > rest.lastIndexOf('--naku') ? false : true;
  return {
    ...(tables.length ? {players: tables[0] === '-3' ? 3 : 4} : {}),
    ...(south !== null ? {scheduledWinds: south ? 2 : 1, south} : {}),
    naku,
    ...(windowId !== null ? {windowId} : {}),
    configPath: paths[0] ?? null,
    room: roomFlag ? ROOM_BY_FLAG[roomFlag] : null,
    roomTier,
    autoStart: roomFlag !== null,
    fastStart,
    briefPostMatch: roomFlag === '-b',
    singleMatch: fastStart,
    stopAfterMatch: rest.includes('--single'),
    ...(rest.includes('-l') ? {shortOnly: true} : {}),
    saveAllScreenshots: rest.includes('-d'),
    ...(roomFlag === '-g' ? {goldRoom: true} : {}),
    ...(roomFlag === '-t' ? {jadeRoom: true} : {}),
  };
}
