// The spend limit of the model suggestions and the switches that turn them off. Pure functions: no network, no
// platform calls (src/spend.js keeps the counters, src/flags.js reads the feature flag).
// Money is counted in micro-dollars (1 USD = 1,000,000), per installation. Each model call costs its input and output
// tokens (the usage of the Forge LLMs reply) at the price of its model. Before a check of the requests calls the model,
// its reserve (an upper estimate of all its calls) is counted as spent; when the calls are done the reserve is replaced
// by what they cost.
export const MICROS = 1000000;
export const DAY_LIMIT = 1000000; // $1.00 a UTC day
export const MONTH_LIMIT = 3000000; // $3.00 in 30 days: today and the 29 days before
export const FRESH_LIMIT = 600000; // $0.60 right after the app is installed,
export const FRESH_PER_HOUR = 100000; // and $0.10 more each hour until that reaches DAY_LIMIT
export const SPEND_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// USD per million input and output tokens, that is micro-dollars per token. Forge LLMs bills credits: an input credit
// costs $0.10, an output credit $0.50 (developer.atlassian.com, Forge LLMs pricing). The price comes from list() when
// it has one; this table is for a list without prices, and a model not in it is priced as the dearest row.
export const PRICES = {
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-sonnet-4-6': { in: 3, out: 15 },
  'claude-sonnet-4-5-20250929': { in: 3, out: 15 },
  'claude-haiku-4-5-20251001': { in: 1, out: 5 },
  'claude-opus-4-6': { in: 5, out: 25 },
  'claude-opus-4-7': { in: 5, out: 25 },
  'claude-opus-4-8': { in: 5, out: 25 },
  'claude-opus-5': { in: 5, out: 25 },
};
const DEAREST = Object.values(PRICES).reduce((a, b) => (b.in + b.out > a.in + a.out ? b : a));

// listed: the model list kept by pickModel ({models: [{model, status, pricing}]}).
export function priceOf(model, listed) {
  const pricing = listed && Array.isArray(listed.models) ? (listed.models.find((m) => m && m.model === model) || {}).pricing : undefined;
  const inCredits = Number(pricing && pricing.inputCreditsPerMillionTokens);
  const outCredits = Number(pricing && pricing.outputCreditsPerMillionTokens);
  if (inCredits > 0 && outCredits > 0) return { in: inCredits / 10, out: outCredits / 2 };
  return PRICES[model] || DEAREST;
}

// What one model call cost in micro-dollars, rounded up; usage: input_tokens and output_tokens of the reply.
export function callCost(usage, price) {
  return Math.ceil((Number(usage && usage.input_tokens) || 0) * price.in + (Number(usage && usage.output_tokens) || 0) * price.out);
}
export const usd = (micros) => (micros / MICROS).toFixed(6);

// An upper estimate of the tokens of a text: two ASCII characters a token (English text takes about four), and each
// other character at the bytes of its UTF-8 form (a token holds at least one byte, whatever the script).
export function textTokens(text) {
  const s = String(text ?? '');
  const ascii = s.replace(/[^\x00-\x7f]/g, '').length;
  return Math.ceil(ascii / 2) + Buffer.byteLength(s, 'utf8') - ascii;
}

// The reserve of one model call of a prompt ({messages, tool, maxOutputTokens} of src/model.js): its text and the
// tool-use instructions the model service adds, and the output at its limit.
const TOOL_TOKENS = 500;
export const callInput = (prompt) => TOOL_TOKENS + textTokens(JSON.stringify(prompt.messages) + JSON.stringify(prompt.tool));
export function callReserve(prompt, price) {
  return callCost({ input_tokens: callInput(prompt), output_tokens: prompt.maxOutputTokens }, price);
}

// The UTC day of a moment, and the 29 days before it, yesterday first: the days of the 30-day limit.
export const spendDay = (now) => new Date(now).toISOString().slice(0, 10);
export const pastDays = (now) => Array.from({ length: SPEND_DAYS - 1 }, (_, i) => spendDay(now - (i + 1) * DAY_MS));

