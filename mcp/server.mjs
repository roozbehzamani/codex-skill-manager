import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { createTools } from './tools.mjs';

const profile = process.argv[process.argv.indexOf('--profile') + 1];
if (!process.argv.includes('--profile') || !profile || !isAbsolute(profile)) {
  process.stderr.write('A valid --profile directory is required.\n');
  process.exit(1);
}

async function request(path, body) {
  let session;
  try {
    session = JSON.parse(await readFile(join(profile, 'mcp-session.json'), 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(session.origin) || !/^[a-f0-9]{64}$/.test(session.key) || !Number.isInteger(session.pid)) throw new Error();
    process.kill(session.pid, 0);
  } catch {
    throw new Error('Open Codex Skill Manager and try again.');
  }
  const headers = { 'X-MCP-Session': session.key, Origin: session.origin, 'X-Skill-Manager': 'local', 'Content-Type': 'application/json' };
  let response;
  try {
    response = await fetch(session.origin + path, {
      method: body === undefined ? 'GET' : 'POST', headers, redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    throw new Error('Unable to reach the running Codex Skill Manager.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The panel rejected the operation.');
  return data;
}

const tools = createTools(request);
const validator = new AjvJsonSchemaValidator();
const validate = new Map([...tools].map(([name, tool]) => [name, validator.getValidator(tool.definition.inputSchema)]));
const server = new Server({ name: 'codex-skill-manager', version: '1.0.0' }, {
  capabilities: { tools: {} },
  instructions: 'Manage the running local app. Refresh lists before mutations and use their current IDs and tokens. Only perform write, Git or publication operations when explicitly requested by the user.',
});
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...tools.values()].map((tool) => tool.definition) }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const tool = tools.get(params.name);
    if (!tool) throw new Error('Unknown tool.');
    const result = validate.get(params.name)(params.arguments || {});
    if (!result.valid) throw new Error(result.errorMessage);
    const data = await tool.invoke(result.data);
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});
await server.connect(new StdioServerTransport());
