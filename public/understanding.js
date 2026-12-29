'use strict';

const ua = { projects: [], groups: [], selected: new Set(), installed: null, ready: false };
const uaLabels = {
  code: 'کد', domain: 'دامنه', knowledge: 'دانش', diff: 'تغییرات', figma: 'فیگما',
  onboard: 'راهنمای ورود', explain: 'توضیح کد', chat: 'گفت‌وگو', group: 'تحلیل گروه',
};
const uaStatus = { new: 'ساخت', stale: 'نیاز به آپدیت', ready: 'به‌روز', check: 'بررسی نسخه' };
const uaGraphs = ['code', 'domain', 'knowledge', 'diff', 'figma'];
const uaApi = (action, body) => api('/api/understanding/' + action, body);
const uaDialog = $('ua-dialog');
const uaPercent = new Intl.NumberFormat(english ? 'en' : 'fa-IR', { style: 'percent', maximumFractionDigits: 0 });
const uaClockNumber = new Intl.NumberFormat(english ? 'en' : 'fa-IR', { minimumIntegerDigits: 2, useGrouping: false });

function uaDuration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const parts = hours ? [hours, minutes, seconds % 60] : [minutes, seconds % 60];
  return parts.map((part) => uaClockNumber.format(part)).join(':');
}

function uaProgressMetric(label, value) {
  const metric = node('span', 'ua-progress-metric');
  metric.append(node('span', '', tr(label)), node('bdi', '', value));
  return metric;
}

function uaRenderProgress({ message, percentage, batch, fileCount, codexSteps, codexPlan, elapsedSeconds, remainingSeconds, cancellable }) {
  $('ua-progress-text').textContent = tr(message);
  $('ua-cancel').hidden = !cancellable;
  const determinate = Number.isFinite(percentage);
  $('ua-progress-percent').hidden = $('ua-progress-bar').hidden = !determinate;
  if (determinate) {
    $('ua-progress-percent').textContent = tr('پیشرفت تقریبی') + ' ' + uaPercent.format(percentage / 100);
    $('ua-progress-bar').value = percentage;
  }
  const metrics = [];
  if (Number.isFinite(elapsedSeconds)) metrics.push(uaProgressMetric('زمان سپری‌شده', uaDuration(elapsedSeconds)));
  if (batch) {
    metrics.push(uaProgressMetric('دسته‌های انجام‌شده', fa.format(batch.completed) + ' / ' + fa.format(batch.total)));
    if (batch.filesTotal) metrics.push(uaProgressMetric('فایل‌های تحلیل‌شده', fa.format(batch.filesCompleted) + ' / ' + fa.format(batch.filesTotal)));
  } else if (Number.isFinite(fileCount)) {
    metrics.push(uaProgressMetric('فایل‌های پروژه', fa.format(fileCount)));
  }
  if (Number.isFinite(codexSteps)) metrics.push(uaProgressMetric('بررسی‌های Codex', fa.format(codexSteps)));
  if (codexPlan) metrics.push(uaProgressMetric('گام‌های انجام‌شدهٔ Codex', fa.format(codexPlan.completed) + ' / ' + fa.format(codexPlan.total)));
  if (Number.isFinite(remainingSeconds)) {
    metrics.push(uaProgressMetric('زمان تقریبی باقی‌ماندهٔ Codex', uaDuration(remainingSeconds)));
  } else if (determinate && percentage < 94 && (!batch || batch.completed < batch.total) && cancellable) {
    metrics.push(node('span', '', tr('زمان باقی‌مانده هنوز قابل تخمین نیست.')));
  }
  $('ua-progress-metrics').replaceChildren(...metrics);
  $('ua-progress-metrics').hidden = !metrics.length;
}

function uaNotice(value, warning = false) {
  $('ua-notice').textContent = tr(value);
  $('ua-notice').hidden = !value;
  $('ua-notice').classList.toggle('warning', warning);
}

function uaBusy(busy) {
  state.uaBusy = busy;
  for (const control of [...tabs, $('language'), $('open-settings'), $('ua-refresh'), $('ua-install'), $('ua-update')]) {
    control.disabled = busy;
  }
  $('ua-projects').inert = $('ua-groups').inert = busy;
  $('ua-progress').hidden = !busy;
  uaSelection();
}

