import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { load as loadYaml, CORE_SCHEMA } from 'js-yaml';
import { requestCodex } from './codex.mjs';

const run = promisify(execFile);
const maxText = 256 * 1024;
const idFor = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24);
const pathKey = (value) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
const samePath = (a, b) => pathKey(a) === pathKey(b);
const inside = (folder, path) => {
  const part = relative(folder, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
};

export class ManagerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function readJson(path, fallback) {
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

async function localSettings(path = fileURLToPath(new URL('./settings.local.json', import.meta.url))) {
  const settings = await readJson(path, {});
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new ManagerError('ساختار فایل settings.local.json معتبر نیست.');
  }
  for (const key of ['workspace', 'privateRepository', 'sharedRepository', 'skillDirectory']) {
    if (settings[key] === undefined) continue;
    if (typeof settings[key] !== 'string' || !settings[key].trim()) {
      throw new ManagerError(`مقدار ${key} در فایل settings.local.json باید یک مسیر باشد.`);
    }
    settings[key] = resolve(dirname(path), settings[key]);
  }
  if (settings.repositories !== undefined) {
    if (!Array.isArray(settings.repositories)) throw new ManagerError('فهرست مخزن‌ها معتبر نیست.');
    settings.repositories = settings.repositories.map((entry) => {
      if (!entry || typeof entry.path !== 'string' || !entry.path.trim() || (entry.skillSource !== undefined && typeof entry.skillSource !== 'string')) {
        throw new ManagerError('فهرست مخزن‌ها معتبر نیست.');
      }
      return { path: resolve(dirname(path), entry.path), skillSource: entry.skillSource };
    });
  }
  return settings;
}

export async function git(folder, args, timeout = 10_000, { literalPaths = true } = {}) {
  const { stdout } = await run('git', ['-C', folder, ...args], {
    timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: literalPaths ? '1' : '0' },
  });
  return stdout.endsWith('\0') ? stdout : stdout.trim();
}

async function tracking(repo, branch) {
  if (!branch) return null;
  const result = await git(repo.path, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`]);
  const [remote, ref] = result.split('\0');
  return remote && remote !== '.' && ref?.startsWith('refs/heads/') ? { remote, ref } : null;
}

async function repoStatus(repo, fetchRemote = false) {
  const info = await repoInfo(repo);
  if (!info.available || !info.branch) return info;
  const [upstream, changes] = await Promise.all([
    tracking(repo, info.branch), git(repo.path, ['status', '--porcelain=v1', '--untracked-files=normal']),
  ]);
  if (!upstream) return { ...info, dirty: Boolean(changes), tracking: false };
  let fetchFailed = false;
  if (fetchRemote) {
    try { await git(repo.path, ['fetch', '--no-tags', '--no-recurse-submodules', '--', upstream.remote], 15_000); }
    catch { fetchFailed = true; }
  }
  const counts = await git(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']).catch(() => '');
  const [ahead, behind] = counts ? counts.split(/\s+/).map(Number) : [null, null];
  return { ...info, dirty: Boolean(changes), tracking: true, ahead, behind, fetchFailed };
}

function githubUrl(remote) {
  const match = remote.match(/^(?:git@github\.com:|https:\/\/(?:[^/]*@)?github\.com\/|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i);
  return match ? `https://github.com/${match[1]}` : null;
}

async function repoInfo(repo) {
  const base = { id: repo.id, name: basename(repo.path), path: repo.path, skillSource: repo.skillSource };
  try {
    const root = await git(repo.path, ['rev-parse', '--show-toplevel']);
    if (!samePath(root, repo.path)) return { ...base, available: false };
    const [branch, head, remote] = await Promise.all([
      git(repo.path, ['branch', '--show-current']),
      git(repo.path, ['rev-parse', '--short', 'HEAD']),
      git(repo.path, ['remote', 'get-url', 'origin']).catch(() => ''),
    ]);
    return { ...base, branch, head, url: githubUrl(remote), available: true };
  } catch {
    return { ...base, available: false };
  }
}

function checkout(path) {
  for (let folder = path; ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) return folder;
    if (folder === dirname(folder)) return null;
  }
}

