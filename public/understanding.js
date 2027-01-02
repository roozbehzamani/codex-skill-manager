'use strict';

const ua = { projects: [], groups: [], jobs: [], selected: new Set(), installed: null, ready: false };
const uaLabels = {
  code: 'کد', domain: 'دامنه', knowledge: 'دانش', diff: 'تغییرات', figma: 'فیگما',
  onboard: 'راهنمای ورود', explain: 'توضیح کد', chat: 'گفت‌وگو', group: 'تحلیل گروه',
};
const uaStatus = { new: 'ساخت', stale: 'نیاز به آپدیت', ready: 'به‌روز', check: 'بررسی نسخه' };
const uaGraphs = ['code', 'domain', 'knowledge', 'diff', 'figma'];
const uaApi = (action, body) => api('/api/understanding/' + action, body);
const uaDialog = $('ua-dialog');
const uaResultsDialog = $('ua-results');
const uaResultSeen = new Set();
const uaResultRows = new Map();
const uaReviewed = new Set();
let uaDecisionQueue = Promise.resolve();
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
  for (const control of [$('ua-refresh'), $('ua-install'), $('ua-update')]) {
    control.disabled = busy;
  }
  $('ua-projects').inert = $('ua-groups').inert = busy;
  $('ua-progress').hidden = !busy;
  uaSyncJobControls();
  uaSelection();
}

