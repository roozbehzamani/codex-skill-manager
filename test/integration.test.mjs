import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../server.mjs', import.meta.url));
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' }).toString().trim();
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

async function skill(folder, name) {
  const directory = join(folder, name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: Fixture skill for the local panel.\n---\n# Fixture\n`);
}

async function verifyInstallation(direct) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'codex-skill-panel-'));
  const codexHome = join(root, 'codex');
  const privateOrigin = join(root, 'private-origin');
  const sharedOrigin = join(root, 'shared-origin');
  const privateRepo = join(root, 'private');
  const shared = join(root, 'shared');
  const links = direct ? join(codexHome, 'skills') : join(root, 'installed');
  let child;

  function commit(repo, description) {
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', description);
  }

  try {
    for (const folder of [codexHome, privateOrigin, sharedOrigin]) await mkdir(folder);
    for (const origin of [privateOrigin, sharedOrigin]) git(origin, 'init', '-b', 'main');
    await mkdir(join(privateOrigin, 'global', 'skills'), { recursive: true });
    await writeFile(join(privateOrigin, 'global', 'skills', '.gitkeep'), '');
    await writeFile(join(privateOrigin, 'README.md'), 'Original');
    commit(privateOrigin, 'initial');
    const baseline = 'existing-panel-integration-fixture';
    const entries = [{ name: baseline, kind: 'shared', path: `global/skills/${baseline}/SKILL.md` }];
    await skill(join(sharedOrigin, 'global', 'skills'), baseline);
    await writeFile(join(sharedOrigin, 'skill-registry.json'), JSON.stringify({ skills: entries }));
    commit(sharedOrigin, 'initial');
    git(root, 'clone', privateOrigin, privateRepo);
    git(root, 'clone', sharedOrigin, shared);
    if (direct) await mkdir(links);
    else await symlink(join(privateRepo, 'global', 'skills'), links, linkType);
    await symlink(join(shared, 'global', 'skills', baseline), join(links, baseline), linkType);

    const standalone = 'local-panel-integration-fixture';
    await skill(join(privateRepo, '.agents', 'skills'), standalone);
    const fixturePath = join(privateRepo, '.agents', 'skills', standalone);
    await writeFile(join(fixturePath, 'data.txt'), 'hello');
    await writeFile(join(codexHome, 'config.toml'), '[analytics]\nenabled = false\n');

    const profile = join(root, 'profile.json');
    await writeFile(profile, JSON.stringify({ workspace: privateRepo, repositories: [{ path: shared }, { path: privateRepo }] }));
    child = spawn(process.execPath, ['--input-type=module', '-e', `import { startPanel } from ${JSON.stringify(new URL('../http-panel.mjs', import.meta.url).href)}; const panel = await startPanel({ desktopKey: 'fixture', settingsPath: process.env.FIXTURE_SETTINGS }); console.log('Codex Skill Manager: ' + panel.origin);`], {
      stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
      env: { ...process.env, CODEX_HOME: codexHome, CODEX_SKILL_MANAGER_LINKS: links, FIXTURE_SETTINGS: profile },
    });
    const origin = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Fixture server exited with ${code}`)));
      createInterface({ input: child.stdout }).once('line', (line) => resolve(line.split('Manager: ')[1]));
    });
    const write = { Origin: origin, 'Content-Type': 'application/json', 'X-Skill-Manager': 'local', 'X-Desktop-Session': 'fixture' };
    async function call(route, body, status = 200, headers = write) {
      const options = body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) };
      const response = await fetch(`${origin}/api/${route}`, options);
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data;
    }

    const { projects, repositories } = await call('bootstrap');
    assert.equal(repositories.length, 2);
    assert.ok(repositories.every((repo) => repo.available && repo.branch === 'main'));
    const sharedId = repositories.find((repo) => repo.name === 'shared').id;
    const privateId = repositories.find((repo) => repo.name === 'private').id;
    const project = projects[0].id;
    const list = () => call(`skills?project=${project}`);
    const initial = (await list()).skills.find((item) => item.name === standalone);
    assert.equal(initial?.enabled, true);
    const route = `skills/${initial.id}`;
    const toggle = { id: initial.id, project, enabled: false };
    assert.deepEqual((await call(`${route}?project=${project}`)).files, ['SKILL.md', 'data.txt']);
    assert.equal((await call(`${route}/file?project=${project}&name=data.txt`)).text, 'hello');
    await call(`${route}/file?project=${project}&name=../config.toml`, undefined, 400);
    await call('toggle', toggle, 403, { ...write, Origin: 'https://example.invalid' });
    assert.equal((await call('toggle', toggle)).enabled, false);
    assert.equal((await list()).skills.find((item) => item.id === initial.id).enabled, false);
    assert.equal((await call('toggle', { ...toggle, enabled: true })).enabled, true);
    const textRoute = `${route}/file?project=${project}&name=data.txt`;
    const original = await call(textRoute);
    await call('skills/edit', { ...toggle, name: 'data.txt', revision: original.revision, text: 'edited' });
    await call('skills/edit', { ...toggle, name: 'data.txt', revision: original.revision, text: 'stale' }, 409);
    assert.equal((await call(textRoute)).text, 'edited');
    assert.match(await readFile(join(codexHome, 'config.toml'), 'utf8'), /analytics/);

    const added = 'shared-panel-integration-fixture';
    await skill(join(sharedOrigin, 'global', 'skills'), added);
    entries.push({ name: added, kind: 'shared', path: `global/skills/${added}/SKILL.md` });
    await writeFile(join(sharedOrigin, 'skill-registry.json'), JSON.stringify({ skills: entries }));
    commit(sharedOrigin, 'add skill');
    await writeFile(join(privateOrigin, 'README.md'), 'Updated');
    commit(privateOrigin, 'update');
    const result = await call('sync', { repositories: [sharedId, privateId] });
    assert.ok(result.results.every((repo) => repo.ok && repo.before !== repo.after));
    assert.deepEqual(result.installations, [{ id: sharedId, added: [added], conflicts: [] }]);
    assert.match(await readFile(join(links, added, 'SKILL.md'), 'utf8'), new RegExp(added));
    assert.equal(await readFile(join(privateRepo, 'README.md'), 'utf8'), 'Updated');
    assert.deepEqual((await call('sync', { repositories: [sharedId] })).installations[0].added, []);
    await writeFile(join(privateRepo, 'README.md'), 'Local edit');
    assert.equal((await call('sync', { repositories: [privateId] })).results[0].ok, false);
    assert.equal(await readFile(join(privateRepo, 'README.md'), 'utf8'), 'Local edit');
    git(privateOrigin, 'config', 'receive.denyCurrentBranch', 'updateInstead');
    git(privateRepo, 'config', 'user.name', 'Fixture');
    git(privateRepo, 'config', 'user.email', 'fixture@example.invalid');
    git(privateRepo, 'add', 'README.md');
    const newName = 'panel-created-fixture';
    const addition = { project, name: newName, description: 'Fixture created in the editor.', body: '# Created', repo: privateId, folder: '.agents/skills' };
    await call('skills/add', addition, 201);
    await call('skills/add', addition, 409);
    const created = (await list()).skills.find((item) => item.name === newName);
    assert.equal(created.repo, privateId);
    const push = { repo: privateId, project, skill: created.id, message: 'Add fixture skill' };
    const plan = await call('push/plan', push);
    assert.equal(plan.ahead, 0);
    assert.deepEqual(plan.files.map((file) => file.path), [`.agents/skills/${newName}/SKILL.md`]);
    await call('push', { ...push, token: 'stale' }, 409);
    await call('push', { ...push, token: plan.token });
    assert.equal(git(privateOrigin, 'log', '-1', '--format=%s'), push.message);
    assert.equal(git(privateRepo, 'diff', '--cached', '--name-only'), 'README.md');
    assert.equal(await readFile(join(privateOrigin, 'README.md'), 'utf8'), 'Updated');
    await writeFile(join(privateOrigin, 'incoming.txt'), 'upstream update');
    commit(privateOrigin, 'upstream update');
    const fresh = (await call('repo-status', {})).repositories.find((repo) => repo.id === privateId);
    assert.equal(fresh.behind, 1);
    assert.equal(fresh.dirty, true);
    assert.equal(fresh.fetchFailed, false);
    await call('push/plan', push, 409);

    const copied = await call('skills/copy', { project, id: initial.id, repo: sharedId, folder: 'global/skills' }, 201);
    assert.equal(await readFile(join(shared, dirname(copied.path), 'data.txt'), 'utf8'), 'edited');
    assert.equal(await readFile(join(fixturePath, 'data.txt'), 'utf8'), 'edited');
    const copyPlan = await call('push/plan', { repo: sharedId, repoSkill: copied.path });
    assert.equal(copyPlan.files.length, 2);
    await call('skills/copy', { project, id: initial.id, repo: sharedId, folder: 'global/skills' }, 409);
    await writeFile(join(shared, 'independent.txt'), 'local commit');
    git(shared, 'add', 'independent.txt');
    git(shared, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Local change');
    const outgoing = (await call('repo-status', {})).repositories.find((repo) => repo.id === sharedId);
    assert.equal(outgoing.ahead, 1);
    assert.equal(outgoing.behind, 0);
    const auto = await call('settings', { workspace: privateRepo, skillDirectory: links, autoDiscover: true });
    assert.ok(auto.repositories.some((repo) => basename(repo.path) === 'shared'));
    const local = await call('settings', { workspace: privateRepo, skillDirectory: links, repositories: [] });
    assert.deepEqual(local.repositories, []);
    assert.deepEqual((await call('bootstrap')).repositories, []);
    const localAdded = 'new-local-panel-fixture';
    await call('skills/add', { project, name: localAdded, description: 'An independent local skill.', body: '# Local skill' }, 201);
    assert.equal((await list()).skills.find((item) => item.name === localAdded)?.repo, null);
    const localSkill = (await list()).skills.find((item) => item.name === standalone);
    assert.equal(localSkill.repo, null);
    assert.equal((await call('toggle', { ...toggle, enabled: false })).enabled, false);
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('close', resolve));
      child.kill();
      await exited;
    }
    const target = await realpath(root);
    assert.equal(dirname(target), temp);
    assert.ok(basename(target).startsWith('codex-skill-panel-'));
    await rm(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
}

test('real Codex toggles and sync with a linked skill directory', { timeout: 110_000 }, () => verifyInstallation(false));
test('real Codex toggles and sync with directly installed shared links', { timeout: 110_000 }, () => verifyInstallation(true));
