// The module list of the manager: which modules run in this world, switched on and off like in Foundry's own Manage
// Modules window (client/applications/sidebar/apps/module-management.mjs, v13 and v14). Same rows, the same checks of
// dependencies and game system, the same question for dependencies (Foundry's DependencyResolution, called by the
// manager) and the same check before saving. Saving also keeps the previous state as an automatic snapshot, like a
// loadout switch, so it can be undone from the loadouts.

import {
  MODULE_ID,
  canManageModules,
  escapeHtml,
  formatList,
  getCurrentActiveModuleIds,
  getSortLanguage,
  localize,
  localizeHtml,
  refreshManager
} from "./core.mjs";
import { getPinnedModuleIds, saveAutoSnapshot } from "./store.mjs";
import { writeModuleConfiguration } from "./apply.mjs";

export const MODULE_FILTERS = Object.freeze({ ALL: "all", ACTIVE: "active", INACTIVE: "inactive" });

const isNewer = (a, b, options) => foundry.utils.isNewerVersion(a, b, options);
const sizeOf = (value) => Number(value?.size ?? value?.length ?? 0);
const asArray = (value) => Array.from(value ?? []);

// Lowercase without accents, so "Sephral" finds "Sephral’s" and "e" finds "é".
export function normalizeSearch(value) {
  return String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

// Modules made for other game systems are not listed, Foundry hides them too.
export function listsForSystem(module, systemId = game.system?.id) {
  const systems = asArray(module?.relationships?.systems);
  return !systems.length || systems.some((entry) => entry.id === systemId);
}

// Modules the world or the game system require: they stay on and cannot be unticked.
export function requiredByWorld() {
  return new Set([
    ...asArray(game.world?.relationships?.requires),
    ...asArray(game.system?.relationships?.requires)
  ].map((entry) => entry.id));
}

// The modules a module requires, each with its state. "blocked" when one is missing or has a version outside its range.
export function describeRequirements(module, modules = game.modules) {
  const list = [];
  let blocked = false;
  for (const required of asArray(module?.relationships?.requires)) {
    if (required.type && required.type !== "module") continue;
    const installed = modules.get(required.id);
    const entry = { id: required.id, title: installed?.title ?? required.id, state: "ok", tooltip: "" };
    const range = required.compatibility ?? {};
    if (!installed) {
      entry.state = "error";
      entry.tooltip = localize("SML.Modules.DepNotInstalled");
    } else if (range.minimum && isNewer(range.minimum, installed.version)) {
      entry.state = "error";
      entry.tooltip = localize("SML.Modules.DepTooOld", { version: range.minimum });
    } else if (range.maximum && isNewer(installed.version, range.maximum)) {
      entry.state = "error";
      entry.tooltip = localize("SML.Modules.DepTooNew", { version: range.maximum });
    } else if (range.verified && isNewer(installed.version, range.verified)) {
      entry.state = "warning";
      entry.tooltip = localize("SML.Modules.DepUnverified", { version: range.verified });
    }
    if (entry.state === "error") blocked = true;
    list.push(entry);
  }
  return { list, blocked };
}

// The game system is older or newer than the module allows (Foundry's #evaluateSystemCompatibility).
export function systemCompatibilityIssue(module, system = game.system) {
  const entry = asArray(module?.relationships?.systems).find((candidate) => candidate.id === system?.id);
  const { minimum, maximum } = entry?.compatibility ?? {};
  const version = system?.version ?? "";
  const data = { system: system?.title ?? system?.id ?? "", version };
  if (minimum && isNewer(minimum, version)) return localize("SML.Modules.SystemTooOld", { ...data, minimum });
  if (maximum && isNewer(version, maximum, { majorOnly: Number.isInteger(Number(maximum)) })) {
    return localize("SML.Modules.SystemTooNew", { ...data, maximum });
  }
  return "";
}

// "3 Actors, 2 Items" for the documents of the world that belong to a module (Foundry's own helper, it uses no state
// of its window).
export function formatDocumentSummary(counts, verbose, module) {
  const ModuleManagement = foundry.applications?.sidebar?.apps?.ModuleManagement;
  try {
    return ModuleManagement?.prototype?._formatDocumentSummary?.call(null, counts, verbose, module) ?? "";
  } catch (_error) {
    return "";
  }
}

function authorsHtml(module) {
  return asArray(module?.authors).map((author) => {
    const name = escapeHtml(author?.name ?? "");
    return author?.url ? `<a href="${escapeHtml(author.url)}" target="_blank" rel="noopener">${name}</a>` : name;
  }).join(", ");
}

// "checked" says whether a module is ticked right now (the manager's draft), "configured" which ones the world runs.
export function buildModuleRows({ checked, configured, editable = canManageModules(), pinnedIds = getPinnedModuleIds(), modules = game.modules } = {}) {
  const required = requiredByWorld();
  const pinned = new Set(pinnedIds);
  const rows = [];
  // values(): Foundry's collection iterates its modules, a plain Map its entries.
  for (const module of modules.values()) {
    if (!listsForSystem(module)) continue;
    const active = configured.has(module.id);
    if (!editable && !active) continue;
    const isChecked = checked(module.id);
    const requirements = describeRequirements(module, modules);
    const systemIssue = systemCompatibilityIssue(module);
    const isRequired = required.has(module.id);

    let tooltip = "";
    let enableable = true;
    if (requirements.blocked) {
      enableable = false;
      tooltip = localize("SML.Modules.DependencyIssues");
    }
    if (systemIssue) {
      enableable = false;
      tooltip = systemIssue;
    }
    if (isRequired) tooltip = localize("SML.Modules.RequiredByWorld");

    const counts = game.issues?.getSubTypeCountsFor?.(module);
    const authors = asArray(module.authors);
    rows.push({
      id: module.id,
      title: module.title ?? module.id,
      version: module.version ?? "",
      active,
      checked: isChecked,
      changed: isChecked !== active,
      required: isRequired,
      // A module that runs can always be switched off, even when its dependencies broke since.
      disabled: !editable || isRequired || (!enableable && !isChecked),
      tooltip,
      pinned: pinned.has(module.id),
      self: module.id === MODULE_ID,
      badge: module.getVersionBadge?.() ?? null,
      hasPacks: sizeOf(module.packs) > 0,
      hasLanguages: sizeOf(module.languages) > 0,
      description: module.description ?? "",
      authors: authorsHtml(module),
      authorsLabel: localize(authors.length > 1 ? "SML.Modules.Authors" : "SML.Modules.Author"),
      url: module.url ?? "",
      readme: module.readme ?? "",
      bugs: module.bugs ?? "",
      requires: requirements.list,
      documents: counts ? formatDocumentSummary(counts, false, module) : "",
      documentsVerbose: counts ? formatDocumentSummary(counts, true, module) : "",
      search: normalizeSearch([module.id, module.title, ...authors.map((author) => author?.name)].join(" "))
    });
  }
  const language = getSortLanguage();
  return rows.sort((left, right) => left.title.localeCompare(right.title, language, { sensitivity: "base" }));
}

// The filter goes by what the world runs, not by the ticks: unticking a module does not make it jump out of view.
export function rowVisible(row, { filter = MODULE_FILTERS.ALL, query = "" } = {}) {
  if (filter === MODULE_FILTERS.ACTIVE && !row.active) return false;
  if (filter === MODULE_FILTERS.INACTIVE && row.active) return false;
  const needle = normalizeSearch(query);
  return !needle || String(row.search ?? "").includes(needle);
}

export function countRows(rows) {
  const active = rows.filter((row) => row.active).length;
  return { [MODULE_FILTERS.ALL]: rows.length, [MODULE_FILTERS.ACTIVE]: active, [MODULE_FILTERS.INACTIVE]: rows.length - active };
}

// The modules switched on and off by the ticks, compared with what the world runs.
export function summarizeDraft(desiredIds, configured = new Set(getCurrentActiveModuleIds())) {
  const desired = new Set(desiredIds);
  return {
    on: Array.from(desired).filter((id) => !configured.has(id)),
    off: Array.from(configured).filter((id) => !desired.has(id))
  };
}

// Ticked modules whose required modules are not ticked (Foundry checks the same before it saves).
export function findMissingRequirements(desiredIds, modules = game.modules) {
  const desired = new Set(desiredIds);
  const problems = [];
  for (const id of desired) {
    const module = modules.get(id);
    if (!module) continue;
    const missing = asArray(module.relationships?.requires)
      .filter((entry) => (!entry.type || entry.type === "module") && !desired.has(entry.id))
      .map((entry) => modules.get(entry.id)?.title ?? entry.id);
    if (missing.length) problems.push({ id, title: module.title ?? id, missing });
  }
  return problems;
}

// Saves the ticked modules: the previous state becomes an automatic snapshot first, then Foundry asks to reload.
export async function saveModuleSelection(desiredIds) {
  if (!canManageModules()) {
    ui.notifications?.error(localize("SML.Notification.ManageModulesRequired"));
    return false;
  }
  const problems = findMissingRequirements(desiredIds);
  if (problems.length) {
    const [first] = problems;
    ui.notifications?.error(localizeHtml("SML.Modules.DepMissing", { module: first.title, missing: formatList(first.missing) }));
    return false;
  }
  const { on, off } = summarizeDraft(desiredIds);
  if (!on.length && !off.length) {
    ui.notifications?.info(localize("SML.Modules.NothingToSave"));
    return false;
  }

  const snapshot = await saveAutoSnapshot({ name: "" }, { nameKey: "SML.Modules.SnapshotName", descriptionKey: "SML.Modules.SnapshotDescription" });
  const configuration = Object.fromEntries(Array.from(new Set(desiredIds)).filter((id) => game.modules.has(id)).map((id) => [id, true]));
  await writeModuleConfiguration(configuration);
  ui.notifications?.info(localizeHtml("SML.Modules.Saved", { name: snapshot.name }));
  refreshManager();
  return true;
}
