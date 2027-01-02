const string = { type: 'string' };
const boolean = { type: 'boolean' };
const strings = { type: 'array', items: string, minItems: 1 };
const choice = (...values) => ({ type: 'string', enum: values });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const skill = { project: string, id: string };
const project = { id: string, branch: string };
const analysis = { id: string, kind: choice('code', 'domain', 'knowledge', 'diff', 'figma', 'onboard', 'explain', 'chat', 'group') };
const pushTarget = { repo: string, project: string, skill: string, repoSkill: string };
const query = (path, args) => path + '?' + new URLSearchParams(args);
const skillPath = (id) => '/api/skills/' + encodeURIComponent(id);

export function createTools(request) {
  const tools = new Map();
  function add(name, description, properties, required, invoke, readOnly = false, destructive = false) {
    const inputSchema = { type: 'object', properties, required, additionalProperties: false };
    const annotations = { readOnlyHint: readOnly, destructiveHint: destructive, openWorldHint: !readOnly };
    tools.set(name, { definition: { name, description, inputSchema, annotations }, invoke });
  }
  function get(name, description, path, properties = {}, required = []) {
    add(name, description, properties, required, (args) => request(query(path, args)), true);
  }
  function post(name, description, path, properties = {}, required = [], destructive = false) {
    add(name, description, properties, required, (args) => request(path, args), false, destructive);
  }
  function git(name, description, action, properties, required, destructive = false) {
    add(name, description, properties, required, (args) => request('/api/git/action', { ...args, action }), false, destructive);
  }

  get('list_workspaces', 'List configured Codex workspaces and skill repositories. Use the returned IDs for skill operations.', '/api/bootstrap');
  get('get_settings', 'Read local skill and repository location settings.', '/api/settings');
  post('update_settings', 'Replace local location settings when explicitly requested. Read the current settings before updating. Supply the complete repository list when autoDiscover is false.', '/api/settings',
    { workspace: string, skillDirectory: string, autoDiscover: boolean, repositories: { type: 'array', items: { type: 'object',
      properties: { path: string, skillSource: string }, required: ['path'], additionalProperties: false } } },
    ['workspace', 'skillDirectory', 'autoDiscover'], true);
  get('list_skills', 'List installed Codex skills and effective enabled states.', '/api/skills', { project: string }, ['project']);
  add('get_skill', 'Read metadata and the file list of a skill.', skill, ['project', 'id'],
    ({ id, project }) => request(query(skillPath(id), { project })), true);
  add('read_skill_file', 'Read a skill file, including its revision for safe editing.', { ...skill, name: string }, ['project', 'id', 'name'],
    ({ id, project, name }) => request(query(skillPath(id) + '/file', { project, name })), true);
  post('set_skill_enabled', 'Enable or disable an installed skill when requested.', '/api/toggle', { ...skill, enabled: boolean }, ['project', 'id', 'enabled']);
  post('add_skill', 'Create a new skill locally or in a configured skill repository. Body is Markdown without the front matter.', '/api/skills/add',
    { project: string, name: string, description: string, body: string, repo: string, folder: string }, ['project', 'name', 'description', 'body']);
  post('edit_skill_file', 'Edit an existing editable skill file. Read the current file first to get its revision.', '/api/skills/edit',
    { ...skill, name: string, text: string, revision: string }, ['project', 'id', 'name', 'text', 'revision'], true);
  post('copy_skill_to_repository', 'Copy an installed skill into a configured repository without pushing it.', '/api/skills/copy',
    { ...skill, repo: string, folder: string }, ['project', 'id', 'repo']);
  post('fetch_skill_repositories', 'Fetch remote status for skill repositories, including changes to pull or push.', '/api/repo-status');
  post('sync_skill_repositories', 'Pull the explicitly selected skill repositories and update their installed links.', '/api/sync',
    { repositories: strings }, ['repositories']);
  post('preview_skill_push', 'Preview the branch, files and commits for an explicit skill push. Supply repo and optionally project+skill or repoSkill.', '/api/push/plan',
    pushTarget, ['repo']);
  post('push_skill_repository', 'Commit and push only the reviewed target. Requires the token from preview_skill_push and explicit user authorization.', '/api/push',
    { ...pushTarget, token: string, message: string }, ['repo', 'token'], true);

  get('list_git_projects', 'List registered projects, active branches, dirty status, upstream commits, branches, stashes and current push tokens.', '/api/git/projects');
  post('add_git_project', 'Add an existing local Git repository to the panel by absolute path.', '/api/git/add', { path: string }, ['path']);
  post('add_git_projects_from_folder', 'Recursively register Git working trees in an absolute folder, skipping already registered projects.', '/api/git/add-folder', { path: string }, ['path']);
  post('remove_git_projects', 'Remove selected project IDs from the panel without deleting their local repositories.', '/api/git/remove', { ids: strings }, ['ids'], true);
  git('fetch_git_project', 'Fetch remote branches and status for a registered project.', 'fetch', { id: string }, ['id']);
  git('switch_git_branch', 'Switch a clean project to a known branch ref from list_git_projects.', 'switch', { ...project, ref: string }, ['id', 'branch', 'ref']);
  git('pull_git_project', 'Pull a clean, synchronized branch with fast-forward-only behavior.', 'pull', project, ['id', 'branch']);
  post('pull_git_projects', 'Pull multiple explicitly selected projects. Each must be eligible for pull.', '/api/git/pull',
    { projects: { type: 'array', minItems: 1, items: { type: 'object', properties: project, required: ['id', 'branch'], additionalProperties: false } } }, ['projects']);
  git('push_git_project', 'Commit all current changes if dirty and push to the selected upstream. Requires current project token and explicit user authorization.', 'push',
    { ...project, token: string, message: string, remote: string }, ['id', 'branch', 'token'], true);
  git('stash_git_project', 'Stash pending changes, including untracked files, with an optional name.', 'stash',
    { ...project, name: string }, ['id', 'branch']);
  git('restore_git_stash', 'Restore a selected stash using its ref and hash from the project list.', 'pop',
    { ...project, ref: string, hash: string }, ['id', 'branch', 'ref', 'hash']);

  get('list_understanding_projects', 'List Understanding Anything installation status, project analyses, and groups.', '/api/understanding/projects');
  get('understanding_progress', 'Read analysis progress, elapsed time and estimated remaining time by job ID (or latest active job).', '/api/understanding/progress', { id: string });
  get('list_understanding_jobs', 'List analysis jobs, progress and results.', '/api/understanding/jobs');
  post('install_understanding', 'Install the Understanding Anything runtime when requested.', '/api/understanding/install');
  post('preview_understanding_update', 'Fetch the installed Understanding Anything checkout status and preview incoming commits and local changes.', '/api/understanding/update-preview');
  post('update_understanding', 'Start a background Understanding Anything runtime update using the preview token. Set stash to true only after the user explicitly approves saving local changes in a named stash. Poll understanding_job and understanding_progress.', '/api/mcp/understanding/update',
    { token: string, stash: boolean }, ['token'], true);
  post('save_understanding_group', 'Create or update an analysis group of at least two registered Git projects.', '/api/understanding/group',
    { id: string, name: string, ids: { ...strings, minItems: 2 } }, ['name', 'ids']);
  post('remove_understanding_group', 'Remove an analysis group and its local cached analysis.', '/api/understanding/remove-group', { id: string }, ['id'], true);
  post('start_understanding_analysis', 'Start a background Codex analysis. Results stay local by default. Poll understanding_job and understanding_progress until it completes.', '/api/mcp/understanding/start',
    { ...analysis, input: string, language: choice('fa', 'en') }, ['id', 'kind']);
  get('understanding_job', 'Read a job by ID or the latest MCP-started analysis or runtime update.', '/api/mcp/understanding/job', { id: string });
  post('pause_understanding_analysis', 'Interrupt a running analysis while retaining its context and progress.', '/api/understanding/pause', { id: string }, ['id']);
  post('resume_understanding_analysis', 'Resume a paused analysis in the same live app session.', '/api/understanding/resume', { id: string }, ['id']);
  post('cancel_understanding_analysis', 'Cancel a cancellable analysis by job ID (or latest active job).', '/api/understanding/cancel', { id: string });
  get('read_understanding_result', 'Read saved analysis field names and freshness, or page through a chosen field. Array limits are 1–100 items; text limits are in hundreds of characters.', '/api/mcp/understanding/result',
    { ...analysis, section: string, offset: integer(0, Number.MAX_SAFE_INTEGER), limit: integer(1, 100) }, ['id', 'kind']);
  post('open_understanding_dashboard', 'Start the local interactive viewer for an existing graph and return its local address.', '/api/understanding/dashboard',
    { id: string, kind: choice('code', 'domain', 'knowledge', 'diff', 'figma', 'group') }, ['id', 'kind']);
  post('understanding_publication_decision', 'Keep the analysis local or publish the reviewed files with the preview token. Push only with explicit user authorization and a commit message.', '/api/understanding/decision',
    { token: string, choice: choice('local', 'push'), message: string }, ['token', 'choice'], true);
  return tools;
}
