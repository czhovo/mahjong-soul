import http from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ControllerManager} from './controller-manager.mjs';
import {
  getMatchAnalytics,
  getWinGallery,
  resolveSafeMediaPath,
  listReplayRuns,
  getReplaySession,
} from './analytics.mjs';
import {getSystemDiagnostics, probeGameWindows} from './system-diagnostics.mjs';
import {
  getCharacterCatalog,
  resolveSafeCharacterAsset,
  resolveSafeEmoteAsset,
} from './characters.mjs';
import {thumbnailService} from './thumbnails.mjs';
import {
  buildResidentArgs,
  inspectConfigFile,
  saveManagedConfig,
  loadPresets,
  saveCustomPreset,
  deleteCustomPreset,
} from './presets.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(UI_DIR, 'public');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
});

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(Object.assign(new Error('请求体过大'), {statusCode: 413}));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        rejectBody(Object.assign(new Error('无效的 JSON 请求体'), {statusCode: 400}));
      }
    });
    req.on('error', err => rejectBody(err));
  });
}

async function serveStaticFile(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel.includes('..') || rel.includes('\0')) {
    sendJson(res, 403, {error: '禁止访问'});
    return;
  }
  const target = resolve(PUBLIC_DIR, rel);
  const baseWithSep = PUBLIC_DIR.endsWith(sep) ? PUBLIC_DIR : PUBLIC_DIR + sep;
  if (!target.startsWith(baseWithSep)) {
    sendJson(res, 403, {error: '禁止访问'});
    return;
  }
  try {
    const st = await stat(target);
    if (!st.isFile()) {
      sendJson(res, 404, {error: '资源不存在'});
      return;
    }
    const content = await readFile(target);
    const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': extname(target) === '.html' ? 'no-cache' : 'public, max-age=60',
      'Content-Length': content.length,
    });
    res.end(content);
  } catch {
    sendJson(res, 404, {error: '资源不存在'});
  }
}

