import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeWithCodex } from '../understanding/codex-analysis.mjs';
import { pauseControl } from '../understanding/pause.mjs';

const fakeServer = `
  const readline = require('node:readline');
  const send = (message) => console.log(JSON.stringify(message));
  let startCount = 0;
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = (result) => send({ id, result });
    if (method === 'initialize') reply({});
    if (method === 'thread/start') {
      if (params.sandbox !== 'read-only' || params.approvalPolicy !== 'never') process.exit(1);
      reply({ thread: { id: 'existing-thread' } });
    }
    if (method === 'turn/start') {
      if (params.threadId !== 'existing-thread' || !params.outputSchema) process.exit(1);
      const turnId = String(++startCount);
      reply({ turn: { id: turnId } });
      if (startCount === 1) {
        send({ method: 'item/completed', params: { threadId: 'existing-thread', item: { type: 'commandExecution' } } });
      } else {
        if (!params.input[0].text.includes('Continue the interrupted analysis')) process.exit(1);
        send({ method: 'item/completed', params: { threadId: 'existing-thread', item: { type: 'agentMessage', text: '{"continued":true}' } } });
        send({ method: 'turn/completed', params: { threadId: 'existing-thread', turn: { id: turnId, status: 'completed' } } });
      }
    }
    if (method === 'turn/interrupt') {
      if (params.threadId !== 'existing-thread' || params.turnId !== '1') process.exit(1);
      reply({});
      send({ method: 'turn/completed', params: { threadId: 'existing-thread', turn: { id: '1', status: 'interrupted' } } });
    }
  });
`;

test('Pause interrupts the Codex turn and resume continues the same thread with the original output schema', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  const paused = Promise.withResolvers();
  const pause = pauseControl(controller.signal, paused.resolve);
  const result = analyzeWithCodex({
    cwd: process.cwd(), prompt: 'Analyze fixture', schema: { type: 'object' }, signal: controller.signal, pause,
    progress: () => { if (!pause.requested) pause.pause(); },
  }, () => [process.execPath, '-e', fakeServer, '--']);
  try {
    await Promise.race([paused.promise, result]);
    assert.equal(pause.requested, true);
    pause.resume();
    assert.deepEqual(await result, { continued: true });
  } finally { controller.abort(); }
});