async function uaAction(action, body, done, failed) {
  if (state.uaBusy) return;
  uaBusy(true);
  uaNotice('');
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
      const progress = await uaApi('progress?maintenance=1');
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

function uaResultRow(job) {
  const { decision, text, fresh } = job.result;
  const row = node('article', 'ua-result-row');
  const heading = node('div', 'ua-progress-heading');
  const title = node('strong');
  title.append(node('bdi', '', job.name), document.createTextNode(' · ' + tr(uaLabels[job.kind])));
  heading.append(title, gitSignal(tr(fresh ? 'تحلیل به‌روز است.' : 'تکمیل شد')));
  row.append(heading);
  const details = node('details', 'ua-result-details');
  details.append(node('summary', '', tr('جزئیات نتیجه')));
  if (text) {
    const output = node('pre', 'ua-output', text);
    output.dir = 'auto';
    details.append(output);
  }
  if (decision) {
    details.append(node('p', 'quiet', tr('این خروجی فقط در پروفایل برنامه ذخیره شده است. برای انتشار، فایل‌های زیر را در همین مخزن کامیت و پوش کنید.')));
    const list = node('ul', 'push-list');
    list.dir = 'ltr';
    list.append(...decision.files.map((file) => node('li', '', file)));
    details.append(list);
    if (decision.destination) row.append(node('bdi', 'git-dialog-target', decision.destination));
  }
  if (text || decision) row.append(details);
  const message = uaInput('docs: update Understanding Anything ' + job.kind);
  message.maxLength = 500;
  if (decision?.canPush) row.append(gitField('پیام کامیت', message));
  else if (decision) row.append(node('p', 'quiet', tr('برای پوش، شاخه باید با مقصد راه دور همگام باشد.')));
  const failure = node('p', 'settings-error');
  failure.hidden = true;
  failure.setAttribute('role', 'alert');
  const controls = node('div', 'ua-result-actions');
  const local = node('button', 'button', tr('فقط محلی'));
  const push = node('button', 'button primary', tr('کامیت و پوش'));
  local.type = push.type = 'button';
  push.disabled = !decision?.canPush;
  local.onclick = () => resolve('local');
  push.onclick = () => resolve('push');
  controls.append(local, push);
  row.append(failure, controls);

  async function resolve(choice) {
    if (choice === 'push' && !message.reportValidity()) return;
    const clicked = choice === 'push' ? push : local;
    const label = clicked.textContent;
    clicked.textContent = tr('در حال انجام عملیات…');
    local.disabled = push.disabled = message.disabled = true;
    failure.hidden = true;
    try {
      const request = uaDecisionQueue.then(() => decision
        ? uaApi('decision', { choice, token: decision.token, message: message.value })
        : uaApi('review', { id: job.id }));
      uaDecisionQueue = request.catch(() => {});
      await request;
      uaReviewed.add(job.id);
      ua.jobs = ua.jobs.map((item) => item.id === job.id ? { ...item, reviewed: true } : item);
      uaNotice(choice === 'push' ? 'خروجی تحلیل پوش شد.' : 'تحلیل در پروفایل محلی ذخیره شد.');
      renderUaJobs();
      await pollUaJobs();
    } catch (error) {
      failure.textContent = error.message;
      failure.hidden = false;
    } finally {
      clicked.textContent = label;
      local.disabled = message.disabled = false;
      push.disabled = !decision?.canPush;
    }
  }
  return row;
}

function uaUnreviewed(job) {
  return job.status === 'completed' && !job.reviewed && !uaReviewed.has(job.id);
}

function syncUaResults(forceOpen = false) {
  const pending = ua.jobs.filter(uaUnreviewed).reverse();
  const ids = new Set(pending.map((job) => job.id));
  for (const [id, row] of uaResultRows) {
    if (!ids.has(id)) {
      row.remove();
      uaResultRows.delete(id);
    }
  }
  for (const job of pending) {
    if (uaResultRows.has(job.id)) continue;
    const row = uaResultRow(job);
    uaResultRows.set(job.id, row);
    $('ua-results-list').append(row);
  }
  $('ua-open-results').hidden = !pending.length;
  $('ua-open-results').textContent = tr('تحلیل‌های تکمیل‌شده') + ' (' + fa.format(pending.length) + ')';
  if (!pending.length) {
    if (uaResultsDialog.open) uaResultsDialog.close();
    return;
  }
  const newResult = pending.some((job) => !uaResultSeen.has(job.id));
  if (!uaResultsDialog.open && (forceOpen || newResult) && !document.querySelector('dialog[open]')) {
    uaResultsDialog.showModal();
  }
  if (uaResultsDialog.open) pending.forEach((job) => uaResultSeen.add(job.id));
}

function uaViewResult(job) {
  if (uaUnreviewed(job)) {
    syncUaResults(true);
    return;
  }
  const project = [...ua.projects, ...ua.groups].find((item) => item.id === job.targetId) || { name: job.name };
  const content = [projectLine(project), node('p', '', tr(job.result.fresh ? 'تحلیل به‌روز است.' : 'تکمیل شد'))];
  if (job.result.text) {
    const text = node('pre', 'ua-output', job.result.text);
    text.dir = 'auto';
    content.push(text);
  }
  uaForm(uaLabels[job.kind], content, '');
}

function uaRun(project, kind) {
  const run = async (input) => {
    try {
      const job = await uaApi('start', { id: project.id, kind, language, input });
      ua.jobs = [job, ...ua.jobs.filter((item) => item.id !== job.id)];
      renderUaJobs();
      $('ua-jobs').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (error) { uaNotice(error.message, true); }
  };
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
  button.dataset.uaTarget = project.id;
  button.dataset.uaKind = kind;
  button.dataset.uaAction = action;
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
  uaSyncJobControls();
}

const uaJobStatuses = {
  running: 'در حال اجرا', pausing: 'در حال توقف موقت…', paused: 'متوقف موقت', cancelling: 'در حال لغو تحلیل…',
  completed: 'تکمیل شد', failed: 'ناموفق', cancelled: 'تحلیل لغو شد.',
};
const uaJobActive = (job) => ['running', 'pausing', 'paused', 'cancelling'].includes(job.status);

function uaSyncJobControls() {
  const active = ua.jobs.filter(uaJobActive);
  state.uaJobsActive = active.length > 0;
  $('understanding-tab').textContent = 'Understanding Anything' + (active.length ? ` (${fa.format(active.length)})` : '');
  $('ua-install').disabled = $('ua-update').disabled = state.uaBusy || state.uaJobsActive;
  for (const button of document.querySelectorAll('[data-ua-target]')) {
    const { uaTarget, uaKind, uaAction } = button.dataset;
    const job = active.find((item) => item.targetId === uaTarget && (item.kind === uaKind ||
      ['code', 'diff'].includes(item.kind) && ['code', 'diff'].includes(uaKind)));
    button.disabled = !ua.ready || Boolean(job);
    button.querySelector('.ua-state').textContent = job ? tr(uaJobStatuses[job.status]) : uaAction;
  }
}

async function uaJobAction(action, job) {
  try {
    const result = await uaApi(action, { id: job.id });
    if (result.status) ua.jobs = ua.jobs.map((item) => item.id === job.id ? result : item);
    renderUaJobs();
    await pollUaJobs();
  } catch (error) { uaNotice(error.message, true); }
}

function uaJobRow(job) {
  const row = node('article', 'ua-job-row');
  const main = node('div', 'ua-progress-main');
  const heading = node('div', 'ua-progress-heading');
  const title = node('strong');
  title.append(node('bdi', '', job.name), document.createTextNode(' · ' + tr(uaLabels[job.kind])));
  const status = gitSignal(tr(uaJobStatuses[job.status]), job.status === 'failed' ? 'problem' : '');
  heading.append(title, status);
  const bar = node('progress', 'ua-job-bar');
  bar.max = 100;
  bar.value = job.percentage;
  bar.setAttribute('aria-label', tr('پیشرفت تقریبی تحلیل'));
  const metrics = node('div', 'ua-progress-metrics');
  metrics.append(uaProgressMetric('پیشرفت تقریبی', uaPercent.format(job.percentage / 100)),
    uaProgressMetric('زمان سپری‌شده', uaDuration(job.elapsedSeconds)));
  if (job.batch) {
    metrics.append(uaProgressMetric('دسته‌های انجام‌شده', fa.format(job.batch.completed) + ' / ' + fa.format(job.batch.total)));
    if (job.batch.filesTotal) metrics.append(uaProgressMetric('فایل‌های تحلیل‌شده', fa.format(job.batch.filesCompleted) + ' / ' + fa.format(job.batch.filesTotal)));
  } else if (Number.isFinite(job.fileCount)) metrics.append(uaProgressMetric('فایل‌های پروژه', fa.format(job.fileCount)));
  if (Number.isFinite(job.codexSteps)) metrics.append(uaProgressMetric('بررسی‌های Codex', fa.format(job.codexSteps)));
  if (job.codexPlan) metrics.append(uaProgressMetric('گام‌های انجام‌شدهٔ Codex', fa.format(job.codexPlan.completed) + ' / ' + fa.format(job.codexPlan.total)));
  if (Number.isFinite(job.remainingSeconds)) metrics.append(uaProgressMetric('زمان تقریبی باقی‌ماندهٔ Codex', uaDuration(job.remainingSeconds)));
  else if (job.status === 'running') metrics.append(node('span', '', tr('زمان باقی‌مانده هنوز قابل تخمین نیست.')));
  const message = job.error || (job.status === 'running' && job.message) || uaJobStatuses[job.status];
  main.append(heading, node('span', 'quiet', tr(message)), bar, metrics);
  const controls = node('div', 'ua-job-controls');
  const control = (action, label, disabled = false) => {
    const button = gitButton(label, () => uaJobAction(action, job), disabled);
    button.dataset.jobControl = job.id + ':' + action;
    controls.append(button);
  };
  if (job.status === 'paused') control('resume', 'ادامه تحلیل');
  else if (['running', 'pausing'].includes(job.status)) control('pause', 'توقف موقت', job.status === 'pausing' || !job.cancellable);
  if (uaJobActive(job)) control('cancel', 'لغو تحلیل', !job.cancellable);
  if (job.status === 'completed') {
    const button = gitButton(uaUnreviewed(job) && job.result.decision ? 'بررسی نتیجه و انتشار' : 'مشاهده نتیجه', () => uaViewResult(job));
    button.dataset.jobControl = job.id + ':result';
    controls.append(button);
  }
  if (!uaJobActive(job)) {
    const dismiss = node('button', 'button ua-dismiss', '×');
    dismiss.type = 'button';
    dismiss.title = tr('حذف از فهرست کارها');
    dismiss.setAttribute('aria-label', dismiss.title);
    dismiss.dataset.jobControl = job.id + ':dismiss';
    dismiss.onclick = () => uaJobAction('dismiss', job);
    controls.append(dismiss);
  }
  row.append(main, controls);
  return row;
}

function renderUaJobs() {
  const focused = document.activeElement?.dataset.jobControl;
  const visible = ua.jobs.filter((job) => !job.dismissed);
  $('ua-jobs').hidden = !visible.length;
  $('ua-job-count').textContent = fa.format(ua.jobs.filter(uaJobActive).length);
  $('ua-job-list').replaceChildren(...visible.map(uaJobRow));
  if (focused) [...$('ua-job-list').querySelectorAll('[data-job-control]')].find((button) => button.dataset.jobControl === focused)?.focus({ preventScroll: true });
  uaSyncJobControls();
  syncUaResults();
}

let uaPolling = false;
let uaRefreshNeeded = false;
async function pollUaJobs() {
  if (uaPolling) return;
  uaPolling = true;
  try {
    const jobs = await uaApi('jobs');
    if (jobs.some((job) => job.status === 'completed' && !ua.jobs.some((previous) => previous.id === job.id && previous.status === 'completed'))) uaRefreshNeeded = true;
    ua.jobs = jobs;
    renderUaJobs();
    if (!$('understanding-panel').hidden && uaRefreshNeeded && !state.uaBusy) {
      uaRefreshNeeded = false;
      await refreshUnderstanding();
    }
  } catch { /* Retry on the next poll. */ }
  finally { uaPolling = false; }
}

$('ua-group').onclick = () => uaGroupForm();
$('ua-refresh').onclick = loadUnderstanding;
$('ua-install').onclick = () => uaAction('install', {});
$('ua-update').onclick = () => uaAction('update-preview', {}, uaUpdateForm);
$('ua-close').onclick = () => uaDialog.close();
$('ua-results-close').onclick = () => uaResultsDialog.close();
$('ua-open-results').onclick = () => syncUaResults(true);
setInterval(pollUaJobs, 1000);
pollUaJobs();
