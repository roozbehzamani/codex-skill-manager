import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitManager } from '../git-manager.mjs';
import { createUnderstandingManager } from '../understanding/manager.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim();
const store = (path, data) => writeFile(path, JSON.stringify(data));
const graph = (head) => ({ version: '1.0.0', kind: 'codebase', project: { gitCommitHash: head }, nodes: [], edges: [] });

test('Analysis reuses current graphs, keeps local output outside Git and publishes only approved files', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'understanding-test-'));
  const folder = join(root, 'project');
  const remote = join(root, 'origin.git');
  let manager;
  t.after(async () => {
    manager?.close();
    await rm(root, { recursive: true, force: true });
  });
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', remote, folder);
  git(folder, 'config', 'user.name', 'Fixture');
  git(folder, 'config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(folder, 'index.js'), 'export const key = 1');
  git(folder, 'add', 'index.js');
  git(folder, 'commit', '-m', 'initial');
  git(folder, 'push', '-u', 'origin', 'main');
  const head = git(folder, 'rev-parse', 'HEAD');
  const second = join(root, 'other');
  git(root, 'clone', remote, second);
  await mkdir(join(second, '.understand-anything'));
  await store(join(second, '.understand-anything', 'knowledge-graph.json'), graph(head));
  const gitManager = createGitManager(join(root, 'git-projects.json'), store);
  const { id } = await gitManager.add({ path: folder });
  const other = await gitManager.add({ path: second });
  let calls = 0;
  const entered = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const cancelReady = Promise.withResolvers();
  const create = () => createUnderstandingManager({
    gitManager, store, profile: root, skillDirectory: () => null,
    runtime: async () => ({ root, version: 'fixture' }),
    analyze: async ({ projects, kind, progress, signal, pause }) => {
      calls++;
      if (calls === 1 && kind === 'domain') {
        progress('در حال تحلیل با Codex…', {
          percentage: 50, batch: { total: 5, completed: 2, filesTotal: 300, filesCompleted: 120, averageMs: 60_000, startedAt: Date.now() },
          codexSteps: 4, codexPlan: { total: 6, completed: 3 },
        });
        entered.resolve();
        await proceed.promise;
        await pause.checkpoint();
      }
      if (kind === 'chat') {
        cancelReady.resolve();
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return { ...graph(projects[0].head), kind, nodes: projects.map((item) => ({ id: item.id })) };
    },
  });
  manager = create();
  const run = (kind, target = id) => manager.action('run', { kind, id: target });
  const choose = (token, choice) => manager.action('decision', { token, choice, message: 'docs: publish graph' });
  assert.equal((await run('code', other.id)).fresh, true);
  assert.equal(calls, 0);
  const analysis = run('domain');
  await Promise.race([entered.promise, analysis]);
  let independent;
  try {
    const progress = manager.progress();
    assert.equal(progress.percentage, 49);
    assert.equal(progress.batch.completed, 2);
    assert.equal(progress.batch.total, 5);
    assert.equal(progress.batch.filesCompleted, 120);
    assert.equal(progress.codexSteps, 4);
    assert.deepEqual(progress.codexPlan, { total: 6, completed: 3 });
    assert.ok(progress.elapsedSeconds >= 0);
    assert.ok(progress.remainingSeconds > 0 && progress.remainingSeconds <= 180);
    assert.equal(progress.cancellable, true);
    independent = await run('knowledge');
    assert.ok(independent.decision.token);
    assert.equal(manager.jobs().find((job) => job.kind === 'domain').status, 'running');
  } finally {
    manager.pause(manager.jobs().find((job) => job.kind === 'domain').id);
    proceed.resolve();
  }
  const firstJob = manager.jobs().find((job) => job.kind === 'domain').id;
  await new Promise(setImmediate);
  assert.equal(manager.job(firstJob).status, 'paused');
  assert.equal(manager.job(firstJob).percentage, 49);
  assert.throws(() => manager.dismiss(firstJob), /درخواست تحلیل معتبر نیست/);
  assert.throws(() => manager.start({ kind: 'domain', id }), /عملیات دیگری/);
  const group = await manager.action('group', { name: 'Services', ids: [id, other.id] });
  assert.equal((await run('group', group.id)).decision, null);
  assert.equal(manager.job(firstJob).status, 'paused');
  manager.resume(firstJob);
  const local = await analysis;
  assert.equal(manager.progress().message, '');
  assert.equal(local.decision.canPush, true);
  assert.equal(manager.dismiss(firstJob).dismissed, true);
  assert.equal(manager.job(firstJob).result.decision.token, local.decision.token);
  assert.equal(git(folder, 'status', '--porcelain'), '');
  await choose(local.decision.token, 'local');
  assert.equal(manager.job(firstJob).reviewed, true);
  await choose(independent.decision.token, 'local');
  await assert.rejects(choose(local.decision.token, 'push'));
  assert.equal(git(folder, 'status', '--porcelain'), '');
  assert.equal(git(remote, 'rev-parse', 'main'), head);
  manager.close();
  manager = create();
  assert.equal((await run('domain')).fresh, true);
  assert.equal((await run('group', group.id)).fresh, true);
  assert.equal(calls, 3);
  await writeFile(join(folder, 'index.js'), 'export const key = 2');
  git(folder, 'add', 'index.js');
  const current = await manager.list();
  assert.equal(current.projects[0].status.domain, 'stale');
  assert.equal(current.groups[0].status, 'stale');
  await mkdir(join(folder, '.ua'));
  await store(join(folder, '.ua', 'domain-graph.json'), graph(head));
  const next = await run('domain');
  await writeFile(join(folder, 'index.js'), 'export const key = 3');
  await assert.rejects(choose(next.decision.token, 'push'));
  assert.match(git(folder, 'status', '--porcelain'), /^MM index\.js\r?\n\?\? \.ua\/$/);
  const { decision } = await run('domain');
  await choose(decision.token, 'push');
  assert.equal(git(folder, 'status', '--porcelain'), 'MM index.js');
  assert.equal(git(remote, 'show', 'main:index.js'), 'export const key = 1');
  assert.equal(git(remote, 'diff', '--name-only', head, 'main'), '.ua/domain-graph.json');
  assert.equal((await run('domain')).fresh, true);
  await writeFile(join(folder, 'index.js'), 'export const key = 4');
  const [newDomain, newKnowledge] = await Promise.all([run('domain'), run('knowledge')]);
  await choose(newDomain.decision.token, 'push');
  await choose(newKnowledge.decision.token, 'push');
  assert.deepEqual(git(remote, 'diff', '--name-only', head, 'main').split(/\r?\n/), ['.ua/domain-graph.json', '.ua/knowledge/knowledge-graph.json']);
  await manager.action('remove-group', { id: group.id });
  assert.equal((await manager.list()).groups.length, 0);
  assert.equal((await gitManager.list()).length, 2);
  const cancelling = manager.action('run', { kind: 'chat', id, input: 'sample question' });
  await Promise.race([cancelReady.promise, cancelling]);
  assert.equal(manager.progress().cancellable, true);
  assert.equal(manager.cancel().cancelled, true);
  assert.equal(manager.progress().cancellable, false);
  await assert.rejects(cancelling, /تحلیل لغو شد/);
  assert.equal(manager.progress().message, '');
});

