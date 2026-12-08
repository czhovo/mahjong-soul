import {EventEmitter} from 'node:events';
import {spawn, execFile} from 'node:child_process';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ResidentLogParser} from './log-parser.mjs';
import {UI_EVENT_PREFIX} from '../terminal-log.mjs';
import {buildResidentArgs} from './presets.mjs';
import {VERSIONS} from '../version-info.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const INTERFACE_DIR = resolve(UI_DIR, '..');
const DEFAULT_RESIDENT_SCRIPT = join(INTERFACE_DIR, 'resident.mjs');

export class ControllerManager extends EventEmitter {
  constructor({
    spawnFn = spawn,
    residentScript = DEFAULT_RESIDENT_SCRIPT,
    maxLogs = 2500,
    nodeExecutable = process.execPath,
  } = {}) {
    super();
    this.spawnFn = spawnFn;
    this.residentScript = residentScript;
    this.maxLogs = maxLogs;
    this.nodeExecutable = nodeExecutable;

    this.parser = new ResidentLogParser();
    this.child = null;
    this.running = false;
    this.stopping = false;
    this.stopSignalsSent = 0;
    this.pid = null;
    this.startedAt = null;
    this.endedAt = null;
    this.exitCode = null;
    this.exitSignal = null;
    this.launchConfig = null;
    this.commandPreview = null;

    this.logs = [];
    this.nextLogId = 1;
    this._stdoutBuf = '';
    this._stderrBuf = '';
    this._stateEmitTimer = null;
    this._forceKillTimer = null;
  }

  _emitStateNow() {
    if (this._stateEmitTimer) {
      clearTimeout(this._stateEmitTimer);
      this._stateEmitTimer = null;
    }
    this.emit('state', this.getSnapshot());
  }

  _scheduleStateEmit() {
    if (this._stateEmitTimer) return;
    this._stateEmitTimer = setTimeout(() => {
      this._stateEmitTimer = null;
      this.emit('state', this.getSnapshot());
    }, 16);
    this._stateEmitTimer.unref?.();
  }

  getSnapshot() {
    return {
      versions: {...VERSIONS},
      running: this.running,
      stopping: this.stopping,
      stopSignalsSent: this.stopSignalsSent,
      pid: this.pid,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
      launchConfig: this.launchConfig,
      commandPreview: this.commandPreview,
      live: this.parser.getState(),
      logCount: this.logs.length,
    };
  }

  getLogs({sinceId = 0, limit = 500} = {}) {
    const minId = Math.max(0, Number(sinceId) || 0);
    const maxItems = Math.max(1, Math.min(Number(limit) || 500, this.maxLogs));
    const filtered = minId > 0 ? this.logs.filter(l => l.id > minId) : this.logs;
    return filtered.slice(-maxItems);
  }

  clearLogs() {
    this.logs = [];
    this.emit('logs_cleared');
  }

  exportLogsText() {
    return this.logs.map(l => `[${l.time}] ${l.text}`).join('\n') + (this.logs.length ? '\n' : '');
  }

  _appendLog(entry) {
    const row = {id: this.nextLogId++, ...entry};
    this.logs.push(row);
    if (this.logs.length > this.maxLogs) {
      this.logs.splice(0, this.logs.length - this.maxLogs);
    }
    this.emit('log', row);
    this._scheduleStateEmit();
  }

  _tryConsumeUiEvent(line) {
    if (typeof line !== 'string' || !line.startsWith(UI_EVENT_PREFIX)) return false;
    try {
      const payload = JSON.parse(line.slice(UI_EVENT_PREFIX.length));
      if (this.parser.feedUiEvent(payload)) {
        this._scheduleStateEmit();
      }
    } catch {}
    return true;
  }

