'use strict';

const $ = (id) => document.getElementById(id);
const fa = number;
const scopeLabels = { user: 'کاربری', repo: 'پروژه', system: 'سیستمی', admin: 'مدیریتی' };
const pathLabels = {
  workspace: 'فضای کاری پیش‌فرض', skillDirectory: 'پوشه نصب اسکیل‌ها',
};
const state = { skills: [], repositories: [], status: 'all', selected: null, detail: null, file: null, busy: false, loaded: false };
let listRequest = 0;
let detailRequest = 0;
let fileRequest = 0;
let repoRequest = 0;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function message(text, warning = false) {
  $('notice').textContent = text;
  $('notice').classList.toggle('warning', warning);
  $('notice').hidden = !text;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Skill-Manager': 'local' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(tr(data.error || 'دریافت پاسخ از پنل ممکن نشد.'));
  return data;
}

function repository(id) {
  return state.repositories.find((repo) => repo.id === id);
}

function sourceLabel(skill) {
  return repository(skill.repo)?.name || tr(skill.pluginId ? 'افزونه' : scopeLabels[skill.scope] || 'محلی');
}

function sourceKey(skill) {
  return skill.repo || (skill.pluginId ? 'plugin' : skill.scope);
}

function renderRepos() {
  $('sync-all').hidden = !state.repositories.length;
  $('sync-all').disabled = state.busy || !state.repositories.some((repo) => repo.available && repo.branch);
  if (!state.repositories.length) {
    $('repos').replaceChildren(node('p', 'quiet', tr('اسکیل‌ها محلی‌اند. برای همگام‌سازی می‌توانید مخزن اضافه کنید.')));
    return;
  }
  $('repos').replaceChildren(...state.repositories.map((repo) => {
    const card = node('article', 'repo');
    const info = node('div');
    const name = node(repo.url ? 'a' : 'span', 'repo-name');
    name.append(node('bdi', '', repo.name));
    name.title = repo.path;
    if (repo.url) { name.href = repo.url; name.target = '_blank'; name.rel = 'noreferrer'; }
    const meta = node('div', 'repo-meta');
    if (repo.available && repo.branch) meta.append(node('bdi', '', repo.branch), node('bdi', '', repo.head));
    else meta.append(node('span', '', tr(repo.available ? 'شاخه فعال ندارد' : 'مخزن در دسترس نیست')));
    info.append(name, meta);
    const signals = node('div', 'repo-signals');
    const badge = (label, problem = false) => signals.append(node('span', `signal${problem ? ' problem' : ''}`, label));
    if (repo.behind) badge(`${english ? 'Pull' : 'پول'} ↓ ${fa.format(repo.behind)}`);
    if (repo.ahead) badge(`${english ? 'Push' : 'پوش'} ↑ ${fa.format(repo.ahead)}`);
    if (repo.dirty) badge(`${english ? 'Push' : 'پوش'} · ${tr('تغییرات ثبت‌نشده')}`);
    if (repo.fetchFailed) badge(tr('بررسی مخزن راه دور ممکن نشد'), true);
    if (signals.childElementCount) info.append(signals);
    const button = node('button', 'button', tr('به‌روزرسانی'));
    button.type = 'button';
    button.disabled = state.busy || !repo.available || !repo.branch;
    button.setAttribute('aria-label', english ? `Pull repository ${repo.name}` : `به‌روزرسانی مخزن ${repo.name}`);
    button.onclick = () => sync([repo.id]);
    const push = node('button', 'button', tr('پوش'));
    push.type = 'button';
    push.disabled = state.busy || !repo.ahead || Boolean(repo.behind);
    push.onclick = () => openPush(repo.id);
    const actions = node('div', 'repo-actions');
    actions.append(button, push);
    card.append(info, actions);
    return card;
  }));
}

async function refreshRepositories(remote = false) {
  const request = ++repoRequest;
  try {
    const { repositories } = remote ? await api('/api/repo-status', {}) : await api('/api/bootstrap');
    if (request !== repoRequest) return;
    state.repositories = repositories;
    renderRepos();
  } catch (error) {
    if (request === repoRequest) message(error.message, true);
  }
}

