# Codex Skill Manager

Codex Skill Manager is a Windows desktop app for managing Codex skills, working with Git repositories, and exploring code with Understanding Anything. It supports English and Persian, including right-to-left layout, bundled Vazirmatn fonts, and light, dark, and system themes.

| Tab | What you can do |
| --- | --- |
| **Skill Manager** | Browse, edit, and enable skills. Keep them local or sync them with one or more Git repositories. |
| **Git Manager** | Check branch status, switch branches, stash changes, and pull or push from the projects you add. |
| **Understanding Anything** | Analyze a project with Codex, map dependencies across repositories, and open interactive dashboards. |

## Install on Windows

1. Install Codex CLI and verify that `codex --version` works in a terminal. Install Git for repository management and project analysis. [Codex CLI installation](https://developers.openai.com/codex/cli/)
2. Download `Codex-Skill-Manager-Setup-<version>-x64.exe` and run it. The installer includes Electron, so you only need the setup file. [Latest release](https://github.com/roozbehzamani/codex-skill-manager/releases/latest)
3. Open **Codex Skill Manager** from the Start menu. The main window opens maximized, with the Windows taskbar and window controls accessible.
4. Open **Location settings** and choose your workspace. For local skills only, turn off repository discovery and leave the repository list empty. For shared and personal skills, add each local checkout and its skill source folder.

The Windows installer is unsigned, so Windows may show a SmartScreen prompt. Settings are stored in your user profile and are available when you install a newer build over the existing version.

Use the theme selector in the top bar to choose **System**, **Light**, or **Dark**. Changes take effect immediately and the app remembers your choice. The external Understanding Anything dashboard has its own appearance settings.

## Control the app with Codex (MCP)

1. Open the desktop app and select **MCP** in the top bar.
2. Select **Connect to Codex** to register the local `codex-skill-manager` MCP server with the Codex CLI. No API key or additional Node.js installation is needed for the installed app.
3. Start a new Codex session so it can discover the tools. Keep the desktop app running while using MCP.

The server uses the active desktop profile and the same local operations as the panel. You can ask Codex to:

- List skills, inspect their files, enable or disable them, and create or edit skills with revision checks.
- Check configured skill repositories, synchronize selected repositories, or preview and push reviewed changes.
- Inspect Git project statuses, branches and stashes, add or remove projects, switch branches, pull, stash, restore, and push reviewed changes.
- Manage Understanding Anything groups and installation, start, pause, resume or cancel analyses, check progress, and read saved results without opening the graphical dashboard.

Long-running analyses start in the background. Use `list_understanding_jobs`, `understanding_job` and `understanding_progress` to track jobs by ID. Use `pause_understanding_analysis` and `resume_understanding_analysis` to control a specific job. Results are saved locally by default. Publication requires the separate publication decision tool and a valid preview token. Git push tools also require the current preview or project token.

To verify registration, run `codex mcp get codex-skill-manager`. If you reinstall the app at a different location, use **Connect to Codex** again to update the command. The connection runs locally over MCP stdio and authenticated loopback HTTP. Each desktop session uses a fresh key stored only in the local app profile.

## Update the app

The Windows release checks for updates at startup and every 30 minutes. To update manually, open **App update**, select **Check for updates**, then **Download update**. When the download finishes, select **Install and restart**. Your settings, project list, and local analyses stay in your user profile.

## Manage skills

- **Find a skill.** Search by name or description, or filter by source and enabled status. Select a skill to inspect its installation path and browse Markdown and UTF-8 files.
- **Enable or disable a skill.** The switch writes to Codex's skill configuration. An open Codex session may need to refresh its skill list or restart to pick up the change.
- **Create a skill.** Use **Add skill** to generate `SKILL.md` locally or in a configured checkout. Choose an existing source directory when creating the skill in a repository.
- **Edit a skill.** Use **Edit file** on user and project skill text files up to 256 KB. System and plugin skills are read-only. A `SKILL.md` file needs YAML front matter containing `name` and `description`.

## Synchronize repositories

Use **Location settings** to add local Git checkouts manually or let the app discover checkouts from existing symbolic links and junctions in your global skill directories. Each checkout uses the upstream configured for its current branch and the credentials already configured for Git.

| Repository signal | Meaning |
| --- | --- |
| **Pull ↓** | The upstream branch has commits the local branch has yet to receive. |
| **Push ↑** | The local branch has commits ready to send. |
| **Push · Uncommitted changes** | The working tree contains changes that still need a commit. |

The app fetches upstream status on startup and refresh. **Pull** uses fast-forward-only updates. Existing links reflect refreshed files in the checkout. If you configure a relative source folder such as `skills`, Pull also links new immediate child folders containing `SKILL.md` into the installation directory. A compatible `skill-registry.json` can supply shared skill entries as well. Existing files are preserved if a link conflicts.

To send changes, use **Push** on the repository card for existing commits, or **Push skill** to review and commit changed files from one skill. The preview shows the target branch, the files to commit, and outgoing commits. Unrelated staged changes stay staged. For a local skill, use **Copy skill to repository** to keep the local copy and review the repository copy before pushing.

## Git Manager

Open the **Git Manager** tab and add existing local Git checkouts using their folder paths. The tab remembers your projects in your local profile. Each project shows its current branch, uncommitted files, incoming and outgoing commits, and saved stashes. Remote status reflects the last fetch. Use **Fetch** to retrieve remote branch information explicitly, or **Refresh status** to inspect local state.

Use **Add from parent folder** to recursively discover and register individual Git working trees, including linked worktrees and nested repositories. Existing registrations are skipped.

- Search and select a local or remote branch in the branch picker, then confirm the switch.
- **Pull** is available for a clean branch with no outgoing commits and a valid upstream. Select multiple projects to pull them in one operation.
- **Push** shows the destination and pending files. Enter a commit message to commit all current changes and push them, or send existing local commits.
- **Stash** saves pending changes with an optional name, including untracked files. **Restore** reapplies a chosen stash.
- Remove individual or selected projects from the dashboard without deleting their local repositories.

## Understanding Anything

Add repositories in **Git Manager**, then open **Understanding Anything**. The tab uses the same project list and detects an existing installation. If the tools are missing, select **Install Understanding Anything**. This requires Git, Node.js 22 or later, and npm on PATH. Sign in to Codex CLI before running an analysis. [Understanding Anything project](https://github.com/Egonex-AI/Understand-Anything)

For an existing Git-based installation, select **Update Understanding Anything** to fetch its upstream and review incoming commits. The update uses a fast-forward-only merge and rebuilds the runtime dependencies. If local changes exist, you can explicitly choose **Stash and update** to save them in a named Git stash for later review or restoration. The local analysis cache stays available. The same update workflow is available through MCP.

### Choose an analysis

| Action | Result |
| --- | --- |
| **Code** | A map of files, symbols, imports, and dependencies. |
| **Domain** | Business rules, entities, and workflows traced through the source. |
| **Knowledge** | A topic map based on documentation, wiki pages, or code. |
| **Diff** | Changed files and affected components on the current branch. The app builds a code graph first if needed. |
| **Figma** | A design graph from a file link or key. Set `FIGMA_TOKEN` before starting the app. |
| **Onboard** | A guide to the architecture, entry points, and important files. |
| **Explain** and **Chat** | An explanation of a file or symbol, or an answer to a project question. |

Each action shows whether the result needs to be created or updated. The app reuses current results for unchanged sources. For Figma, it checks the remote file version. The **Analysis jobs** list shows each job's stage, estimated percentage, and elapsed time. Code analysis also shows completed files and batches. A remaining-time estimate appears when enough batch timing data is available.

- Start multiple independent analyses and continue using Skills or Git Manager while they run.
- Select **Pause** to interrupt the current Codex turn and retain the live conversation and completed batches. Local scanning steps pause at a checkpoint. Select **Resume** to continue when ready.
- Keep the desktop app running while an analysis is paused. Paused jobs currently live in the active app session, so closing the app or restarting the computer ends unfinished jobs.
- Select **Cancel analysis** to end a job. Completed analyses appear automatically in a shared results dialog with separate local and publication actions. Additional completions join the dialog as they finish. Close it to review later or dismiss a finished job from the progress list. Analysis results stay local until publication is explicitly requested.

### Explore projects and groups

Choose a graph type and select **Dashboard** to open the interactive viewer. To map dependencies across services, select at least two projects, choose **Create group**, and run **Group analysis**. The group dashboard shows each repository and the connections Codex found in the source.

### Keep results local or publish them

**Local only** saves the analysis in the app profile outside the checkout, so the new files stay out of Git changes. Closing the publication dialog keeps the result local. Group maps and answers always stay local.

**Commit and push** shows the destination and files before publishing. Enter a commit message and confirm to send the listed files to the current branch's upstream. The branch must be synchronized with the remote.

## Windows builds and releases

Every push to `main` runs the [Windows installer workflow](.github/workflows/release.yml). The resulting `windows-installer` artifact contains the setup `.exe` and update metadata. If the repository is private, people with repository access can download the artifact and run the installer to upgrade.

For public repositories, the workflow publishes the installer, blockmap, and `latest.yml` to GitHub Releases. The installed app uses this public update feed without a GitHub token.

## Develop locally

Use Windows with Node.js 22.12 or later, Codex CLI, and Git. From the repository root, install the dependencies and launch the desktop app.

```powershell
npm ci
npm start
```

Run `npm run dist` to build an unsigned setup executable in `dist/` for local distribution. This build has no update feed. Run `npm test` to exercise skill editing, Git operations, and analysis storage, progress, and cancellation against temporary profiles and fixture repositories.

For the browser interface, run `node server.mjs --open` or launch [Start.cmd](Start.cmd). Copy [settings.example.json](settings.example.json) to `settings.local.json` to customize the browser instance. Set `repositories` to `[]` for local-only usage. Keep machine-specific paths in that local file.

## Maintainer notes

- Start the installer workflow manually from **Actions** if you need a build without making a source change. GitHub Actions uses the repository identity for the update feed and the run number as the patch version.
- To produce an update-enabled installer locally, set `GITHUB_REPOSITORY` to the app repository's `owner/name`, set `GITHUB_RUN_NUMBER` to `0` for an initial build, and run `npm run dist:release`. Versions installed before update support was added need one manual upgrade.
- On a personal GitHub repository, the owner can run [protect-main.ps1](scripts/protect-main.ps1) to restrict updates to `main` to repository administrators. For owner-only pushes, keep the owner as the sole administrator. Private-repository rulesets require a supported paid plan.