test('Domain and Code for separate projects complete independently and retain separate results', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'understanding-parallel-'));
  const first = join(root, 'domain-project');
  const second = join(root, 'code-project');
  let manager;
  t.after(async () => {
    manager?.close();
    await rm(root, { recursive: true, force: true });
  });
  for (const folder of [first, second]) {
    await mkdir(folder);
    git(folder, 'init', '-b', 'main');
    git(folder, 'config', 'user.name', 'Fixture');
    git(folder, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(folder, 'index.js'), 'export const key = 1');
    git(folder, 'add', '.');
    git(folder, 'commit', '-m', 'initial');
  }
  await mkdir(join(first, '.ua'));
  await store(join(first, '.ua', 'knowledge-graph.json'), graph(git(first, 'rev-parse', 'HEAD')));
  const core = join(root, 'node_modules', '@understand-anything', 'core');
  await mkdir(core, { recursive: true });
  await store(join(core, 'package.json'), { type: 'module', exports: './index.mjs' });
  await writeFile(join(core, 'index.mjs'), 'export {};');
  const gitManager = createGitManager(join(root, 'git-projects.json'), store);
  const domain = await gitManager.add({ path: first });
  const code = await gitManager.add({ path: second });
  const releases = { domain: Promise.withResolvers(), code: Promise.withResolvers() };
  const entered = Promise.withResolvers();
  const workspaces = new Map();
  manager = createUnderstandingManager({
    gitManager, store, profile: root, skillDirectory: () => null,
    runtime: async () => ({ root, version: 'fixture' }),
    analyze: async ({ projects, kind, scratch }) => {
      workspaces.set(kind, scratch);
      if (workspaces.size === 2) entered.resolve();
      await releases[kind].promise;
      return { ...graph(projects[0].head), kind: kind === 'code' ? 'codebase' : kind };
    },
  });
  const domainRun = manager.action('run', { id: domain.id, kind: 'domain' });
  const codeRun = manager.action('run', { id: code.id, kind: 'code' });
  try {
    await Promise.race([entered.promise, domainRun, codeRun]);
    assert.equal(workspaces.size, 2);
    assert.notEqual(workspaces.get('domain'), workspaces.get('code'));
    assert.equal(manager.jobs().filter(({ status }) => status === 'running').length, 2);
    releases.code.resolve();
    const codeResult = await codeRun;
    assert.ok(codeResult.decision.token);
    const codeJob = manager.jobs().find(({ kind }) => kind === 'code');
    assert.equal(manager.dismiss(codeJob.id).dismissed, true);
    await manager.action('decision', { token: codeResult.decision.token, choice: 'local' });
    assert.equal(manager.job(codeJob.id).reviewed, true);
    assert.equal(manager.jobs().find(({ kind }) => kind === 'domain').status, 'running');
    releases.domain.resolve();
    const domainResult = await domainRun;
    assert.notEqual(domainResult.decision.token, codeResult.decision.token);
    assert.equal((await manager.list()).projects.find(({ id }) => id === code.id).status.code, 'ready');
    assert.equal((await manager.list()).projects.find(({ id }) => id === domain.id).status.domain, 'ready');
  } finally {
    releases.domain.resolve();
    releases.code.resolve();
    await Promise.allSettled([domainRun, codeRun]);
  }
});
