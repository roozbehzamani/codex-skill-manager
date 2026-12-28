'use strict';

const selectedLanguage = new URLSearchParams(location.search).get('lang') || localStorage.getItem('skill-manager-language');
const language = ['fa', 'en'].includes(selectedLanguage) ? selectedLanguage : navigator.language.startsWith('fa') ? 'fa' : 'en';
const english = language === 'en';
const number = new Intl.NumberFormat(english ? 'en' : 'fa-IR');
const strings = {
  'بخش‌های برنامه': 'App sections', 'مدیریت اسکیل‌ها': 'Skill Manager',
  'وضعیت شاخه‌های راه دور بر اساس آخرین Fetch است.': 'Remote branch status reflects the last fetch.',
  'بازخوانی وضعیت': 'Refresh status', 'افزودن پروژه': 'Add project', 'پروژه‌ها': 'Projects',
  'حذف انتخاب‌شده‌ها': 'Remove selected', 'انتخاب همه پروژه‌ها': 'Select all projects',
  'شاخه فعال': 'Current branch', 'وضعیت Git': 'Git status', 'عملیات': 'Actions',
  'در حال خواندن پروژه‌ها…': 'Loading projects…', 'پروژه‌ای اضافه نشده است.': 'No projects added yet.', 'فهرست پروژه‌ها در دسترس نیست.': 'The project list is unavailable.',
  'انتخاب پروژه': 'Select project', 'انتخاب شاخه': 'Select branch', 'نمایش شاخه‌ها': 'Show branches',
  'جست‌وجوی شاخه…': 'Search branches…', 'شاخه‌ای پیدا نشد.': 'No matching branches.', 'راه دور': 'Remote',
  'عملیات ناتمام Git': 'Git operation in progress', 'همگام': 'Up to date',
  'بدون شاخه بالادستی': 'No upstream', 'دریافت شاخه‌ها و وضعیت راه دور': 'Fetch remote branches and status',
  'بازیابی': 'Restore', 'حذف': 'Remove', 'در حال انجام عملیات…': 'Working…',
  'عملیات Git انجام شد.': 'Git operation completed.', 'مسیر پوشه پروژه': 'Project folder path',
  'پروژه اضافه شد.': 'Project added.', 'تغییر شاخه': 'Switch branch', 'شاخه فعال به شاخه انتخاب‌شده تغییر می‌کند.': 'Switch the working tree to the selected branch.',
  'مقصد Push': 'Push destination', 'تمام تغییرات فعلی پروژه، شامل فایل‌های جدید، در این کامیت ثبت می‌شوند.': 'This commit includes all current project changes, including new files.',
  'کامیت‌های موجود به مقصد ارسال می‌شوند.': 'Existing commits will be pushed to the destination.', 'کامیت و پوش': 'Commit and push',
  'نام Stash (اختیاری)': 'Stash name (optional)', 'ذخیره Stash': 'Save stash',
  'تغییرات ثبت‌نشده و فایل‌های جدید موقتاً در Stash ذخیره می‌شوند.': 'Uncommitted changes and new files will be stashed.',
  'بازیابی Stash': 'Restore stash', 'انتخاب Stash': 'Choose stash',
  'Stash انتخابی بعد از بازیابی موفق از فهرست Stash حذف می‌شود.': 'The selected stash is removed after a successful restore.',
  'حذف پروژه از پنل': 'Remove projects from dashboard',
  'پروژه‌های انتخابی فقط از این پنل حذف می‌شوند. فایل‌ها و مخزن Git روی سیستم باقی می‌مانند.': 'Selected projects are removed from this dashboard. Their files and Git repositories stay on disk.',
  'پروژه از پنل حذف شد.': 'Project removed from the dashboard.', 'Pull انجام شد.': 'Pull completed.',
  'مسیر پروژه باید مطلق باشد.': 'Enter an absolute project path.', 'این پوشه یک پروژه Git معتبر نیست.': 'This folder is not a valid Git working tree.',
  'شاخه فعال تغییر کرده است. وضعیت را بازخوانی کنید.': 'The current branch changed. Refresh status.',
  'ابتدا عملیات ناتمام Git را در پروژه حل کنید.': 'Resolve the unfinished Git operation first.',
  'قبل از Pull تغییرات ثبت‌نشده را Push یا Stash کنید.': 'Push or stash uncommitted changes before pulling.',
  'قبل از Pull کامیت‌های محلی را Push کنید.': 'Push local commits before pulling.',
  'شاخه فعلی مقصد Pull معتبر ندارد.': 'The current branch has no valid pull upstream.',
  'خواندن فهرست پروژه‌های Git ممکن نشد.': 'Could not read the saved Git projects.', 'پروژه انتخاب‌شده پیدا نشد.': 'The selected project was not found.',
  'این پروژه مخزن راه دور ندارد.': 'This project has no remote.', 'دریافت اطلاعات شاخه‌های راه دور انجام نشد.': 'Could not fetch remote branch information.',
  'قبل از تغییر شاخه، تغییرات محلی را ثبت یا Stash کنید.': 'Commit or stash local changes before switching branches.',
  'شاخه انتخاب‌شده پیدا نشد.': 'The selected branch was not found.', 'شاخه محلی با این نام وجود دارد. همان شاخه محلی را انتخاب کنید.': 'A local branch with this name exists. Select that local branch.',
  'تغییر شاخه انجام نشد. وضعیت Git را بررسی کنید.': 'Could not switch branches. Check Git status.',
  'Pull انجام نشد. وضعیت شاخه بالادستی را بررسی کنید.': 'Pull failed. Check the upstream branch.',
  'یک مقصد Push معتبر انتخاب کنید.': 'Choose a valid push destination.', 'شاخه بالادستی تغییر کرده است و Push مستقیم امکان‌پذیر نیست.': 'The upstream has changes and a direct push is blocked.',
  'پیام کامیت را وارد کنید (حداکثر ۵۰۰ نویسه).': 'Enter a commit message (up to 500 characters).', 'ثبت فایل‌ها در Git انجام نشد.': 'Could not stage the project files.',
  'کامیت انجام نشد. وضعیت Git و هویت نویسنده را بررسی کنید.': 'Commit failed. Check Git status and author identity.',
  'تغییراتی برای Stash وجود ندارد.': 'There are no changes to stash.', 'نام Stash باید حداکثر ۱۵۰ نویسه و تک‌خطی باشد.': 'Use a single-line stash name of up to 150 characters.',
  'ذخیره Stash انجام نشد.': 'Could not save stash.', 'بعضی تغییرات بعد از Stash باقی مانده‌اند.': 'Some changes remain after stashing.', 'قبل از بازیابی Stash تغییرات محلی را ثبت یا Stash کنید.': 'Commit or stash local changes before restoring a stash.',
  'Stash انتخاب‌شده پیدا نشد.': 'The selected stash was not found.', 'بازیابی Stash انجام نشد. وضعیت Git و تداخل‌ها را بررسی کنید.': 'Could not restore stash. Check Git status and conflicts.',
  'عملیات Git معتبر نیست.': 'Invalid Git action.', 'این پروژه قبلاً اضافه شده است.': 'This project has already been added.',
  'افزودن اسکیل': 'Add skill', 'ویرایش فایل': 'Edit file', 'پوش اسکیل': 'Push skill', 'نام اسکیل': 'Skill name',
  'توضیح اسکیل': 'Skill description', 'محل ذخیره': 'Save to', 'پوشهٔ سورس در مخزن': 'Source folder in repository',
  'متن فایل': 'File text', 'ذخیره اسکیل': 'Save skill', 'پیش‌نمایش Push': 'Review push', 'پیام کامیت': 'Commit message',
  'پوش': 'Push', 'محلی روی این دستگاه': 'Local on this device', 'اسکیل ذخیره شد.': 'Skill saved.',
  'کپی اسکیل به مخزن': 'Copy skill to repository', 'کپی و مرور Push': 'Copy and review push',
  'اسکیل در مخزن انتخابی کپی می‌شود و نسخه محلی باقی می‌ماند. Push در مرحله بعد تأیید می‌شود.': 'Copies the skill to the selected repository and keeps the local copy. Review the push in the next step.',
  'برای کپی، اسکیل باید پوشهٔ جداگانه داشته باشد.': 'Only skills with their own folder can be copied.',
  'پوشه مقصد باید خارج از مسیر اسکیل باشد.': 'Choose a destination outside the skill folder.',
  'پوشه اسکیل برای کپی از داخل برنامه مناسب نیست.': 'This skill folder cannot be copied from the app.',
  'تغییرات ثبت‌نشده': 'Uncommitted changes', 'بررسی مخزن راه دور ممکن نشد': 'Could not check remote',
  'در حال بررسی Push…': 'Checking push…', 'فایل ذخیره شد.': 'File saved.', 'کامیتی برای پوش وجود ندارد.': 'There are no commits to push.',
  'اسکیل در مخزن ذخیره شد. ساخت لینک نصب انجام نشد.': 'The skill was saved in the repository. The installation link could not be created.',
  'فایل متنی باید حداکثر ۲۵۶ کیلوبایت باشد.': 'The text file must be 256 KB or smaller.',
  'فایل SKILL.md باید در ابتدای فایل YAML معتبر با name و description داشته باشد.': 'SKILL.md needs YAML front matter with name and description.',
  'فایل پس از باز شدن تغییر کرده است. دوباره آن را باز کنید.': 'The file changed after it was opened. Open it again.',
  'پوش فقط برای مخزنی با یک مقصد Push در دسترس است.': 'Push requires a repository with a single push destination.',
  'شاخه بالادستی تغییر کرده است. ابتدا Pull کنید.': 'The upstream branch has changes. Pull first.',
  'تغییرات اسکیل تداخل Git یا مسیر نامعتبر دارد.': 'The skill has Git conflicts or an invalid path.',
  'برای پوش اسکیل، فقط فایل‌های معمولی داخل همان پوشه پشتیبانی می‌شوند.': 'Pushing a skill supports regular files inside its folder.',
  'تعداد فایل‌های تغییرکرده برای پوش از داخل برنامه زیاد است.': 'Too many changed files to push from the app.',
  'این اسکیل در مخزن انتخاب‌شده قابل پوش نیست.': 'This skill cannot be pushed to the selected repository.',
  'ارتباط با مخزن برای بررسی Push ممکن نشد.': 'Could not contact the remote to verify the push.',
  'این اسکیل فقط برای خواندن است.': 'This skill is read-only.',
  'نام اسکیل باید ۱ تا ۶۴ حرف کوچک انگلیسی، عدد یا خط تیره داشته باشد.': 'Use 1–64 lowercase letters, digits, or hyphens for the skill name.',
  'برای اسکیل یک توضیح تا ۱۰۲۴ نویسه وارد کنید.': 'Enter a skill description of up to 1024 characters.',
  'برای اسکیل محلی یک پوشه نصب خارج از Git انتخاب کنید.': 'Choose an installation folder outside Git for a local skill.',
  'اسکیلی با این نام در مقصد وجود دارد.': 'A skill with this name already exists at the destination.',
  'وضعیت Git تغییر کرده است. پیش‌نمایش Push را دوباره باز کنید.': 'Git status changed. Open the push preview again.',
  'یک پیام کامیت تک‌خطی تا ۱۵۰ نویسه وارد کنید.': 'Enter a one-line commit message of up to 150 characters.',
  'کامیت اسکیل انجام نشد. وضعیت Git و هویت نویسنده را بررسی کنید.': 'The skill could not be committed. Check Git status and author identity.',
  'پوش انجام نشد. کامیت‌های محلی را می‌توان دوباره پوش کرد.': 'The push failed. You can retry pushing the local commits.',
  'مدیریت اسکیل‌های Codex': 'Codex Skill Manager', 'کتابخانه اسکیل‌ها': 'Skill library', 'پنل محلی': 'Local dashboard',
  'مدیریت اسکیل‌های': 'Manage', 'اسکیل‌های نصب‌شده، وضعیت فعال بودن و فایل‌های هر اسکیل را یک‌جا ببینید.': 'Browse installed skills, change their status, and view their files.',
  'زبان': 'Language', 'فضای کاری': 'Workspace', 'بازخوانی فهرست': 'Refresh list', 'آمار اسکیل‌ها': 'Skill totals',
  'همه اسکیل‌ها': 'All skills', 'فعال': 'Enabled', 'غیرفعال': 'Disabled', 'مخزن‌های اسکیل': 'Skill repositories',
  'همگام‌سازی مخزن‌ها': 'Sync repositories', 'در حال خواندن مخزن‌ها…': 'Loading repositories…', 'فهرست اسکیل‌ها': 'Skills',
  'جست‌وجوی اسکیل': 'Search skills', 'جست‌وجوی نام یا توضیحات اسکیل…': 'Search skill names and descriptions…', 'فیلتر منبع': 'Filter by source',
  'همه منابع': 'All sources', 'در حال خواندن اسکیل‌ها از Codex…': 'Loading skills from Codex…', 'جزئیات اسکیل': 'Skill details',
  'یک اسکیل را برای دیدن اطلاعات و فایل‌هایش انتخاب کنید.': 'Select a skill to view its details and files.', 'فایل‌های اسکیل': 'Skill files',
  'فایل اسکیل': 'Skill file', 'متن خام': 'Raw text', 'تنظیمات مسیرها': 'Location settings', 'بستن': 'Close',
  'مسیر اسکیل‌ها و مخزن‌های محلی را تنظیم کنید.': 'Set your skill and local repository locations.', 'ذخیره تنظیمات': 'Save settings',
  'تشخیص مخزن از لینک‌های اسکیل': 'Detect repositories from skill links', 'افزودن مخزن': 'Add repository',
  'کاربری': 'User', 'پروژه': 'Project', 'سیستمی': 'System', 'مدیریتی': 'Admin', 'افزونه': 'Plugin', 'محلی': 'Local',
  'شاخه فعال ندارد': 'No active branch', 'مخزن در دسترس نیست': 'Repository unavailable', 'به‌روزرسانی': 'Pull',
  'اسکیل‌ها محلی‌اند. برای همگام‌سازی می‌توانید مخزن اضافه کنید.': 'Local skills are available. Add a repository to enable Git sync.',
  'فهرست اسکیل‌ها در دسترس نیست.': 'The skill list is unavailable.', 'اسکیلی با این فیلتر پیدا نشد.': 'No skills match these filters.',
  'در این فضای کاری اسکیلی پیدا نشد.': 'No skills found in this workspace.', 'منبع': 'Source', 'شناسه': 'ID', 'مسیر': 'Path', 'وابستگی‌ها': 'Dependencies',
  'در حال خواندن فایل‌ها…': 'Loading files…', 'در حال خواندن فایل…': 'Loading file…', 'فایل قابل خواندن در پوشه پیدا نشد.': 'No readable files found.',
  'در حال دریافت تغییرات Git و بررسی نصب اسکیل‌ها…': 'Pulling changes and checking skill links…',
  'اطلاعات مخزن‌ها در دسترس نیست.': 'Repository information is unavailable.', 'فضای کاری پیش‌فرض': 'Default workspace', 'پوشه نصب اسکیل‌ها': 'Installed skills folder',
  'انتخاب پوشه': 'Choose folder', 'پوشه کلون مخزن': 'Local repository checkout', 'پوشه سورس اسکیل در مخزن (اختیاری)': 'Skill source folder in the repo (optional)',
  'حذف از فهرست': 'Remove from list', 'باز کردن پنجره انتخاب پوشه ممکن نشد.': 'The folder picker could not be opened.',
  'دریافت پاسخ از پنل ممکن نشد.': 'Could not read the response from the app.', 'آپدیت برنامه': 'App update', 'آپدیت آماده است': 'Update available',
  'بررسی نسخه جدید': 'Check for updates', 'دانلود آپدیت': 'Download update', 'نصب و راه‌اندازی مجدد': 'Install and restart',
  'در حال بررسی نسخه جدید…': 'Checking for updates…', 'برنامه به‌روز است.': 'The app is up to date.',
  'به‌روزرسانی برای این نسخه نصبی پیکربندی نشده است.': 'Updates are unavailable for this build.',
  'بررسی یا دانلود آپدیت ممکن نشد.': 'Could not check for or download an update.',
  'اندازه درخواست بیش از حد مجاز است.': 'The request is too large.', 'ساختار درخواست معتبر نیست.': 'The request payload is invalid.',
  'آدرس پنل معتبر نیست.': 'Invalid app address.', 'نشست دسکتاپ معتبر نیست.': 'Invalid desktop session.', 'مبدأ درخواست معتبر نیست.': 'Invalid request origin.',
  'مبدأ یا نوع درخواست معتبر نیست.': 'Invalid request origin or content type.', 'مسیر درخواست پیدا نشد.': 'The requested endpoint was not found.',
  'خواندن داده‌های محلی یا تکمیل عملیات ممکن نشد.': 'Could not read local data or complete the operation.',
  'برای هر پوشه یک مسیر مطلق وارد کنید.': 'Enter an absolute path for each folder.', 'فهرست مخزن‌ها معتبر نیست.': 'The repository list is invalid.',
  'برای هر مخزن یک مسیر مطلق وارد کنید.': 'Enter an absolute path for each repository.', 'این مخزن بیشتر از یک بار وارد شده است.': 'This repository is listed more than once.',
  'عملیات دیگری در حال انجام است.': 'Another operation is already running.', 'ساختار فایل settings.local.json معتبر نیست.': 'The local settings file is invalid.',
  'پوشه نصب اسکیل‌ها در دسترس نیست. مسیر آن را در settings.local.json تنظیم کنید.': 'The installed skills folder is unavailable. Check its path in settings.',
  'پوشه سورس اسکیل باید داخل مخزن باشد.': 'The skill source folder must be inside its repository.',
  'فهرست اسکیل‌های مخزن مشترک نام یا مسیر نامعتبر دارد.': 'The skill registry has an invalid name or path.',
  'مخزن یا شاخه فعال در دسترس نیست.': 'The repository or its active branch is unavailable.',
  'این مخزن تغییرات ثبت‌نشده در فایل‌های تحت Git دارد.': 'This repository has uncommitted changes to tracked files.',
  'برای شاخه فعلی مخزن، شاخه بالادستی تنظیم نشده است.': 'The current branch has no upstream branch.',
  'مهلت به‌روزرسانی Git تمام شد.': 'Git pull timed out.', 'تغییرات محلی و شاخه بالادستی با یک به‌روزرسانی مستقیم قابل ادغام نیستند.': 'The local and upstream branches cannot be fast-forwarded.',
  'Git اجازه دریافت مخزن را ندارد. دسترسی GitHub را بررسی کنید.': 'Git could not authenticate. Check your remote credentials.',
  'دریافت تغییرات از Git انجام نشد. اتصال و شاخه بالادستی را بررسی کنید.': 'Git pull failed. Check your connection and upstream branch.',
  'مسیر فضای کاری یک پوشه معتبر نیست.': 'The workspace must be an existing directory.', 'فضای کاری پیدا نشد.': 'Workspace not found.',
  'Codex فهرست اسکیل‌ها را برای این فضا برنگرداند.': 'Codex did not return a skill list for this workspace.',
  'اسکیل پیدا نشد. فهرست را دوباره بخوانید.': 'Skill not found. Refresh the list.', 'مسیر فایل معتبر نیست.': 'Invalid file path.',
  'فایل در پوشه اسکیل پیدا نشد.': 'The file was not found in the skill directory.', 'این مسیر یک فایل نیست.': 'This path is not a file.',
  'حجم فایل از ۲ مگابایت بیشتر است.': 'This file is larger than 2 MB.', 'پیش‌نمایش برای فایل‌های متنی UTF-8 در دسترس است.': 'Preview supports UTF-8 text files.',
  'وضعیت اسکیل معتبر نیست.': 'Invalid skill status.', 'وضعیت مؤثر Codex به مقدار درخواستی تغییر نکرد.': 'Codex did not apply the requested status.',
  'مخزن انتخاب‌شده معتبر نیست.': 'Invalid repository selection.', 'بررسی مخزن یا اجرای Git ممکن نشد.': 'Could not inspect the repository or run Git.',
  'بررسی لینک‌های نصب یا فهرست اسکیل‌های مخزن ممکن نشد.': 'Could not check the skill links or registry.',
  'اجرای Codex ممکن نشد. مسیر نصب Codex را در PATH بررسی کنید.': 'Could not start Codex. Check that Codex CLI is on PATH.',
  'ارتباط با Codex پیش از دریافت پاسخ بسته شد.': 'Codex disconnected before responding.', 'ارسال درخواست به Codex ممکن نشد.': 'Could not send the request to Codex.',
  'مهلت پاسخ‌گویی Codex تمام شد.': 'Codex did not respond in time.',
};

