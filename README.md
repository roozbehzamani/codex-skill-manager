# Codex Skill Manager

Codex Skill Manager is a Windows desktop app for browsing, creating, and editing Codex skills. It shows which skills Codex has enabled and can synchronize skills backed by local Git checkouts. The interface is available in English and Persian, with right-to-left layout and bundled Vazirmatn fonts.

## Install on Windows

1. Install Codex CLI and make sure `codex --version` runs in a terminal. Install Git if you plan to synchronize repositories. [Codex CLI installation](https://developers.openai.com/codex/cli/)
2. Download the Windows x64 setup `.exe` from **Releases**, or open the latest successful **Build Windows installer** run under **Actions**, download `windows-installer`, and extract the setup `.exe` from the ZIP.
3. Run the installer and open **Codex Skill Manager** from the Start menu. The installer includes its desktop runtime.
4. Open **Location settings** and choose your workspace. For a local-only setup, turn off repository discovery and leave the repository list empty.

The Windows installer is unsigned, so Windows may show a SmartScreen prompt. Settings are stored in your user profile and are available when you install a newer build over the existing version.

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

- Search and select a local or remote branch in the branch picker, then confirm the switch.
- **Pull** is available for a clean branch with no outgoing commits and a valid upstream. Select multiple projects to pull them in one operation.
- **Push** shows the destination and pending files. Enter a commit message to commit all current changes and push them, or send existing local commits.
- **Stash** saves pending changes with an optional name, including untracked files. **Restore** reapplies a chosen stash.
- Remove individual or selected projects from the dashboard without deleting their local repositories.

## Understanding Anything

Add repositories in **Git Manager**, then open **Understanding Anything**. The tab detects an existing installation. To install the tools from [Understand Anything](https://github.com/Egonex-AI/Understand-Anything), use **Install Understanding Anything** with Git, Node.js 22 or later, and npm on PATH. Sign in to Codex CLI before running an analysis.

- Select **Code**, **Domain**, **Knowledge**, **Diff**, or **Figma** to create or refresh a graph. Diff uses the code graph (building it if necessary) and the current branch's changes. Figma requires a file link or key and the environment variable `FIGMA_TOKEN`.
- Follow estimated progress, elapsed time, and completed file batches while an analysis runs. Time remaining is estimated from completed Codex batches when enough timing data is available.
- Use **Onboard** for a guide, **Explain** for a file or symbol, or **Chat** for a question. Codex reads the selected project when you request an analysis. The app reuses matching results for unchanged sources.
- Select two or more projects and choose **Create group** to map service dependencies across repositories. Open **Dashboard** to explore a project graph or the group map in the installed Understanding Anything viewer.
- **Local only** stores the result in the app profile outside the checkout. Closing the publication dialog has the same effect. Group maps and answers stay local. **Commit and push** publishes the listed files to the current branch's upstream after confirmation. The branch must be synchronized with the remote.

## Builds and app updates

Every push to `main` runs the [Windows installer workflow](.github/workflows/release.yml). The resulting `windows-installer` artifact contains the setup `.exe` and update metadata. If the repository is private, people with repository access can download the artifact and run the installer to upgrade.

Installers built with an update feed check for releases when the app opens and periodically while it runs. The **App update** dialog lets you download a newer release and choose when to install it. The workflow publishes to GitHub Releases when the repository is public. Token-free in-app updates use that public feed.

## Develop locally

Use Windows with Node.js 22.12 or later, Codex CLI, and Git. From the repository root, install the dependencies and launch the desktop app.

```powershell
npm ci
npm start
```

Run `npm run dist` to build an unsigned setup executable in `dist/` for local distribution. This build has no update feed. Run `npm test` to exercise the Codex, editing, and Git workflows against temporary profiles and fixture repositories.

For the browser interface, run `node server.mjs --open` or launch [Start.cmd](Start.cmd). Copy [settings.example.json](settings.example.json) to `settings.local.json` to customize the browser instance. Set `repositories` to `[]` for local-only usage. Keep machine-specific paths in that local file.

## Maintainer notes

- Start the installer workflow manually from **Actions** if you need a build without making a source change. GitHub Actions uses the repository identity for the update feed and the run number as the patch version.
- To produce an update-enabled installer locally, set `GITHUB_REPOSITORY` to the app repository's `owner/name`, set `GITHUB_RUN_NUMBER` to `0` for an initial build, and run `npm run dist:release`. Versions installed before update support was added need one manual upgrade.
- On a personal GitHub repository, the owner can run [protect-main.ps1](scripts/protect-main.ps1) to restrict updates to `main` to repository administrators. For owner-only pushes, keep the owner as the sole administrator. Private-repository rulesets require a supported paid plan.
