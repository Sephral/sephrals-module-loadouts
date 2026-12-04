// Start loadouts: two loadouts made with one click so the manager is never empty. "Now" is the current modules with
// their settings, "Minimal" is this module and what it needs, for troubleshooting.

import {
  MODULE_ID,
  PROFILE_SCOPES,
  SHOW_START_CARD_SETTING,
  canManageModules,
  formatSnapshotDate,
  getCurrentActiveModuleIds,
  localize,
  localizeHtml,
  refreshManager
} from "./core.mjs";
import { SETTINGS_MODES, captureLoadoutSettings } from "./loadout-settings.mjs";
import { createCurrentProfile, getAllProfiles, getProfilesForScope, isGlobalScope, uniqueProfileName, upsertProfile } from "./store.mjs";
import { withRequiredModules } from "./apply.mjs";
import { countFeature } from "./usage.mjs";

export const STARTER_KINDS = Object.freeze({ NOW: "now", MINIMAL: "minimal" });
export const STARTER_TAG = "starter";

// The card is offered while there are fewer than two loadouts of one's own (snapshots do not count).
export function countOwnLoadouts(profiles = getAllProfiles()) {
  return profiles.filter((profile) => profile.auto !== true).length;
}

export function shouldOfferStartCard({ profiles = getAllProfiles(), enabled = true } = {}) {
  return enabled === true && countOwnLoadouts(profiles) < 2;
}

export function isStartCardEnabled() {
  try {
    return game.settings.get(MODULE_ID, SHOW_START_CARD_SETTING) !== false;
  } catch (_error) {
    return true;
  }
}

export async function setStartCardEnabled(enabled) {
  await game.settings.set(MODULE_ID, SHOW_START_CARD_SETTING, enabled === true);
  refreshManager();
}

/**
 * What a starter would contain. "Minimal" takes the same keep set as the bug hunt baseline: this module plus every
 * installed module it requires. "closure" is that lookup, replaceable for tests.
 */
export function planStarter(kind, { activeIds = getCurrentActiveModuleIds(), closure = withRequiredModules, date = new Date() } = {}) {
  if (kind === STARTER_KINDS.MINIMAL) {
    return {
      kind,
      name: localize("SML.Starter.Minimal.Name"),
      description: localize("SML.Starter.Minimal.Description"),
      moduleIds: Array.from(closure([MODULE_ID])),
      settings: SETTINGS_MODES.NONE
    };
  }
  return {
    kind: STARTER_KINDS.NOW,
    name: localize("SML.Starter.Now.Name", { date: date.toLocaleDateString(undefined, { dateStyle: "medium" }) }),
    description: localize("SML.Starter.Now.Description", { date: formatSnapshotDate(date) }),
    moduleIds: Array.from(activeIds),
    settings: SETTINGS_MODES.VISIBLE
  };
}

/** Saves the chosen starters as world loadouts (installation with scope "global"). Returns the saved loadouts. */
export async function createStarters(kinds = [STARTER_KINDS.NOW, STARTER_KINDS.MINIMAL], { scope = PROFILE_SCOPES.WORLD, notify = true } = {}) {
  if (!canManageModules()) {
    ui.notifications?.error(localize("SML.Notification.ManageModulesRequired"));
    return [];
  }
  const targetScope = isGlobalScope(scope) ? PROFILE_SCOPES.GLOBAL : PROFILE_SCOPES.WORLD;
  const wanted = Array.from(new Set(kinds)).filter((kind) => Object.values(STARTER_KINDS).includes(kind));
  const saved = [];
  for (const kind of wanted) {
    const plan = planStarter(kind);
    const taken = getProfilesForScope(targetScope).profiles.map((profile) => profile.name);
    const settings = plan.settings === SETTINGS_MODES.NONE ? null : captureLoadoutSettings(plan.moduleIds, plan.settings).settings;
    const profile = createCurrentProfile({
      name: uniqueProfileName(plan.name, taken),
      description: plan.description,
      tags: [STARTER_TAG],
      scope: targetScope,
      moduleIds: plan.moduleIds,
      settings
    });
    await upsertProfile(profile);
    countFeature(MODULE_ID, "starterCreated");
    saved.push(profile);
  }
  if (saved.length && notify) {
    ui.notifications?.info(localizeHtml("SML.Notification.StartersSaved", { names: saved.map((profile) => profile.name).join(", ") }));
  }
  refreshManager();
  return saved;
}
