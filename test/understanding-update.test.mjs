import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { previewRuntimeUpdate, updateRuntime } from '../understanding/runtime.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim();

test('Understanding Anything updates preserve local changes in an explicitly approved stash', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'understanding-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = join(root, 'remote.git');
  const publisher = join(root, 'publisher');
  const installed = join(root, 'installed');
  const plugin = 'understand-anything-plugin';
  const commit = (cwd, message) => {
    git(cwd, 'add', '.');
    git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', message);
  };
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', remote, publisher);
  await mkdir(join(publisher, plugin));
  await writeFile(join(publisher, plugin, 'package.json'), '{"version":"1.0.0"}');
  await writeFile(join(publisher, plugin, 'source.txt'), 'original');
  commit(publisher, 'initial');
  git(publisher, 'push', '-u', 'origin', 'main');
  git(root, 'clone', remote, installed);
  const runtime = { root: join(installed, plugin), version: '1.0.0' };
  await writeFile(join(runtime.root, 'source.txt'), 'local edit');
  await writeFile(join(runtime.root, 'local.txt'), 'untracked local file');
  await writeFile(join(publisher, plugin, 'source.txt'), 'upstream changes');
  await writeFile(join(publisher, plugin, 'package.json'), '{"version":"2.0.0"}');
  commit(publisher, 'upstream update');
  git(publisher, 'push');

  let rebuilds = 0;
  const rebuild = async (path) => {
    assert.equal(path, runtime.root);
    rebuilds++;
  };
  const preview = await previewRuntimeUpdate(runtime);
  assert.equal(preview.behind, 1);
  assert.equal(preview.changeCount, 2);
  assert.equal(preview.dirty, true);
  await assert.rejects(updateRuntime(runtime, { token: preview.token }, undefined, rebuild), /Stash/);
  assert.equal(await readFile(join(runtime.root, 'source.txt'), 'utf8'), 'local edit');
  assert.equal(git(installed, 'stash', 'list'), '');

  const updated = await updateRuntime(runtime, { token: preview.token, stash: true }, undefined, rebuild);
  assert.equal(updated.version, '2.0.0');
  assert.equal(updated.updated, true);
  assert.equal(rebuilds, 1);
  assert.equal(git(installed, 'status', '--porcelain'), '');
  assert.equal(git(installed, 'rev-parse', 'HEAD'), git(publisher, 'rev-parse', 'HEAD'));
  assert.equal(await readFile(join(runtime.root, 'source.txt'), 'utf8'), 'upstream changes');
  assert.equal(git(installed, 'show', updated.stash.hash + ':' + plugin + '/source.txt'), 'local edit');
  assert.equal(git(installed, 'show', updated.stash.hash + '^3:' + plugin + '/local.txt'), 'untracked local file');
  await assert.rejects(updateRuntime(runtime, { token: preview.token, stash: true }, undefined, rebuild), /دوباره/);

  await writeFile(join(publisher, plugin, 'package.json'), '{"version":"3.0.0"}');
  commit(publisher, 'another update');
  git(publisher, 'push');
  const cleanPreview = await previewRuntimeUpdate(runtime);
  assert.equal(cleanPreview.dirty, false);
  const cleanUpdate = await updateRuntime(runtime, { token: cleanPreview.token }, undefined, rebuild);
  assert.equal(cleanUpdate.version, '3.0.0');
  assert.equal(cleanUpdate.stash, undefined);
  assert.equal(rebuilds, 2);
  assert.equal(git(installed, 'rev-parse', 'refs/stash'), updated.stash.hash);
});