function matchingSkills() {
  const search = $('search').value.trim().toLowerCase();
  const source = $('source').value;
  return state.skills.filter((skill) => {
    if (state.status !== 'all' && skill.enabled !== (state.status === 'on')) return false;
    if (source !== 'all' && source !== sourceKey(skill)) return false;
    return [skill.name, skill.description, skill.interface?.displayName, skill.pluginId].some((value) => value?.toLowerCase().includes(search));
  });
}

function renderSkills() {
  const matches = matchingSkills();
  const active = state.skills.filter((skill) => skill.enabled).length;
  $('count-all').textContent = state.loaded ? fa.format(state.skills.length) : '—';
  $('count-on').textContent = state.loaded ? fa.format(active) : '—';
  $('count-off').textContent = state.loaded ? fa.format(state.skills.length - active) : '—';
  $('visible-count').hidden = !state.loaded;
  $('visible-count').textContent = fa.format(matches.length);
  document.querySelectorAll('[data-status]').forEach((button) => {
    const selected = button.dataset.status === state.status;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });

  if (!matches.length) {
    const text = !state.loaded ? 'در حال خواندن اسکیل‌ها از Codex…' : state.listError
      ? 'فهرست اسکیل‌ها در دسترس نیست.' : state.skills.length
        ? 'اسکیلی با این فیلتر پیدا نشد.' : 'در این فضای کاری اسکیلی پیدا نشد.';
    $('skills').replaceChildren(node('p', 'empty', tr(text)));
    return;
  }

  $('skills').replaceChildren(...matches.map((skill) => {
    const row = node('article', `skill-row${state.selected === skill.id ? ' selected' : ''}`);
    const pick = node('button', 'skill-pick');
    pick.type = 'button';
    if (state.selected === skill.id) pick.setAttribute('aria-current', 'true');
    pick.dataset.skill = skill.id;
    pick.onclick = () => selectSkill(skill.id, true);
    const icon = node('span', 'skill-icon', '◇');
    icon.setAttribute('aria-hidden', 'true');
    const text = node('span', 'skill-text');
    const title = node('span', 'skill-title');
    title.append(node('bdi', '', skill.name), node('span', 'chip', sourceLabel(skill)));
    const description = node('bdi', 'skill-description', skill.interface?.shortDescription || skill.shortDescription || skill.description);
    text.append(title, description);
    pick.append(icon, text);

    const control = node('div', 'status-control');
    const button = node('button', 'switch');
    button.type = 'button';
    button.disabled = state.busy;
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', String(skill.enabled));
    button.dataset.toggle = skill.id;
    button.setAttribute('aria-label', english ? `Status of ${skill.name}` : `وضعیت اسکیل ${skill.name}`);
    button.onclick = () => toggle(skill);
    control.append(button, node('span', '', tr(skill.enabled ? 'فعال' : 'غیرفعال')));
    row.append(pick, control);
    return row;
  }));
}

function refreshSources() {
  const current = $('source').value;
  const sources = new Map(state.skills.map((skill) => [sourceKey(skill), sourceLabel(skill)]));
  $('source').replaceChildren(new Option(tr('همه منابع'), 'all'), ...[...sources].map(([key, label]) => new Option(label, key)));
  $('source').value = sources.has(current) ? current : 'all';
}

async function loadSkills({ choose = false, keepNotice = false } = {}) {
  const sequence = ++listRequest;
  $('skills').setAttribute('aria-busy', 'true');
  if (!keepNotice) message('');
  try {
    const data = await api(`/api/skills?project=${encodeURIComponent($('project').value)}`);
    if (sequence !== listRequest) return;
    state.loaded = true;
    state.listError = false;
    state.skills = data.skills;
    refreshSources();
    const selected = state.skills.some((skill) => skill.id === state.selected) ? state.selected : null;
    const next = selected || (choose ? matchingSkills()[0]?.id : null);
    if (data.issueCount && !keepNotice) message(english ? `Codex reported ${fa.format(data.issueCount)} skill loading errors.` : `در Codex برای ${fa.format(data.issueCount)} اسکیل خطای بارگذاری گزارش شد.`, true);
    selectSkill(next);
  } catch (error) {
    if (sequence !== listRequest) return;
    state.loaded = true;
    state.listError = true;
    state.skills = [];
    refreshSources();
    selectSkill(null);
    message(error.message, true);
  } finally {
    if (sequence === listRequest) $('skills').setAttribute('aria-busy', 'false');
  }
}

