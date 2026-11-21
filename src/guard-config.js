// The second way to switch the model suggestions off, by a new deploy (a minor version). The first way needs no
// deploy: the feature flag model_suggestions in the developer console (src/flags.js). Suggestions by rules keep working.
// BLOCKED_CLOUD_IDS: sites whose model suggestions are off (the site ID, as in the installContext ARI "…/site/<id>").
// BUTTON_ENABLED: false switches them off on every site. BUTTON_EXPIRES: from then on no check calls the model.
export const BLOCKED_CLOUD_IDS = [];
export const BUTTON_ENABLED = true;
export const BUTTON_EXPIRES = '2027-02-20T00:00:00Z';
