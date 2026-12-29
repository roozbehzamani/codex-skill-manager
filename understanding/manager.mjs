import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { ManagerError } from '../manager.mjs';
import { findRuntime, installRuntime, previewRuntimeUpdate, updateRuntime, ensureRuntime, dashboard } from './runtime.mjs';
import { generate } from './analysis.mjs';
import { exportFiles, publish, publicationSnapshot } from './publish.mjs';
import { kinds, graphs, read, snapshot, digest, changedFiles, cachePath, lookup, freshness } from './storage.mjs';

const error = (message) => new ManagerError(message, 409);
const missing = () => error('پروژه یا گروه انتخاب‌شده در دسترس نیست.');
const invalid = () => error('درخواست تحلیل معتبر نیست.');
const groupRevision = (group, projects) => digest([group.name, projects.map(({ id, revision }) => [id, revision])]);

export function createUnderstandingManager({ gitManager, profile, skillDirectory, store, analyze = generate, runtime = findRuntime }) {
  const root = join(profile, 'understanding');
  const groupFile = join(root, 'groups.json');
  const groups = () => read(groupFile, []);
  let pending;
  let job;
  let viewer;
  let closed = false;

  async function checkStorage(project) {
    const directory = await realpath(root).catch(async (cause) => {
      if (cause.code !== 'ENOENT') throw cause;
      return join(await realpath(profile), 'understanding');
    });
    const path = relative(project.path, directory);
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) throw error('پوشهٔ داده‌های پنل باید خارج از پروژه باشد.');
  }

  async function inspect(id) {
    const project = await gitManager.inspect(id);
    if (!project.available) throw missing();
    await checkStorage(project);
    return snapshot(project);
  }

  async function target({ id, kind }) {
    if (typeof id !== 'string') throw invalid();
    if (kind === 'group') {
      const group = (await groups()).find((item) => item.id === id);
      if (!group) throw missing();
      const projects = [];
      for (const member of group.ids) projects.push(await inspect(member));
      return { group, projects, subject: { ...group, revision: groupRevision(group, projects) } };
    }
    if (!kinds.includes(kind)) throw invalid();
    const subject = await inspect(id);
    return { subject, projects: [subject] };
  }

  async function list() {
    const installation = await runtime(skillDirectory());
    const projects = [];
    for (const project of await gitManager.list()) {
      const info = { id: project.id, name: project.name, path: project.path, branch: project.branch, available: project.available };
      projects.push(info);
      if (!project.available) continue;
      try {
        const current = await snapshot(project);
        info.revision = current.revision;
        info.status = {};
        for (const kind of kinds) {
          const record = await lookup(root, current, kind);
          info.status[kind] = freshness(current, kind, record);
          if (kind === 'figma') info.figma = record?.input;
        }
      } catch {
        info.available = false;
      }
    }
    const entries = [];
    for (const group of await groups()) {
      const members = group.ids.map((id) => projects.find((item) => item.id === id));
      const available = members.every((item) => item?.available);
      const subject = { ...group, revision: available && groupRevision(group, members) };
      const status = freshness(subject, 'group', await lookup(root, subject, 'group'));
      entries.push({ ...group, available, status, names: members.map((item) => item?.name || '—') });
    }
    return { installed: installation?.version || null, ready: Boolean(installation && installation.ready !== false), projects, groups: entries };
  }

  async function saveGroup(body) {
    const entries = await groups();
    const name = typeof body.name === 'string' && body.name.trim();
    const ids = Array.isArray(body.ids) && [...new Set(body.ids)];
    if (!name || name.length > 100 || !ids || ids.length < 2) throw error('نام گروه و حداقل دو پروژه را انتخاب کنید.');
    const registered = await gitManager.list();
    if (!ids.every((id) => registered.some((item) => item.id === id && item.available))) throw missing();
    for (const project of registered.filter((item) => ids.includes(item.id))) await checkStorage(project);
    if (body.id && !entries.some((entry) => entry.id === body.id)) throw missing();
    const group = { id: body.id || randomUUID(), name, ids };
    await store(groupFile, [...entries.filter((entry) => entry.id !== group.id), group]);
    return group;
  }

  async function removeGroup({ id }) {
    const entries = await groups();
    if (!entries.some((entry) => entry.id === id)) throw missing();
    await store(groupFile, entries.filter((entry) => entry.id !== id));
    await rm(cachePath(root, id, 'group'), { force: true });
    return { removed: id };
  }

  function decision(subject, kind, result, prerequisite, baseline) {
    const files = exportFiles(subject, kind, result);
    if (prerequisite) files.push(...exportFiles(subject, 'code', prerequisite));
    if (!files.length) return null;
    const token = randomUUID();
    const { upstream, branch, head, id, revision, diffRevision, dataFolder } = subject;
    const destination = upstream && upstream.remote + ' / ' + upstream.target.slice('refs/heads/'.length);
    pending = { token, id, kind, files, head, branch, revision, diffRevision, dataFolder, destination, baseline };
    return { token, destination, files: files.map((item) => item.path), canPush: Boolean(destination && branch && head &&
      !subject.inProgress && subject.ahead === 0 && subject.behind === 0 && files.every((file) => baseline[file.path] !== false)) };
  }

  async function run(body, progress, signal) {
    const { kind, id } = body;
    const input = typeof body.input === 'string' ? body.input.trim() : '';
    if (input.length > 4000 || (['chat', 'explain', 'figma'].includes(kind) && !input)) throw invalid();
    const { subject, projects, group } = await target(body);
    const saved = await lookup(root, subject, kind);
    const fresh = freshness(subject, kind, saved) === 'ready';
    if (fresh && (!input || input === saved.input)) return { fresh, text: saved.result.text || saved.result.report };
    const baseline = group ? null : await publicationSnapshot(subject, kind === 'diff' ? ['diff', 'code'] : [kind]);

    progress('در حال آماده‌سازی ابزارهای تحلیل…', { percentage: 3 });
    const plugin = await runtime(skillDirectory());
    if (!plugin) throw error('ابتدا Understanding Anything را نصب کنید.');
    if (['code', 'figma', 'diff'].includes(kind)) await ensureRuntime(plugin, signal);
    const scratch = await mkdtemp(join(root, 'analysis-'));
    try {
      for (const project of projects) {
        if (kind === 'code' || kind === 'figma' || kind === 'knowledge') continue;
        const code = await lookup(root, project, 'code');
        project.code = code?.result;
      }
      const files = group ? [] : await changedFiles(subject, saved, kind === 'diff');
      const scopedProgress = (start, end) => (message, details = {}) => {
        const percentage = Number.isFinite(details.percentage) ? start + (end - start) * details.percentage / 100 : undefined;
        progress(message, { ...details, percentage });
      };
      const options = { kind, projects, group, root: plugin.root, scratch, signal,
        previous: saved?.result, changedFiles: files, base: subject.base, input, language: body.language === 'fa' ? 'fa' : 'en' };
      let prerequisite;
      if (kind === 'diff' && !subject.code) {
        progress('در حال ساخت گراف کد…', { percentage: 5 });
        prerequisite = await analyze({ ...options, kind: 'code', previous: null, progress: scopedProgress(5, 75) });
        subject.code = prerequisite;
      }
      const start = prerequisite ? 75 : 5;
      progress('در حال شروع تحلیل…', { percentage: start, batch: null, fileCount: null, codexSteps: null, codexPlan: null });
      const result = await analyze({ ...options, progress: scopedProgress(start, 93) });
      signal.throwIfAborted();
      if (!result) throw invalid();
      if (result === saved?.result) return { fresh: true };
      progress('در حال بررسی خروجی تحلیل…', { percentage: 94, codexSteps: null, codexPlan: null });
      const current = (await target(body)).subject;
      const revision = kind === 'diff' ? subject.diffRevision : subject.revision;
      if (revision !== (kind === 'diff' ? current.diffRevision : current.revision)) {
        throw error('پروژه هنگام تحلیل تغییر کرد. دوباره تحلیل را اجرا کنید.');
      }
      signal.throwIfAborted();
      progress('در حال ذخیرهٔ خروجی…', { percentage: 98, cancellable: false });
      if (prerequisite) {
        await store(cachePath(root, id, 'code'), { result: prerequisite, revision: subject.revision, head: subject.head, local: subject.local });
      }
      await store(cachePath(root, id, kind), { result, revision, head: subject.head, input, branch: subject.branch, local: subject.local });
      return { fresh: false, text: result.text || result.report, decision: group ? null : decision(subject, kind, result, prerequisite, baseline) };
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function choose(body) {
    const item = pending;
    if (!item || item.token !== body.token || !['local', 'push'].includes(body.choice)) throw invalid();
    if (body.choice === 'push') {
      const project = await inspect(item.id);
      const { upstream } = project;
      const destination = upstream && upstream.remote + ' / ' + upstream.target.slice('refs/heads/'.length);
      if (!destination || destination !== item.destination || project.head !== item.head || project.branch !== item.branch ||
          project.revision !== item.revision || project.dataFolder !== item.dataFolder ||
          (item.kind === 'diff' && project.diffRevision !== item.diffRevision)) {
        throw error('مخزن یا مقصد پوش تغییر کرده است. وضعیت را بازخوانی کنید.');
      }
      await publish(project, item.files, body.message, item.baseline);
    }
    pending = null;
    return { choice: body.choice };
  }

  async function open(body, signal) {
    const { subject, group } = await target(body);
    const { kind } = body;
    if (!group && !graphs.includes(kind)) throw invalid();
    const result = (await lookup(root, subject, kind))?.result;
    if (!result) throw error('ابتدا تحلیل را بسازید.');
    const plugin = await runtime(skillDirectory());
    await ensureRuntime(plugin, signal);
    const folder = await mkdtemp(join(root, 'dashboard-'));
    const data = join(folder, '.ua');
    const cleanup = () => rm(folder, { recursive: true, force: true }).catch(() => {});
    try {
      await mkdir(data);
      let graph = result;
      if (kind === 'domain' || kind === 'diff') {
        const code = await lookup(root, subject, 'code');
        if (kind === 'diff' && !code) throw error('برای تحلیل تغییرات ابتدا گراف کد را بسازید.');
        graph = code?.result || result;
        await store(join(data, kind === 'domain' ? 'domain-graph.json' : 'diff-overlay.json'), result);
      }
      await store(join(data, 'knowledge-graph.json'), graph);
      const next = await dashboard(plugin, folder, group ? null : subject.path, signal);
      next.child.once('close', cleanup);
      if (closed) {
        next.close();
        throw invalid();
      }
      viewer?.close();
      viewer = next;
      return { address: viewer.address };
    } catch (cause) {
      await cleanup();
      throw cause;
    }
  }

  return {
    list,
    async result({ id, kind, section, offset = '0', limit = '50' }) {
      const { subject } = await target({ id, kind });
      const record = await lookup(root, subject, kind);
      if (!record) throw error('ابتدا تحلیل را بسازید.');
      const result = record.result;
      const status = freshness(subject, kind, record);
      const fields = Object.entries(result).map(([name, value]) => ({
        name, ...(Array.isArray(value) || typeof value === 'string' ? { length: value.length } : {}),
      }));
      if (!section) return { status, fields };
      if (!Object.hasOwn(result, section)) throw invalid();
      const start = Number(offset);
      const count = Number(limit);
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 1 || count > 100) throw invalid();
      const value = result[section];
      if (Array.isArray(value)) return { status, total: value.length, offset: start, items: value.slice(start, start + count) };
      const serialized = typeof value === 'string' ? value : JSON.stringify(value);
      return { status, total: serialized.length, offset: start, text: serialized.slice(start, start + count * 100) };
    },
    progress() {
      if (!job) return { message: '', cancellable: false };
      const { message, startedAt, percentage, batch, fileCount, codexSteps, codexPlan, cancellable } = job;
      const now = Date.now();
      let remainingSeconds = null;
      if (batch?.averageMs && batch.startedAt && batch.completed < batch.total) {
        const currentElapsed = now - batch.startedAt;
        if (currentElapsed < batch.averageMs) {
          remainingSeconds = Math.ceil((batch.averageMs * (batch.total - batch.completed) - currentElapsed) / 1000);
        }
      }
      return {
        message, percentage, batch, fileCount, codexSteps, codexPlan, cancellable,
        elapsedSeconds: Math.floor((now - startedAt) / 1000), remainingSeconds,
      };
    },
    cancel() {
      if (!job?.cancellable) return { cancelled: false };
      job.cancellable = false;
      job.message = 'در حال لغو تحلیل…';
      job.controller.abort();
      return { cancelled: true };
    },
    async action(action, body) {
      if (job || closed) throw error('عملیات دیگری در حال انجام است.');
      const controller = new AbortController();
      job = {
        action, controller, message: 'در حال بررسی پروژه…', startedAt: Date.now(),
        percentage: action === 'run' ? 0 : null, cancellable: action === 'run',
        batch: null, fileCount: null, codexSteps: null, codexPlan: null,
      };
      try {
        await mkdir(root, { recursive: true });
        if (action === 'install') {
          job.message = 'در حال نصب Understanding Anything…';
          await installRuntime(skillDirectory());
          return { installed: true };
        }
        if (action === 'update-preview') {
          job.message = 'در حال بررسی نسخهٔ جدید Understanding Anything…';
          return await previewRuntimeUpdate(await runtime(skillDirectory()));
        }
        if (action === 'update') {
          job.message = 'در حال به‌روزرسانی Understanding Anything…';
          viewer?.close();
          viewer = null;
          return await updateRuntime(await runtime(skillDirectory()), body, (message) => { job.message = message; });
        }
        if (action === 'group') return await saveGroup(body);
        if (action === 'remove-group') return await removeGroup(body);
        if (action === 'decision') return await choose(body);
        if (action === 'dashboard') return await open(body, controller.signal);
        if (action === 'run') {
          return await run(body, (message, details = {}) => {
            if (controller.signal.aborted) return;
            const { percentage, ...activity } = details;
            Object.assign(job, activity, { message });
            if (Number.isFinite(percentage)) job.percentage = Math.max(job.percentage, Math.min(99, Math.floor(percentage)));
          }, controller.signal);
        }
        throw invalid();
      } catch (cause) {
        if (controller.signal.aborted) throw error('تحلیل لغو شد.');
        throw cause;
      } finally {
        job = null;
      }
    },
    isDashboard: (address) => viewer?.address === address,
    closeDashboard(address) {
      if (viewer?.address !== address) return;
      viewer.close();
      viewer = null;
    },
    close() {
      closed = true;
      job?.controller.abort();
      viewer?.close();
      pending = null;
    },
  };
}
