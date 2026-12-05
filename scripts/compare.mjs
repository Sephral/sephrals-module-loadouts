// Comparing two loadouts, or a loadout with the running world: which modules only one side has, which both have,
// which are not installed, which versions differ and which saved settings differ. The window offers to apply either
// side through the normal apply flow. Nothing here writes besides that flow.

import {
  MODULE_ID,
  applyManagerTheme,
  canManageModules,
  compareModuleIdsByTitle,
  getCurrentActiveModuleIds,
  getThemePreference,
  localize,
  moduleTitle
} from "./core.mjs";
import {
  describeSettingsChange,
  readStoredWorldSetting,
  registeredDefault,
  stableJson
} from "./loadout-settings.mjs";
import { findProfile, getAllProfiles, scopeLabel, sortProfilesForDisplay } from "./store.mjs";
import { applyProfile } from "./apply.mjs";
import { countFeature } from "./usage.mjs";
import { tipUsed } from "./tips.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export const CURRENT = "current";
export const SETTING_KINDS = Object.freeze({ VALUE: "value", DEFAULT: "default", ABSENT: "absent" });

/* -------------------------------------------- */
/*  Sides and the pure comparison               */
/* -------------------------------------------- */

// What a stored setting looks like on one side: a value, "back to the default" or not part of the loadout at all.
function settingEqual(left, right) {
  if (left.kind !== right.kind) return false;
  return left.kind !== SETTING_KINDS.VALUE || stableJson(left.value) === stableJson(right.value);
}

/**
 * Compares two sides. A side is {name, moduleIds, versions: {id: version}, settings: {key: {kind, value}}}.
 * "installed" tells whether a module id exists in this installation.
 */
export function compareSides(a, b, { installed = () => true } = {}) {
  const setA = new Set(a.moduleIds ?? []);
  const setB = new Set(b.moduleIds ?? []);
  const onlyA = Array.from(setA).filter((id) => !setB.has(id));
  const onlyB = Array.from(setB).filter((id) => !setA.has(id));
  const both = Array.from(setA).filter((id) => setB.has(id));

  const notInstalled = [];
  for (const id of new Set([...setA, ...setB])) {
    if (installed(id)) continue;
    notInstalled.push({ id, in: setA.has(id) && setB.has(id) ? "both" : setA.has(id) ? "a" : "b" });
  }

  const versions = [];
  for (const id of both) {
    const from = a.versions?.[id];
    const to = b.versions?.[id];
    if (from && to && from !== to) versions.push({ id, a: from, b: to });
  }

  const keys = new Set([...Object.keys(a.settings ?? {}), ...Object.keys(b.settings ?? {})]);
  const settings = [];
  for (const key of Array.from(keys).sort()) {
    const left = a.settings?.[key] ?? { kind: SETTING_KINDS.ABSENT };
    const right = b.settings?.[key] ?? { kind: SETTING_KINDS.ABSENT };
    if (left.kind === SETTING_KINDS.ABSENT && right.kind === SETTING_KINDS.ABSENT) continue;
    if (!settingEqual(left, right)) settings.push({ key, a: left, b: right });
  }

  const identical = !onlyA.length && !onlyB.length && !versions.length && !settings.length;
  return { onlyA, onlyB, both, notInstalled, versions, settings, identical };
}

// The state of a world setting as the current side sees it: the stored value or the default it falls back to.
function currentSetting(key) {
  const stored = readStoredWorldSetting(key);
  if (stored.stored) return { kind: SETTING_KINDS.VALUE, value: stored.value };
  return defaultSetting(key);
}

function defaultSetting(key) {
  const fallback = registeredDefault(key);
  return fallback.known ? { kind: SETTING_KINDS.VALUE, value: fallback.value } : { kind: SETTING_KINDS.DEFAULT };
}

export function currentSide() {
  const moduleIds = getCurrentActiveModuleIds();
  const versions = {};
  for (const id of moduleIds) {
    const version = game.modules.get(id)?.version;
    if (version) versions[id] = version;
  }
  return { ref: CURRENT, name: localize("SML.Compare.Current"), isCurrent: true, moduleIds, versions, settings: {}, profile: null };
}

export function profileSide(profile) {
  const settings = {};
  for (const [key, value] of Object.entries(profile.settings?.values ?? {})) settings[key] = { kind: SETTING_KINDS.VALUE, value };
  for (const key of profile.settings?.defaults ?? []) settings[key] = defaultSetting(key);
  const versions = {};
  for (const id of profile.moduleIds) {
    const version = profile.moduleInfo?.[id]?.version;
    if (version) versions[id] = version;
  }
  return { ref: profile.id, name: profile.name, isCurrent: false, moduleIds: profile.moduleIds, versions, settings, profile };
}