async function uaAction(action, body, done, failed) {
  if (state.uaBusy) return;
  uaBusy(true);
  uaNotice('');
  $('ua-cancel').disabled = false;
  uaRenderProgress({
    message: 'در حال انجام عملیات…', percentage: action === 'run' ? 0 : null,
    elapsedSeconds: 0, cancellable: action === 'run',
  });
  let finished = false;
  let polling = false;
  const timer = setInterval(async () => {
    if (finished || polling) return;
    polling = true;
    try {
      const progress = await uaApi('progress');
      if (progress.message && !finished) uaRenderProgress(progress);
    } catch { /* The original request reports connection errors. */ }
    finally { polling = false; }
  }, 1000);
  try {
    const result = await uaApi(action, body);
    finished = true;
    if (!['dashboard', 'update-preview'].includes(action)) {
      uaRenderProgress({ message: 'در حال بازخوانی وضعیت…', percentage: action === 'run' ? 100 : null, cancellable: false });
      try { await refreshUnderstanding(); }
      catch (error) { uaNotice(error.message, true); }
    }
    done?.(result);
  } catch (error) {
    uaNotice(error.message, true);
    failed?.(error);
  } finally {
    finished = true;
    clearInterval(timer);
    uaBusy(false);
  }
}

async function refreshUnderstanding() {
  const data = await uaApi('projects');
  Object.assign(ua, data);
  ua.selected = new Set(ua.projects.filter((p) => p.available && ua.selected.has(p.id)).map((p) => p.id));
  renderUnderstanding();
}

async function loadUnderstanding() {
  if (state.uaBusy) return;
  uaBusy(true);
  uaNotice('');
  uaRenderProgress({ message: 'در حال خواندن پروژه‌ها…', cancellable: false });
  try { await refreshUnderstanding(); }
  catch (error) { uaNotice(error.message, true); }
  finally { uaBusy(false); }
}

function uaSelection() {
  $('ua-group').disabled = state.uaBusy || ua.selected.size < 2;
  $('ua-selection').textContent = ua.selected.size ? fa.format(ua.selected.size) + ' ' + tr('پروژه انتخاب شده') : '';
}

function uaForm(title, content, label, submit) {
  $('ua-title').textContent = tr(title);
  $('ua-content').replaceChildren(...content);
  $('ua-error').hidden = true;
  $('ua-submit').hidden = !submit;
  $('ua-submit').textContent = tr(label);
  $('ua-close').textContent = tr('بستن');
  $('ua-form').onsubmit = (event) => {
    event.preventDefault();
    if (!submit) return;
    uaDialog.close();
    submit();
  };
  uaDialog.showModal();
}

function uaInput(value = '') {
  const input = node('input');
  input.required = true;
  input.dir = 'auto';
  input.maxLength = 4000;
  input.value = value;
  input.pattern = '.*\\S.*';
  return input;
}

function uaGroupForm(group) {
  const name = uaInput(group?.name);
  name.maxLength = 100;
  const ids = new Set(group ? group.ids : ua.selected);
  const members = node('div', 'ua-members');
  for (const project of ua.projects.filter((item) => item.available)) {
    const label = node('label', 'ua-member');
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.checked = ids.has(project.id);
    checkbox.onchange = () => {
      if (checkbox.checked) ids.add(project.id);
      else ids.delete(project.id);
    };
    label.append(checkbox, projectLine(project));
    members.append(label);
  }
  for (const id of ids) {
    if (!ua.projects.some((item) => item.id === id && item.available)) ids.delete(id);
  }
  uaForm(group ? 'ویرایش گروه' : 'ساخت گروه', [gitField('نام گروه', name), members], 'ذخیره گروه', () => {
    uaAction('group', { id: group?.id, name: name.value, ids: [...ids] }, () => {
      ua.selected.clear();
      renderUnderstanding();
    });
  });
}

