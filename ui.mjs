import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createUiServer} from './ui/server.mjs';
import {VERSIONS} from './version-info.mjs';

export function parseUiCliArgs(args = []) {
  let port = 3820;
  let host = '127.0.0.1';
  let openBrowser = true;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-open') {
      openBrowser = false;
    } else if (a === '--open') {
      openBrowser = true;
    } else if (a === '--port' && args[i + 1] !== undefined) {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('无效端口号：' + args[i]);
      port = n;
    } else if (a.startsWith('--port=')) {
      const n = Number(a.slice(7));
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('无效端口号：' + a.slice(7));
      port = n;
    } else if (a === '--host' && args[i + 1] !== undefined) {
      host = args[++i];
    } else if (a.startsWith('--host=')) {
      host = a.slice(7);
    } else if (a === '-h' || a === '--help') {
      return {help: true};
    } else {
      throw new Error(`未知参数：${a}（用法：node ui.mjs [--port 3820] [--host 127.0.0.1] [--no-open]）`);
    }
  }
  return {port, host, openBrowser, help: false};
}

function openUrlInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], {windowsHide: true, detached: true, stdio: 'ignore'});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], {detached: true, stdio: 'ignore'});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], {detached: true, stdio: 'ignore'});
      child.unref();
    }
  } catch {}
}

export async function startUiApp(rawArgs = process.argv.slice(2)) {
  const cli = parseUiCliArgs(rawArgs);
  if (cli.help) {
    console.log('听风执牌控制中心前端 UI');
    console.log('用法：node ui.mjs [--port 3820] [--host 127.0.0.1] [--no-open]');
    return null;
  }

  const {server, closeAll} = createUiServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(cli.port, cli.host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : cli.port;
  const url = `http://${cli.host}:${actualPort}`;
  console.log(`听风执牌前端控制中心已启动（interface ${VERSIONS.interface} / 听风 ${VERSIONS.tingfeng} / 听元 ${VERSIONS.tingyuan}）`);
  console.log(`本地访问地址：${url}`);
  console.log('按 Ctrl+C 停止控制中心服务');

  if (cli.openBrowser) {
    openUrlInBrowser(url);
  }

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    console.log('\n正在关闭听风执牌前端控制中心…');
    await closeAll();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return {url, port: actualPort, server, closeAll};
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  startUiApp().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
