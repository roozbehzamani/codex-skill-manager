import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startPanel } from '../http-panel.mjs';

const server = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim();

test('MCP uses the live desktop profile, validates requests and shares Git and skill state', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'skill-manager-mcp-'));
  const profile = join(root, 'profile');
  const repo = join(root, 'project');
  const skills = join(root, 'skills');
  const key = randomBytes(32).toString('hex');
  const settings = join(profile, 'settings.local.json');
  await mkdir(profile);
  await mkdir(repo);
  await mkdir(skills);
  await writeFile(settings, JSON.stringify({ workspace: repo, skillDirectory: skills, repositories: [] }));
  git(repo, 'init', '-b', 'main');
  await writeFile(join(repo, 'README.md'), 'fixture');
  git(repo, 'add', 'README.md');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'initial');
  const panel = await startPanel({ desktopKey: 'desktop', mcpKey: key, settingsPath: settings });
  const client = new Client({ name: 'mcp-test', version: '1.0.0' }, { capabilities: {} });
  t.after(async () => {
    await client.close();
    panel.close();
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(profile, 'mcp-session.json'), JSON.stringify({ origin: panel.origin, key, pid: process.pid }));
  const transport = new StdioClientTransport({ command: process.env.MCP_TEST_EXECUTABLE || process.execPath, args: [process.env.MCP_TEST_SERVER || server, '--profile', profile],
    env: process.env.MCP_TEST_EXECUTABLE ? { ELECTRON_RUN_AS_NODE: '1' } : undefined });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'read_understanding_result'));
  assert.ok(tools.some((tool) => tool.name === 'push_git_project' && tool.inputSchema.required.includes('token')));
  async function call(name, args = {}, fail = false) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), fail, result.content[0].text);
    return fail ? result.content[0].text : JSON.parse(result.content[0].text);
  }
  assert.equal((await fetch(panel.origin + '/api/git/projects')).status, 403);
  assert.equal((await fetch(panel.origin + '/', { headers: { 'X-MCP-Session': key } })).status, 403);
  const { projects } = await call('list_workspaces');
  const project = projects[0].id;
  await call('add_skill', { project, name: 'mcp-fixture-skill', description: 'Test skill', body: '# Example' });
  assert.match(await readFile(join(skills, 'mcp-fixture-skill', 'SKILL.md'), 'utf8'), /# Example/);
  const added = await call('add_git_project', { path: repo });
  const list = await call('list_git_projects');
  assert.equal(list[0].id, added.id);
  assert.equal(list[0].branch, 'main');
  await writeFile(join(repo, 'README.md'), 'changed');
  await call('push_git_project', { id: added.id, branch: 'main', message: 'missing token' }, true);
  await call('pull_git_project', { id: added.id, branch: 'main' }, true);
  const stash = await call('stash_git_project', { id: added.id, branch: 'main', name: 'MCP fixture' });
  assert.equal(stash.dirty, false);
  await call('restore_git_stash', { id: added.id, branch: 'main', ref: stash.stashes[0].ref, hash: stash.stashes[0].hash });
  assert.equal(await readFile(join(repo, 'README.md'), 'utf8'), 'changed');
  git(repo, 'add', 'README.md');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture change');
  await mkdir(join(repo, '.ua'));
  await writeFile(join(repo, '.ua', 'knowledge-graph.json'), JSON.stringify({
    kind: 'codebase', project: { gitCommitHash: git(repo, 'rev-parse', 'HEAD') }, nodes: [{ id: 'fixture' }], edges: [],
  }));
  assert.deepEqual((await call('read_understanding_result', { id: added.id, kind: 'code', section: 'nodes', limit: 1 })).items, [{ id: 'fixture' }]);
  assert.equal((await call('understanding_job')).status, 'idle');
  const started = await call('start_understanding_analysis', { id: added.id, kind: 'code' });
  assert.equal(started.status, 'running');
  let job;
  for (let i = 0; i < 100; i++) {
    job = await call('understanding_job');
    if (job.status !== 'running') break;
    await delay(100);
  }
  assert.equal(job.status, 'completed', JSON.stringify(job));
  assert.equal(job.result.fresh, true);
  assert.equal((await call('understanding_job', { id: started.id })).id, started.id);
  assert.ok((await call('list_understanding_jobs')).some((item) => item.id === started.id && item.status === 'completed'));
  await call('remove_git_projects', { ids: [added.id] });
  assert.deepEqual(await call('list_git_projects'), []);
  assert.equal(await readFile(join(repo, 'README.md'), 'utf8'), 'changed');
});
