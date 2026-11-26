// A thin wrapper over Forge LLMs (@forge/llm) for the model suggestions: one chat() call with a forced tool,
// temperature 0 (or none, for a model that refuses it) and the output limit of the prompt (chatRequest in
// src/model.js). The model list (with the prices) is asked once a UTC day and kept in KVS.
import { chat, list } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { MODEL_PREFERENCE, chooseModel, chatRequest, readReply } from './model.js';
import { priceOf, callCost, callInput, callReserve, usd } from './limits.js';

const MODELS_KEY = 'llm:models';

// True if the model refused the temperature parameter (status 400, "`temperature` is deprecated for this model.").
// The call is then made again without it.
export const temperatureRefused = (err) => Number(err && err.status) === 400 && /temperature/i.test(String(err && err.message));

// The model for a check, {model, price}: the first of MODEL_PREFERENCE that the site lists as active, or null.
// price: USD per million input and output tokens, from the list or from the table in src/limits.js.
export async function pickModel(now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  let listed = await kvs.get(MODELS_KEY);
  if (!listed || listed.day !== day) {
    try {
      const res = await list();
      listed = { day, models: ((res && res.models) || []).map(({ model, status, pricing }) => ({ model, status, ...(pricing ? { pricing } : {}) })) };
      await kvs.set(MODELS_KEY, listed);
    } catch (err) {
      // Keep the last list if there is one; without any list the first model of the preference is tried.
      console.log(`llm list failed: ${err && err.name} status=${err && err.status} code=${err && err.code}`);
    }
  }
  const model = chooseModel(MODEL_PREFERENCE, listed);
  return model ? { model, price: priceOf(model, listed) } : null;
}

// prompt: from clusterPrompt or kindBatchPrompt; price from pickModel; site: the cloudId.
// Returns {data, ms, usage, cost} or {error, ms, usage, cost}; cost in micro-dollars. A call refused for its
// temperature spends no tokens: only the call made again without it counts. A reply without its input tokens costs
// the reserve of the call, one without its output tokens the output at the limit of the prompt (the log says
// usage=missing); in_est in the log is the input the reserve counted.
export async function callModel(prompt, model, { price, site } = {}) {
  const t0 = Date.now();
  const request = chatRequest(prompt, model);
  try {
    let res;
    try {
      res = await chat(request);
    } catch (err) {
      if (!('temperature' in request) || !temperatureRefused(err)) throw err;
      console.log(`llm step=${prompt.step} model=${model} temperature refused: ${String(err && err.message).slice(0, 200)}`);
      const { temperature, ...withoutTemperature } = request;
      res = await chat(withoutTemperature);
    }
    const ms = Date.now() - t0;
    const usage = (res && res.usage) || {};
    const input = Number(usage.input_tokens);
    const output = usage.output_tokens == null ? NaN : Number(usage.output_tokens);
    const missing = !(input > 0) || !(output >= 0);
    let cost = 0;
    if (price) cost = input > 0 ? callCost({ input_tokens: input, output_tokens: output >= 0 ? output : prompt.maxOutputTokens }, price) : callReserve(prompt, price);
    const finish = res && res.choices && res.choices[0] ? res.choices[0].finish_reason : undefined;
    console.log(`llm step=${prompt.step} model=${model} ms=${ms} in=${usage.input_tokens} in_est=${callInput(prompt)} out=${usage.output_tokens} cost_usd=${usd(cost)} finish=${finish} site=${site}${missing ? ' usage=missing' : ''}`);
    return { ...readReply(res), ms, usage, cost };
  } catch (err) {
    const ms = Date.now() - t0;
    console.log(`llm step=${prompt.step} model=${model} ms=${ms} error=${err && err.name} status=${err && err.status} code=${err && err.code} message=${String(err && err.message).slice(0, 200)} cost_usd=${usd(0)} site=${site}`);
    return { error: 'The model call failed.', ms, usage: {}, cost: 0 };
  }
}