function addMeta(label, value, dir = 'auto') {
  if (!value) return;
  const line = node('div', 'meta-row');
  const data = node('bdi', '', value);
  data.dir = dir;
  line.append(node('span', '', tr(label)), data);
  $('detail-meta').append(line);
}

async function selectSkill(id, scroll = false) {
  const sequence = ++detailRequest;
  ++fileRequest;
  const skill = state.skills.find((item) => item.id === id);
  const previousFile = state.selected === id ? $('files').value : '';
  state.selected = skill?.id ?? null;
  state.detail = null;
  state.file = null;
  renderSkills();
  $('detail-empty').hidden = Boolean(skill);
  $('detail-content').hidden = !skill;
  if (!skill) return;
  if (scroll) $('skills').querySelector(`[data-skill="${skill.id}"]`)?.focus({ preventScroll: true });

  $('detail-title').textContent = skill.interface?.displayName || skill.name;
  $('detail-description').textContent = skill.description;
  $('detail-meta').replaceChildren();
  addMeta('منبع', sourceLabel(skill));
  addMeta('شناسه', skill.pluginId || (skill.interface?.displayName ? skill.name : ''));
  addMeta('مسیر', skill.path, 'ltr');
  const tools = skill.dependencies?.tools;
  if (tools?.length) addMeta('وابستگی‌ها', tools.map((item) => item.value).join('، '));
  $('files').disabled = true;
  $('raw').disabled = true;
  $('edit-skill').hidden = true;
  $('skill-actions').hidden = true;
  $('files').replaceChildren();
  $('file-count').textContent = '';
  $('preview').replaceChildren(node('p', 'quiet', tr('در حال خواندن فایل‌ها…')));
  if (scroll && matchMedia('(max-width: 880px)').matches) $('details').scrollIntoView({ block: 'start' });

  try {
    const detail = await api(`/api/skills/${id}?project=${encodeURIComponent($('project').value)}`);
    if (detailRequest !== sequence) return;
    state.detail = detail;
    $('push-skill').hidden = !detail.editable || !detail.skill.repo;
    $('copy-skill').hidden = !detail.editable || Boolean(detail.skill.repo) || !state.repositories.some((repo) => repo.available);
    $('skill-actions').hidden = $('push-skill').hidden && $('copy-skill').hidden;
    $('file-count').textContent = english ? `${fa.format(detail.files.length)} ${detail.files.length === 1 ? 'file' : 'files'}${detail.truncated ? ' shown' : ''}` : `${fa.format(detail.files.length)} فایل${detail.truncated ? ' از پوشه' : ''}`;
    $('files').replaceChildren(...detail.files.map((file) => new Option(file, file)));
    $('files').disabled = !detail.files.length;
    if (detail.files.includes(previousFile)) $('files').value = previousFile;
    if (detail.files.length) await selectFile();
    else $('preview').replaceChildren(node('p', 'quiet', tr('فایل قابل خواندن در پوشه پیدا نشد.')));
  } catch (error) {
    if (detailRequest === sequence) $('preview').replaceChildren(node('p', 'quiet', error.message));
  }
}

function appendInline(element, text) {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    element.append(text.slice(last, match.index));
    if (token.startsWith('`')) element.append(node('code', '', token.slice(1, -1)));
    else if (token.startsWith('**')) element.append(node('strong', '', token.slice(2, -2)));
    else {
      const separator = token.indexOf('](');
      const label = token.slice(1, separator);
      const destination = token.slice(separator + 2, -1);
      const link = node('a', '', label);
      const currentDirectory = state.file.name.split('/').slice(0, -1);
      for (const part of destination.split('#')[0].split('/')) {
        if (part === '..') currentDirectory.pop();
        else if (part !== '.') currentDirectory.push(part);
      }
      const localFile = currentDirectory.join('/');
      if (/^https?:\/\//i.test(destination)) {
        link.href = destination;
        link.target = '_blank';
        link.rel = 'noreferrer';
        element.append(link);
      } else if (state.detail?.files.includes(localFile)) {
        link.href = '#preview';
        link.onclick = (event) => { event.preventDefault(); $('files').value = localFile; selectFile(); };
        element.append(link);
      } else element.append(label);
    }
    last = match.index + token.length;
  }
  element.append(text.slice(last));
}