function uaUpdateForm(preview) {
  const { branch, version, ahead, behind, dirty, changeCount, files, token } = preview;
  const content = [
    node('bdi', 'git-dialog-target', version + ' · ' + branch),
    node('p', '', behind
      ? tr('کامیت جدید برای نصب') + ' ' + fa.format(behind)
      : tr('نسخهٔ نصب‌شده به‌روز است. می‌توانید وابستگی‌های نصب را دوباره آماده کنید.')),
  ];
  if (ahead && behind) {
    content.push(node('p', 'settings-error', tr('تاریخچهٔ نصب با مخزن راه دور متفاوت است. ابتدا شاخه را بررسی کنید.')));
    uaForm('به‌روزرسانی Understanding Anything', content, '');
    return;
  }
  if (dirty && behind) {
    content.push(node('p', '', tr('تغییرات محلی در یک Stash نام‌دار ذخیره می‌شوند. پس از به‌روزرسانی می‌توانید آن‌ها را بررسی و بازیابی کنید.') + ' ' + fa.format(changeCount)));
    const list = node('ul', 'push-list');
    list.dir = 'ltr';
    list.append(...files.map(({ status, path }) => node('li', '', status + ' ' + path)));
    content.push(list);
  }
  uaForm('به‌روزرسانی Understanding Anything', content, dirty && behind ? 'ذخیره در Stash و به‌روزرسانی' : 'به‌روزرسانی Understanding Anything', () => {
    uaAction('update', { token, stash: Boolean(dirty && behind) }, (result) => {
      const message = tr(result.updated ? 'Understanding Anything به‌روز شد.' : 'نصب Understanding Anything آماده است.');
      const backup = result.stash ? ' ' + tr('تغییرات محلی در Stash ذخیره شدند.') + ' ' + result.stash.hash.slice(0, 12) : '';
      uaNotice(message + ' ' + result.version + backup);
    });
  });
}

function uaResult(project, kind, result, previousMessage, error) {
  const { decision, text, fresh } = result;
  uaNotice(fresh ? 'تحلیل به‌روز است.' : 'تحلیل در پروفایل محلی ذخیره شد.');
  const content = [projectLine(project)];
  if (text) {
    const output = node('pre', 'ua-output', text);
    output.dir = 'auto';
    content.push(output);
  }
  if (!decision) {
    if (text) uaForm(uaLabels[kind], content, '');
    return;
  }
  content.push(node('p', '', tr('این خروجی فقط در پروفایل برنامه ذخیره شده است. برای انتشار، فایل‌های زیر را در همین مخزن کامیت و پوش کنید.')));
  const list = node('ul', 'push-list');
  list.dir = 'ltr';
  list.append(...decision.files.map((file) => node('li', '', file)));
  content.push(list);
  const message = uaInput(previousMessage ?? 'docs: update Understanding Anything ' + kind);
  message.maxLength = 500;
  if (decision.destination) content.push(node('bdi', 'git-dialog-target', decision.destination));
  if (decision.canPush) content.push(gitField('پیام کامیت', message));
  else content.push(node('p', 'quiet', tr('برای پوش، شاخه باید با مقصد راه دور همگام باشد.')));
  let push = false;
  uaForm('ذخیرهٔ تحلیل', content, 'کامیت و پوش', () => {
    push = true;
    uaAction('decision', { choice: 'push', token: decision.token, message: message.value },
      () => uaNotice('خروجی تحلیل پوش شد.'), (failure) => uaResult(project, kind, result, message.value, failure.message));
  });
  $('ua-close').textContent = tr('فقط محلی');
  $('ua-submit').hidden = !decision.canPush;
  $('ua-close').focus();
  if (error) {
    $('ua-error').textContent = error;
    $('ua-error').hidden = false;
  }
  uaDialog.addEventListener('close', () => {
    if (!push) uaApi('decision', { choice: 'local', token: decision.token }).catch(() => {});
  }, { once: true });
}

function uaRun(project, kind) {
  const run = (input) => uaAction('run', { id: project.id, kind, language, input }, (result) => uaResult(project, kind, result));
  const prompts = { figma: 'لینک یا شناسهٔ فایل فیگما', explain: 'مسیر فایل یا نام نماد', chat: 'پرسش دربارهٔ پروژه' };
  if (!prompts[kind]) return run();
  const input = uaInput(kind === 'figma' ? project.figma : '');
  uaForm(uaLabels[kind], [projectLine(project), gitField(prompts[kind], input)], 'اجرا', () => run(input.value));
}

function uaAnalysisButton(project, kind) {
  const status = kind === 'group' ? project.status : project.status[kind];
  const label = tr(uaLabels[kind]);
  const action = tr(uaStatus[status]);
  const button = gitButton(label, () => uaRun(project, kind), !ua.ready, 'ua-analysis ' + status);
  button.append(node('span', 'ua-state', action));
  button.setAttribute('aria-label', label + ' · ' + action);
  return button;
}

