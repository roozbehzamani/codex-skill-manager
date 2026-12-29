import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { executable } from '../codex.mjs';

const execute = promisify(execFile);
const name = 'codex-skill-manager';

export function connectionCommand(profile) {
  const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
  const env = process.versions.electron ? ['--env', 'ELECTRON_RUN_AS_NODE=1'] : [];
  return ['mcp', 'add', name, ...env, '--', process.execPath, server, '--profile', profile];
}

export async function codexConnection(profile, action) {
  const [command, ...args] = executable();
  const options = { windowsHide: true, timeout: 20_000, encoding: 'utf8' };
  if (action === 'connect') {
    await execute(command, [...args, ...connectionCommand(profile)], options);
    return { registered: true };
  }
  if (action !== 'status') throw new Error('Invalid MCP action.');
  try {
    const { stdout } = await execute(command, [...args, 'mcp', 'get', name, '--json'], options);
    const registration = JSON.parse(stdout);
    return { registered: registration.enabled === true && registration.transport?.type === 'stdio' };
  } catch (error) {
    if (error.code === 1) return { registered: false };
    throw error;
  }
}