function markdown(text) {
  const preview = node('div', 'document');
  preview.dir = 'auto';
  const lines = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').split(/\r?\n/);
  let list = null;
  let paragraph = null;
  let code = null;
  let fence = null;
  for (const line of lines) {
    const delimiter = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length) { fence = null; code = null; }
      else code.append(`${line}\n`);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    const bullet = line.match(/^\s*(?:([-*+])|(\d+)\.)\s+(.*)$/);
    const quote = line.match(/^>\s?(.*)$/);
    if (!bullet) list = null;
    if (!line.trim() || delimiter || heading || bullet || quote) paragraph = null;
    if (delimiter) {
      fence = delimiter[1];
      code = node('code');
      const pre = node('pre');
      pre.dir = 'ltr';
      pre.append(code);
      preview.append(pre);
    } else if (heading || quote) {
      const element = node(heading ? `h${heading[1].length}` : 'blockquote');
      element.dir = 'auto';
      appendInline(element, heading?.[2] ?? quote[1]);
      preview.append(element);
    } else if (bullet) {
      const type = bullet[2] ? 'ol' : 'ul';
      if (list?.localName !== type) {
        list = node(type);
        if (bullet[2]) list.start = Number(bullet[2]);
        preview.append(list);
      }
      const li = node('li');
      appendInline(li, bullet[3]);
      list.append(li);
    } else if (line.trim()) {
      if (!paragraph) {
        paragraph = node('p');
        paragraph.dir = 'auto';
        preview.append(paragraph);
      } else paragraph.append(' ');
      appendInline(paragraph, line.trim());
    }
  }
  return preview;
}

function renderFile() {
  if (!state.file) return;
  const isMarkdown = /\.md$/i.test(state.file.name);
  const raw = $('raw').getAttribute('aria-pressed') === 'true';
  $('raw').disabled = !isMarkdown;
  $('edit-skill').hidden = !state.file.editable;
  const content = isMarkdown && !raw ? markdown(state.file.text) : node('pre', '', state.file.text);
  if (content.localName === 'pre') content.dir = 'ltr';
  $('preview').replaceChildren(content);
  $('preview').scrollTop = 0;
}

async function selectFile() {
  const sequence = ++fileRequest;
  const query = new URLSearchParams({ project: $('project').value, name: $('files').value });
  state.file = null;
  $('raw').disabled = true;
  $('edit-skill').hidden = true;
  $('preview').replaceChildren(node('p', 'quiet', tr('در حال خواندن فایل…')));
  try {
    const data = await api(`/api/skills/${state.selected}/file?${query}`);
    if (sequence !== fileRequest) return;
    state.file = data;
    renderFile();
  } catch (error) {
    if (sequence === fileRequest) $('preview').replaceChildren(node('p', 'quiet', error.message));
  }
}

function setBusy(busy) {
  state.busy = busy;
  $('skills-tab').disabled = $('git-tab').disabled = $('understanding-tab').disabled = busy;
  $('project').disabled = busy;
  $('refresh').disabled = busy;
  $('open-settings').disabled = busy;
  $('language').disabled = busy;
  for (const id of ['add-skill', 'edit-skill', 'push-skill', 'copy-skill']) $(id).disabled = busy;
  renderRepos();
  renderSkills();
}

async function toggle(skill) {
  setBusy(true);
  message(english ? `Changing the status of ${skill.name}…` : `در حال تغییر وضعیت اسکیل ${skill.name}…`);
  try {
    const { enabled } = await api('/api/toggle', { project: $('project').value, id: skill.id, enabled: !skill.enabled });
    message(english ? `${skill.name} ${enabled ? 'enabled' : 'disabled'}.` : `اسکیل ${skill.name} ${enabled ? 'فعال' : 'غیرفعال'} شد.`);
  } catch (error) {
    message(error.message, true);
  } finally {
    await loadSkills({ keepNotice: true });
    setBusy(false);
    $('skills').querySelector(`[data-toggle="${skill.id}"]`)?.focus();
  }
}

