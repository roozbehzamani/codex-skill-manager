import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { executable } from '../codex.mjs';
import { git, ManagerError } from '../manager.mjs';
import { inspectGitProject } from '../git-manager.mjs';

const run = promisify(execFile);
const source = 'https://github.com/Egonex-AI/Understand-Anything.git';
const plugin = 'understand-anything-plugin';
const home = homedir();
const skills = join(home, '.agents', 'skills');
const checkout = join(home, '.understand-anything', 'repo');
const installing = join(dirname(checkout), 'skill-manager-installing');
const options = { windowsHide: true, timeout: 600_000, maxBuffer: 8 * 1024 * 1024 };
const node = process.versions.electron ? 'node' : process.execPath;
const failure = (message) => new ManagerError(message, 409);

export async function findRuntime(skillDirectory, includePending = false) {
  const roots = [
    join(home, '.understand-anything-plugin'), join(checkout, plugin),
    join(home, '.codex', 'understand-anything', plugin), join(home, 'understand-anything', plugin),
  ];
  for (const dir of [skillDirectory, skills, join(home, '.codex', 'skills')]) {
    if (!dir) continue;
    const link = await realpath(join(dir, 'understand')).catch(() => null);
    if (link) roots.push(resolve(link, '../..'));
  }
  for (const root of roots) {
    if (!existsSync(join(root, 'skills', 'understand', 'SKILL.md')) ||
        !existsSync(join(root, 'packages', 'dashboard', 'package.json'))) continue;
    const path = await realpath(root);
    if (!includePending && existsSync(installing) && path === join(checkout, plugin)) continue;
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    let ready = false;
    try {
      createRequire(join(path, 'packages', 'dashboard', 'package.json')).resolve('vite');
      createRequire(join(path, 'package.json')).resolve('@understand-anything/core');
      ready = true;
    } catch { /* Installation source exists but dependencies still need to be prepared. */ }
    return { root: path, version, ready, skillDirectory };
  }
  return null;
}

async function pnpm(root, args) {
  // Windows npm shims are batch files. Only fixed installer arguments reach cmd.
  if (process.platform === 'win32') {
    await run('cmd.exe', ['/d', '/s', '/c', 'npx.cmd --yes pnpm@10.6.2 ' + args.join(' ')], { ...options, cwd: root });
  } else {
    await run('npx', ['--yes', 'pnpm@10.6.2', ...args], { ...options, cwd: root });
  }
}

async function prepare(root) {
  try {
    await pnpm(root, ['install', '--frozen-lockfile', '--config.confirmModulesPurge=false']);
    await pnpm(root, ['--filter', '@understand-anything/core', 'build']);
  } catch {
    throw failure('آماده‌سازی Understanding Anything ناموفق بود. نسخهٔ Node.js و اتصال اینترنت را بررسی کنید.');
  }
}

async function runtimeGitState(runtime) {
  if (!runtime) throw failure('ابتدا Understanding Anything را نصب کنید.');
  const path = await git(runtime.root, ['rev-parse', '--show-toplevel'])
    .then(realpath).catch(() => null);
  if (!path) throw failure('این نصب Understanding Anything مخزن Git قابل به‌روزرسانی ندارد.');
  const state = await inspectGitProject({ path });
  if (!state.available || !state.branch || !state.upstream || state.ahead === null || state.inProgress) {
    throw failure('شاخهٔ نصب Understanding Anything آمادهٔ به‌روزرسانی نیست.');
  }
  const target = await git(path, ['rev-parse', '--verify', state.upstream.ref]);
  const token = createHash('sha256').update(state.token + target).digest('hex');
  return { ...state, target, token };
}

export async function previewRuntimeUpdate(runtime) {
  const before = await runtimeGitState(runtime);
  try {
    await git(before.path, ['fetch', '--no-tags', '--no-recurse-submodules', '--', before.upstream.remote], 120_000);
  } catch {
    throw failure('بررسی نسخهٔ جدید Understanding Anything ممکن نشد.');
  }
  const { token, branch, ahead, behind, dirty, changeCount, files } = await runtimeGitState(runtime);
  return { token, branch, ahead, behind, dirty, changeCount, files, version: runtime.version };
}

async function link(target, location) {
  const existing = await lstat(location).catch((cause) => {
    if (cause.code !== 'ENOENT') throw cause;
    return null;
  });
  if (!existing) await symlink(target, location, process.platform === 'win32' ? 'junction' : 'dir');
}

async function linkRuntimeSkills(root, directory) {
  await mkdir(directory, { recursive: true });
  for (const name of await readdir(join(root, 'skills'))) {
    const target = join(root, 'skills', name);
    if (existsSync(join(target, 'SKILL.md'))) await link(target, join(directory, name));
  }
}