async function discoverRepositories(directories) {
  const repos = new Map();
  let installDirectory = null;
  for (const directory of directories) {
    const linked = await realpath(directory).catch(() => null);
    if (!linked) continue;
    const rootRepo = !samePath(linked, directory) && checkout(linked);
    if (rootRepo) {
      installDirectory ??= directory;
      repos.set(pathKey(rootRepo), { path: rootRepo });
    }
    for (const entry of await readdir(linked, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isSymbolicLink()) continue;
      const target = await realpath(join(linked, entry.name)).catch(() => null);
      if (!target || !existsSync(join(target, 'SKILL.md'))) continue;
      const path = checkout(target);
      if (!path) continue;
      installDirectory ??= directory;
      const key = pathKey(path);
      if (!repos.has(key)) repos.set(key, { path });
    }
  }
  return { repos: [...repos.values()], installDirectory };
}

async function installLinked(repo, skillsDirectory) {
  const skills = await realpath(skillsDirectory).catch(() => null);
  if (!skills || !(await stat(skills)).isDirectory()) {
    throw new ManagerError('پوشه نصب اسکیل‌ها در دسترس نیست. مسیر آن را در settings.local.json تنظیم کنید.');
  }

  const root = await realpath(repo.path);
  let registry;
  if (repo.skillSource) {
    const source = await realpath(resolve(root, repo.skillSource)).catch(() => null);
    if (!source || !inside(root, source) || !(await stat(source)).isDirectory()) throw new ManagerError('پوشه سورس اسکیل باید داخل مخزن باشد.');
    if (samePath(skills, source)) return { added: [], conflicts: [] };
    const entries = await readdir(source, { withFileTypes: true });
    registry = entries.filter((item) => item.isDirectory() && existsSync(join(source, item.name, 'SKILL.md')))
      .map(({ name }) => ({ name, path: join(source, name, 'SKILL.md') }));
  } else {
    const manifest = await readJson(join(root, 'skill-registry.json'), null);
    if (!Array.isArray(manifest?.skills)) return { added: [], conflicts: [] };
    registry = manifest.skills.filter((entry) => entry?.kind === 'shared');
  }

  const names = new Set();
  const additions = [];
  const conflicts = [];
  for (const entry of registry) {
    if (!/^[a-zA-Z0-9_-]+$/.test(entry.name) || names.has(entry.name.toLowerCase()) || typeof entry.path !== 'string') {
      throw new ManagerError('فهرست اسکیل‌های مخزن مشترک نام یا مسیر نامعتبر دارد.');
    }
    names.add(entry.name.toLowerCase());
    const source = await realpath(resolve(root, entry.path));
    if (!inside(root, source) || basename(source) !== 'SKILL.md' || !(await stat(source)).isFile()) {
      throw new ManagerError(`مسیر ثبت‌شده برای اسکیل «${entry.name}» معتبر نیست.`);
    }
    const target = dirname(source);
    const destination = join(skills, entry.name);
    const existing = await lstat(destination).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!existing) additions.push({ name: entry.name, target, destination });
    else if (!existing.isSymbolicLink() || !samePath(await realpath(destination).catch(() => destination), target)) {
      conflicts.push(entry.name);
    }
  }

  const added = [];
  for (const item of additions) {
    try {
      await symlink(item.target, item.destination, process.platform === 'win32' ? 'junction' : 'dir');
      added.push(item.name);
    } catch {
      conflicts.push(item.name);
    }
  }
  return { added, conflicts };
}

