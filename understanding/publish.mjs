import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { git, ManagerError } from '../manager.mjs';

const blocked = (message) => new ManagerError(message, 409);
const locations = {
  code: ['knowledge-graph.json', 'meta.json'], domain: ['domain-graph.json'], diff: ['diff-overlay.json'],
  knowledge: ['knowledge/knowledge-graph.json'], figma: ['figma/knowledge-graph.json'], onboard: ['UA_ONBOARDING.md'],
};

function pathsFor(project, kind) {
  if (kind === 'onboard') return ['docs/UA_ONBOARDING.md'];
  return (locations[kind] || []).map((name) => project.dataFolder + '/' + name);
}

export function exportFiles(project, kind, data) {
  const [path, metaPath] = pathsFor(project, kind);
  if (!path) return [];
  const files = [{ path, content: kind === 'onboard' ? data.text + '\n' : JSON.stringify(data, null, 2) + '\n' }];
  if (kind === 'code') {
    files.push({ path: metaPath, content: JSON.stringify({
      lastAnalyzedAt: data.project.analyzedAt, gitCommitHash: data.project.gitCommitHash,
      version: data.version, analyzedFiles: data.nodes.filter((n) => n.type === 'file').length,
    }, null, 2) + '\n' });
  }
  return files;
}

async function checkPath(root, path) {
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info) break;
    if (info.isSymbolicLink() || (current !== join(root, path) && !info.isDirectory())) {
      throw blocked('مسیر خروجی در مخزن برای انتشار مناسب نیست.');
    }
  }
}

async function fingerprint(root, path) {
  await checkPath(root, path);
  const dest = join(root, path);
  if (!existsSync(dest)) return null;
  return createHash('sha256').update(await readFile(dest)).digest('hex');
}

export async function publicationSnapshot(project, kinds) {
  const entries = {};
  for (const kind of kinds) {
    for (const path of pathsFor(project, kind)) {
      try { entries[path] = await fingerprint(project.path, path); }
      catch { entries[path] = false; }
    }
  }
  return entries;
}

export async function publish(project, files, message, baseline) {
  const { path, head, upstream, branch } = project;
  if (!branch || !head || !upstream || project.inProgress || project.ahead !== 0 || project.behind !== 0) {
    throw blocked('برای انتشار، شاخه باید با مقصد پوش همگام باشد و عملیات Git ناتمام نداشته باشد.');
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 500 || message.includes('\0')) {
    throw blocked('پیام کامیت را وارد کنید.');
  }
  const names = files.map((file) => file.path);
  const pushUrls = await git(path, ['remote', 'get-url', '--push', '--all', upstream.remote]);
  if (!pushUrls || /[\r\n]/.test(pushUrls)) throw blocked('مقصد پوش باید یک مخزن مشخص باشد.');
  const target = await git(path, ['ls-remote', '--refs', '--', pushUrls, upstream.target], 60_000);
  if (target.split('\t')[0] !== head) throw blocked('شاخهٔ مقصد تغییر کرده است. ابتدا وضعیت Git را بررسی کنید.');
  for (const file of files) {
    await checkPath(path, file.path);
    const dest = join(path, file.path);
    if (await fingerprint(path, file.path) !== baseline[file.path]) throw blocked('فایل خروجی از قبل تغییر محلی دارد. قبل از پوش آن را بررسی کنید.');
    const changed = await git(path, ['status', '--porcelain=v1', '--', file.path]);
    if (changed && !changed.startsWith('?? ')) throw blocked('فایل خروجی از قبل تغییر محلی دارد. قبل از پوش آن را بررسی کنید.');
    if (!existsSync(dest)) continue;
    const local = await readFile(dest, 'utf8');
    if (local === file.content) continue;
    if (file.path.endsWith('/knowledge-graph.json')) {
      const previous = JSON.parse(local);
      if ((previous.kind || 'codebase') !== JSON.parse(file.content).kind) {
        throw blocked('نوع گراف قبلی متفاوت است. انتشار آن را بازنویسی می‌کند.');
      }
    }
  }
  if (await git(path, ['rev-parse', 'HEAD']) !== head || await git(path, ['symbolic-ref', '--short', 'HEAD']) !== branch) {
    throw blocked('شاخه فعال تغییر کرده است. وضعیت را بازخوانی کنید.');
  }
  for (const file of files) {
    const dest = join(path, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.content);
  }
  await git(path, ['add', '-f', '--', ...names]);
  const changes = await git(path, ['diff', '--cached', '--name-only', '--', ...names]);
  if (!changes) return head;
  await git(path, ['commit', '--only', '-m', message.trim(), '--', ...names], 120_000)
    .catch(() => { throw blocked('کامیت خروجی انجام نشد. فایل‌های انتخاب‌شده در مخزن باقی مانده‌اند.'); });
  const commit = await git(path, ['rev-parse', 'HEAD']);
  if (await git(path, ['rev-parse', 'HEAD^']) !== head) throw blocked('تاریخچهٔ شاخه تغییر کرده است. وضعیت Git را بررسی کنید.');
  await git(path, ['push', '--', upstream.remote, commit + ':' + upstream.target], 120_000)
    .catch(() => { throw blocked('کامیت محلی ساخته شد اما پوش ناموفق بود. از Git Manager دوباره پوش کنید.'); });
  return commit;
}