export function createUiServer({
  controller = new ControllerManager(),
  probeWindowsFn = probeGameWindows,
  diagnosticsFn = getSystemDiagnostics,
  presetsPath,
  configsDir,
} = {}) {
  const sseClients = new Set();

  const broadcast = (eventName, payload) => {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const onLog = row => broadcast('log', row);
  const onState = snap => broadcast('state', snap);
  const onCleared = () => broadcast('logs_cleared', {at: new Date().toISOString()});

  controller.on('log', onLog);
  controller.on('state', onState);
  controller.on('logs_cleared', onCleared);

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 20000);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    try {
      // SSE real-time stream
      if (method === 'GET' && path === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        sseClients.add(res);
        res.write(`event: init\ndata: ${JSON.stringify({
          snapshot: controller.getSnapshot(),
          logs: controller.getLogs({limit: 400}),
        })}\n\n`);
        const cleanup = () => sseClients.delete(res);
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        return;
      }

      if (method === 'GET' && path === '/favicon.ico') {
        res.writeHead(204, {'Cache-Control': 'public, max-age=86400'});
        res.end();
        return;
      }

      // Controller state & lifecycle
      if (method === 'GET' && path === '/api/status') {
        sendJson(res, 200, controller.getSnapshot());
        return;
      }

      if (method === 'GET' && path === '/api/logs') {
        const sinceId = Number(url.searchParams.get('since') || 0);
        const limit = Number(url.searchParams.get('limit') || 500);
        sendJson(res, 200, {items: controller.getLogs({sinceId, limit})});
        return;
      }

      if (method === 'GET' && path === '/api/logs/export') {
        const text = controller.exportLogsText();
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="tingfeng-log-${stamp}.txt"`,
          'Content-Length': Buffer.byteLength(text),
        });
        res.end(text);
        return;
      }

      if (method === 'POST' && path === '/api/logs/clear') {
        controller.clearLogs();
        sendJson(res, 200, {ok: true});
        return;
      }

      if (method === 'POST' && path === '/api/preview-args') {
        const body = await readJsonBody(req);
        const built = buildResidentArgs(body);
        sendJson(res, 200, built);
        return;
      }

      if (method === 'POST' && path === '/api/control/start') {
        const body = await readJsonBody(req);
        const snapshot = controller.start(body);
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'POST' && path === '/api/control/stop') {
        const body = await readJsonBody(req);
        const snapshot = controller.stop({force: Boolean(body?.force)});
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'POST' && path === '/api/control/stop-after-match') {
        const snapshot = controller.toggleStopAfterMatch();
        sendJson(res, 200, snapshot);
        return;
      }

      // Config file validation & managed saving
      if (method === 'POST' && path === '/api/config/inspect') {
        const body = await readJsonBody(req);
        const result = await inspectConfigFile(body?.path, Number(body?.players) === 3 ? 3 : 4);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && path === '/api/config/save') {
        const body = await readJsonBody(req);
        const saved = await saveManagedConfig(body?.name, body?.data, Number(body?.players) === 3 ? 3 : 4, configsDir);
        sendJson(res, 200, saved);
        return;
      }

      // Presets CRUD
      if (method === 'GET' && path === '/api/presets') {
        const items = await loadPresets(presetsPath);
        sendJson(res, 200, {items});
        return;
      }

      if (method === 'POST' && path === '/api/presets') {
        const body = await readJsonBody(req);
        const saved = await saveCustomPreset(body, presetsPath);
        sendJson(res, 200, saved);
        return;
      }

      if (method === 'DELETE' && path.startsWith('/api/presets/')) {
        const id = decodeURIComponent(path.slice('/api/presets/'.length));
        const result = await deleteCustomPreset(id, presetsPath);
        sendJson(res, 200, result);
        return;
      }

      // System diagnostics & read-only window probe
      if (method === 'GET' && path === '/api/system') {
        const data = await diagnosticsFn({managedPid: controller.pid});
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && path === '/api/windows') {
        const data = await probeWindowsFn();
        sendJson(res, 200, data);
        return;
      }

      // Analytics: Match stats, Win gallery, Replay inspector
      if (method === 'GET' && path === '/api/analytics/matches') {
        const game = url.searchParams.get('game') || 'all';
        const range = url.searchParams.get('range') || 'all';
        const account = url.searchParams.get('account') || 'all';
        const limit = Number(url.searchParams.get('limit') || 150);
        const data = await getMatchAnalytics({game, range, account, limit});
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && path === '/api/analytics/wins') {
        const game = url.searchParams.get('game') || 'all';
        const tier = url.searchParams.get('tier') || 'all';
        const account = url.searchParams.get('account') || 'all';
        const query = url.searchParams.get('q') || '';
        const yaku = url.searchParams.get('yaku') || '';
        const offset = Number(url.searchParams.get('offset') || 0);
        const limit = Number(url.searchParams.get('limit') || 48);
        const data = await getWinGallery({game, tier, account, query, yaku, offset, limit});
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && path === '/api/replay/runs') {
        const game = url.searchParams.get('game') || 'all';
        const account = url.searchParams.get('account') || 'all';
        const limit = Number(url.searchParams.get('limit') || 40);
        const data = await listReplayRuns({game, account, limit});
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && path === '/api/replay/session') {
        const game = url.searchParams.get('game') || 'yonma';
        const runId = url.searchParams.get('runId') || '';
        const session = url.searchParams.get('session') || 'session';
        const data = await getReplaySession(game, runId, session);
        sendJson(res, 200, data);
        return;
      }

      // Safe local media serving (match results & win screenshots)
      if (method === 'GET' && path.startsWith('/api/media/')) {
        const parts = path.slice('/api/media/'.length).split('/');
        if (parts.length !== 3) {
          sendJson(res, 400, {error: '无效的媒体路径'});
          return;
        }
        const [game, bucket, rawName] = parts;
        const filename = decodeURIComponent(rawName);
        const full = resolveSafeMediaPath(game, bucket, filename);
        if (!full) {
          sendJson(res, 403, {error: '拒绝访问此媒体路径'});
          return;
        }
        try {
          const reqW = Number(url.searchParams.get('w') || 0);
          if (Number.isFinite(reqW) && reqW >= 64 && reqW <= 800) {
            try {
              const thumb = await thumbnailService.getThumbnail(full, reqW);
              if (thumb) {
                res.writeHead(200, {
                  'Content-Type': thumb.mime,
                  'Cache-Control': 'public, max-age=86400',
                  'Content-Length': thumb.size,
                });
                createReadStream(thumb.path).pipe(res);
                return;
              }
            } catch {}
          }
          const st = await stat(full);
          if (!st.isFile()) {
            sendJson(res, 404, {error: '图片不存在'});
            return;
          }
          const mime = MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'public, max-age=3600',
            'Content-Length': st.size,
          });
          createReadStream(full).pipe(res);
          return;
        } catch {
          sendJson(res, 404, {error: '图片不存在'});
          return;
        }
      }

      // Official Mahjong Soul Character Catalog & Safe Read-Only Asset Serving
      if (method === 'GET' && path === '/api/characters') {
        const catalog = await getCharacterCatalog();
        sendJson(res, 200, catalog);
        return;
      }

      if (method === 'GET' && path.startsWith('/api/char-asset/')) {
        const parts = path.slice('/api/char-asset/'.length).split('/');
        if (parts.length !== 2) {
          sendJson(res, 400, {error: '无效的角色资源路径'});
          return;
        }
        const folder = decodeURIComponent(parts[0]);
        const filename = decodeURIComponent(parts[1]);
        const full = resolveSafeCharacterAsset(folder, filename);
        if (!full) {
          sendJson(res, 403, {error: '拒绝访问此角色资源'});
          return;
        }
        try {
          const reqW = Number(url.searchParams.get('w') || 0);
          if (Number.isFinite(reqW) && reqW >= 64 && reqW <= 800) {
            try {
              const thumb = await thumbnailService.getThumbnail(full, reqW);
              if (thumb) {
                res.writeHead(200, {
                  'Content-Type': thumb.mime,
                  'Cache-Control': 'public, max-age=86400',
                  'Content-Length': thumb.size,
                });
                createReadStream(thumb.path).pipe(res);
                return;
              }
            } catch {}
          }
          const st = await stat(full);
          if (!st.isFile()) {
            sendJson(res, 404, {error: '角色立绘不存在'});
            return;
          }
          const mime = MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'public, max-age=86400',
            'Content-Length': st.size,
          });
          createReadStream(full).pipe(res);
          return;
        } catch {
          sendJson(res, 404, {error: '角色立绘不存在'});
          return;
        }
      }

      if (method === 'GET' && path.startsWith('/api/char-emote/')) {
        const parts = path.slice('/api/char-emote/'.length).split('/');
        if (parts.length !== 2) {
          sendJson(res, 400, {error: '无效的表情资源路径'});
          return;
        }
        const charId = decodeURIComponent(parts[0]);
        const filename = decodeURIComponent(parts[1]);
        const full = resolveSafeEmoteAsset(charId, filename);
        if (!full) {
          sendJson(res, 403, {error: '拒绝访问此表情资源'});
          return;
        }
        try {
          const st = await stat(full);
          if (!st.isFile()) {
            sendJson(res, 404, {error: '表情不存在'});
            return;
          }
          const mime = MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'public, max-age=86400',
            'Content-Length': st.size,
          });
          createReadStream(full).pipe(res);
          return;
        } catch {
          sendJson(res, 404, {error: '表情不存在'});
          return;
        }
      }

      // Unknown API route
      if (path.startsWith('/api/')) {
        sendJson(res, 404, {error: `未知接口：${method} ${path}`});
        return;
      }

      // Static frontend assets
      if (method === 'GET') {
        await serveStaticFile(res, path);
        return;
      }

      sendJson(res, 405, {error: '不支持的请求方法'});
    } catch (err) {
      const code = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
      sendJson(res, code, {error: err?.message ?? '服务端处理异常'});
    }
  });

  const closeAll = async () => {
    clearInterval(heartbeat);
    controller.off('log', onLog);
    controller.off('state', onState);
    controller.off('logs_cleared', onCleared);
    for (const res of sseClients) {
      try {
        res.end();
      } catch {}
    }
    sseClients.clear();
    thumbnailService.close();
    await controller.dispose();
    const closePromise = new Promise(resolveClose => server.close(() => resolveClose()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await closePromise;
  };

  return {server, controller, closeAll};
}