function uaDashboard(project, kinds) {
  const controls = node('div', 'ua-dashboard');
  const select = node('select');
  select.setAttribute('aria-label', tr('نوع نمودار'));
  for (const kind of kinds) {
    const option = node('option', '', tr(uaLabels[kind]));
    option.value = kind;
    select.append(option);
  }
  const open = () => uaAction('dashboard', { id: project.id, kind: select.value }, ({ address }) => {
    window.open(address, '_blank', 'noopener,noreferrer');
  });
  if (kinds.length > 1) controls.append(select);
  controls.append(gitButton('داشبورد', open, !ua.ready || !kinds.length));
  return controls;
}

function uaProjectRow(project) {
  const row = node('article', 'ua-row');
  const header = node('div', 'ua-header');
  const check = node('input');
  check.type = 'checkbox';
  check.disabled = !project.available;
  check.checked = ua.selected.has(project.id);
  check.setAttribute('aria-label', tr('انتخاب پروژه') + ' ' + project.name);
  check.onchange = () => {
    if (check.checked) ua.selected.add(project.id);
    else ua.selected.delete(project.id);
    row.classList.toggle('selected', check.checked);
    uaSelection();
  };
  row.classList.toggle('selected', check.checked);
  const title = node('div', 'git-project-title');
  const path = node('bdi', 'git-project-path', project.path);
  path.title = project.path;
  title.append(node('bdi', '', project.name), path);
  header.append(check, title, gitSignal(project.branch || '—'));
  row.append(header);
  if (!project.available) {
    header.append(gitSignal(tr('پروژه در دسترس نیست.'), 'problem'));
    return row;
  }
  header.append(uaDashboard(project, uaGraphs.filter((kind) => project.status[kind] !== 'new')));
  const actions = node('div', 'ua-actions');
  actions.append(...Object.keys(uaLabels).filter((kind) => kind !== 'group').map((kind) => uaAnalysisButton(project, kind)));
  row.append(actions);
  return row;
}

function uaGroupRow(group) {
  const row = node('article', 'ua-row ua-group-row');
  const title = node('div', 'git-project-title');
  title.append(node('bdi', '', group.name), node('bdi', 'quiet', group.names.join(' · ')));
  row.append(title);
  if (group.available) row.append(uaAnalysisButton(group, 'group'), uaDashboard(group, group.status === 'new' ? [] : ['group']));
  else row.append(gitSignal(tr('پروژه در دسترس نیست.'), 'problem'));
  const remove = () => uaForm('حذف گروه', [title.cloneNode(true), node('p', '', tr('گروه و تحلیل محلی آن حذف می‌شوند.'))], 'حذف', () => {
    uaAction('remove-group', { id: group.id });
  });
  row.append(gitButton('ویرایش گروه', () => uaGroupForm(group)), gitButton('حذف', remove, false, 'danger-button'));
  return row;
}

function renderUnderstanding() {
  $('ua-install').hidden = ua.ready;
  $('ua-update').hidden = !ua.installed;
  $('ua-install').textContent = tr(ua.installed ? 'تکمیل نصب' : 'نصب Understanding Anything');
  const runtimeStatus = ua.ready ? 'نصب شده' : ua.installed ? 'نصب ناقص است.' : 'برای تحلیل پروژه‌ها ابزار را نصب کنید.';
  $('ua-runtime').textContent = tr(runtimeStatus) + (ua.installed ? ' · ' + ua.installed : '');
  $('ua-count').textContent = fa.format(ua.projects.length);
  $('ua-groups').hidden = !ua.groups.length;
  $('ua-group-list').replaceChildren(...ua.groups.map(uaGroupRow));
  $('ua-projects').replaceChildren(...ua.projects.map(uaProjectRow));
  if (!ua.projects.length) $('ua-projects').append(node('p', 'git-empty quiet', tr('پروژه‌ها را از تب Git Manager اضافه کنید.')));
  uaSelection();
}

$('ua-group').onclick = () => uaGroupForm();
$('ua-refresh').onclick = loadUnderstanding;
$('ua-install').onclick = () => uaAction('install', {});
$('ua-update').onclick = () => uaAction('update-preview', {}, uaUpdateForm);
$('ua-close').onclick = () => uaDialog.close();
$('ua-cancel').onclick = async () => {
  $('ua-cancel').disabled = true;
  try { await uaApi('cancel', {}); }
  catch (error) { uaNotice(error.message, true); }
};
