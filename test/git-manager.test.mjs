import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { startPanel } from '../http-panel.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim();

test('Git dashboard manages only registered projects with explicit Git actions', async () => {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'codex-git-panel-'));
  const origin = join(root, 'origin.git');
  const source = join(root, 'source');
  const first = join(root, 'first');
  const second = join(root, 'second');
  const settings = join(root, 'settings.json');
  const skills = join(root, 'skills');
  let panel;
  try {
    await mkdir(skills);
    git(root, 'init', '--bare', '-b', 'main', origin);
    git(root, 'clone', origin, source);
    for (const [key, value] of [['user.name', 'Fixture'], ['user.email', 'fixture@example.invalid']]) git(source, 'config', key, value);
    await writeFile(join(source, 'README.md'), 'initial');
    git(source, 'add', '.');
    git(source, 'commit', '-m', 'initial');
    git(source, 'push', '-u', 'origin', 'main');
    git(source, 'branch', 'feature/search-and-switch');
    git(source, 'push', 'origin', 'feature/search-and-switch');
    git(root, 'clone', origin, first);
    git(root, 'clone', origin, second);
    for (const [key, value] of [['user.name', 'Fixture'], ['user.email', 'fixture@example.invalid']]) git(first, 'config', key, value);
    await writeFile(settings, JSON.stringify({ workspace: root, repositories: [], skillDirectory: skills }));
    const open = () => startPanel({ cwd: root, settingsPath: settings, desktopKey: 'fixture' });
    panel = await open();
    async function call(route = 'projects', body, status = 200, extra = {}) {
      const headers = { 'X-Desktop-Session': 'fixture', Origin: panel.origin, 'X-Skill-Manager': 'local', 'Content-Type': 'application/json', ...extra };
      const response = await fetch(`${panel.origin}/api/git/${route}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data;
    }
    const list = () => call();
    assert.deepEqual(await list(), []);
    await call('add', { path: root }, 400);
    await call('add', { path: first }, 403, { Origin: 'https://example.invalid' });
    const added = await call('add', { path: first }, 201);
    const other = await call('add', { path: second }, 201);
    await call('add', { path: first }, 409);
    const state = async (id = added.id) => (await list()).find((project) => project.id === id);
    const act = (action, extra = {}, status = 200) => call('action', { id: added.id, branch: 'main', action, ...extra }, status);
    assert.equal(added.ahead, 0);
    assert.equal(added.dirty, false);
    assert.equal(added.branches.some(({ ref }) => ref === 'refs/remotes/origin/feature/search-and-switch'), true);

    await writeFile(join(first, 'README.md'), 'edit');
    git(first, 'add', 'README.md');
    await writeFile(join(first, 'new.txt'), 'new');
    const dirty = await state();
    assert.equal(dirty.changeCount, 2);
    await act('pull', {}, 409);
    await act('switch', { ref: 'refs/remotes/origin/feature/search-and-switch' }, 409);
    await act('push', { token: added.token, message: 'stale' }, 409);
    const stashed = await act('stash', { name: 'work in progress' });
    assert.equal(stashed.dirty, false, JSON.stringify(stashed.files));
    assert.match(stashed.stashes[0].message, /work in progress/);
    const restored = await act('pop', { hash: stashed.stashes[0].hash, ref: stashed.stashes[0].ref });
    assert.equal(restored.dirty, true);
    assert.equal(restored.stashes.length, 0);
    assert.equal(git(first, 'diff', '--cached', '--name-only'), 'README.md');
    assert.equal(await readFile(join(first, 'new.txt'), 'utf8'), 'new');
    await act('push', { token: restored.token, message: '' }, 400);
    const pushed = await act('push', { token: restored.token, message: 'commit from dashboard' });
    assert.equal(pushed.dirty, false);
    assert.equal(pushed.ahead, 0);
    assert.equal(git(origin, 'log', 'main', '-1', '--format=%s'), 'commit from dashboard');

    // Local inspection must not fetch or mutate the second checkout.
    assert.equal((await state(other.id)).behind, 0);
    const batch = await call('pull', { projects: [{ id: other.id, branch: 'main' }] });
    assert.equal(batch[0].ok, true);
    assert.equal(await readFile(join(second, 'new.txt'), 'utf8'), 'new');
    await writeFile(join(first, 'outgoing.txt'), 'local commit');
    git(first, 'add', '.');
    git(first, 'commit', '-m', 'outgoing');
    assert.equal((await state()).ahead, 1);
    const mixed = await call('pull', { projects: [{ id: added.id, branch: 'main' }, { id: other.id, branch: 'main' }] });
    assert.equal(mixed[0].ok, false);
    assert.equal(mixed[1].ok, true);
    const ahead = await state();
    await act('push', { token: ahead.token });

    const switched = await act('switch', { ref: 'refs/remotes/origin/feature/search-and-switch' });
    assert.equal(switched.branch, 'feature/search-and-switch');
    assert.equal(switched.upstream.remote, 'origin');
    await act('pull', {}, 409); // stale branch in the action
    await act('switch', { branch: switched.branch, ref: 'refs/heads/main' });

    git(first, 'branch', 'feature/local-only');
    const localBranch = await act('switch', { ref: 'refs/heads/feature/local-only' });
    assert.equal(localBranch.upstream, null);
    const published = await act('push', { branch: localBranch.branch, token: localBranch.token, remote: 'origin' });
    assert.equal(published.upstream.remote, 'origin');
    assert.equal(git(origin, 'rev-parse', 'refs/heads/feature/local-only'), published.head);
    await act('switch', { branch: localBranch.branch, ref: 'refs/heads/main' });

    git(source, 'branch', 'feature/new-remote');
    git(source, 'push', 'origin', 'feature/new-remote');
    assert.equal((await state()).branches.some(({ name }) => name === 'origin/feature/new-remote'), false);
    assert.equal((await act('fetch')).branches.some(({ name }) => name === 'origin/feature/new-remote'), true);

    panel.close(); panel = await open();
    assert.equal((await list()).length, 2);
    const nested = join(source, 'nested', 'repository');
    await mkdir(nested, { recursive: true });
    git(nested, 'init', '-b', 'main');
    const worktree = join(root, 'worktree');
    git(source, 'worktree', 'add', '-b', 'fixture-worktree', worktree);
    await call('add-folder', { path: root }, 403, { Origin: 'https://example.invalid' });
    const discovered = await call('add-folder', { path: root });
    assert.deepEqual(new Set(discovered.added.map(({ path }) => path)), new Set(await Promise.all([source, nested, worktree].map((path) => realpath(path)))));
    assert.equal(discovered.existing, 2);
    assert.equal(discovered.skipped, 0);
    assert.equal((await list()).length, 5);
    const repeated = await call('add-folder', { path: root });
    assert.equal(repeated.added.length, 0);
    assert.equal(repeated.existing, 5);
    await call('remove', { ids: [other.id, added.id, ...discovered.added.map(({ id }) => id)] });
    assert.deepEqual(await list(), []);
    assert.equal(git(first, 'branch', '--show-current'), 'main');
    assert.equal(await readFile(join(second, 'README.md'), 'utf8'), 'edit');
  } finally {
    panel?.close();
    const target = await realpath(root);
    assert.equal(dirname(target), temp);
    assert.ok(basename(target).startsWith('codex-git-panel-'));
    await rm(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
});