async function rebuildRuntime(root, skillDirectory) {
  await prepare(root);
  await ensureRuntime({ root });
  const target = await realpath(join(root, 'skills', 'understand'));
  for (const directory of new Set([skillDirectory, skills, join(home, '.codex', 'skills')].filter(Boolean))) {
    const installed = await realpath(join(directory, 'understand')).catch(() => null);
    if (installed === target) await linkRuntimeSkills(root, directory);
  }
}

export async function updateRuntime(runtime, body, report = () => {}, rebuild = rebuildRuntime) {
  const state = await runtimeGitState(runtime);
  if (body.token !== state.token) throw failure('وضعیت نصب تغییر کرده است. دوباره به‌روزرسانی را بررسی کنید.');
  if (state.ahead > 0 && state.behind > 0) throw failure('تاریخچهٔ نصب با مخزن راه دور متفاوت است. ابتدا شاخه را بررسی کنید.');
  if (state.behind > 0 && state.dirty && body.stash !== true) {
    throw failure('قبل از به‌روزرسانی، ذخیرهٔ تغییرات محلی در Stash را تأیید کنید.');
  }

  let stash;
  try {
    if (state.behind > 0 && state.dirty) {
      report('در حال ذخیرهٔ تغییرات محلی در Stash…');
      const name = 'Codex Skill Manager: Understanding Anything update ' + new Date().toISOString();
      const previous = await git(state.path, ['rev-parse', '--verify', 'refs/stash']).catch(() => '');
      await git(state.path, ['stash', 'push', '--include-untracked', '-m', name], 120_000, { literalPaths: false });
      const hash = await git(state.path, ['rev-parse', '--verify', 'refs/stash']);
      if (hash === previous) throw failure('وضعیت نصب تغییر کرده است. دوباره به‌روزرسانی را بررسی کنید.');
      stash = { name, hash };
      const current = await runtimeGitState(runtime);
      if (current.dirty || current.head !== state.head || current.branch !== state.branch || current.target !== state.target) {
        throw failure('وضعیت نصب تغییر کرده است. دوباره به‌روزرسانی را بررسی کنید.');
      }
    }
    if (state.behind > 0) {
      report('در حال دریافت تغییرات Understanding Anything…');
      await git(state.path, ['merge', '--ff-only', '--no-autostash', '--no-edit', '--', state.target], 120_000);
    }
    report('در حال آماده‌سازی وابستگی‌های Understanding Anything…');
    await rebuild(runtime.root, runtime.skillDirectory);
    const { version } = JSON.parse(await readFile(join(runtime.root, 'package.json'), 'utf8'));
    return { version, updated: state.behind > 0, stash };
  } catch (cause) {
    if (stash) throw failure('به‌روزرسانی کامل نشد. تغییرات محلی در Stash ذخیره شده‌اند.');
    if (cause instanceof ManagerError) throw cause;
    throw failure('به‌روزرسانی Understanding Anything کامل نشد. وضعیت نصب را بررسی کنید.');
  }
}

export async function installRuntime(skillDirectory) {
  const installed = await findRuntime(skillDirectory);
  if (installed) {
    if (!installed.ready) await prepare(installed.root);
    await ensureRuntime(installed);
    return findRuntime(skillDirectory);
  }
  if (!existsSync(checkout)) {
    await mkdir(dirname(checkout), { recursive: true });
    await writeFile(installing, source);
    await run('git', ['clone', '--depth', '1', '--', source, checkout], options)
      .catch(() => { throw failure('دریافت Understanding Anything از GitHub ممکن نشد.'); });
  }
  const root = join(checkout, plugin);
  if (!existsSync(installing) || !existsSync(join(root, 'skills', 'understand', 'SKILL.md'))) {
    throw failure('پوشهٔ نصب موجود ناقص است. مسیر نصب را بررسی کنید.');
  }
  const origin = await run('git', ['remote', 'get-url', 'origin'], { ...options, cwd: checkout });
  if (origin.stdout.trim() !== source) throw failure('منبع نصب Understanding Anything معتبر نیست.');
  await prepare(root);
  await linkRuntimeSkills(root, skills);
  await link(root, join(home, '.understand-anything-plugin'));
  const result = await findRuntime(skillDirectory, true);
  await ensureRuntime(result);
  await unlink(installing);
  return result;
}

export async function ensureRuntime(runtime, signal) {
  if (!runtime) throw failure('ابتدا Understanding Anything را نصب کنید.');
  await run(node, ['--input-type=module', '-e', "import '@understand-anything/core'"], {
    ...options, timeout: 30_000, cwd: runtime.root, signal,
  }).catch(() => { throw failure('اجرای ابزارهای Understanding Anything ممکن نشد.'); });
  return runtime.root;
}

