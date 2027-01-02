'use strict';

const gitState = { projects: [], selected: new Set(), busy: false, loaded: false, loadError: false };
let gitDialogSubmit;

function gitNotice(text, warning = false) {
  const notice = $('git-notice');
  notice.textContent = text;
  notice.classList.toggle('warning', warning);
  notice.hidden = !text;
}

function gitButton(text, action, disabled = false, style = '') {
  const button = node('button', `button ${style}`, tr(text));
  button.type = 'button';
  button.disabled = gitState.busy || disabled;
  button.onclick = action;
  return button;
}

function pullAllowed(project) {
  return project.available && project.branch && !project.inProgress && !project.dirty && project.ahead === 0 && project.upstream;
}

function branchRank(name, query) {
  const value = name.toLowerCase();
  if (!query) return 0;
  if (value === query) return -100;
  if (value.startsWith(query)) return -50;
  if (value.split(/[\/._-]+/).some((part) => part.startsWith(query))) return -25;
  let score = 0;
  for (const token of query.split(/\s+/)) {
    const position = value.indexOf(token);
    if (position !== -1) { score += position; continue; }
    let cursor = 0;
    let previous = -1;
    for (const char of token) {
      const next = value.indexOf(char, cursor);
      if (next === -1) return Infinity;
      score += next - previous - 1;
      previous = next;
      cursor = next + 1;
    }
    score += 30;
  }
  return score;
}