async function sync(ids) {
  setBusy(true);
  const output = $('sync-results');
  output.classList.remove('warning');
  output.replaceChildren(node('p', '', tr('در حال دریافت تغییرات Git و بررسی نصب اسکیل‌ها…')));
  output.hidden = false;
  try {
    const { results, installations } = await api('/api/sync', { repositories: ids });
    const lines = results.map((result) => {
      const name = repository(result.id)?.name || result.id;
      if (!result.ok) return english ? `${name}: ${tr(result.message)}` : `مخزن ${name} به‌روز نشد. ${result.message}`;
      if (english) {
        const version = result.before !== result.after ? `updated to ${result.after}.` : 'already up to date.';
        const ahead = result.ahead ? ` Local branch is ${fa.format(result.ahead)} commit(s) ahead.` : '';
        return `${name}: ${version}${ahead}`;
      }
      const version = result.before !== result.after ? `به نسخه ${result.after} رسید.` : 'از قبل به‌روز بود.';
      const ahead = result.ahead ? ` شاخه محلی ${fa.format(result.ahead)} کامیت جلوتر است.` : '';
      return `مخزن ${name} ${version}${ahead}`;
    });
    for (const install of installations) {
      if (install.message) lines.push(tr(install.message));
      if (install.added?.length) lines.push(english ? `Installed skills: ${install.added.join(', ')}.` : `اسکیل‌های ${install.added.join('، ')} نصب شدند.`);
      if (install.conflicts?.length) lines.push(english ? `Installation conflicts: ${install.conflicts.join(', ')}.` : `مسیر نصب اسکیل‌های ${install.conflicts.join('، ')} نیاز به بررسی دارد.`);
    }
    output.classList.toggle('warning', results.some((result) => !result.ok) || installations.some((item) => item.message || item.conflicts?.length));
    output.replaceChildren(...lines.map((line) => node('p', '', line)));
    await refreshRepositories();
    await loadSkills({ choose: true });
  } catch (error) {
    output.classList.add('warning');
    output.replaceChildren(node('p', '', error.message));
  } finally { setBusy(false); }
}

async function initialize() {
  ++repoRequest;
  $('refresh').disabled = true;
  const current = $('project').value;
  try {
    const { projects, repositories, desktop } = await api('/api/bootstrap');
    state.repositories = repositories;
    $('open-settings').hidden = !desktop || !window.skillDesktop;
    $('project').replaceChildren(...projects.map((project) => new Option(project.name, project.id)));
    if (projects.some((project) => project.id === current)) $('project').value = current;
    $('project').disabled = false;
    renderRepos();
    if (repositories.length) void refreshRepositories(true);
    await loadSkills({ choose: true });
  } catch (error) {
    $('repos').replaceChildren(node('p', 'quiet', tr('اطلاعات مخزن‌ها در دسترس نیست.')));
    state.loaded = true;
    state.listError = true;
    $('skills').setAttribute('aria-busy', 'false');
    renderSkills();
    message(error.message, true);
  } finally { $('refresh').disabled = false; }
}

let editInput;
function editorError(value = '') {
  $('editor-error').textContent = value;
  $('editor-error').hidden = !value;
}

function newSkillFolder() {
  const repo = repository($('skill-destination').value);
  $('repo-folder-field').hidden = !repo;
  $('new-skill-folder').value = repo?.skillSource || '.';
}

function openEditor(add) {
  if (!add && !state.file?.editable) return;
  editInput = add ? null : { id: state.selected, name: state.file.name, revision: state.file.revision, crlf: state.file.text.includes('\r\n') };
  $('editor-form').reset();
  $('new-skill-fields').hidden = !add;
  $('skill-name').required = add;
  $('skill-description').required = add;
  $('editor-title').textContent = add ? tr('افزودن اسکیل') : `${tr('ویرایش فایل')} · ${editInput.name}`;
  $('skill-text').value = add ? '' : state.file.text;
  $('skill-destination').replaceChildren(new Option(tr('محلی روی این دستگاه'), ''), ...state.repositories.filter((repo) => repo.available).map((repo) => new Option(repo.name, repo.id)));
  newSkillFolder();
  editorError();
  $('skill-editor').showModal();
  $(add ? 'skill-name' : 'skill-text').focus();
}

