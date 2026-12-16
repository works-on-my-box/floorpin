// The feature flag model_suggestions (developer console → the app → Manage → Feature flags): the model suggestions
// are on unless a rule turns them off for a site (installContext equals the site ARI) or the flag is turned off for
// all; an environment the flag has no rule for leaves them on. It is read from the flag service at each check; a
// service that does not answer within FLAG_WAIT_MS, or fails, leaves them on, so the suggestions do not depend on it.
// Nothing about a person is passed.
import { FeatureFlags } from '@forge/feature-flags';

export const MODEL_FLAG = 'model_suggestions';
const FLAG_WAIT_MS = 1500;

// site: {installContext, environmentId, environmentType} from the platform's context.
// Returns {on, reason, rule} (reason: the SDK's 'rule_match' | 'override' | 'default' | 'disabled', or 'absent' and
// 'unavailable' when there is no flag to read).
export async function checkModelFlag({ installContext, environmentId, environmentType } = {}) {
  const t0 = Date.now();
  const flags = new FeatureFlags();
  let timer;
  let result = { on: true, reason: 'unavailable' };
  try {
    const ready = await Promise.race([
      flags.initialize({ environment: String(environmentType || 'development').toLowerCase() }).then(() => flags.isInitialized()),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), FLAG_WAIT_MS);
      }),
    ]);
    if (ready) {
      // environmentId lets a rule tell apart two environments of the app on one site.
      const details = flags.getFlag({ identifiers: { installContext }, attributes: { installContext, environmentId } }, MODEL_FLAG);
      result = details ? { on: details.value, reason: details.reason, rule: details.matchedRule } : { on: true, reason: 'absent' };
    }
  } catch {
    result = { on: true, reason: 'unavailable' };
  } finally {
    clearTimeout(timer);
    flags.shutdown();
  }
  console.log(`guard flag ${MODEL_FLAG} on=${result.on} reason=${result.reason} rule=${result.rule ?? '-'} ms=${Date.now() - t0}`);
  return result;
}
