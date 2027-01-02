import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPanel } from '../http-panel.mjs';
import { ManagerError } from '../manager.mjs';
import { createUpdates } from './updates.mjs';
import { codexConnection } from '../mcp/connection.mjs';

let window;
let panel;
let mcpSession;

async function openWindow() {
  const profile = app.getPath('userData');
  await mkdir(profile, { recursive: true });
  const languageFile = join(profile, 'language.txt');
  const preference = await readFile(languageFile, 'utf8').catch(() => null);
  const language = ['fa', 'en'].includes(preference) ? preference : app.getLocale().startsWith('fa') ? 'fa' : 'en';
  const themeFile = join(profile, 'theme.txt');
  const savedTheme = await readFile(themeFile, 'utf8').catch(() => null);
  const theme = ['system', 'light', 'dark'].includes(savedTheme) ? savedTheme : 'system';
  nativeTheme.themeSource = theme;
  const key = randomBytes(32).toString('hex');
  const mcpKey = randomBytes(32).toString('hex');
  panel = await startPanel({ desktopKey: key, mcpKey, settingsPath: join(profile, 'settings.local.json') });
  mcpSession = join(profile, 'mcp-session.json');
  const temporary = mcpSession + '.tmp';
  await writeFile(temporary, JSON.stringify({ origin: panel.origin, key: mcpKey, pid: process.pid }), { mode: 0o600 });
  await rename(temporary, mcpSession);
  window = new BrowserWindow({
    width: 1320, height: 920, minWidth: 420, minHeight: 600,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151b18' : '#f5f7f2', show: false,
    icon: fileURLToPath(new URL('./icon.ico', import.meta.url)),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      partition: 'skill-manager-desktop', sandbox: true, contextIsolation: true,
      nodeIntegration: false, devTools: !app.isPackaged,
    },
  });

  const content = window.webContents;
  content.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  content.session.setPermissionCheckHandler(() => false);
  content.session.webRequest.onBeforeSendHeaders({ urls: [`${panel.origin}/*`] }, (details, respond) => {
    const requestHeaders = { ...details.requestHeaders };
    if (details.webContentsId === content.id && new URL(details.url).origin === panel.origin) {
      requestHeaders['X-Desktop-Session'] = key;
    }
    respond({ requestHeaders });
  });
  content.on('will-navigate', (event, url) => { if (new URL(url).origin !== panel.origin) event.preventDefault(); });
  content.on('will-redirect', (event) => event.preventDefault());
  let dashboard;
  content.setWindowOpenHandler(({ url }) => {
    if (panel.isDashboard(url)) {
      dashboard?.destroy();
      dashboard = new BrowserWindow({
        parent: window, width: 1320, height: 900, title: 'Understanding Anything',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'skill-manager-desktop' },
      });
      dashboard.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      dashboard.webContents.on('will-navigate', (event) => event.preventDefault());
      dashboard.webContents.on('will-redirect', (event) => event.preventDefault());
      dashboard.on('closed', () => { dashboard = null; panel.closeDashboard(url); });
      dashboard.loadURL(url).catch(() => {});
    } else if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  const localSender = (event) => event.sender === content && event.senderFrame && event.senderFrame === content.mainFrame && new URL(event.senderFrame.url).origin === panel.origin;
  ipcMain.handle('skills:choose-directory', async (event, path, lang) => {
    if (!localSender(event)) return null;
    const result = await dialog.showOpenDialog(window, {
      title: lang === 'fa' ? 'انتخاب پوشه' : 'Choose folder', properties: ['openDirectory'],
      defaultPath: typeof path === 'string' && isAbsolute(path) ? path : undefined,
    });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('skills:language', async (event, value) => {
    if (localSender(event) && ['fa', 'en'].includes(value)) await writeFile(languageFile, value, 'utf8');
  });
  ipcMain.handle('skills:theme', async (event, value) => {
    if (!localSender(event) || !['system', 'light', 'dark'].includes(value)) throw new Error('Invalid theme.');
    await writeFile(themeFile, value, 'utf8');
    nativeTheme.themeSource = value;
  });
  ipcMain.handle('skills:mcp', (event, action) => localSender(event) ? codexConnection(profile, action) : null);
  const updates = createUpdates(app, (state) => {
    if (!content.isDestroyed()) content.send('skills:update-state', state);
  });
  ipcMain.handle('skills:update', (event, action) => {
    if (!localSender(event)) return null;
    if (action === 'install' && panel.hasActiveJobs()) throw new Error('Complete or cancel active analyses first.');
    return updates(action);
  });

  window.once('ready-to-show', () => {
    window.maximize();
    window.show();
  });
  window.on('close', (event) => {
    if (!panel.hasActiveJobs()) return;
    const fa = new URL(content.getURL()).searchParams.get('lang') === 'fa';
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', title: 'Codex Skill Manager',
      message: fa ? 'تحلیل‌های فعال یا متوقف‌شده دارید.' : 'You have running or paused analyses.',
      detail: fa ? 'با بستن برنامه، تحلیل‌های ناتمام پایان می‌یابند. برای ادامهٔ آن‌ها برنامه را باز نگه دارید.' : 'Closing the app ends unfinished analyses. Keep the app open to resume them.',
      buttons: fa ? ['باز نگه داشتن برنامه', 'بستن برنامه'] : ['Keep app open', 'Close app'], defaultId: 0, cancelId: 0,
    });
    if (choice !== 1) event.preventDefault();
  });
  window.on('closed', () => { dashboard?.destroy(); window = null; });
  await window.loadURL(`${panel.origin}/?lang=${language}&theme=${theme}`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    panel?.close();
    if (mcpSession) {
      try { unlinkSync(mcpSession); } catch { /* The session may already be gone. */ }
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    return openWindow();
  }).catch((error) => {
    const fa = app.getLocale().startsWith('fa');
    dialog.showErrorBox('Codex Skill Manager', fa && error instanceof ManagerError ? error.message : fa ? 'باز کردن پنل محلی ممکن نشد.' : 'The app could not start. Check the local settings and try again.');
    app.quit();
  });
}