$('add-skill').onclick = () => openEditor(true);
$('edit-skill').onclick = () => openEditor(false);
$('close-editor').onclick = () => $('skill-editor').close();
$('skill-destination').onchange = newSkillFolder;
$('editor-form').onsubmit = async (event) => {
  event.preventDefault();
  const project = $('project').value;
  const text = $('skill-text').value;
  const save = $('save-skill');
  save.disabled = true;
  $('close-editor').disabled = true;
  setBusy(true);
  editorError();
  try {
    if (editInput) {
      await api('/api/skills/edit', { ...editInput, project, text: editInput.crlf ? text.replace(/\n/g, '\r\n') : text });
      message(tr('فایل ذخیره شد.'));
    } else {
      const name = $('skill-name').value.trim();
      const created = await api('/api/skills/add', { project, name, description: $('skill-description').value, body: text,
        repo: $('skill-destination').value, folder: $('new-skill-folder').value.trim() });
      message(tr(created.linked ? 'اسکیل ذخیره شد.' : 'اسکیل در مخزن ذخیره شد. ساخت لینک نصب انجام نشد.'), !created.linked);
      $('search').value = name;
      $('source').value = 'all';
      state.status = 'all';
      state.selected = null;
    }
    $('skill-editor').close();
    await Promise.all([loadSkills({ choose: true, keepNotice: true }), refreshRepositories()]);
  } catch (error) { editorError(error.message); }
  finally { save.disabled = false; $('close-editor').disabled = false; setBusy(false); }
};
$('skill-editor').oncancel = (event) => { if (state.busy) event.preventDefault(); };

let pushInput;
function pushError(value = '') {
  $('push-error').textContent = value;
  $('push-error').hidden = !value;
}

async function openPush(repo, skill, repoSkill) {
  const input = { repo, skill, repoSkill, project: $('project').value };
  pushInput = input;
  $('push-form').reset();
  for (const id of ['push-files', 'push-commits', 'push-message-field']) $(id).hidden = true;
  $('push-destination').textContent = repository(repo)?.name || '';
  $('push-summary').textContent = tr('در حال بررسی Push…');
  $('confirm-push').disabled = true;
  pushError();
  $('push-dialog').showModal();
  try {
    const plan = await api('/api/push/plan', input);
    if (pushInput !== input || !$('push-dialog').open) return;
    input.token = plan.token;
    $('push-destination').textContent = `${plan.repo} · ${plan.upstream.remote}/${plan.upstream.ref.slice('refs/heads/'.length)}`;
    const fileCount = fa.format(plan.files.length);
    const commitCount = fa.format(plan.ahead);
    $('push-summary').textContent = english ? `${fileCount} skill file(s) to commit · ${commitCount} existing commit(s) to push` : `فایل‌های اسکیل برای کامیت: ${fileCount} · کامیت‌های موجود برای پوش: ${commitCount}`;
    $('push-files').replaceChildren(...plan.files.map((file) => node('li', '', file.path)));
    $('push-commits').replaceChildren(...plan.commits.map((commit) => node('li', '', commit)));
    $('push-files').hidden = !plan.files.length;
    $('push-commits').hidden = !plan.commits.length;
    $('push-message-field').hidden = !plan.files.length;
    $('confirm-push').disabled = !plan.files.length && !plan.ahead;
    if ($('confirm-push').disabled) pushError(tr('کامیتی برای پوش وجود ندارد.'));
  } catch (error) {
    if (pushInput === input) { $('push-summary').textContent = ''; pushError(error.message); }
  }
}

$('push-skill').onclick = () => openPush(state.detail.skill.repo, state.selected);
$('close-push').onclick = () => $('push-dialog').close();
$('push-dialog').oncancel = (event) => { if (state.busy) event.preventDefault(); };
$('push-form').onsubmit = async (event) => {
  event.preventDefault();
  if (!pushInput?.token || $('confirm-push').disabled) return;
  $('confirm-push').disabled = true;
  $('close-push').disabled = true;
  pushError();
  setBusy(true);
  try {
    const { commit } = await api('/api/push', { ...pushInput, message: $('push-message').value });
    $('push-dialog').close();
    message(english ? `Pushed ${commit}.` : `کامیت ${commit} پوش شد.`);
  } catch (error) { pushError(error.message); }
  finally { await refreshRepositories(); $('close-push').disabled = false; $('confirm-push').disabled = false; setBusy(false); }
};

function copyFolder() { $('copy-folder').value = repository($('copy-destination').value)?.skillSource || '.'; }

