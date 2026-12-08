import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveDefaultPython} from '../platform-paths.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = join(UI_DIR, 'thumb-worker.py');
const PYTHON_BIN = resolveDefaultPython();
const CACHE_DIR = join(tmpdir(), 'tingfeng-ui-thumb-cache-v1');

class ThumbnailService {
  constructor() {
    this.worker = null;
    this.ready = null;
    this.pending = new Map();
    this.inFlight = new Map();
    this.disabled = false;
    this.cacheDirReady = false;
  }

  _ensureWorker() {
    if (this.disabled) return Promise.reject(new Error('thumb worker disabled'));
    if (this.worker && this.worker.exitCode === null && this.ready) return this.ready;

    const proc = spawn(PYTHON_BIN, ['-u', '-X', 'utf8', WORKER_SCRIPT], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.worker = proc;
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');

    let buf = '';
    this.ready = new Promise((resolve, reject) => {
      const readyTimer = setTimeout(() => {
        reject(new Error('thumb worker startup timeout'));
      }, 6000);

      proc.stdout.on('data', chunk => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.type === 'ready') {
              clearTimeout(readyTimer);
              resolve();
              continue;
            }
            const job = this.pending.get(msg.id);
            if (job) {
              clearTimeout(job.timer);
              this.pending.delete(msg.id);
              if (msg.ok) job.resolve();
              else job.reject(new Error(msg.error || 'thumb generation failed'));
            }
          } catch {}
        }
      });

      const failAll = err => {
        clearTimeout(readyTimer);
        reject(err);
        for (const job of this.pending.values()) {
          clearTimeout(job.timer);
          job.reject(err);
        }
        this.pending.clear();
        if (this.worker === proc) {
          this.worker = null;
          this.ready = null;
        }
      };

      proc.on('error', err => {
        this.disabled = true;
        failAll(err);
      });
      proc.on('exit', code => {
        failAll(new Error(`thumb worker exited (${code})`));
      });
    });

    this.ready.catch(() => {});
    return this.ready;
  }

  async getThumbnail(srcPath, maxWidth = 420) {
    const clampedW = Math.max(64, Math.min(800, Math.round(Number(maxWidth) || 420)));
    const st = await stat(srcPath);
    if (!st.isFile()) return null;

    if (!this.cacheDirReady) {
      await mkdir(CACHE_DIR, {recursive: true});
      this.cacheDirReady = true;
    }

    const key = createHash('sha1')
      .update(`${srcPath}|${st.mtimeMs}|${st.size}|${clampedW}`)
      .digest('hex');
    const dstPath = join(CACHE_DIR, `${key}.webp`);

    try {
      const cachedStat = await stat(dstPath);
      if (cachedStat.isFile() && cachedStat.size > 0) {
        return {path: dstPath, size: cachedStat.size, mime: 'image/webp'};
      }
    } catch {}

    if (this.inFlight.has(dstPath)) {
      await this.inFlight.get(dstPath);
      const cachedStat = await stat(dstPath);
      return {path: dstPath, size: cachedStat.size, mime: 'image/webp'};
    }

    const task = (async () => {
      await this._ensureWorker();
      const id = randomUUID();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('thumb timeout'));
        }, 8000);
        this.pending.set(id, {resolve, reject, timer});
        this.worker.stdin.write(JSON.stringify({
          id,
          src: srcPath,
          dst: dstPath,
          maxWidth: clampedW,
          quality: 80,
        }) + '\n');
      });
    })();

    this.inFlight.set(dstPath, task);
    try {
      await task;
      const outStat = await stat(dstPath);
      return {path: dstPath, size: outStat.size, mime: 'image/webp'};
    } finally {
      this.inFlight.delete(dstPath);
    }
  }

  close() {
    if (this.worker && this.worker.exitCode === null) {
      try { this.worker.stdin.end(); } catch {}
      try { this.worker.kill(); } catch {}
    }
    this.worker = null;
    this.ready = null;
  }
}

export const thumbnailService = new ThumbnailService();
