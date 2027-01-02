import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { git as runGit, ManagerError } from './manager.mjs';

const error = (message, status = 409) => new ManagerError(message, status);
const pathKey = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
const lines = (text) => text ? text.split(/\r?\n/) : [];
const localRef = 'refs/heads/';
const remoteRef = 'refs/remotes/';
// Git stash internally uses pathspec magic when cleaning untracked files.
const git = (folder, args, timeout) => runGit(folder, args, timeout, { literalPaths: false });

async function repositoryRoot(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw error('مسیر پروژه باید مطلق باشد.', 400);
  try { return await realpath(await git(path, ['rev-parse', '--show-toplevel'])); }
  catch { throw error('این پوشه یک پروژه Git معتبر نیست.', 400); }
}

async function inspect(project) {
  const path = project.path;
  const base = { ...project, name: basename(path) };
  try {
    if (pathKey(await repositoryRoot(path)) !== pathKey(path)) throw new Error();
    const [branchRef, head, status, refText, remoteText, stashText, gitDir] = await Promise.all([
      git(path, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => ''),
      git(path, ['rev-parse', '--verify', 'HEAD']).catch(() => ''),
      git(path, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none']),
      git(path, ['for-each-ref', '--format=%(refname)%00%(symref)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', localRef, remoteRef]),
      git(path, ['remote']),
      git(path, ['stash', 'list', '--format=%gd%x00%H%x00%gs']),
      git(path, ['rev-parse', '--absolute-git-dir']),
    ]);
    const branch = branchRef.startsWith(localRef) ? branchRef.slice(localRef.length) : '';
    const refs = lines(refText).map((line) => {
      const [ref, symref, upstream, remote, target] = line.split('\0');
      return { ref, symref, upstream, remote, target };
    });
    const current = refs.find(({ ref }) => ref === `${localRef}${branch}`);
    const remotes = lines(remoteText);
    const branches = refs.filter(({ symref }) => !symref).map(({ ref, upstream }) => ({
      ref, name: ref.startsWith(localRef) ? ref.slice(localRef.length) : ref.slice(remoteRef.length),
      remote: ref.startsWith(remoteRef), upstream,
    }));
    if (branch && !current) branches.unshift({ ref: `${localRef}${branch}`, name: branch, remote: false });
    const files = status.split('\0').filter(Boolean).map((entry) => ({ status: entry.slice(0, 2), path: entry.slice(3) }));
    const stashes = lines(stashText).map((line) => {
      const [ref, hash, message] = line.split('\0');
      return { ref, hash, message };
    });
    const inProgress = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START']
      .some((name) => existsSync(`${gitDir}/${name}`)) || files.some(({ status }) => /^(?:DD|AU|UD|UA|DU|AA|UU)$/.test(status));
    const upstream = current?.remote && current.remote !== '.' && current.target?.startsWith(localRef) && remotes.includes(current.remote)
      ? { ref: current.upstream, remote: current.remote, target: current.target } : null;
    let ahead = null;
    let behind = null;
    if (head && upstream?.ref) {
      const counts = await git(path, ['rev-list', '--left-right', '--count', `HEAD...${upstream.ref}`]).catch(() => '');
      if (counts) [ahead, behind] = counts.split(/\s+/).map(Number);
    }
    const token = createHash('sha256').update(JSON.stringify([branch, head, status, upstream, ahead, behind])).digest('hex');
    return { ...base, available: true, branch, head, branches, remotes, upstream, ahead, behind, dirty: files.length > 0,
      changeCount: files.length, files: files.slice(0, 100), inProgress, stashes, token };
  } catch { return { ...base, available: false }; }
}

export { inspect as inspectGitProject };

function requireAvailable(info) {
  if (!info.available) throw error('مخزن در دسترس نیست');
}

function requireCurrent(info, expected) {
  requireAvailable(info);
  if (!expected || info.branch !== expected) throw error('شاخه فعال تغییر کرده است. وضعیت را بازخوانی کنید.');
  if (info.inProgress) throw error('ابتدا عملیات ناتمام Git را در پروژه حل کنید.');
}

function requirePullable(info) {
  if (info.dirty) throw error('قبل از Pull تغییرات ثبت‌نشده را Push یا Stash کنید.');
  if (info.ahead > 0) throw error('قبل از Pull کامیت‌های محلی را Push کنید.');
  if (!info.upstream || info.ahead === null) throw error('شاخه فعلی مقصد Pull معتبر ندارد.');
}

async function perform(path, args, failure, timeout = 120_000) {
  try { return await git(path, args, timeout); } catch { throw error(failure); }
}

export function createGitManager(path, save) {
  async function readProjects() {
    try {
      const projects = JSON.parse(await readFile(path, 'utf8'));
      if (!Array.isArray(projects) || projects.some((project) => typeof project?.id !== 'string' || typeof project?.path !== 'string' || !isAbsolute(project.path))) throw new Error();
      return projects;
    } catch (cause) {
      if (cause.code === 'ENOENT') return [];
      throw error('خواندن فهرست پروژه‌های Git ممکن نشد.');
    }
  }

  async function store(projects) {
    await mkdir(dirname(path), { recursive: true });
    await save(path, projects);
  }

  async function addFolder(body) {
    if (typeof body.path !== 'string' || !isAbsolute(body.path)) throw error('مسیر پروژه باید مطلق باشد.', 400);
    const root = await realpath(body.path).catch(() => null);
    if (!root) throw error('خواندن پوشهٔ انتخاب‌شده ممکن نشد.', 400);
    const projects = await readProjects();
    const known = new Set(projects.map((project) => pathKey(project.path)));
    const folders = [root];
    const added = [];
    let skipped = 0;
    let existing = 0;
    while (folders.length) {
      const folder = folders.pop();
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => null);
      if (!entries) {
        if (folder === root) throw error('خواندن پوشهٔ انتخاب‌شده ممکن نشد.', 400);
        skipped++;
        continue;
      }
      for (const entry of entries) {
        if (entry.name !== '.git' && entry.isDirectory()) folders.push(join(folder, entry.name));
      }
      if (!entries.some((entry) => entry.name === '.git' && (entry.isDirectory() || entry.isFile()))) continue;
      if (known.has(pathKey(folder))) {
        existing++;
        continue;
      }
      const checkout = await repositoryRoot(folder).catch(() => null);
      if (!checkout || pathKey(checkout) !== pathKey(folder)) {
        skipped++;
        continue;
      }
      known.add(pathKey(checkout));
      added.push({ id: randomUUID(), path: checkout });
    }
    if (added.length) {
      added.sort((a, b) => a.path.localeCompare(b.path));
      await store([...projects, ...added]);
    }
    return { added, existing, skipped };
  }

  async function get(id) {
    const project = (await readProjects()).find((item) => item.id === id);
    if (!project) throw error('پروژه انتخاب‌شده پیدا نشد.', 404);
    return project;
  }

  async function action(body) {
    const project = await get(body.id);
    let info = await inspect(project);
    requireAvailable(info);
    const folder = project.path;

    if (body.action === 'fetch') {
      if (!info.remotes.length) throw error('این پروژه مخزن راه دور ندارد.');
      await perform(folder, ['fetch', '--all', '--prune', '--no-prune-tags', '--no-tags', '--no-recurse-submodules'], 'دریافت اطلاعات شاخه‌های راه دور انجام نشد.');
      return inspect(project);
    }

    if (body.action === 'switch') {
      if (info.branch !== body.branch) throw error('شاخه فعال تغییر کرده است. وضعیت را بازخوانی کنید.');
      if (info.inProgress || info.dirty) throw error('قبل از تغییر شاخه، تغییرات محلی را ثبت یا Stash کنید.');
      const selected = info.branches.find((item) => item.ref === body.ref);
      if (!selected) throw error('شاخه انتخاب‌شده پیدا نشد.');
      if (selected.ref === `${localRef}${info.branch}`) return info;
      let args = ['switch', '--no-guess', '--', selected.name];
      if (selected.remote) {
        const remote = [...info.remotes].sort((a, b) => b.length - a.length).find((name) => selected.name.startsWith(`${name}/`));
        if (!remote) throw error('شاخه انتخاب‌شده پیدا نشد.');
        const name = selected.name.slice(remote.length + 1);
        const existing = info.branches.find((item) => item.ref === `${localRef}${name}`);
        if (existing) {
          if (existing.upstream !== selected.ref) throw error('شاخه محلی با این نام وجود دارد. همان شاخه محلی را انتخاب کنید.');
          if (existing.name === info.branch) return info;
          args = ['switch', '--no-guess', '--', existing.name];
        } else args = ['switch', '--track', '-c', name, '--', selected.name];
      }
      await perform(folder, args, 'تغییر شاخه انجام نشد. وضعیت Git را بررسی کنید.');
      return inspect(project);
    }

    requireCurrent(info, body.branch);
    if (body.action === 'pull') {
      requirePullable(info);
      await perform(folder, ['fetch', '--no-tags', '--no-recurse-submodules', '--', info.upstream.remote], 'دریافت اطلاعات شاخه‌های راه دور انجام نشد.');
      info = await inspect(project);
      requireCurrent(info, body.branch);
      requirePullable(info);
      await perform(folder, ['merge', '--ff-only', '--no-autostash', '--no-edit', '--', info.upstream.ref], 'Pull انجام نشد. وضعیت شاخه بالادستی را بررسی کنید.');
    } else if (body.action === 'push') {
      if (info.token !== body.token) throw error('وضعیت Git تغییر کرده است. پیش‌نمایش Push را دوباره باز کنید.');
      const remote = info.upstream?.remote || body.remote;
      const target = info.upstream?.target || `${localRef}${info.branch}`;
      if (!info.remotes.includes(remote)) throw error('یک مقصد Push معتبر انتخاب کنید.');
      if (info.behind > 0) throw error('شاخه بالادستی تغییر کرده است و Push مستقیم امکان‌پذیر نیست.');
      if (!info.dirty && !info.ahead && info.upstream && info.ahead !== null) throw error('کامیتی برای پوش وجود ندارد.');
      if (!info.dirty && !info.head) throw error('کامیتی برای پوش وجود ندارد.');
      if (info.dirty) {
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message || message.length > 500 || message.includes('\0')) throw error('پیام کامیت را وارد کنید (حداکثر ۵۰۰ نویسه).', 400);
        await perform(folder, ['add', '-A', '--', '.'], 'ثبت فایل‌ها در Git انجام نشد.');
        await perform(folder, ['commit', '-m', message], 'کامیت انجام نشد. وضعیت Git و هویت نویسنده را بررسی کنید.');
      }
      const args = ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no'];
      if (!info.upstream) args.push('--set-upstream');
      requireCurrent(await inspect(project), body.branch);
      await perform(folder, [...args, '--', remote, `${localRef}${info.branch}:${target}`], 'پوش انجام نشد. کامیت‌های محلی را می‌توان دوباره پوش کرد.');
    } else if (body.action === 'stash') {
      if (!info.dirty) throw error('تغییراتی برای Stash وجود ندارد.');
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length > 150 || /[\r\n\0]/.test(name)) throw error('نام Stash باید حداکثر ۱۵۰ نویسه و تک‌خطی باشد.', 400);
      const args = ['stash', 'push', '--include-untracked'];
      if (name) args.push('-m', name);
      await perform(folder, args, 'ذخیره Stash انجام نشد.');
    } else if (body.action === 'pop') {
      if (info.dirty) throw error('قبل از بازیابی Stash تغییرات محلی را ثبت یا Stash کنید.');
      const stash = info.stashes.find((item) => item.hash === body.hash && item.ref === body.ref);
      if (!stash) throw error('Stash انتخاب‌شده پیدا نشد.');
      await perform(folder, ['stash', 'pop', '--index', stash.ref], 'بازیابی Stash انجام نشد. وضعیت Git و تداخل‌ها را بررسی کنید.');
    } else throw error('عملیات Git معتبر نیست.', 400);
    const result = await inspect(project);
    if (body.action === 'stash' && result.dirty) throw error('بعضی تغییرات بعد از Stash باقی مانده‌اند.');
    return result;
  }

  return {
    inspect: async (id) => inspect(await get(id)),
    async list() {
      const projects = await readProjects();
      const results = [];
      // Bound concurrent Git processes even when the list contains many projects.
      for (let i = 0; i < projects.length; i += 4) results.push(...await Promise.all(projects.slice(i, i + 4).map(inspect)));
      return results;
    },
    addFolder,
    async add(body) {
      const root = await repositoryRoot(body.path);
      const projects = await readProjects();
      if (projects.some((project) => pathKey(project.path) === pathKey(root))) throw error('این پروژه قبلاً اضافه شده است.');
      const project = { id: randomUUID(), path: root };
      const info = await inspect(project);
      requireAvailable(info);
      await store([...projects, project]);
      return info;
    },
    async remove(body) {
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.some((id) => typeof id !== 'string')) throw error('پروژه انتخاب‌شده پیدا نشد.', 400);
      const projects = await readProjects();
      await store(projects.filter((project) => !body.ids.includes(project.id)));
      return { removed: body.ids };
    },
    action,
    async pullMany(body) {
      if (!Array.isArray(body.projects) || !body.projects.length || body.projects.some((item) => !item || typeof item.id !== 'string')) throw error('پروژه انتخاب‌شده پیدا نشد.', 400);
      const results = [];
      for (const { id, branch } of body.projects) {
        if (results.some((item) => item.id === id)) continue;
        try { results.push({ id, ok: true, project: await action({ id, branch, action: 'pull' }) }); }
        catch (cause) { results.push({ id, ok: false, error: cause instanceof ManagerError ? cause.message : 'Pull انجام نشد. وضعیت شاخه بالادستی را بررسی کنید.' }); }
      }
      return results;
    },
  };
}
