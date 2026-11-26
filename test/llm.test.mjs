// The cost of a model call (src/llm.js) from the usage of the reply of Forge LLMs, with the platform's transport in
// memory (the SDK @forge/llm needs the Forge runtime as soon as it is loaded).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.__forge_runtime__ = { tracing: { traceId: 'test', spanId: 'test' } };
let usage;
globalThis.__forge_fetch__ = async (meta, url, init) => {
  if (!meta || meta.type !== 'llm') throw new Error(`no network in the test (${meta && meta.type} ${url})`);
  const body = JSON.parse(init.body);
  const tool = body.tools[0].function.name;
  const reply = {
    choices: [{ finish_reason: 'tool_use', index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', index: 0, function: { name: tool, arguments: JSON.stringify({ kinds: [{ key: 'FP-1', kind: 'plumbing', unsure: false }] }) } }] } }],
    ...(usage ? { usage } : {}),
  };
  return { ok: true, status: 200, statusText: '200', headers: { get: () => null }, json: async () => reply, text: async () => JSON.stringify(reply) };
};
const { callModel } = await import('../src/llm.js');
const { PRICES, callCost, callReserve, callInput } = await import('../src/limits.js');
const { kindBatchPrompt } = await import('../src/model.js');

const price = PRICES['claude-sonnet-4-6'];
const prompt = kindBatchPrompt([{ key: 'FP-1', summary: 'Radiator knocking', description: 'The radiator knocks.' }]);

async function call() {
  const lines = [];
  const plain = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    return { reply: await callModel(prompt, 'claude-sonnet-4-6', { price, site: 'site-1' }), line: lines.find((l) => l.startsWith('llm step=')) };
  } finally {
    console.log = plain;
  }
}

test('a reply with its usage costs its tokens; the log has the input the reserve counted', async () => {
  usage = { input_tokens: 800, output_tokens: 40 };
  const { reply, line } = await call();
  assert.equal(reply.cost, callCost(usage, price));
  assert.ok(line.includes(`in=800 in_est=${callInput(prompt)} out=40`), line);
  assert.ok(!line.includes('usage=missing'));
});

test('a reply without usage costs the reserve of the call; without output tokens, the output at the limit of the prompt', async () => {
  usage = undefined;
  let r = await call();
  assert.equal(r.reply.cost, callReserve(prompt, price));
  assert.ok(r.reply.cost > 0);
  assert.ok(r.line.endsWith('usage=missing'), r.line);
  usage = { input_tokens: 800 };
  r = await call();
  assert.equal(r.reply.cost, callCost({ input_tokens: 800, output_tokens: prompt.maxOutputTokens }, price));
  assert.ok(r.line.endsWith('usage=missing'), r.line);
  usage = { input_tokens: 0, output_tokens: 40 };
  r = await call();
  assert.equal(r.reply.cost, callReserve(prompt, price), 'no input tokens: the reserve');
  usage = { input_tokens: 800, output_tokens: 0 };
  r = await call();
  assert.equal(r.reply.cost, callCost(usage, price), 'zero output tokens is a usage');
  assert.ok(!r.line.includes('usage=missing'));
});
