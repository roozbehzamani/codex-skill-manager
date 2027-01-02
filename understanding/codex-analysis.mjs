import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { executable } from '../codex.mjs';

// Keep the same live Codex thread when interrupting and resuming a turn.
export async function analyzeWithCodex({ cwd, prompt, schema, signal, progress, pause }, launch = executable) {
  await pause?.checkpoint();
  signal?.throwIfAborted();
  const [command, ...prefix] = launch();
  const child = spawn(command, [...prefix, 'app-server', '--listen', 'stdio://'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal,
    env: { ...process.env, UNDERSTAND_NO_WORKTREE_REDIRECT: '1' },
  });
  const lines = createInterface({ input: child.stdout });
  const requests = new Map();
  let requestId = 0;
  let disconnected;
  let threadId;
  let turn;
  let steps = 0;

  function fail(error) {
    disconnected = error;
    for (const request of requests.values()) request.reject(error);
    turn?.reject(error);
  }

  function send(message) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  async function request(method, params) {
    if (disconnected) throw disconnected;
    const id = ++requestId;
    const pending = Promise.withResolvers();
    requests.set(id, pending);
    const timeout = setTimeout(() => pending.reject(new Error('Codex request timed out')), 60_000);
    try {
      send({ id, method, params });
      return await pending.promise;
    } finally {
      clearTimeout(timeout);
      requests.delete(id);
    }
  }

  child.once('error', fail);
  child.once('close', () => fail(new Error('Codex disconnected')));
  child.stdin.on('error', fail);
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && Object.hasOwn(message, 'id')) {
      send({ id: message.id, error: { code: -32601, message: 'Interactive requests are unavailable during analysis' } });
      return;
    }
    const pending = requests.get(message.id);
    if (pending) {
      if (message.error) pending.reject(new Error('Codex request failed'));
      else pending.resolve(message.result);
      return;
    }
    if (!turn) return;
    const params = message.params;
    if (params?.threadId !== threadId) return;
    if (message.method === 'item/completed') {
      if (params.item.type === 'agentMessage') turn.answer = params.item.text;
      if (params.item.type === 'commandExecution') progress?.('در حال بررسی کد با Codex…', { codexSteps: ++steps });
    }
    if (message.method === 'turn/plan/updated' && params.plan?.length) {
      progress?.('در حال تحلیل با Codex…', { codexPlan: {
        total: params.plan.length, completed: params.plan.filter((item) => item.status === 'completed').length,
      } });
    }
    if (message.method === 'turn/completed') {
      turn.finished = true;
      turn.resolve(params.turn);
    }
  });

  try {
    await request('initialize', { clientInfo: { name: 'local-skill-manager', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    const { thread } = await request('thread/start', { cwd, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true });
    threadId = thread.id;
    let input = prompt;
    while (true) {
      await pause?.checkpoint();
      turn = Promise.withResolvers();
      // The completion notification may arrive before the turn/start response.
      turn.promise.catch(() => {});
      const { turn: started } = await request('turn/start', {
        threadId: thread.id, input: [{ type: 'text', text: input }], ...(schema && { outputSchema: schema }),
      });
      let interrupted = false;
      const detach = pause?.onInterrupt(() => {
        if (turn.finished) return;
        interrupted = true;
        // If a turn completes at the same time as the interrupt, use its result
        // and pause at the next checkpoint. A rejected interrupt is not cancellation.
        request('turn/interrupt', { threadId: thread.id, turnId: started.id }).catch(() => {});
      });
      const timeout = setTimeout(() => turn.reject(new Error('Codex turn timed out')), 30 * 60_000);
      let result;
      try { result = await turn.promise; }
      finally {
        turn.finished = true;
        clearTimeout(timeout);
        detach?.();
      }
      if (result.status === 'completed') {
        const answer = turn.answer || result.items?.filter((item) => item.type === 'agentMessage').at(-1)?.text;
        if (!answer) throw new Error('Empty Codex answer');
        await pause?.checkpoint();
        return schema ? JSON.parse(answer) : answer;
      }
      if (!interrupted || result.status !== 'interrupted') throw new Error('Codex analysis failed');
      input = 'Continue the interrupted analysis from the existing conversation and evidence. Complete the original request using the same output format.';
    }
  } finally {
    lines.close();
    child.stdin.destroy();
    child.kill();
    child.stdout.destroy();
  }
}