async function pullRepo(repo) {
  const before = await repoInfo(repo);
  if (!before.available || !before.branch) throw new ManagerError('مخزن یا شاخه فعال در دسترس نیست.');
  if (await git(repo.path, ['status', '--porcelain', '--untracked-files=no'])) {
    throw new ManagerError('این مخزن تغییرات ثبت‌نشده در فایل‌های تحت Git دارد.');
  }
  try {
    await git(repo.path, ['rev-parse', '--verify', '@{upstream}']);
  } catch {
    throw new ManagerError('برای شاخه فعلی مخزن، شاخه بالادستی تنظیم نشده است.');
  }

  try {
    await git(repo.path, ['pull', '--ff-only', '--no-rebase', '--no-autostash', '--no-recurse-submodules'], 120_000);
  } catch (error) {
    const diagnostic = String(error.stderr || '');
    if (error.killed) throw new ManagerError('مهلت به‌روزرسانی Git تمام شد.');
    if (/would be overwritten|not possible to fast-forward|diverg/i.test(diagnostic)) {
      throw new ManagerError('تغییرات محلی و شاخه بالادستی با یک به‌روزرسانی مستقیم قابل ادغام نیستند.');
    }
    if (/auth|denied|credentials|could not read username|repository not found/i.test(diagnostic)) {
      throw new ManagerError('Git اجازه دریافت مخزن را ندارد. دسترسی GitHub را بررسی کنید.');
    }
    throw new ManagerError('دریافت تغییرات از Git انجام نشد. اتصال و شاخه بالادستی را بررسی کنید.');
  }
  const after = await repoInfo(repo);
  const ahead = Number(await git(repo.path, ['rev-list', '--count', '@{upstream}..HEAD']));
  return { id: repo.id, ok: true, before: before.head, after: after.head, ahead };
}

async function readSkillTree(root) {
  const files = [];
  const folders = [root];
  let truncated = false;
  while (folders.length && !truncated) {
    const folder = folders.shift();
    for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) folders.push(path);
      if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'));
      if (files.length + folders.length >= 500) { truncated = true; break; }
    }
  }
  return { files: files.sort((a, b) => a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)), truncated };
}

function validRelative(path) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path) && path.split(/[\\/]/).every((part) =>
    Boolean(part) && !/[\x00-\x1f:]/.test(part) && !/[. ]$/.test(part) && part.toLowerCase() !== '.git');
}

function editable(skill) {
  return ['user', 'repo'].includes(skill.scope) && !skill.pluginId;
}

function validateText(name, text) {
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > maxText) {
    throw new ManagerError('فایل متنی باید حداکثر ۲۵۶ کیلوبایت باشد.');
  }
  if (name.toLowerCase() !== 'skill.md') return;
  const header = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  try {
    const data = header && loadYaml(header, { schema: CORE_SCHEMA });
    if (typeof data?.name === 'string' && data.name.trim() && typeof data.description === 'string' && data.description.trim()) return;
  } catch { /* Invalid front matter is reported without exposing its contents. */ }
  throw new ManagerError('فایل SKILL.md باید در ابتدای فایل YAML معتبر با name و description داشته باشد.');
}

