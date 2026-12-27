import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

export function parseBatteryPower(output, platform = process.platform) {
  const text = String(output ?? '');
  if (!text) return {onBattery: false};
  if (platform === 'darwin') {
    if (text.includes('Battery Power')) return {onBattery: true};
    if (text.includes('AC Power')) return {onBattery: false};
    return {onBattery: false};
  }
  if (platform === 'win32') {
    const trimmed = text.trim();
    if (/^offline$/i.test(trimmed)) return {onBattery: true};
    if (/^online$/i.test(trimmed)) return {onBattery: false};
    return {onBattery: false};
  }
  return {onBattery: false};
}

export async function checkBatteryPower({
  platform = process.platform,
  exec = execFileAsync,
  timeoutMs = 2000,
} = {}) {
  try {
    if (platform === 'darwin') {
      const {stdout} = await exec('pmset', ['-g', 'batt'], {timeout: timeoutMs});
      return parseBatteryPower(stdout, 'darwin');
    }
    if (platform === 'win32') {
      const {stdout} = await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus',
        ],
        {timeout: timeoutMs, windowsHide: true},
      );
      return parseBatteryPower(stdout, 'win32');
    }
  } catch {}
  return {onBattery: false};
}
