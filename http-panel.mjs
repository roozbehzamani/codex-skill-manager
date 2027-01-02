import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createManager, ManagerError } from './manager.mjs';
import { createGitManager } from './git-manager.mjs';
import { createUnderstandingManager } from './understanding/manager.mjs';

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/locale.js', ['locale.js', 'text/javascript; charset=utf-8']],
  ['/preferences.js', ['preferences.js', 'text/javascript; charset=utf-8']],
  ['/git-manager.js', ['git-manager.js', 'text/javascript; charset=utf-8']],
  ['/understanding.js', ['understanding.js', 'text/javascript; charset=utf-8']],
]);
for (const subset of ['arabic', 'latin', 'latin-ext']) {
  staticFiles.set(`/font/${subset}.woff2`, [`../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-${subset}-wght-normal.woff2`, 'font/woff2']);
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function payload(request, limit = 32_768) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new ManagerError('اندازه درخواست بیش از حد مجاز است.', 413);
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error();
    return result;
  } catch {
    throw new ManagerError('ساختار درخواست معتبر نیست.');
  }
}

async function storeSettings(path, settings) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx' });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function handleRequest(state, request, response) {
  const { origin, desktopKey, mcpKey, settingsPath, manager } = state;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");

  try {
    if (!origin || request.headers.host !== new URL(origin).host) throw new ManagerError('آدرس پنل معتبر نیست.', 403);
    const url = new URL(request.url, origin);
    const { pathname: route, searchParams } = url;
    const mcp = Boolean(mcpKey && request.headers['x-mcp-session'] === mcpKey && route.startsWith('/api/'));
    if (desktopKey && request.headers['x-desktop-session'] !== desktopKey && !mcp) throw new ManagerError('نشست دسکتاپ معتبر نیست.', 403);
    const visitingPanel = request.method === 'GET' && route === '/' && request.headers['sec-fetch-mode'] === 'navigate';
    if (request.headers['sec-fetch-site'] === 'cross-site' && !visitingPanel) throw new ManagerError('مبدأ درخواست معتبر نیست.', 403);
    const project = searchParams.get('project');

    if (request.method === 'GET') {
      if (staticFiles.has(route)) {
        const [name, type] = staticFiles.get(route);
        const file = await readFile(new URL(`./public/${name}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        response.end(file);
        return;
      }
      if (route === '/api/bootstrap') return json(response, 200, { projects: manager.projects, repositories: await manager.repositories(), desktop: Boolean(settingsPath) });
      if (route === '/api/git/projects') return json(response, 200, await state.gitManager.list());
      if (route === '/api/understanding/projects') return json(response, 200, await state.understanding.list());
      if (route === '/api/understanding/progress') return json(response, 200, state.understanding.progress(searchParams.get('id'), searchParams.has('maintenance')));
      if (route === '/api/understanding/jobs') return json(response, 200, state.understanding.jobs());
      if (route === '/api/understanding/job' || mcp && route === '/api/mcp/understanding/job') {
        const id = searchParams.get('id');
        const update = state.analysisJob;
        if (mcp && update && (id === update.id || !id && state.latestMcpJob === update.id)) return json(response, 200, update);
        return json(response, 200, state.understanding.job(id || (mcp ? state.latestMcpJob : undefined)));
      }
      if (mcp && route === '/api/mcp/understanding/result') return json(response, 200, await state.understanding.result(Object.fromEntries(searchParams)));
      if (settingsPath && route === '/api/settings') return json(response, 200, manager.locations);
      if (route === '/api/skills') return json(response, 200, await manager.list(project));
      const match = route.match(/^\/api\/skills\/([a-f0-9]{24})(\/file)?$/);
      if (match?.[2]) return json(response, 200, await manager.file(project, match[1], searchParams.get('name')));
      if (match) return json(response, 200, await manager.detail(project, match[1]));
    }

    if (request.method === 'POST') {
      if (request.headers.origin !== origin || request.headers['x-skill-manager'] !== 'local' || request.headers['content-type'] !== 'application/json') {
        throw new ManagerError('مبدأ یا نوع درخواست معتبر نیست.', 403);
      }
      const body = await payload(request, ['/api/skills/add', '/api/skills/edit', '/api/git/pull', '/api/git/remove'].includes(route) ? 1_600_000 : undefined);
      if (route === '/api/understanding/start' || mcp && route === '/api/mcp/understanding/start') {
        const job = state.understanding.start(body);
        if (mcp) state.latestMcpJob = job.id;
        return json(response, 202, job);
      }
      if (mcp && route === '/api/mcp/understanding/update') {
        if (state.analysisJob?.status === 'running' || state.understanding.progress().message) throw new ManagerError('عملیات دیگری در حال انجام است.', 409);
        const job = { id: randomUUID(), status: 'running' };
        state.analysisJob = job;
        state.latestMcpJob = job.id;
        state.write(() => state.understanding.action('update', body)).then(
          (result) => Object.assign(job, { status: 'completed', result }),
          (error) => Object.assign(job, { status: 'failed', error: error instanceof ManagerError ? error.message : 'Analysis failed.' }),
        );
        return json(response, 202, job);
      }
      if (route === '/api/git/add') return json(response, 201, await state.write(() => state.gitManager.add(body)));
      if (route === '/api/git/add-folder') return json(response, 200, await state.write(() => state.gitManager.addFolder(body)));
      if (route === '/api/git/remove') return json(response, 200, await state.write(() => state.gitManager.remove(body)));
      if (route === '/api/git/action') return json(response, 200, await state.write(() => state.gitManager.action(body)));
      if (route === '/api/git/pull') return json(response, 200, await state.write(() => state.gitManager.pullMany(body)));
      if (route === '/api/understanding/cancel') return json(response, 200, state.understanding.cancel(body.id));
      if (route === '/api/understanding/pause') return json(response, 200, state.understanding.pause(body.id));
      if (route === '/api/understanding/resume') return json(response, 200, state.understanding.resume(body.id));
      if (route === '/api/understanding/dismiss') return json(response, 200, state.understanding.dismiss(body.id));
      if (route === '/api/understanding/review') return json(response, 200, state.understanding.review(body.id));
      if (route === '/api/understanding/run') return json(response, 200, await state.understanding.action('run', body));
      if (route.startsWith('/api/understanding/')) {
        const action = route.slice('/api/understanding/'.length);
        return json(response, 200, await state.write(() => state.understanding.action(action, body)));
      }
      if (route === '/api/toggle') return json(response, 200, await state.write(() => manager.toggle(body.project, body.id, body.enabled)));
      if (route === '/api/sync') return json(response, 200, await state.write(() => manager.sync(body.repositories)));
      if (route === '/api/repo-status') return json(response, 200, { repositories: await manager.repositories(true) });
      if (route === '/api/skills/add') return json(response, 201, await state.write(() => manager.add(body)));
      if (route === '/api/skills/edit') return json(response, 200, await state.write(() => manager.edit(body)));
      if (route === '/api/skills/copy') return json(response, 201, await state.write(() => manager.copy(body)));
      if (route === '/api/push/plan') return json(response, 200, await manager.preparePush(body));
      if (route === '/api/push') return json(response, 200, await state.write(() => manager.push(body)));
      if (settingsPath && route === '/api/settings') {
        const locations = await state.write(async () => {
          const settings = {};
          for (const name of ['workspace', 'skillDirectory']) {
            const value = body[name];
            if (value === '' || value === undefined) continue;
            if (typeof value !== 'string' || !isAbsolute(value)) throw new ManagerError('برای هر پوشه یک مسیر مطلق وارد کنید.');
            settings[name] = value;
          }
          if (body.autoDiscover !== true) {
            if (!Array.isArray(body.repositories) || body.repositories.length > 50) throw new ManagerError('فهرست مخزن‌ها معتبر نیست.');
            const seen = new Set();
            settings.repositories = body.repositories.map((repo) => {
              if (!repo || typeof repo.path !== 'string' || !isAbsolute(repo.path) || (repo.skillSource !== undefined && typeof repo.skillSource !== 'string')) {
                throw new ManagerError('برای هر مخزن یک مسیر مطلق وارد کنید.');
              }
              const identity = process.platform === 'win32' ? repo.path.toLowerCase() : repo.path;
              if (seen.has(identity)) throw new ManagerError('این مخزن بیشتر از یک بار وارد شده است.');
              seen.add(identity);
              return { path: repo.path, skillSource: repo.skillSource || undefined };
            });
          }
          const updated = await createManager(state.cwd, { settingsPath, settings });
          await storeSettings(settingsPath, settings);
          state.manager = updated;
          return updated.locations;
        });
        return json(response, 200, locations);
      }
    }
    throw new ManagerError('مسیر درخواست پیدا نشد.', 404);
  } catch (error) {
    if (error instanceof ManagerError) return json(response, error.status, { error: error.message });
    if (String(error.message).startsWith('درخواست skills/') || /^(اجرای Codex|ارتباط با Codex|ارسال درخواست به Codex|مهلت پاسخ‌گویی Codex)/.test(error.message)) {
      return json(response, 502, { error: error.message });
    }
    return json(response, 500, { error: 'خواندن داده‌های محلی یا تکمیل عملیات ممکن نشد.' });
  }
}

export async function startPanel({ cwd, port = 0, desktopKey, mcpKey, settingsPath } = {}) {
  if (Boolean(settingsPath) !== Boolean(desktopKey)) throw new Error('Desktop settings require a desktop session.');
  if (mcpKey && !desktopKey) throw new Error('MCP requires a desktop session.');
  const state = { cwd, desktopKey, mcpKey, settingsPath, manager: await createManager(cwd, { settingsPath }) };
  const gitProjectsPath = settingsPath ? join(dirname(settingsPath), 'git-projects.json') : join(homedir(), '.codex-skill-manager', 'git-projects.json');
  state.gitManager = createGitManager(gitProjectsPath, storeSettings);
  state.understanding = createUnderstandingManager({
    gitManager: state.gitManager, profile: dirname(gitProjectsPath), store: storeSettings,
    skillDirectory: () => state.manager.locations.skillDirectory,
  });
  let writing = false;
  state.write = async (action) => {
    if (writing) throw new ManagerError('عملیات دیگری در حال انجام است.', 409);
    writing = true;
    try { return await action(); } finally { writing = false; }
  };
  const server = createServer((request, response) => handleRequest(state, request, response));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  state.origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin: state.origin, isDashboard: state.understanding.isDashboard, closeDashboard: state.understanding.closeDashboard,
    hasActiveJobs: state.understanding.hasActiveJobs,
    close() {
      state.understanding.close();
      server.close();
    },
  };
}