  _handleChunk(chunk, stream) {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
    if (stream === 'stdout') {
      this._stdoutBuf += text;
      const lines = this._stdoutBuf.split(/\r?\n/);
      this._stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (this._tryConsumeUiEvent(line)) continue;
        const parsed = this.parser.feed(line, 'stdout');
        if (parsed) this._appendLog(parsed);
      }
    } else {
      this._stderrBuf += text;
      const lines = this._stderrBuf.split(/\r?\n/);
      this._stderrBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (this._tryConsumeUiEvent(line)) continue;
        const parsed = this.parser.feed(line, 'stderr');
        if (parsed) this._appendLog(parsed);
      }
    }
  }

  _flushBuffers() {
    if (this._stdoutBuf.trim() && !this._tryConsumeUiEvent(this._stdoutBuf)) {
      const parsed = this.parser.feed(this._stdoutBuf, 'stdout');
      if (parsed) this._appendLog(parsed);
    }
    if (this._stderrBuf.trim() && !this._tryConsumeUiEvent(this._stderrBuf)) {
      const parsed = this.parser.feed(this._stderrBuf, 'stderr');
      if (parsed) this._appendLog(parsed);
    }
    this._stdoutBuf = '';
    this._stderrBuf = '';
  }

  start(rawOptions = {}) {
    if (this.running) {
      throw new Error('听风执牌已在运行中，请先停止当前会话');
    }
    const built = buildResidentArgs(rawOptions);
    this.parser.reset();
    this.logs = [];
    this.emit('logs_cleared');
    this._stdoutBuf = '';
    this._stderrBuf = '';
    this.stopping = false;
    this.stopSignalsSent = 0;
    this.exitCode = null;
    this.exitSignal = null;
    this.endedAt = null;
    this.startedAt = new Date().toISOString();
    this.launchConfig = built.options;
    this.commandPreview = built.commandPreview;

    const child = this.spawnFn(
      this.nodeExecutable,
      [this.residentScript, ...built.args],
      {
        cwd: INTERFACE_DIR,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          MAJSOUL_CONTROL_STDIN: '1',
          MAJSOUL_UI_TELEMETRY: '1',
          NO_COLOR: '1',
        },
      },
    );

    this.child = child;
    this.running = true;
    this.pid = child.pid ?? null;

    const startEntry = this.parser.feed(`[UI] 正在启动：${built.commandPreview}`, 'stdout');
    if (startEntry) this._appendLog({...startEntry, category: 'startup'});
    this._emitStateNow();

    child.stdout?.on('data', chunk => this._handleChunk(chunk, 'stdout'));
    child.stderr?.on('data', chunk => this._handleChunk(chunk, 'stderr'));

    child.on('error', err => {
      const entry = this.parser.feed(`进程启动失败：${err.message}`, 'stderr');
      if (entry) this._appendLog(entry);
      this.running = false;
      this.stopping = false;
      this.child = null;
      this.endedAt = new Date().toISOString();
      this._emitStateNow();
    });

    child.on('exit', (code, signal) => {
      if (this._forceKillTimer) {
        clearTimeout(this._forceKillTimer);
        this._forceKillTimer = null;
      }
      this._flushBuffers();
      this.running = false;
      this.stopping = false;
      this.exitCode = code;
      this.exitSignal = signal;
      this.endedAt = new Date().toISOString();
      this.child = null;
      const summary = code === 0
        ? '控制器进程已正常退出（exit 0）'
        : `控制器进程已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）`;
      const entry = this.parser.feed(summary, code === 0 ? 'stdout' : 'stderr');
      if (entry) this._appendLog({...entry, category: code === 0 ? 'status' : 'error'});
      this._emitStateNow();
    });

    return this.getSnapshot();
  }

  toggleStopAfterMatch() {
    if (!this.running || !this.child?.stdin?.writable) {
      throw new Error('当前没有正在运行的控制器会话');
    }
    this.child.stdin.write(Buffer.from([0x13]));
    return this.getSnapshot();
  }

  _forceKillTree(proc) {
    if (!proc || proc.exitCode !== null) return;
    if (process.platform === 'win32' && proc.pid) {
      execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {windowsHide: true}, () => {
        try { proc.kill('SIGKILL'); } catch {}
      });
    } else {
      try { proc.kill('SIGKILL'); } catch {
        try { proc.kill(); } catch {}
      }
    }
  }

  stop({force = false} = {}) {
    if (!this.running || !this.child) {
      return this.getSnapshot();
    }
    const target = this.child;
    this.stopping = true;
    this.stopSignalsSent++;

    if (force || this.stopSignalsSent >= 2) {
      if (this._forceKillTimer) {
        clearTimeout(this._forceKillTimer);
        this._forceKillTimer = null;
      }
      try {
        if (target.stdin?.writable) target.stdin.write(Buffer.from([0x03]));
      } catch {}
      this._forceKillTree(target);
      const entry = this.parser.feed('[UI] 已立即终止控制器进程', 'stderr');
      if (entry) this._appendLog(entry);
    } else {
      // Send 0x03 for clean lock/engine release, then auto-escalate to tree kill if still alive after 1.8s
      let wrote = false;
      try {
        if (target.stdin?.writable) {
          target.stdin.write(Buffer.from([0x03]));
          wrote = true;
        }
      } catch {}
      if (!wrote) {
        try { target.kill('SIGINT'); } catch {}
      }
      if (this._forceKillTimer) clearTimeout(this._forceKillTimer);
      this._forceKillTimer = setTimeout(() => {
        this._forceKillTimer = null;
        if (this.child === target && target.exitCode === null) {
          this._forceKillTree(target);
        }
      }, 1800);
      this._forceKillTimer.unref?.();
      const entry = this.parser.feed('[UI] 正在立即停止听风执牌…', 'stdout');
      if (entry) this._appendLog({...entry, category: 'status'});
    }

    this._emitStateNow();
    return this.getSnapshot();
  }

  async dispose() {
    if (this._stateEmitTimer) {
      clearTimeout(this._stateEmitTimer);
      this._stateEmitTimer = null;
    }
    if (this.running && this.child) {
      const child = this.child;
      const exited = new Promise(resolveExit => {
        child.once('exit', () => resolveExit());
      });
      this.stop({force: false});
      await Promise.race([
        exited,
        new Promise(r => setTimeout(() => {
          if (this.running) this.stop({force: true});
          r();
        }, 2500)),
      ]);
    }
  }
}