// A reference is "current", a loadout object, an id or a name.
export function resolveSide(reference) {
  if (reference && typeof reference === "object") return reference.isCurrent === undefined ? profileSide(reference) : reference;
  if (reference === CURRENT || reference === "now") return currentSide();
  const profile = findProfile(reference);
  return profile ? profileSide(profile) : null;
}

/** The comparison of two references. Returns null when one of them is unknown. */
export function buildLoadoutComparison(referenceA, referenceB, { installed = (id) => game.modules.has(id) } = {}) {
  const a = resolveSide(referenceA);
  const b = resolveSide(referenceB);
  if (!a || !b) return null;
  // The running world has no saved settings, so it answers for the keys of the other side.
  const keysOf = (side) => side.isCurrent ? [] : Object.keys(side.settings);
  for (const [side, other] of [[a, b], [b, a]]) {
    if (!side.isCurrent) continue;
    side.settings = Object.fromEntries(keysOf(other).map((key) => [key, currentSetting(key)]));
  }
  return { a, b, ...compareSides(a, b, { installed }) };
}

/* -------------------------------------------- */
/*  Presentation                                */
/* -------------------------------------------- */

function settingText(entry, key) {
  if (entry.kind === SETTING_KINDS.ABSENT) return localize("SML.Compare.NotSaved");
  const change = describeSettingsChange({ key, action: entry.kind === SETTING_KINDS.VALUE ? "set" : "reset", value: entry.value, from: undefined, fromStored: false });
  return change.to;
}

/** The comparison as lists of readable rows for the template. */
export function presentComparison(comparison) {
  const notInstalled = new Map(comparison.notInstalled.map((entry) => [entry.id, entry]));
  const row = (id, side = null) => {
    const version = side ? comparison[side].versions?.[id] : (comparison.a.versions?.[id] ?? comparison.b.versions?.[id]);
    return { id, title: moduleTitle(id), version: version ?? "", missing: notInstalled.has(id) };
  };
  const byTitle = (rows) => rows.sort((left, right) => compareModuleIdsByTitle(left.id, right.id));
  const settings = comparison.settings.map((entry) => ({
    key: entry.key,
    module: describeSettingsChange({ key: entry.key, action: "reset", from: undefined, fromStored: false }).module,
    label: describeSettingsChange({ key: entry.key, action: "reset", from: undefined, fromStored: false }).label,
    a: settingText(entry.a, entry.key),
    b: settingText(entry.b, entry.key)
  }));
  return {
    onlyA: byTitle(comparison.onlyA.map((id) => row(id, "a"))),
    onlyB: byTitle(comparison.onlyB.map((id) => row(id, "b"))),
    both: byTitle(comparison.both.map((id) => row(id))),
    missing: byTitle(comparison.notInstalled.map((entry) => ({ ...row(entry.id), in: entry.in }))),
    versions: comparison.versions.map((entry) => ({ ...entry, title: moduleTitle(entry.id) })),
    settings,
    identical: comparison.identical
  };
}

function compareStrings(a, b) {
  return {
    eyebrow: localize("SML.Compare.Eyebrow"),
    title: localize("SML.Compare.Title"),
    intro: localize("SML.Compare.Intro"),
    sideA: localize("SML.Compare.SideA"),
    sideB: localize("SML.Compare.SideB"),
    swap: localize("SML.Compare.Swap"),
    apply: (name) => localize("SML.Compare.Apply", { name }),
    onlyA: localize("SML.Compare.OnlyIn", { name: a.name }),
    onlyB: localize("SML.Compare.OnlyIn", { name: b.name }),
    both: localize("SML.Compare.Both"),
    missing: localize("SML.Compare.Missing"),
    versions: localize("SML.Compare.Versions"),
    settings: localize("SML.Compare.Settings"),
    settingModule: localize("SML.Compare.SettingModule"),
    settingName: localize("SML.Compare.SettingName"),
    identical: localize("SML.Compare.Identical"),
    pickTwo: localize("SML.Compare.PickTwo"),
    notInstalled: localize("SML.Compare.NotInstalled"),
    noneHere: localize("SML.Compare.None"),
    nameA: a.name,
    nameB: b.name,
    openManager: localize("SML.Compare.OpenManager")
  };
}

/* -------------------------------------------- */
/*  Window                                      */
/* -------------------------------------------- */