// What may still be spent now. spend: {installedAt (ms), today (spent and reserved this UTC day), past (the same for
// each of the 29 days before, yesterday first)}. The fresh limit holds what was spent since the installation: no
// spend is older than the installation, and the fresh limit reaches DAY_LIMIT within hours, so that is the 30-day sum.
export function spendAvailable({ installedAt, today = 0, past = [] }, now) {
  const month = today + past.reduce((a, b) => a + (Number(b) || 0), 0);
  const since = Number.isFinite(installedAt) ? Math.max(0, now - installedAt) : 0;
  const fresh = FRESH_LIMIT + Math.floor((FRESH_PER_HOUR * since) / HOUR_MS);
  let left = Math.min(DAY_LIMIT - today, MONTH_LIMIT - month);
  if (fresh < DAY_LIMIT) left = Math.min(left, fresh - month);
  return Math.max(0, left);
}

// When a refused check could start if nothing more is spent: the first whole hour from now at which `need` is
// available ({hours}); null if not within 30 days.
export function refillAfter(spend, need, now) {
  const days = [spend.today ?? 0, ...(spend.past ?? [])]; // days[i]: spent i days before today
  for (let hours = 1; hours <= SPEND_DAYS * 24; hours += 1) {
    const at = now + hours * HOUR_MS;
    const passed = Math.round((Date.parse(spendDay(at)) - Date.parse(spendDay(now))) / DAY_MS);
    const then = passed === 0 ? spend : { installedAt: spend.installedAt, today: 0, past: [...Array(passed - 1).fill(0), ...days].slice(0, SPEND_DAYS - 1) };
    if (spendAvailable(then, at) >= need) return { hours };
  }
  return null;
}

// Whether a check that needs `need` may call the model now: null, or {reason: 'budget', refill}.
export function spendRefusal(spend, need, now) {
  if (need <= spendAvailable(spend, now)) return null;
  return { reason: 'budget', refill: refillAfter(spend, need, now) };
}

// ——— Switching the model suggestions off: for one site or for all, and after an end date ———
// The ID of the site from the installContext ARI the platform gives ("ari:cloud:jira::site/<id>").
export const siteOf = (installContext) => (String(installContext ?? '').match(/:site\/([^/]+)$/) || [])[1] || 'unknown';

// From src/guard-config.js (changed by a deploy): the end date, the switch and the blocked sites (in any case).
// Returns 'expired' | 'disabled' | 'blocked' or null.
export function configRefusal(config, cloudId, now) {
  if (!(now < Date.parse(config.BUTTON_EXPIRES))) return 'expired';
  if (config.BUTTON_ENABLED !== true) return 'disabled';
  const site = String(cloudId).toLowerCase();
  if (config.BLOCKED_CLOUD_IDS.some((id) => String(id).toLowerCase() === site)) return 'blocked';
  return null;
}

// From NEW_INSTALLS_PAUSED_FROM in src/guard-config.js: an installation made at that moment or later is refused as a
// blocked site ('new_install'); null in the config pauses nothing. A date that cannot be read, or an installation
// whose moment is not known, is refused too.
export function newInstallRefusal(config, installedAt) {
  const from = config.NEW_INSTALLS_PAUSED_FROM;
  if (from === null || from === undefined) return null;
  return installedAt < Date.parse(from) ? null : 'new_install';
}

// From the feature flag model_suggestions (the developer console, no deploy): flag is {on, reason} of the evaluation.
// The suggestions are switched off by the flag turned off ('disabled') or by a rule ('blocked'); an environment the
// flag has no rule for does not switch them off (reason 'default'). A flag that could not be read is on: the
// suggestions do not depend on the flag service.
export function flagRefusal(flag) {
  if (!flag || flag.on !== false || flag.reason === 'default') return null;
  return flag.reason === 'rule_match' || flag.reason === 'override' ? 'blocked' : 'disabled';
}