function tr(value) {
  if (!english) return value;
  if (strings[value]) return strings[value];
  const skill = value.match(/^مسیر ثبت‌شده برای اسکیل «(.+)» معتبر نیست\.$/);
  if (skill) return `The registered path for skill ${skill[1]} is invalid.`;
  const request = value.match(/^درخواست (skills\/\S+) در Codex ناموفق بود \(کد ([-\d]+)\)\.$/);
  if (request) return `Codex ${request[1]} failed (code ${request[2]}).`;
  return value;
}

function translatePage() {
  document.documentElement.lang = language;
  document.documentElement.dir = english ? 'ltr' : 'rtl';
  document.getElementById('language').value = language;
  document.querySelector('.brand').href = `/?lang=${language}`;
  if (!english) return;
  document.title = tr(document.title);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let part = walker.nextNode(); part; part = walker.nextNode()) {
    const value = part.data.trim();
    if (value && strings[value]) part.data = part.data.replace(value, strings[value]);
  }
  document.querySelectorAll('[aria-label], [placeholder], [title]').forEach((element) => {
    for (const attr of ['aria-label', 'placeholder', 'title']) {
      if (element.hasAttribute(attr)) element.setAttribute(attr, tr(element.getAttribute(attr)));
    }
  });
  document.querySelector('#title bdi').textContent = 'Codex skills';
}

translatePage();