export class SMLCompareApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-compare`,
    classes: ["sml-window", "sml-compare-window"],
    window: { title: "SML.Compare.Title", icon: "fa-solid fa-code-compare", resizable: true },
    position: { width: 820, height: 720 },
    actions: {
      applyA() {
        return this._onApply("a");
      },
      applyB() {
        return this._onApply("b");
      },
      swapSides() {
        [this.refs.a, this.refs.b] = [this.refs.b, this.refs.a];
        return this.render();
      }
    }
  };

  static PARTS = {
    main: { template: `modules/${MODULE_ID}/templates/loadouts-compare.html`, scrollable: [".sml-compare-body"] }
  };

  refs = { a: CURRENT, b: null };

  constructor({ a = CURRENT, b = null, ...options } = {}) {
    super(options);
    this.refs = { a, b };
  }

  get title() {
    return localize("SML.Compare.Title");
  }

  // The loadouts offered in the two lists. The sample window gives made-up ones.
  _profiles() {
    return sortProfilesForDisplay(getAllProfiles());
  }

  _resolve(reference) {
    return resolveSide(reference);
  }

  _compare(a, b) {
    return buildLoadoutComparison(a, b);
  }

  _optionLabel(profile) {
    return `${profile.name} (${scopeLabel(profile.scope)})`;
  }

  _canApply() {
    return canManageModules();
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const profiles = this._profiles();
    const known = new Set([CURRENT, ...profiles.map((profile) => profile.id)]);
    // A reference to a deleted loadout falls back to the running world, an empty one to the first loadout.
    if (!known.has(this.refs.a)) this.refs.a = CURRENT;
    if (!this.refs.b || !known.has(this.refs.b)) this.refs.b = profiles.find((profile) => profile.id !== this.refs.a)?.id ?? CURRENT;

    const choices = (selected) => [
      { value: CURRENT, label: localize("SML.Compare.Current"), selected: selected === CURRENT },
      ...profiles.map((profile) => ({ value: profile.id, label: this._optionLabel(profile), selected: selected === profile.id }))
    ];
    const comparison = this.refs.a === this.refs.b ? null : this._compare(this.refs.a, this.refs.b);
    const a = comparison?.a ?? { name: "" };
    const b = comparison?.b ?? { name: "" };
    const strings = compareStrings(a, b);
    const canApply = this._canApply();
    return {
      ...context,
      strings,
      uiTheme: getThemePreference(),
      optionsA: choices(this.refs.a),
      optionsB: choices(this.refs.b),
      hasComparison: Boolean(comparison),
      view: comparison ? presentComparison(comparison) : null,
      applyA: Boolean(comparison) && !comparison.a.isCurrent,
      applyB: Boolean(comparison) && !comparison.b.isCurrent,
      applyLabelA: strings.apply(a.name),
      applyLabelB: strings.apply(b.name),
      canApply
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const element = this.element;
    applyManagerTheme(element, context?.uiTheme ?? getThemePreference());
    for (const side of ["a", "b"]) {
      element.querySelector(`select[name="side-${side}"]`)?.addEventListener("change", (event) => {
        this.refs[side] = event.currentTarget.value;
        void this.render();
      });
    }
  }

  async _onApply(side) {
    const resolved = this._resolve(this.refs[side]);
    if (!resolved?.profile || !this._canApply()) return;
    const applied = await applyProfile(resolved.profile);
    if (applied) countFeature(MODULE_ID, "loadoutApplied");
    void this.render();
  }
}

let compareApp = null;

/** Opens the comparison window. "a" and "b" are "current" or a loadout id or name. */
export function openCompare({ a = CURRENT, b = null } = {}) {
  const resolve = (reference) => {
    if (!reference || reference === CURRENT) return reference ?? null;
    return findProfile(reference)?.id ?? null;
  };
  const refs = { a: resolve(a) ?? CURRENT, b: resolve(b) };
  if (!compareApp?.rendered) compareApp = new SMLCompareApp(refs);
  else compareApp.refs = refs;
  countFeature(MODULE_ID, "loadoutCompared");
  tipUsed(MODULE_ID, "loadoutCompared");
  void compareApp.render({ force: true });
  return compareApp;
}

export function getCompareApp() {
  return compareApp;
}

/**
 * Macro entry point. With two arguments: the comparison of two loadouts (ids, names or "current") as lists of
 * module ids and setting keys. With "open: true" the window opens too.
 */
export function apiCompareLoadouts(a, b, { open = false } = {}) {
  const comparison = buildLoadoutComparison(a, b);
  if (!comparison) {
    ui.notifications?.warn(localize("SML.Notification.CompareUnknown"));
    return null;
  }
  if (open) openCompare({ a: comparison.a.ref, b: comparison.b.ref });
  countFeature(MODULE_ID, "loadoutCompared");
  tipUsed(MODULE_ID, "loadoutCompared");
  return {
    a: { name: comparison.a.name, current: comparison.a.isCurrent },
    b: { name: comparison.b.name, current: comparison.b.isCurrent },
    onlyA: comparison.onlyA,
    onlyB: comparison.onlyB,
    both: comparison.both,
    notInstalled: comparison.notInstalled,
    versions: comparison.versions,
    settings: comparison.settings.map((entry) => ({ key: entry.key, a: entry.a, b: entry.b })),
    identical: comparison.identical
  };
}

export const __test__ = { settingEqual };
