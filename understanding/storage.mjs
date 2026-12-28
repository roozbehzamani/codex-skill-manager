import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../manager.mjs';

export const kinds = ['code', 'domain', 'knowledge', 'diff', 'figma', 'onboard', 'explain', 'chat'];
export const graphs = ['code', 'domain', 'knowledge', 'diff', 'figma'];
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source = (path) => !/^(?:\.ua|\.understand-anything)\//.test(path) && path !== 'docs/UA_ONBOARDING.md';
const paths = (value) => value.split('\0').filter((path) => path && source(path));

export async function read(path, fallback = null, text = false) {
  try {
    const data = await readFile(path, 'utf8');
    return text ? data : JSON.parse(data);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function fileHash(file) {
  const info = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return 'deleted';
  if (info.isSymbolicLink()) return digest(await readlink(file));
  if (!info.isFile()) return 'directory';
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function snapshot(project) {
  const { path, head, branch, upstream } = project;
  const status = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], 60_000);
  const changes = [];
  for (const item of status.split('\0')) {
    const name = item.slice(3);
    if (name && source(name)) changes.push([name, item.slice(0, 2), await fileHash(join(path, name))]);
  }
  const local = changes.map(([name]) => name);
  const dirty = changes.length ? digest(changes) : '';
  const base = upstream?.ref || 'HEAD';
  const baseHead = upstream?.ref ? await git(path, ['rev-parse', '--verify', base]).catch(() => '') : head;
  // A commit that publishes only analysis files must not invalidate the analysis.
  const tracked = head ? await git(path, ['ls-tree', '-r', '-z', head], 60_000) : '';
  const tree = tracked.split('\0').filter((entry) => entry && source(entry.slice(entry.indexOf('\t') + 1)));
  const revision = digest([tree, dirty]);
  const diffRevision = digest([revision, base, baseHead, branch, head]);
  const dataFolder = existsSync(join(path, '.understand-anything')) ? '.understand-anything' : '.ua';
  return { ...project, dataFolder, local, dirty, revision, diffRevision, base };
}

export async function changedFiles(project, before, diff) {
  const { head, path, local, base } = project;
  const files = new Set(diff ? local : [...local, ...(before?.local || [])]);
  if (head && diff && base !== 'HEAD') {
    const names = await git(path, ['diff', '--name-only', '-z', '--no-renames', base + '...HEAD', '--'], 60_000);
    for (const name of paths(names)) files.add(name);
  } else if (head && !diff && before?.head !== head && /^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(before?.head)) {
    const names = await git(path, ['diff', '--name-only', '-z', '--no-renames', before.head, 'HEAD', '--'], 60_000)
      .catch(() => git(path, ['ls-files', '-z'], 60_000));
    for (const name of paths(names)) files.add(name);
  } else if (before && !diff && !before.head) {
    for (const name of paths(await git(path, ['ls-files', '-z'], 60_000))) files.add(name);
  }
  return [...files];
}

export function cachePath(root, id, kind) {
  return join(root, digest(id) + '-' + kind + '.json');
}

async function existing(project, kind) {
  const { path, dataFolder } = project;
  if (kind === 'onboard') {
    const text = await read(join(path, 'docs', 'UA_ONBOARDING.md'), null, true);
    if (text) return { result: { text }, head: '' };
  }
  if (!graphs.includes(kind) && kind !== 'onboard') return null;
  for (const folder of new Set([dataFolder, '.ua', '.understand-anything'])) {
    const dir = join(path, folder);
    const filenames = {
      code: ['knowledge-graph.json'], domain: ['domain-graph.json'], diff: ['diff-overlay.json'],
      knowledge: ['knowledge/knowledge-graph.json', 'knowledge-graph.json'],
      figma: ['figma/knowledge-graph.json', 'knowledge-graph.json'], onboard: ['UA_ONBOARDING.md'],
    };
    for (const name of filenames[kind]) {
      const data = await read(join(dir, name), null, kind === 'onboard').catch((error) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      if (!data) continue;
      if (kind === 'onboard') return { result: { text: data }, head: '' };
      if (kind === 'diff') return { result: data, head: data.gitCommitHash };
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) continue;
      const type = { code: 'codebase', knowledge: 'knowledge', figma: 'design' }[kind];
      if (type && (data.kind || 'codebase') !== type) continue;
      const meta = await read(join(dir, 'meta.json'), {}).catch((error) => {
        if (error instanceof SyntaxError) return {};
        throw error;
      });
      const head = data.project?.gitCommitHash || meta.gitCommitHash;
      const input = data.fileKey || data.nodes.find((n) => n.figmaMeta?.fileKey)?.figmaMeta.fileKey;
      if (kind === 'figma' && !data.figmaVersion) data.figmaVersion = meta.figmaVersion;
      return { result: data, head, input };
    }
  }
  return null;
}

export async function lookup(root, project, kind) {
  const saved = await read(cachePath(root, project.id, kind));
  if (kind === 'group') return saved;
  const original = await existing(project, kind);
  if (!saved) return original;
  if (original?.head && original.head === project.head && saved.revision !== project.revision && !project.dirty) return original;
  return saved;
}

export function freshness(project, kind, record) {
  if (!record) return 'new';
  if (kind === 'figma') return 'check';
  if (record.revision) {
    const revision = kind === 'diff' ? project.diffRevision : project.revision;
    return record.revision === revision ? 'ready' : 'stale';
  }
  return !project.dirty && record.head && record.head === project.head && kind !== 'diff' ? 'ready' : 'stale';
}
