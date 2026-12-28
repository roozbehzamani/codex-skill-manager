import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export function executable() {
  if (process.env.CODEX_SKILL_MANAGER_CODEX) return [process.env.CODEX_SKILL_MANAGER_CODEX];
  if (process.platform !== 'win32') return ['codex'];

  const folders = (process.env.Path || process.env.PATH || '').split(';');
  if (process.env.APPDATA) folders.push(join(process.env.APPDATA, 'npm'));
  if (process.env.LOCALAPPDATA) folders.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
  for (const folder of folders) {
    if (!folder) continue;
    const binary = join(folder, 'codex.exe');
    const npmEntry = join(folder, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(binary)) return [binary];
    if (!existsSync(npmEntry)) continue;
    const platform = `win32-${process.arch}`;
    try {
      const packagePath = createRequire(npmEntry).resolve(`@openai/codex-${platform}/package.json`);
      const native = join(packagePath, '..', 'vendor', `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`, 'bin', 'codex.exe');
      if (existsSync(native)) return [native];
    } catch { /* Older npm distributions use the CLI launcher. */ }
    return [process.versions.electron ? 'node.exe' : process.execPath, npmEntry];
  }
  return ['codex.exe'];
}

export function requestCodex(method, params, cwd) {
  return new Promise((resolve, reject) => {
    const [command, ...args] = executable();
    let child;
    try {
      child = spawn(command, [...args, 'app-server', '--listen', 'stdio://'], {
        cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      reject(new Error('اجرای Codex ممکن نشد. مسیر نصب Codex را در PATH بررسی کنید.'));
      return;
    }
    const lines = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(new Error('مهلت پاسخ‌گویی Codex تمام شد.')), 25_000);
    let settled = false;

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(result);
    }

    function send(message) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    }

    child.once('error', () => finish(new Error('اجرای Codex ممکن نشد. مسیر نصب Codex را در PATH بررسی کنید.')));
    child.once('close', () => finish(new Error('ارتباط با Codex پیش از دریافت پاسخ بسته شد.')));
    child.stdin.on('error', () => finish(new Error('ارسال درخواست به Codex ممکن نشد.')));

    lines.on('line', (line) => {
      let response;
      try { response = JSON.parse(line); } catch { return; }
      if (response.id !== 1 && response.id !== 2) return;
      if (response.error) {
        finish(new Error(`درخواست ${method} در Codex ناموفق بود (کد ${response.error.code}).`));
      } else if (response.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method, params });
      } else {
        finish(null, response.result);
      }
    });

    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'local-skill-manager', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    } });
  });
}