async function writeSkillText(target, text, revision) {
  const info = await stat(target);
  const current = await readFile(target);
  if (idFor(current) !== revision) throw new ManagerError('فایل پس از باز شدن تغییر کرده است. دوباره آن را باز کنید.', 409);
  const temp = join(dirname(target), `.skill-manager-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, text, { flag: 'wx', mode: info.mode });
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function repoSource(repo, folder) {
  if (!(await repoInfo(repo)).available) throw new ManagerError('مخزن یا شاخه فعال در دسترس نیست.');
  const source = folder || repo.skillSource || '.';
  if (source !== '.' && !validRelative(source)) throw new ManagerError('پوشه سورس اسکیل باید داخل مخزن باشد.');
  const destination = await realpath(resolve(repo.path, source)).catch(() => null);
  if (!destination || !inside(repo.path, destination) || !(await stat(destination)).isDirectory()) {
    throw new ManagerError('پوشه سورس اسکیل باید داخل مخزن باشد.');
  }
  return destination;
}

async function copySkillFolder(source, destination, files) {
  try { await mkdir(destination); }
  catch (error) {
    if (error.code === 'EEXIST') throw new ManagerError('اسکیلی با این نام در مقصد وجود دارد.', 409);
    throw error;
  }
  const copied = [];
  const folders = new Set([destination]);
  try {
    for (const file of files) {
      const target = join(destination, file);
      const from = join(source, file);
      if (!validRelative(file) || !samePath(await realpath(from), from)) throw new Error('Skill file left its source folder.');
      for (let dir = dirname(target); !folders.has(dir); dir = dirname(dir)) folders.add(dir);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(from, target, constants.COPYFILE_EXCL);
      copied.push(target);
    }
  } catch (error) {
    for (const target of copied) await unlink(target).catch(() => {});
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) await rmdir(folder).catch(() => {});
    throw error;
  }
}

async function pushPlan(repo, skillPath) {
  const info = await repoStatus(repo);
  const upstream = await tracking(repo, info.branch);
  if (!upstream || info.ahead === null || info.behind === null) throw new ManagerError('برای شاخه فعلی مخزن، شاخه بالادستی تنظیم نشده است.');
  if (info.behind) throw new ManagerError('شاخه بالادستی تغییر کرده است. ابتدا Pull کنید.', 409);
  const [head, remoteHead, pushUrl] = await Promise.all([
    git(repo.path, ['rev-parse', 'HEAD']), git(repo.path, ['rev-parse', '@{upstream}']), git(repo.path, ['remote', 'get-url', '--push', '--all', upstream.remote]),
  ]);
  if (!pushUrl || pushUrl.includes('\n')) throw new ManagerError('پوش فقط برای مخزنی با یک مقصد Push در دسترس است.');

  const files = [];
  const signatures = [];
  if (skillPath) {
    const dir = dirname(skillPath);
    const scope = relative(repo.path, samePath(dir, repo.path) ? skillPath : dir);
    const status = await git(repo.path, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', scope]);
    for (const line of status.split('\0').filter(Boolean)) {
      const file = line.slice(3);
      const marker = line.slice(0, 2);
      if (!validRelative(file) || !inside(dir, resolve(repo.path, file)) || !/^[ MTADRCU?!]{2}$/.test(marker) || /U|AA|DD/.test(marker)) {
        throw new ManagerError('تغییرات اسکیل تداخل Git یا مسیر نامعتبر دارد.');
      }
      const entry = await lstat(resolve(repo.path, file)).catch((error) => { if (error.code !== 'ENOENT') throw error; return null; });
      const target = entry && await realpath(resolve(repo.path, file));
      if (entry && (!entry.isFile() || !inside(dir, target) || !samePath(target, resolve(repo.path, file)))) {
        throw new ManagerError('برای پوش اسکیل، فقط فایل‌های معمولی داخل همان پوشه پشتیبانی می‌شوند.');
      }
      files.push({ path: file, untracked: line.startsWith('??') });
      signatures.push([line, entry?.mtimeMs, entry?.ctimeMs, entry?.size]);
    }
  }
  if (files.length > 100 || files.reduce((total, file) => total + file.path.length + 3, 0) > 18_000) {
    throw new ManagerError('تعداد فایل‌های تغییرکرده برای پوش از داخل برنامه زیاد است.');
  }
  const commits = info.ahead ? await git(repo.path, ['log', '-n', '10', '--format=%h %s', '@{upstream}..HEAD']) : '';
  return {
    repo: info.name, branch: info.branch, upstream, ahead: info.ahead, commits: commits ? commits.split('\n') : [], head,
    files, token: idFor(JSON.stringify([repo.id, upstream, pushUrl, head, remoteHead, signatures])),
  };
}

export async function createManager(workspace, { settingsPath, settings = null } = {}) {
  settings ??= await localSettings(settingsPath);
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const defaultWorkspace = settingsPath ? homedir() : process.cwd();
  const cwd = resolve(workspace || settings.workspace || defaultWorkspace);
  if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new ManagerError('مسیر فضای کاری یک پوشه معتبر نیست.');

  const defaultSkills = join(homedir(), '.agents', 'skills');
  const chosenSkills = process.env.CODEX_SKILL_MANAGER_LINKS || settings.skillDirectory;
  const legacy = [settings.sharedRepository, settings.privateRepository].filter(Boolean).map((path) => ({ path }));
  const discovery = await discoverRepositories(chosenSkills ? [resolve(chosenSkills)] : [defaultSkills, join(codexHome, 'skills')]);
  const discoveredSkills = chosenSkills ? resolve(chosenSkills) : discovery.installDirectory || defaultSkills;
  const configured = settings.repositories ?? (legacy.length ? legacy : discovery.repos);
  const paths = new Map();
  for (const repo of configured) {
    const path = await realpath(repo.path).catch(() => resolve(repo.path));
    const key = pathKey(path);
    if (!paths.has(key)) paths.set(key, { ...repo, id: idFor(key), path });
  }
  const repos = [...paths.values()];

  const projects = new Map([[idFor(pathKey(cwd)), { name: basename(cwd) || cwd, path: cwd }]]);

  const inventory = new Map();
  let mutating = false;

  function projectPath(project) {
    if (!project) return cwd;
    if (!projects.has(project)) throw new ManagerError('فضای کاری پیدا نشد.', 404);
    return projects.get(project).path;
  }

  async function list(project) {
    const path = projectPath(project);
    const { data } = await requestCodex('skills/list', { cwds: [path], forceReload: true }, path);
    const entry = data[0];
    if (!entry) throw new ManagerError('Codex فهرست اسکیل‌ها را برای این فضا برنگرداند.', 502);
    const skills = await Promise.all(entry.skills.map(async (skill) => {
      const resolved = await realpath(skill.path).catch(() => skill.path);
      const repo = repos.find((source) => inside(source.path, resolved));
      return { ...skill, id: idFor(pathKey(skill.path)), repo: repo?.id ?? null };
    }));
    skills.sort((a, b) => a.name.localeCompare(b.name));
    inventory.set(path, new Map(skills.map((skill) => [skill.id, skill])));
    return { skills, issueCount: entry.errors.length };
  }

  async function find(project, id) {
    const path = projectPath(project);
    if (!inventory.has(path)) await list(project);
    const skill = inventory.get(path).get(id);
    if (!skill) throw new ManagerError('اسکیل پیدا نشد. فهرست را دوباره بخوانید.', 404);
    return skill;
  }

  function findRepo(id) {
    const repo = repos.find((item) => item.id === id);
    if (!repo) throw new ManagerError('مخزن انتخاب‌شده معتبر نیست.', 404);
    return repo;
  }

  async function fileTarget(project, id, name) {
    if (!validRelative(name)) throw new ManagerError('مسیر فایل معتبر نیست.');
    const skill = await find(project, id);
    const root = dirname(await realpath(skill.path));
    const target = await realpath(join(root, name)).catch(() => null);
    if (!target || !inside(root, target)) throw new ManagerError('فایل در پوشه اسکیل پیدا نشد.', 404);
    const info = await stat(target);
    if (!info.isFile()) throw new ManagerError('این مسیر یک فایل نیست.');
    return { skill, root, target, info };
  }

  async function planFor({ repo: repoId, project, skill: id, repoSkill }, fetchRemote = false) {
    const repo = findRepo(repoId);
    let path;
    if (id) {
      const skill = await find(project, id);
      path = await realpath(skill.path);
      if (!editable(skill) || skill.repo !== repo.id || !inside(repo.path, path)) throw new ManagerError('این اسکیل در مخزن انتخاب‌شده قابل پوش نیست.');
    } else if (repoSkill) {
      if (!validRelative(repoSkill) || basename(repoSkill) !== 'SKILL.md') throw new ManagerError('مسیر فایل معتبر نیست.');
      path = await realpath(join(repo.path, repoSkill)).catch(() => null);
      if (!path || !inside(repo.path, path) || !samePath(path, join(repo.path, repoSkill))) throw new ManagerError('این اسکیل در مخزن انتخاب‌شده قابل پوش نیست.');
    }
    if (fetchRemote) {
      const status = await repoStatus(repo, true);
      if (status.fetchFailed) throw new ManagerError('ارتباط با مخزن برای بررسی Push ممکن نشد.');
    }
    return { repo, plan: await pushPlan(repo, path) };
  }

  async function mutate(action) {
    if (mutating) throw new ManagerError('عملیات دیگری در حال انجام است.', 409);
    mutating = true;
    try { return await action(); } finally { mutating = false; }
  }

  return {
    locations: { workspace: cwd, repositories: repos.map(({ path, skillSource }) => ({ path, skillSource })), skillDirectory: discoveredSkills, autoDiscover: settings.repositories === undefined && !legacy.length },
    projects: [...projects].map(([id, project]) => ({ id, ...project })),
    repositories: (fetchRemote = false) => Promise.all(repos.map((repo) => repoStatus(repo, fetchRemote).catch(() => repoInfo(repo)))),
    list,
    async detail(project, id) {
      const skill = await find(project, id);
      return { skill, editable: editable(skill), ...await readSkillTree(dirname(await realpath(skill.path))) };
    },
    async file(project, id, name) {
      const { skill, target, info } = await fileTarget(project, id, name);
      if (info.size > 2 * 1024 * 1024) throw new ManagerError('حجم فایل از ۲ مگابایت بیشتر است.', 413);
      const bytes = await readFile(target);
      try {
        if (bytes.includes(0)) throw new Error('binary');
        return { name, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
          revision: idFor(bytes), editable: editable(skill) && info.size <= maxText };
      } catch {
        throw new ManagerError('پیش‌نمایش برای فایل‌های متنی UTF-8 در دسترس است.', 415);
      }
    },
    edit: ({ project, id, name, text, revision }) => mutate(async () => {
      const { skill, target, info } = await fileTarget(project, id, name);
      if (!editable(skill)) throw new ManagerError('این اسکیل فقط برای خواندن است.', 403);
      if (info.size > maxText) throw new ManagerError('فایل متنی باید حداکثر ۲۵۶ کیلوبایت باشد.');
      validateText(basename(target), text);
      await writeSkillText(target, text, revision);
      inventory.clear();
      return { saved: true };
    }),
    add: ({ project, name, description, body, repo: repoId, folder }) => mutate(async () => {
      projectPath(project);
      if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) {
        throw new ManagerError('نام اسکیل باید ۱ تا ۶۴ حرف کوچک انگلیسی، عدد یا خط تیره داشته باشد.');
      }
      if (typeof description !== 'string' || !description.trim() || description.trim().length > 1024 || typeof body !== 'string') {
        throw new ManagerError('برای اسکیل یک توضیح تا ۱۰۲۴ نویسه وارد کنید.');
      }
      const text = `---\nname: ${name}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.trimEnd()}\n`;
      validateText('SKILL.md', text);
      const install = await realpath(discoveredSkills).catch(() => discoveredSkills);
      let destination = install;
      if (repoId) {
        destination = await repoSource(findRepo(repoId), folder);
      } else if (checkout(destination)) {
        destination = await realpath(join(codexHome, 'skills')).catch(() => join(codexHome, 'skills'));
        if (checkout(destination)) throw new ManagerError('برای اسکیل محلی یک پوشه نصب خارج از Git انتخاب کنید.');
      }
      const directory = join(destination, name);
      const link = repoId && !samePath(install, destination) ? join(install, name) : null;
      if (link && await lstat(link).catch(() => null)) throw new ManagerError('اسکیلی با این نام در مقصد وجود دارد.', 409);
      await mkdir(destination, { recursive: true });
      try { await mkdir(directory); }
      catch (error) {
        if (error.code === 'EEXIST') throw new ManagerError('اسکیلی با این نام در مقصد وجود دارد.', 409);
        throw error;
      }
      const path = join(directory, 'SKILL.md');
      try { await writeFile(path, text, { flag: 'wx' }); }
      catch (error) { await rmdir(directory).catch(() => {}); throw error; }
      let linked = true;
      if (link) {
        try {
          await mkdir(install, { recursive: true });
          await symlink(directory, link, process.platform === 'win32' ? 'junction' : 'dir');
        } catch { linked = false; }
      }
      inventory.clear();
      return { path, linked };
    }),
    copy: ({ project, id, repo: repoId, folder }) => mutate(async () => {
      const skill = await find(project, id);
      if (!editable(skill)) throw new ManagerError('این اسکیل فقط برای خواندن است.', 403);
      const source = dirname(await realpath(skill.path));
      const root = checkout(source);
      const skillRoots = await Promise.all([discoveredSkills, defaultSkills, join(codexHome, 'skills'), join(projectPath(project), '.agents', 'skills')]
        .map((dir) => realpath(dir).catch(() => dir)));
      if ((root && samePath(root, source)) || skillRoots.some((dir) => samePath(dir, source))) {
        throw new ManagerError('برای کپی، اسکیل باید پوشهٔ جداگانه داشته باشد.');
      }
      const repo = findRepo(repoId);
      const destination = join(await repoSource(repo, folder), basename(source));
      if (inside(source, destination)) throw new ManagerError('پوشه مقصد باید خارج از مسیر اسکیل باشد.');
      const tree = await readSkillTree(source);
      if (tree.truncated || !tree.files.includes('SKILL.md')) throw new ManagerError('پوشه اسکیل برای کپی از داخل برنامه مناسب نیست.');
      await copySkillFolder(source, destination, tree.files);
      return { path: relative(repo.path, join(destination, 'SKILL.md')) };
    }),
    async preparePush(input) {
      const { plan } = await planFor(input);
      return plan;
    },
    push: (input) => mutate(async () => {
      const { repo, plan } = await planFor(input, true);
      if (input.token !== plan.token) throw new ManagerError('وضعیت Git تغییر کرده است. پیش‌نمایش Push را دوباره باز کنید.', 409);
      let commit = plan.head;
      if (plan.files.length) {
        const message = typeof input.message === 'string' ? input.message.trim() : '';
        if (!message || message.length > 150 || /[\x00-\x1f]/.test(message)) throw new ManagerError('یک پیام کامیت تک‌خطی تا ۱۵۰ نویسه وارد کنید.');
        try {
          const untracked = plan.files.filter((file) => file.untracked).map((file) => file.path);
          if (untracked.length) await git(repo.path, ['add', '--intent-to-add', '--', ...untracked]);
          await git(repo.path, ['commit', '--only', '-m', message, '--', ...plan.files.map((file) => file.path)], 30_000);
          commit = await git(repo.path, ['rev-parse', 'HEAD']);
          if ((await git(repo.path, ['rev-parse', `${commit}^`])) !== plan.head) throw new Error('The repository changed during the commit.');
        } catch {
          throw new ManagerError('کامیت اسکیل انجام نشد. وضعیت Git و هویت نویسنده را بررسی کنید.');
        }
      } else if (!plan.ahead) throw new ManagerError('کامیتی برای پوش وجود ندارد.');
      try {
        await git(repo.path, ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', '--', plan.upstream.remote, `${commit}:${plan.upstream.ref}`], 90_000);
      } catch { throw new ManagerError('پوش انجام نشد. کامیت‌های محلی را می‌توان دوباره پوش کرد.'); }
      return { commit: commit.slice(0, 12), branch: plan.branch };
    }),
    toggle: (project, id, enabled) => mutate(async () => {
      if (typeof enabled !== 'boolean') throw new ManagerError('وضعیت اسکیل معتبر نیست.');
      const skill = await find(project, id);
      const { effectiveEnabled } = await requestCodex('skills/config/write', { path: skill.path, enabled }, projectPath(project));
      const { skills } = await list(project);
      const current = skills.find((item) => item.id === id);
      if (!current || current.enabled !== effectiveEnabled || current.enabled !== enabled) {
        throw new ManagerError('وضعیت مؤثر Codex به مقدار درخواستی تغییر نکرد.', 409);
      }
      return { enabled: current.enabled };
    }),
    sync: (ids) => mutate(async () => {
      if (!Array.isArray(ids) || !ids.length || ids.some((id) => !repos.some((repo) => repo.id === id))) {
        throw new ManagerError('مخزن انتخاب‌شده معتبر نیست.');
      }
      const results = [];
      for (const repo of repos.filter(({ id }) => ids.includes(id))) {
        try {
          results.push(await pullRepo(repo));
        } catch (error) {
          results.push({ id: repo.id, ok: false, message: error instanceof ManagerError ? error.message : 'بررسی مخزن یا اجرای Git ممکن نشد.' });
        }
      }
      const installations = [];
      for (const result of results.filter((repo) => repo.ok)) {
        const repo = repos.find((item) => item.id === result.id);
        try {
          if (repo.skillSource || existsSync(join(repo.path, 'skill-registry.json'))) {
            installations.push({ id: repo.id, ...await installLinked(repo, discoveredSkills) });
          }
        } catch (error) {
          installations.push({ id: repo.id, message: error instanceof ManagerError ? error.message : 'بررسی لینک‌های نصب یا فهرست اسکیل‌های مخزن ممکن نشد.' });
        }
      }
      inventory.clear();
      return { results, installations };
    }),
  };
}