function branchPicker(project) {
  const picker = node('div', 'git-branch-picker');
  const control = node('div', 'git-branch-control');
  control.dir = 'ltr';
  const input = node('input');
  input.type = 'text';
  input.dir = 'ltr';
  input.value = project.branch || '';
  input.placeholder = tr('جست‌وجوی شاخه…');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-label', tr('انتخاب شاخه'));
  input.setAttribute('aria-expanded', 'false');
  const list = node('div', 'git-branch-options');
  const menu = node('div', 'git-branch-menu');
  const summary = node('div', 'git-branch-summary');
  list.id = `git-branches-${project.id}`;
  list.setAttribute('role', 'listbox');
  list.dir = 'ltr';
  input.setAttribute('aria-controls', list.id);
  const arrow = gitButton('⌄', () => {
    if (!menu.hidden) close();
    else { input.focus(); open(''); input.select(); }
  });
  arrow.tabIndex = -1;
  arrow.setAttribute('aria-label', tr('نمایش شاخه‌ها'));
  const locked = !project.available || project.inProgress || !project.branches?.length;
  input.disabled = gitState.busy || locked;
  arrow.disabled = input.disabled;
  control.append(input, arrow);
  menu.append(list, summary);
  menu.hidden = true;
  picker.append(control, menu);
  let matches = [];
  let active = 0;

  function highlight(index) {
    active = index;
    [...list.children].forEach((option, i) => {
      option.classList.toggle('active', i === active);
      option.setAttribute('aria-selected', String(i === active));
    });
    if (list.children[active]) {
      input.setAttribute('aria-activedescendant', list.children[active].id);
      const option = list.children[active];
      if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
      else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
    } else input.removeAttribute('aria-activedescendant');
  }

  function close() {
    menu.hidden = true;
    input.value = project.branch || '';
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function choose(branch) {
    close();
    if (branch.ref !== `refs/heads/${project.branch}`) confirmSwitch(project, branch);
  }

  function open(query) {
    const search = query.trim().toLowerCase();
    const ranked = project.branches.map((branch) => ({ branch, score: branchRank(branch.name, search) }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => a.score - b.score || Number(a.branch.remote) - Number(b.branch.remote) || a.branch.name.localeCompare(b.branch.name, undefined, { numeric: true }));
    matches = ranked.slice(0, 100).map(({ branch }) => branch);
    list.replaceChildren(...matches.map((branch, i) => {
      const option = node('div', 'git-branch-option');
      option.id = `${list.id}-${i}`;
      option.setAttribute('role', 'option');
      const name = node('span', 'git-branch-name', branch.name);
      name.title = branch.name;
      option.append(name, node('span', 'chip', tr(branch.remote ? 'راه دور' : 'محلی')));
      if (branch.ref === `refs/heads/${project.branch}`) option.append(node('span', 'git-current-branch', '✓'));
      option.onpointerdown = (event) => event.preventDefault();
      option.onclick = () => choose(branch);
      return option;
    }));
    summary.textContent = ranked.length ? (english ? `${fa.format(ranked.length)} branches${ranked.length > matches.length ? ' · refine your search' : ''}` : `${fa.format(ranked.length)} شاخه${ranked.length > matches.length ? ' · جست‌وجو را دقیق‌تر کنید' : ''}`) : tr('شاخه‌ای پیدا نشد.');
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    highlight(matches.length ? 0 : -1);
  }

  input.onfocus = () => { open(''); input.select(); };
  input.oninput = () => open(input.value);
  input.onblur = () => close();
  arrow.onpointerdown = (event) => event.preventDefault();
  input.onkeydown = (event) => {
    if (event.key === 'Escape') { close(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (menu.hidden) open('');
      else if (matches.length) highlight(Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && !menu.hidden) {
      event.preventDefault();
      if (matches[active]) choose(matches[active]);
    }
  };
  return picker;
}

function gitSignal(label, kind = '') { return node('span', `git-signal ${kind}`, label); }

function gitStatus(project) {
  const signals = node('div', 'git-status');
  if (!project.available) { signals.append(gitSignal(tr('مخزن در دسترس نیست'), 'problem')); return signals; }
  if (project.inProgress) signals.append(gitSignal(tr('عملیات ناتمام Git'), 'problem'));
  if (!project.branch) signals.append(gitSignal(tr('شاخه فعال ندارد'), 'problem'));
  if (project.dirty) signals.append(gitSignal(english ? `↑ Push · ${fa.format(project.changeCount)} changed files` : `نیاز به Push · ${fa.format(project.changeCount)} فایل`, 'dirty'));
  if (project.ahead > 0) signals.append(gitSignal(`↑ ${fa.format(project.ahead)} Push`, 'dirty'));
  if (project.behind > 0) signals.append(gitSignal(`↓ ${fa.format(project.behind)} Pull`, 'incoming'));
  if (project.branch && (!project.upstream || project.ahead === null)) signals.append(gitSignal(tr('بدون شاخه بالادستی'), 'neutral'));
  if (project.branch && !project.dirty && !project.ahead && !project.behind && project.ahead !== null && !project.inProgress) signals.append(gitSignal(`✓ ${tr('همگام')}`, 'clean'));
  if (project.stashes.length) signals.append(gitSignal(`${fa.format(project.stashes.length)} Stash`, 'neutral'));
  return signals;
}

function updateGitSelection() {
  const count = gitState.selected.size;
  $('git-bulk').hidden = !count;
  $('git-selection-count').textContent = english ? `${fa.format(count)} selected` : `${fa.format(count)} پروژه انتخاب شده`;
  $('git-select-all').checked = count > 0 && count === gitState.projects.length;
  $('git-select-all').indeterminate = count > 0 && count < gitState.projects.length;
  $('git-select-all').disabled = gitState.busy;
  $('git-bulk-pull').disabled = gitState.busy || !gitState.projects.some((project) => gitState.selected.has(project.id) && pullAllowed(project));
  $('git-bulk-remove').disabled = gitState.busy;
}

function renderGit() {
  const { projects, busy, loaded } = gitState;
  $('git-add').disabled = busy;
  $('git-add-folder').disabled = busy;
  $('git-refresh').disabled = busy;
  $('git-project-count').textContent = fa.format(projects.length);
  $('git-table-header').hidden = !projects.length;
  $('git-projects').setAttribute('aria-busy', String(busy));
  if (!projects.length) {
    const label = gitState.loadError ? 'فهرست پروژه‌ها در دسترس نیست.' : loaded ? 'پروژه‌ای اضافه نشده است.' : 'در حال خواندن پروژه‌ها…';
    $('git-projects').replaceChildren(node('p', 'empty git-empty', tr(label)));
    updateGitSelection();
    return;
  }
  $('git-projects').replaceChildren(...projects.map((project) => {
    const row = node('article', 'git-grid git-project-row');
    const check = node('input');
    check.type = 'checkbox';
    check.checked = gitState.selected.has(project.id);
    check.disabled = busy;
    check.setAttribute('aria-label', `${tr('انتخاب پروژه')} ${project.name}`);
    check.onchange = () => {
      if (check.checked) gitState.selected.add(project.id); else gitState.selected.delete(project.id);
      row.classList.toggle('selected', check.checked);
      updateGitSelection();
    };
    row.classList.toggle('selected', check.checked);
    const select = node('label', 'git-check');
    select.append(check);
    const title = node('div', 'git-project-title');
    const name = node('bdi', '', project.name);
    const path = node('bdi', 'git-project-path', project.path);
    path.title = project.path;
    title.append(name, path);
    const branch = project.available ? branchPicker(project) : node('span', 'quiet', '—');
    const actions = node('div', 'git-row-actions');
    const canWrite = project.available && project.branch && !project.inProgress;
    const pull = gitButton('Pull', () => runOne(project, 'pull'), !pullAllowed(project));
    if (project.dirty) pull.title = tr('قبل از Pull تغییرات ثبت‌نشده را Push یا Stash کنید.');
    else if (project.ahead > 0) pull.title = tr('قبل از Pull کامیت‌های محلی را Push کنید.');
    const push = gitButton('Push', () => openPushProject(project), !canWrite || !project.remotes?.length || project.behind > 0 || !(project.dirty || project.ahead > 0 || (project.head && project.ahead === null)));
    if (project.behind > 0) push.title = tr('شاخه بالادستی تغییر کرده است و Push مستقیم امکان‌پذیر نیست.');
    const stash = gitButton('Stash', () => openStash(project), !canWrite || !project.dirty || !project.head);
    const restore = gitButton('بازیابی', () => openRestore(project), !canWrite || project.dirty || !project.stashes?.length);
    const fetch = gitButton('Fetch', () => runOne(project, 'fetch'), !project.available || !project.remotes?.length);
    fetch.title = tr('دریافت شاخه‌ها و وضعیت راه دور');
    const remove = gitButton('حذف', () => confirmRemove([project]), false, 'danger-button');
    actions.append(pull, push, stash, restore, fetch, remove);
    row.append(select, title, branch, gitStatus(project), actions);
    return row;
  }));
  updateGitSelection();
}

async function loadGitProjects() {
  const projects = await api('/api/git/projects');
  gitState.projects = projects;
  gitState.loaded = true;
  gitState.loadError = false;
  const ids = new Set(projects.map((project) => project.id));
  gitState.selected = new Set([...gitState.selected].filter((id) => ids.has(id)));
}

async function gitRun(action, success, { dialogError = false } = {}) {
  if (gitState.busy || state.busy) return;
  gitState.busy = true;
  state.gitBusy = true;
  $('skills-tab').disabled = $('git-tab').disabled = $('understanding-tab').disabled = $('language').disabled = $('open-settings').disabled = true;
  $('git-dialog-submit').disabled = $('git-dialog-close').disabled = true;
  renderGit();
  gitNotice(tr('در حال انجام عملیات…'));
  try {
    const result = await action();
    if (typeof success === 'function') success(result);
    else gitNotice(success ? tr(success) : '');
    if (dialogError) $('git-dialog').close();
  } catch (error) {
    if (dialogError) { $('git-dialog-error').textContent = error.message; $('git-dialog-error').hidden = false; }
    gitNotice(error.message, true);
  } finally {
    try { await loadGitProjects(); } catch (error) { gitState.loadError = true; gitNotice(error.message, true); }
    gitState.busy = false;
    state.gitBusy = false;
    $('skills-tab').disabled = $('git-tab').disabled = $('understanding-tab').disabled = $('language').disabled = $('open-settings').disabled = false;
    $('git-dialog-submit').disabled = $('git-dialog-close').disabled = false;
    renderGit();
  }
}

function runOne(project, action, extra = {}) {
  return gitRun(() => api('/api/git/action', { id: project.id, branch: project.branch, action, ...extra }), 'عملیات Git انجام شد.');
}

function openGitDialog(title, label, content, submit) {
  $('git-dialog-title').textContent = tr(title);
  $('git-dialog-submit').textContent = tr(label);
  $('git-dialog-content').replaceChildren(...content);
  $('git-dialog-error').hidden = true;
  gitDialogSubmit = submit;
  $('git-dialog').showModal();
}

function projectLine(project) {
  const line = node('div', 'git-dialog-project');
  line.append(node('bdi', '', project.name), node('bdi', 'quiet', project.branch || '—'));
  return line;
}

function gitField(title, input) {
  const wrap = node('label', 'editor-fields');
  wrap.append(node('span', 'quiet', tr(title)), input);
  return wrap;
}

function openAddProject(folder = false) {
  const input = node('input');
  input.dir = 'ltr';
  input.required = true;
  const field = folder ? 'مسیر پوشهٔ مادر' : 'مسیر پوشه پروژه';
  input.placeholder = tr(field);
  const controls = node('div', 'path-control');
  controls.append(input);
  if (window.skillDesktop) controls.append(gitButton('انتخاب پوشه', async () => {
    try { const path = await window.skillDesktop.chooseDirectory(input.value, language); if (path) input.value = path; }
    catch { $('git-dialog-error').textContent = tr('باز کردن پنجره انتخاب پوشه ممکن نشد.'); $('git-dialog-error').hidden = false; }
  }));
  const content = [gitField(field, controls)];
  if (folder) content.push(node('p', 'quiet', tr('همهٔ مخزن‌های Git در این پوشه و زیرپوشه‌های آن جداگانه اضافه می‌شوند.')));
  const title = folder ? 'افزودن از پوشهٔ مادر' : 'افزودن پروژه';
  const route = folder ? 'add-folder' : 'add';
  openGitDialog(title, title, content, () => gitRun(() => api('/api/git/' + route, { path: input.value.trim() }),
    folder ? showFolderSummary : 'پروژه اضافه شد.', { dialogError: true }));
  input.focus();
}

function showFolderSummary({ added, existing, skipped }) {
  const parts = [];
  if (added.length) parts.push(fa.format(added.length) + ' ' + tr('پروژه اضافه شد.'));
  if (existing) parts.push(fa.format(existing) + ' ' + tr('پروژه از قبل در فهرست بود.'));
  if (skipped) parts.push(fa.format(skipped) + ' ' + tr('مسیر قابل بررسی نبود.'));
  gitNotice(parts.join(' · ') || tr('هیچ مخزن Git در این پوشه پیدا نشد.'), skipped > 0 || !parts.length);
}

function confirmSwitch(project, branch) {
  const explanation = node('p', 'quiet', tr('شاخه فعال به شاخه انتخاب‌شده تغییر می‌کند.'));
  const target = node('bdi', 'git-dialog-target', branch.name);
  if (project.dirty) explanation.textContent = tr('قبل از تغییر شاخه، تغییرات محلی را ثبت یا Stash کنید.');
  openGitDialog('تغییر شاخه', 'تغییر شاخه', [projectLine(project), explanation, target], () => {
    $('git-dialog').close();
    if (!project.dirty) runOne(project, 'switch', { ref: branch.ref });
  });
  $('git-dialog-submit').disabled = project.dirty;
}

function openPushProject(project) {
  const content = [projectLine(project)];
  let remote;
  if (project.upstream) content.push(node('bdi', 'git-dialog-target', `${project.upstream.remote}/${project.upstream.target.slice('refs/heads/'.length)}`));
  else {
    remote = node('select');
    remote.dir = 'ltr';
    remote.replaceChildren(...project.remotes.map((name) => new Option(name, name)));
    if (project.remotes.includes('origin')) remote.value = 'origin';
    content.push(gitField('مقصد Push', remote));
    content.push(node('bdi', 'git-dialog-target', project.branch));
  }
  const message = node('textarea');
  message.dir = 'auto';
  message.maxLength = 500;
  message.rows = 3;
  if (project.dirty) {
    message.required = true;
    content.push(node('p', 'quiet', tr('تمام تغییرات فعلی پروژه، شامل فایل‌های جدید، در این کامیت ثبت می‌شوند.')));
    const files = node('ul', 'push-list');
    files.dir = 'ltr';
    files.replaceChildren(...project.files.map((file) => node('li', '', `${file.status}  ${file.path}`)));
    content.push(files);
    if (project.changeCount > project.files.length) content.push(node('p', 'quiet', english ? `${fa.format(project.changeCount)} changed files in total.` : `${fa.format(project.changeCount)} فایل تغییرکرده در مجموع.`));
    content.push(gitField('پیام کامیت', message));
  } else content.push(node('p', 'quiet', tr('کامیت‌های موجود به مقصد ارسال می‌شوند.')));
  openGitDialog('پیش‌نمایش Push', project.dirty ? 'کامیت و پوش' : 'پوش', content, () => {
    $('git-dialog').close();
    runOne(project, 'push', { token: project.token, remote: remote?.value, message: message.value });
  });
  if (project.dirty) message.focus();
}

function openStash(project) {
  const input = node('input');
  input.maxLength = 150;
  input.dir = 'auto';
  input.placeholder = tr('نام Stash (اختیاری)');
  openGitDialog('ذخیره Stash', 'ذخیره Stash', [projectLine(project), gitField('نام Stash (اختیاری)', input), node('p', 'quiet', tr('تغییرات ثبت‌نشده و فایل‌های جدید موقتاً در Stash ذخیره می‌شوند.'))], () => {
    $('git-dialog').close(); runOne(project, 'stash', { name: input.value });
  });
  input.focus();
}

function openRestore(project) {
  const select = node('select');
  select.dir = 'ltr';
  select.replaceChildren(...project.stashes.map((stash, index) => new Option(`${stash.ref} · ${stash.message}`, String(index))));
  openGitDialog('بازیابی Stash', 'بازیابی Stash', [projectLine(project), gitField('انتخاب Stash', select), node('p', 'quiet', tr('Stash انتخابی بعد از بازیابی موفق از فهرست Stash حذف می‌شود.'))], () => {
    const stash = project.stashes[Number(select.value)];
    $('git-dialog').close(); runOne(project, 'pop', { hash: stash.hash, ref: stash.ref });
  });
}

function confirmRemove(projects) {
  const list = node('ul', 'push-list');
  list.dir = 'ltr';
  list.replaceChildren(...projects.map((project) => node('li', '', project.name)));
  openGitDialog('حذف پروژه از پنل', 'حذف', [node('p', 'quiet', tr('پروژه‌های انتخابی فقط از این پنل حذف می‌شوند. فایل‌ها و مخزن Git روی سیستم باقی می‌مانند.')), list], () => {
    $('git-dialog').close();
    gitRun(() => api('/api/git/remove', { ids: projects.map((project) => project.id) }), 'پروژه از پنل حذف شد.');
  });
}

const tabs = [...document.querySelectorAll('.app-tab')];
for (const [index, tab] of tabs.entries()) {
  tab.onclick = () => {
    for (const item of tabs) {
      item.setAttribute('aria-selected', String(item === tab));
      item.tabIndex = item === tab ? 0 : -1;
      $(item.getAttribute('aria-controls')).hidden = item !== tab;
    }
    if (tab.id === 'git-tab') gitRun(async () => {}, '');
    if (tab.id === 'understanding-tab') loadUnderstanding();
  };
  tab.onkeydown = (event) => {
    const step = english ? 1 : -1;
    const keys = { Home: 0, End: tabs.length - 1, ArrowRight: index + step, ArrowLeft: index - step };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const target = tabs[(keys[event.key] + tabs.length) % tabs.length];
    target.focus();
    target.click();
  };
}
$('git-add').onclick = () => openAddProject();
$('git-add-folder').onclick = () => openAddProject(true);
$('git-refresh').onclick = () => gitRun(async () => {}, '');
$('git-select-all').onchange = () => {
  gitState.selected = new Set($('git-select-all').checked ? gitState.projects.map((project) => project.id) : []);
  renderGit();
};
$('git-bulk-remove').onclick = () => confirmRemove(gitState.projects.filter((project) => gitState.selected.has(project.id)));
$('git-bulk-pull').onclick = () => {
  const projects = gitState.projects.filter((project) => gitState.selected.has(project.id));
  gitRun(() => api('/api/git/pull', { projects: projects.map(({ id, branch }) => ({ id, branch })) }), (results) => {
    const messages = results.map((result) => `${projects.find((project) => project.id === result.id).name} · ${tr(result.ok ? 'Pull انجام شد.' : result.error)}`);
    gitNotice(messages.join('\n'), results.some((result) => !result.ok));
  });
};
$('git-dialog-close').onclick = () => $('git-dialog').close();
$('git-dialog').oncancel = (event) => { if (gitState.busy) event.preventDefault(); };
$('git-dialog').onclose = () => { $('git-dialog-submit').disabled = false; };
$('git-form').onsubmit = (event) => { event.preventDefault(); if (!gitState.busy) gitDialogSubmit?.(); };
