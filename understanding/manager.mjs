import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { ManagerError } from '../manager.mjs';
import { findRuntime, installRuntime, previewRuntimeUpdate, updateRuntime, ensureRuntime, dashboard } from './runtime.mjs';
import { generate } from './analysis.mjs';
import { exportFiles, publish, publicationSnapshot } from './publish.mjs';
import { kinds, graphs, read, snapshot, digest, changedFiles, cachePath, lookup, freshness } from './storage.mjs';
import { pauseControl } from './pause.mjs';

const error = (message) => new ManagerError(message, 409);
const missing = () => error('پروژه یا گروه انتخاب‌شده در دسترس نیست.');
const invalid = () => error('درخواست تحلیل معتبر نیست.');
const groupRevision = (group, projects) => digest([group.name, projects.map(({ id, revision }) => [id, revision])]);

export function createUnderstandingManager({ gitManager, profile, skillDirectory, store, analyze = generate, runtime = findRuntime }) {
  const root = join(profile, 'understanding');
  const groupFile = join(root, 'groups.json');
  const groups = () => read(groupFile, []);
  const pending = new Map();
  const publishedHeads = new Map();
  const jobs = new Map();
  let maintenance;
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
    await mkdir(root, { recursive: true });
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
    pending.set(token, { token, id, kind, files, head, branch, revision, diffRevision, dataFolder, destination, baseline });
    return { token, destination, files: files.map((item) => item.path), canPush: Boolean(destination && branch && head &&
      !subject.inProgress && subject.ahead === 0 && subject.behind === 0 && files.every((file) => baseline[file.path] !== false)) };
  }

  async function run(body, progress, signal, pause, job) {
    const { kind, id } = body;
    const input = typeof body.input === 'string' ? body.input.trim() : '';
    if (input.length > 4000 || (['chat', 'explain', 'figma'].includes(kind) && !input)) throw invalid();
    const { subject, projects, group } = await target(body);
    job.name = subject.name;
    await pause.checkpoint();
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
      const options = { kind, projects, group, root: plugin.root, scratch, signal, pause,
        previous: saved?.result, changedFiles: files, base: subject.base, input, language: body.language === 'fa' ? 'fa' : 'en' };
      let prerequisite;
      if (kind === 'diff' && !subject.code) {
        await pause.checkpoint();
        progress('در حال ساخت گراف کد…', { percentage: 5 });
        prerequisite = await analyze({ ...options, kind: 'code', previous: null, progress: scopedProgress(5, 75) });
        subject.code = prerequisite;
      }
      const start = prerequisite ? 75 : 5;
      await pause.checkpoint();
      progress('در حال شروع تحلیل…', { percentage: start, batch: null, fileCount: null, codexSteps: null, codexPlan: null });
      const result = await analyze({ ...options, progress: scopedProgress(start, 93) });
      await pause.checkpoint();
      if (!result) throw invalid();
      if (result === saved?.result) return { fresh: true };
      progress('در حال بررسی خروجی تحلیل…', { percentage: 94, codexSteps: null, codexPlan: null });
      let current = (await target(body)).subject;
      while (pause.requested) {
        await pause.checkpoint();
        current = (await target(body)).subject;
      }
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
    const item = pending.get(body.token);
    if (!item || !['local', 'push'].includes(body.choice)) throw invalid();
    if (body.choice === 'push') {
      const project = await inspect(item.id);
      const { upstream } = project;
      const destination = upstream && upstream.remote + ' / ' + upstream.target.slice('refs/heads/'.length);
      const history = publishedHeads.get(item.id);
      let head = item.head;
      if (item.kind !== 'diff') {
        while (head !== project.head && history?.has(head)) head = history.get(head);
      }
      if (!destination || destination !== item.destination || project.head !== head || project.branch !== item.branch ||
          project.revision !== item.revision || project.dataFolder !== item.dataFolder ||
          (item.kind === 'diff' && project.diffRevision !== item.diffRevision)) {
        throw error('مخزن یا مقصد پوش تغییر کرده است. وضعیت را بازخوانی کنید.');
      }
      const commit = await publish(project, item.files, body.message, item.baseline);
      if (commit !== project.head) {
        if (!history) publishedHeads.set(item.id, new Map());
        publishedHeads.get(item.id).set(project.head, commit);
      }
    }
    pending.delete(body.token);
    for (const job of jobs.values()) {
      if (job.result?.decision?.token === body.token) {
        job.result = { ...job.result, decision: null };
        job.reviewed = true;
      }
    }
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

  const active = (job) => ['running', 'pausing', 'paused', 'cancelling'].includes(job.status);
  const latest = (onlyActive = false) => [...jobs.values()].reverse().find((job) => !onlyActive || active(job));
  const findJob = (id, onlyActive = false) => id ? jobs.get(id) : latest(onlyActive);

  function describe(job) {
    const { id, targetId, name, kind, status, message, startedAt, percentage, batch, fileCount, codexSteps, codexPlan, cancellable, result, failure, dismissed, reviewed } = job;
    const now = job.finishedAt || job.pausedAt || Date.now();
    let remainingSeconds = null;
    if (status === 'running' && batch?.averageMs && batch.startedAt && batch.completed < batch.total) {
      const currentElapsed = now - batch.startedAt;
      if (currentElapsed < batch.averageMs) remainingSeconds = Math.ceil((batch.averageMs * (batch.total - batch.completed) - currentElapsed) / 1000);
    }
    return { id, targetId, name, kind, status, message, percentage, batch, fileCount, codexSteps, codexPlan, cancellable,
      dismissed: Boolean(dismissed), reviewed: Boolean(reviewed),
      elapsedSeconds: Math.max(0, Math.floor((now - startedAt - (job.pausedMs || 0)) / 1000)), remainingSeconds,
      ...(result && { result }), ...(failure && { error: failure }) };
  }

  function start(body) {
    if (closed || ['install', 'update'].includes(maintenance?.action)) throw error('عملیات دیگری در حال انجام است.');
    if (typeof body.id !== 'string' || ![...kinds, 'group'].includes(body.kind)) throw invalid();
    const conflict = [...jobs.values()].some((job) => active(job) && job.targetId === body.id &&
      (job.kind === body.kind || ['code', 'diff'].includes(job.kind) && ['code', 'diff'].includes(body.kind)));
    if (conflict) throw error('عملیات دیگری در حال انجام است.');
    const controller = new AbortController();
    const job = { id: randomUUID(), targetId: body.id, name: body.id, kind: body.kind, controller,
      status: 'running', message: 'در حال بررسی پروژه…', startedAt: Date.now(), percentage: 0, cancellable: true };
    job.pause = pauseControl(controller.signal, () => {
      job.status = 'paused';
      job.pausedAt = Date.now();
    });
    jobs.set(job.id, job);
    job.completion = (async () => {
      try {
        await mkdir(root, { recursive: true });
        const result = await run(body, (message, details = {}) => {
          if (controller.signal.aborted) return;
          const { percentage, ...activity } = details;
          Object.assign(job, activity, { message });
          if (Number.isFinite(percentage)) job.percentage = Math.max(job.percentage, Math.min(99, Math.floor(percentage)));
        }, controller.signal, job.pause, job);
        Object.assign(job, { status: 'completed', result, percentage: 100, message: 'تحلیل در پروفایل محلی ذخیره شد.' });
        return result;
      } catch (cause) {
        const failure = controller.signal.aborted ? error('تحلیل لغو شد.') : cause;
        Object.assign(job, { status: controller.signal.aborted ? 'cancelled' : 'failed', failure: failure instanceof ManagerError ? failure.message : 'خواندن داده‌های محلی یا تکمیل عملیات ممکن نشد.' });
        throw failure;
      } finally {
        if (job.pausedAt) job.pausedMs = (job.pausedMs || 0) + Date.now() - job.pausedAt;
        job.pausedAt = null;
        job.finishedAt = Date.now();
        job.cancellable = false;
      }
    })();
    job.completion.catch(() => {});
    return job;
  }

  return {
    list,
    hasActiveJobs: () => [...jobs.values()].some(active),
    start: (body) => describe(start(body)),
    jobs: () => [...jobs.values()].reverse().map(describe),
    job: (id) => {
      const job = findJob(id);
      return job ? describe(job) : { status: 'idle' };
    },
    dismiss(id) {
      const job = jobs.get(id);
      if (!job || active(job)) throw invalid();
      job.dismissed = true;
      return describe(job);
    },
    review(id) {
      const job = jobs.get(id);
      if (!job || job.status !== 'completed' || job.result?.decision) throw invalid();
      job.reviewed = true;
      return describe(job);
    },
    pause(id) {
      const job = findJob(id, true);
      if (!job?.cancellable || job.status !== 'running') throw invalid();
      job.status = 'pausing';
      job.pause.pause();
      return describe(job);
    },
    resume(id) {
      const job = findJob(id, true);
      if (job?.status !== 'paused') throw invalid();
      const duration = Date.now() - job.pausedAt;
      job.pausedMs = (job.pausedMs || 0) + duration;
      if (job.batch?.startedAt) job.batch.startedAt += duration;
      job.pausedAt = null;
      job.status = 'running';
      job.pause.resume();
      return describe(job);
    },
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
    progress(id, maintenanceOnly = false) {
      const job = maintenanceOnly ? null : findJob(id, true);
      if (job) return describe(job);
      return maintenance ? { message: maintenance.message, cancellable: false, elapsedSeconds: Math.floor((Date.now() - maintenance.startedAt) / 1000) } : { message: '', cancellable: false };
    },
    cancel(id) {
      const job = findJob(id, true);
      if (!job?.cancellable) return { cancelled: false };
      job.cancellable = false;
      job.status = 'cancelling';
      job.message = 'در حال لغو تحلیل…';
      job.controller.abort();
      return { cancelled: true };
    },
    async action(action, body) {
      if (action === 'run') return start(body).completion;
      if (closed || maintenance) throw error('عملیات دیگری در حال انجام است.');
      if (['group', 'remove-group'].includes(action) && [...jobs.values()].some((job) => active(job) && job.kind === 'group' && job.targetId === body.id)) throw error('عملیات دیگری در حال انجام است.');
      if (action === 'group') return saveGroup(body);
      if (action === 'remove-group') return removeGroup(body);
      if (action === 'decision') return choose(body);
      if (['install', 'update'].includes(action) && [...jobs.values()].some(active)) throw error('ابتدا تحلیل‌های فعال را تکمیل یا لغو کنید.');
      const controller = new AbortController();
      const job = maintenance = { action, controller, message: 'در حال بررسی پروژه…', startedAt: Date.now() };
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
        if (action === 'dashboard') return await open(body, controller.signal);
        throw invalid();
      } catch (cause) {
        if (controller.signal.aborted) throw error('تحلیل لغو شد.');
        throw cause;
      } finally {
        maintenance = null;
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
      for (const job of jobs.values()) if (active(job)) job.controller.abort();
      maintenance?.controller.abort();
      viewer?.close();
      pending.clear();
    },
  };
}
