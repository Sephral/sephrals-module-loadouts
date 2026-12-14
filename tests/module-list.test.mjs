import assert from "node:assert/strict";
import test from "node:test";

import { createTestEnvironment, flushPromises, modulePath } from "./helpers/test-helpers.mjs";

const env = createTestEnvironment();
const { __test__ } = await import(modulePath("scripts/sml.js"));
const MOD = __test__.MODULE_ID;

function configured() {
  return Object.keys(env.state.settingsValues.get("core.moduleConfiguration")).sort();
}

test.beforeEach(() => {
  env.reset();
  __test__.resetInstallationStore();
  env.addModule(MOD, { title: "Sephral’s Module Loadouts" });
  env.addModule("module-a", { title: "Alpha", authors: [{ name: "Zoë Writer", url: "https://example.com" }] });
  env.addModule("module-b", { title: "Beta", relationships: { requires: [{ id: "module-lib", type: "module", compatibility: { minimum: "1.0.0" } }] } });
  env.addModule("module-lib", { title: "Library", library: true });
  env.addModule("module-broken", { title: "Broken", relationships: { requires: [{ id: "module-gone", type: "module" }] } });
  env.addModule("module-old", { title: "Old Dependency", relationships: { requires: [{ id: "module-a", type: "module", compatibility: { minimum: "2.0.0" } }] } });
  env.state.settingsValues.set("core.moduleConfiguration", { [MOD]: true, "module-a": true });
  env.state.settingsValues.set(`${MOD}.${__test__.WORLD_PROFILES_SETTING}`, { version: 2, profiles: [] });
});

test.after(() => {
  env.restore();
});

test("rows follow Foundry's list: sorted, ticked, blocked dependencies and other systems", () => {
  const systemOnly = env.addModule("module-other-system", { title: "Other System Tool" });
  systemOnly.relationships.systems = [{ id: "pf2e" }];
  const ticks = new Map([["module-b", true]]);
  const active = new Set([MOD, "module-a", "module-broken"]);
  const rows = __test__.buildModuleRows({ checked: (id) => ticks.get(id) ?? active.has(id), configured: active, pinnedIds: ["module-a"] });
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));

  assert.deepEqual(rows.map((row) => row.title), ["Alpha", "Beta", "Broken", "Library", "Old Dependency", "Sephral’s Module Loadouts"]);
  assert.equal(byId["module-other-system"], undefined);
  assert.equal(byId["module-a"].pinned, true);
  assert.match(byId["module-a"].authors, /<a href="https:\/\/example.com"/);
  assert.equal(byId["module-a"].search.includes("zoe writer"), true);
  assert.equal(byId["module-b"].changed, true);
  assert.equal(byId["module-b"].checked, true);
  // A missing dependency blocks switching on, but a module that runs can still be switched off.
  assert.equal(byId["module-broken"].disabled, false);
  assert.equal(byId["module-broken"].tooltip, "SML.Modules.DependencyIssues");
  assert.equal(byId["module-broken"].requires[0].state, "error");
  assert.equal(byId["module-old"].disabled, true);
  assert.equal(byId["module-old"].requires[0].tooltip, "SML.Modules.DepTooOld");

  // Users without the module permission see only what runs, nothing to tick.
  const view = __test__.buildModuleRows({ checked: (id) => active.has(id), configured: active, editable: false });
  assert.deepEqual(view.map((row) => row.id).sort(), [MOD, "module-a", "module-broken"].sort());
  assert.equal(view.every((row) => row.disabled), true);
});

test("modules the world or the system require stay ticked, a too old system blocks a module", () => {
  env.state.world.relationships = { requires: [{ id: "module-lib", type: "module" }] };
  const tool = env.addModule("module-sys", { title: "System Tool" });
  tool.relationships.systems = [{ id: "dnd5e", compatibility: { minimum: "6.0.0" } }];
  env.game.system = { id: "dnd5e", title: "D&D", version: "5.3.3", relationships: { requires: [] } };
  try {
    const active = new Set([MOD, "module-lib"]);
    const rows = __test__.buildModuleRows({ checked: (id) => active.has(id), configured: active });
    const lib = rows.find((row) => row.id === "module-lib");
    assert.equal(lib.required, true);
    assert.equal(lib.disabled, true);
    const sys = rows.find((row) => row.id === "module-sys");
    assert.equal(sys.disabled, true);
    assert.equal(sys.tooltip, "SML.Modules.SystemTooOld");
  } finally {
    delete env.game.system;
    delete env.state.world.relationships;
  }
});