$('copy-skill').onclick = () => {
  $('copy-error').hidden = true;
  $('copy-destination').replaceChildren(...state.repositories.filter((repo) => repo.available).map((repo) => new Option(repo.name, repo.id)));
  copyFolder();
  $('copy-dialog').showModal();
};
$('copy-destination').onchange = copyFolder;
$('close-copy').onclick = () => $('copy-dialog').close();
$('copy-dialog').oncancel = (event) => { if (state.busy) event.preventDefault(); };
$('copy-form').onsubmit = async (event) => {
  event.preventDefault();
  const repo = $('copy-destination').value;
  const controls = ['confirm-copy', 'close-copy'];
  for (const id of controls) $(id).disabled = true;
  setBusy(true);
  $('copy-error').hidden = true;
  try {
    const { path } = await api('/api/skills/copy', { repo, folder: $('copy-folder').value.trim(), id: state.selected, project: $('project').value });
    $('copy-dialog').close();
    void openPush(repo, undefined, path);
    await refreshRepositories();
  } catch (error) {
    $('copy-error').textContent = error.message;
    $('copy-error').hidden = false;
  } finally { for (const id of controls) $(id).disabled = false; setBusy(false); }
};

function settingsError(message) {
  $('settings-error').textContent = message;
  $('settings-error').hidden = !message;
}

async function openSettings() {
  $('open-settings').disabled = true;
  try {
    const settings = await api('/api/settings');
    settingsError('');
    $('settings-paths').replaceChildren(...Object.entries(pathLabels).map(([key, title]) => pathField(key, title, settings[key], true)));
    $('auto-repos').checked = settings.autoDiscover;
    $('edit-repos').replaceChildren();
    for (const repo of settings.repositories) addRepo(repo);
    renderRepoEditor();
    $('settings').showModal();
  } catch (error) {
    message(error.message, true);
  } finally { $('open-settings').disabled = state.busy; }
}

let fieldCount = 0;
function pathField(name, title, value, picker) {
  const field = node('div', 'path-field');
  const label = node('label', '', tr(title));
  const input = node('input');
  input.name = name;
  input.id = `folder-${++fieldCount}`;
  input.dir = 'ltr';
  input.value = value || '';
  label.htmlFor = input.id;
  const control = node('div', 'path-control');
  control.append(input);
  if (picker) {
    const browse = node('button', 'button', tr('انتخاب پوشه'));
    browse.type = 'button';
    browse.onclick = async () => {
      try {
        const path = await window.skillDesktop.chooseDirectory(input.value, language);
        if (path) input.value = path;
      } catch { settingsError(tr('باز کردن پنجره انتخاب پوشه ممکن نشد.')); }
    };
    control.append(browse);
  }
  field.append(label, control);
  return field;
}

function addRepo(repo = {}) {
  const row = node('article');
  const remove = node('button', 'button', tr('حذف از فهرست'));
  remove.type = 'button';
  remove.onclick = () => row.remove();
  row.append(pathField('path', 'پوشه کلون مخزن', repo.path, true), pathField('skillSource', 'پوشه سورس اسکیل در مخزن (اختیاری)', repo.skillSource, false), remove);
  $('edit-repos').append(row);
}

function renderRepoEditor() {
  $('add-repo').disabled = $('auto-repos').checked;
  $('edit-repos').hidden = $('auto-repos').checked;
}

$('settings-form').onsubmit = async (event) => {
  event.preventDefault();
  const save = $('save-settings');
  save.disabled = true;
  settingsError('');
  const values = {
    ...Object.fromEntries([...$('settings-paths').querySelectorAll('input')].map((input) => [input.name, input.value.trim()])),
    autoDiscover: $('auto-repos').checked,
    repositories: [...$('edit-repos').children].map((row) => ({ path: row.querySelector('[name=path]').value.trim(), skillSource: row.querySelector('[name=skillSource]').value.trim() })).filter((repo) => repo.path || repo.skillSource),
  };
  try {
    await api('/api/settings', values);
    $('settings').close();
    state.selected = null;
    $('project').replaceChildren();
    await initialize();
  } catch (error) { settingsError(error.message); }
  finally { save.disabled = false; }
};
$('open-settings').onclick = openSettings;
$('cancel-settings').onclick = () => $('settings').close();
$('add-repo').onclick = () => { addRepo(); $('edit-repos').lastElementChild.querySelector('input').focus(); };
$('auto-repos').onchange = renderRepoEditor;