export async function runTool(root, skill, file, args, signal) {
  const script = join(root, 'skills', 'understand' + skill, file);
  const { stdout, stderr } = await run(node, [script, ...args], { ...options, cwd: root, signal });
  return stdout + stderr;
}

export async function askCodex({ cwd, scratch, prompt, schema, signal, progress }) {
  const [command, ...prefix] = executable();
  const args = [...prefix, 'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--cd', cwd, '--json', '--color', 'never'];
  if (schema) {
    const file = join(scratch, 'response-schema.json');
    await writeFile(file, JSON.stringify(schema));
    args.push('--output-schema', file);
  }
  const child = spawn(command, [...args, '-'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal,
    env: { ...process.env, UNDERSTAND_NO_WORKTREE_REDIRECT: '1' },
  });
  const { createInterface } = await import('node:readline');
  const lines = createInterface({ input: child.stdout });
  let answer;
  let codexSteps = 0;
  const completed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdin.on('error', reject);
    child.once('close', (code) => code === 0 && answer ? resolve(answer) : reject(new Error('Codex failed')));
  });
  lines.on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
    if (event.type === 'item.completed' && event.item?.type === 'command_execution') {
      progress?.('در حال بررسی کد با Codex…', { codexSteps: ++codexSteps });
    }
    if (event.item?.type === 'todo_list' && Array.isArray(event.item.items) && event.item.items.length) {
      const items = event.item.items;
      progress?.('در حال تحلیل با Codex…', {
        codexPlan: { total: items.length, completed: items.filter((item) => item.completed === true).length },
      });
    }
  });
  child.stdin.end(prompt);
  const timeout = setTimeout(() => child.kill(), 30 * 60_000);
  try {
    const output = await completed;
    return schema ? JSON.parse(output) : output;
  } catch {
    throw failure('تحلیل Codex تکمیل نشد. ورود به Codex و دسترسی به پروژه را بررسی کنید.');
  } finally {
    clearTimeout(timeout);
    lines.close();
  }
}

// Start the installed dashboard with its own loopback token. Keep the source
// checkout outside the viewer root and only serve files referenced by the graph.
const launchDashboard = String.raw`
import { createServer } from 'vite';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname } from 'node:path';
const token = process.env.UNDERSTAND_ACCESS_TOKEN;
const root = process.env.GRAPH_DIR;
const source = process.env.UA_SOURCE;
const graph = JSON.parse(await readFile(resolve(root, '.ua/knowledge-graph.json'), 'utf8'));
const paths = new Set(graph.nodes.map(n => n.filePath));
const preview = {
  name: 'project-preview',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/file-content.json' || !source) return next();
      const path = url.searchParams.get('path');
      if (url.searchParams.get('token') !== token || !path || !paths.has(path)) return next();
      try {
        const file = await realpath(resolve(source, path));
        const rel = relative(source, file);
        if (isAbsolute(rel) || rel.startsWith('..') || (await stat(file)).size > 1048576) return next();
        const data = await readFile(file);
        if (data.includes(0)) return next();
        const content = data.toString('utf8');
        const language = {js:'javascript',mjs:'javascript',ts:'typescript',cs:'csharp',py:'python',md:'markdown'}[extname(path).slice(1)] || 'text';
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ path, language, content, sizeBytes: data.length, lineCount: content.split(/\r?\n/).length }));
      } catch { next(); }
    });
  }
};
const server = await createServer({ cacheDir: resolve(root, 'vite-cache'), plugins: [preview], server: { host: '127.0.0.1', port: 0, open: false, cors: false } });
await server.listen();
console.log('UA_PORT=' + server.httpServer.address().port);
process.stdin.resume();
process.stdin.on('end', async () => { await server.close(); process.exit(0); });
`;

export async function dashboard(runtime, folder, sourceRoot, signal) {
  const token = randomBytes(24).toString('hex');
  const child = spawn(node, ['--input-type=module', '-e', launchDashboard], {
    cwd: join(runtime.root, 'packages', 'dashboard'), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal,
    env: { ...process.env, GRAPH_DIR: folder, UA_SOURCE: sourceRoot || '', UNDERSTAND_ACCESS_TOKEN: token },
  });
  const { createInterface } = await import('node:readline');
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill(), 90_000);
  try {
    const port = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', () => reject(new Error('Disconnected')));
      lines.on('line', (line) => {
        const match = line.match(/^UA_PORT=(\d+)$/);
        if (match) resolve(match[1]);
      });
    });
    const address = 'http://127.0.0.1:' + port + '/?token=' + token;
    return { address, close: () => child.kill(), child };
  } catch {
    throw failure('باز کردن داشبورد ممکن نشد. نصب Understanding Anything و Node.js را بررسی کنید.');
  } finally {
    clearTimeout(timeout);
  }
}
