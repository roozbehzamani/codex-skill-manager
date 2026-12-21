import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { startPanel } from './http-panel.mjs';

const { values } = parseArgs({ options: {
  cwd: { type: 'string' }, port: { type: 'string', default: '4317' }, open: { type: 'boolean' },
} });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('پورت پنل معتبر نیست.');

function openBrowser(address) {
  const opener = { win32: 'explorer.exe', darwin: 'open', linux: 'xdg-open' }[process.platform];
  if (!opener) return;
  const browser = spawn(opener, [address], { detached: true, stdio: 'ignore', windowsHide: true });
  browser.on('error', () => console.log(`نشانی پنل در مرورگر ${address} است.`));
  browser.unref();
}

try {
  const { origin } = await startPanel({ cwd: values.cwd, port });
  console.log(`Codex Skill Manager: ${origin}`);
  if (values.open) openBrowser(origin);
} catch (error) {
  const address = `http://127.0.0.1:${port}`;
  const existing = error.code === 'EADDRINUSE' && values.open && await fetch(`${address}/api/bootstrap`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
    .then((response) => response.ok ? response.json() : null).catch(() => null);
  if (Array.isArray(existing?.projects) && Array.isArray(existing?.repositories)) openBrowser(address);
  else {
    console.error(error.code === 'EADDRINUSE' ? `پورت ${port} در حال استفاده است.` : 'اجرای سرور محلی پنل ممکن نشد.');
    process.exitCode = 1;
  }
}