for (const button of document.querySelectorAll('[data-status]')) {
  button.onclick = () => { state.status = button.dataset.status; renderSkills(); };
}
$('search').oninput = renderSkills;
$('source').onchange = renderSkills;
$('files').onchange = selectFile;
$('project').onchange = () => {
  state.loaded = false;
  state.skills = [];
  selectSkill(null);
  loadSkills({ choose: true });
};
$('raw').onclick = () => {
  $('raw').setAttribute('aria-pressed', String($('raw').getAttribute('aria-pressed') !== 'true'));
  renderFile();
};
$('refresh').onclick = () => initialize();
$('sync-all').onclick = () => sync(state.repositories.filter((repo) => repo.available && repo.branch).map((repo) => repo.id));
$('language').onchange = async () => {
  const lang = $('language').value;
  const next = new URL(location.href);
  next.searchParams.set('lang', lang);
  if (window.skillDesktop) await window.skillDesktop.setLanguage(lang).catch(() => {});
  else localStorage.setItem('skill-manager-language', lang);
  location.replace(next);
};

let updateState;
function showUpdate(state) {
  updateState = state;
  const button = $('open-update');
  button.hidden = false;
  button.textContent = tr(['available', 'ready'].includes(state.status) ? 'آپدیت آماده است' : 'آپدیت برنامه');
  button.classList.toggle('primary', ['available', 'ready'].includes(state.status));
  const text = {
    idle: english ? `Installed version ${state.current}.` : `نسخه نصب‌شده ${state.current} است.`,
    checking: tr('در حال بررسی نسخه جدید…'),
    current: tr('برنامه به‌روز است.'),
    unavailable: tr('به‌روزرسانی برای این نسخه نصبی پیکربندی نشده است.'),
    available: english ? `Version ${state.version} is available.` : `نسخه ${state.version} آماده دانلود است.`,
    downloading: english ? `Downloading update… ${fa.format(state.progress || 0)}%` : `در حال دانلود آپدیت… ${fa.format(state.progress || 0)}٪`,
    ready: english ? `Version ${state.version} is ready to install.` : `نسخه ${state.version} آماده نصب است.`,
    error: tr('بررسی یا دانلود آپدیت ممکن نشد.'),
  };
  $('update-description').textContent = text[state.status];
  const action = $('update-action');
  action.hidden = state.status === 'unavailable';
  action.disabled = ['checking', 'downloading'].includes(state.status);
  action.textContent = tr(state.status === 'ready' ? 'نصب و راه‌اندازی مجدد' : state.status === 'available' ? 'دانلود آپدیت' : 'بررسی نسخه جدید');
}

if (window.skillDesktop) {
  const mcpStatus = async (action) => {
    const button = $('connect-mcp');
    button.disabled = true;
    $('mcp-status').textContent = tr('در حال بررسی اتصال…');
    try {
      const result = await window.skillDesktop.mcp(action);
      $('mcp-status').textContent = tr(result.registered
        ? 'اتصال ثبت شده است. برای استفاده از ابزارها، یک نشست جدید Codex باز کنید.'
        : 'اتصال هنوز ثبت نشده است.');
    } catch {
      $('mcp-status').textContent = tr('ثبت اتصال ممکن نشد. نصب Codex CLI و مسیر آن را بررسی کنید.');
    } finally { button.disabled = false; }
  };
  $('open-mcp').hidden = false;
  $('open-mcp').onclick = () => { $('mcp-dialog').showModal(); mcpStatus('status'); };
  $('close-mcp').onclick = () => $('mcp-dialog').close();
  $('connect-mcp').onclick = () => mcpStatus('connect');
  window.skillDesktop.onUpdate(showUpdate);
  window.skillDesktop.update('status').then(showUpdate).catch(() => {});
  $('open-update').onclick = () => $('updates').showModal();
  $('close-update').onclick = () => $('updates').close();
  $('update-action').onclick = () => {
    const action = updateState.status === 'ready' ? 'install' : updateState.status === 'available' ? 'download' : 'check';
    if ((state.busy || state.gitBusy || state.uaBusy || state.uaJobsActive) && action === 'install') return;
    window.skillDesktop.update(action).then(showUpdate).catch(() => showUpdate({ status: 'error' }));
  };
}
initialize();
