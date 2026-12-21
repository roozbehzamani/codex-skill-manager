import { build, Platform, Arch } from 'electron-builder';
import { readFile } from 'node:fs/promises';

const [owner, repo] = (process.env.GITHUB_REPOSITORY || '').split('/');
const run = process.env.GITHUB_RUN_NUMBER;
if (!/^[\w.-]+$/.test(owner || '') || !/^[\w.-]+$/.test(repo || '') || !/^(0|[1-9]\d*)$/.test(run || '')) {
  throw new Error('Set GITHUB_REPOSITORY and GITHUB_RUN_NUMBER to build update artifacts.');
}
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const [major, minor] = version.split('.');

await build({
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
  config: {
    extraMetadata: { version: `${major}.${minor}.${run}` },
    publish: { provider: 'github', owner, repo, private: false, releaseType: 'release' },
  },
});