test("filters go by what the world runs, the search ignores case and accents", () => {
  const rows = [
    { id: "a", active: true, search: __test__.normalizeSearch("module-a Alpha Zoë") },
    { id: "b", active: false, search: __test__.normalizeSearch("module-b Beta") }
  ];
  assert.deepEqual(rows.filter((row) => __test__.rowVisible(row, { filter: "active" })).map((row) => row.id), ["a"]);
  assert.deepEqual(rows.filter((row) => __test__.rowVisible(row, { filter: "inactive" })).map((row) => row.id), ["b"]);
  assert.deepEqual(rows.filter((row) => __test__.rowVisible(row, { query: "ZOE" })).map((row) => row.id), ["a"]);
  assert.deepEqual(__test__.countRows(rows), { all: 2, active: 1, inactive: 1 });
  assert.deepEqual(__test__.summarizeDraft(["a", "c"], new Set(["a", "b"])), { on: ["c"], off: ["b"] });
});

test("saving checks dependencies, keeps a snapshot and asks for the reload", async () => {
  env.state.userCanManage = true;
  // Beta without its library is refused, like Foundry refuses it.
  assert.equal(await __test__.saveModuleSelection([MOD, "module-a", "module-b"]), false);
  assert.equal(env.state.notifications.error.at(-1), "SML.Modules.DepMissing");
  // Like Foundry: a ticked module whose dependency is not installed blocks the save as well.
  assert.equal(await __test__.saveModuleSelection([MOD, "module-a", "module-broken"]), false);
  assert.deepEqual(configured(), [MOD, "module-a"].sort());

  // Nothing changed: nothing written.
  assert.equal(await __test__.saveModuleSelection([MOD, "module-a"]), false);
  assert.equal(env.state.notifications.info.at(-1), "SML.Modules.NothingToSave");

  assert.equal(await __test__.saveModuleSelection([MOD, "module-b", "module-lib"]), true);
  assert.deepEqual(configured(), [MOD, "module-b", "module-lib"].sort());
  assert.deepEqual(env.state.reloadCalls, [{ world: true }]);
  const profiles = env.state.settingsValues.get(`${MOD}.${__test__.WORLD_PROFILES_SETTING}`).profiles;
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].auto, true);
  assert.deepEqual(profiles[0].moduleIds.slice().sort(), [MOD, "module-a"].sort());

  // Switching Module Loadouts itself off is allowed here, like in Foundry's list.
  assert.equal(await __test__.saveModuleSelection(["module-a"]), true);
  assert.deepEqual(configured(), ["module-a"]);
});

test("the manager keeps ticks as a draft, takes the dependency answer and opens on the module tab from the button", async () => {
  const app = __test__.openManager({ tab: "modules" });
  await flushPromises();
  assert.equal(app._tab, "modules");
  assert.equal(app._isModuleChecked("module-a"), true);
  app._setModuleChecked("module-a", false);
  assert.deepEqual(Array.from(app._moduleDraft), [["module-a", false]]);
  app._setModuleChecked("module-a", true);
  assert.equal(app._moduleDraft.size, 0);

  // Foundry's dependency question: enabling Beta with its library, disabling keeps what was left unticked.
  app._onSelectDependencies({ "module-b": true, "module-lib": true }, true);
  assert.deepEqual(app._desiredModuleIds().sort(), [MOD, "module-a", "module-b", "module-lib"].sort());
  app._onSelectDependencies({ "module-b": true, "module-lib": false }, false);
  assert.deepEqual(app._desiredModuleIds().sort(), [MOD, "module-a", "module-lib"].sort());

  const list = __test__.presentModuleList({
    checked: (id) => app._isModuleChecked(id),
    configured: app._configuredModules(),
    editable: true,
    filter: "all",
    query: "",
    expanded: false
  });
  assert.equal(list.dirty, true);
  assert.equal(list.summary, "SML.Modules.Changes");
  assert.deepEqual(list.filters.map((entry) => entry.id), ["all", "active", "inactive"]);

  // Without a tab the manager keeps the one it shows.
  __test__.openManager();
  assert.equal(app._tab, "modules");
  await app.close();
  assert.equal(__test__.openManager()._tab, "loadouts");
  await __test__.getManagerApp().close();
});

test("the sample module list shows every state without touching the world", () => {
  const rows = __test__.buildSampleModuleRows();
  assert.equal(rows.length, 11);
  assert.equal(rows.filter((row) => row.changed).length, 2);
  assert.ok(rows.some((row) => row.disabled && row.badge.type === "error"));
  assert.ok(rows.some((row) => row.pinned));
  assert.ok(rows.some((row) => row.badge.type === "warning"));
  assert.deepEqual(configured(), [MOD, "module-a"].sort());
});
