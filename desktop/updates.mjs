import { existsSync } from 'node:fs';
import { join } from 'node:path';
import updaterPackage from 'electron-updater';

export function createUpdates(app, publish) {
  const current = app.getVersion();
  const configured = app.isPackaged && process.platform === 'win32' && existsSync(join(process.resourcesPath, 'app-update.yml'));
  let state = { current, status: configured ? 'idle' : 'unavailable' };
  const updater = updaterPackage.autoUpdater;

  function update(status, details = {}) {
    state = { current, status, ...details };
    publish(state);
  }

  async function action(command) {
    if (!configured) return state;
    if (command === 'check' && ['idle', 'current', 'error'].includes(state.status)) {
      update('checking');
      try { await updater.checkForUpdates(); } catch { update('error'); }
    } else if (command === 'download' && state.status === 'available') {
      update('downloading', { version: state.version, progress: 0 });
      try { await updater.downloadUpdate(); } catch { update('error'); }
    } else if (command === 'install' && state.status === 'ready') {
      updater.quitAndInstall(false, true);
    }
    return state;
  }

  if (configured) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.logger = null;
    updater.on('update-available', ({ version }) => update('available', { version }));
    updater.on('update-not-available', () => update('current'));
    updater.on('update-downloaded', ({ version }) => update('ready', { version }));
    updater.on('download-progress', ({ percent }) => update('downloading', { version: state.version, progress: Math.round(percent) }));
    updater.on('error', () => update('error'));
    const first = setTimeout(() => void action('check'), 1000);
    const periodic = setInterval(() => void action('check'), 30 * 60_000);
    first.unref();
    periodic.unref();
  }
  return action;
}
