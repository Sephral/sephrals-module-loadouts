import assert from "node:assert/strict";
import test from "node:test";

import { createTestEnvironment, modulePath } from "./helpers/test-helpers.mjs";

const env = createTestEnvironment();
const { __test__ } = await import(modulePath("scripts/sml.js"));
const MODULE_ID = __test__.MODULE_ID;
const VALUE = "value";

function activate(...ids) {
  env.state.settingsValues.set("core.moduleConfiguration", Object.fromEntries([MODULE_ID, ...ids].map((id) => [id, true])));
}

function side(name, moduleIds, versions = {}, settings = {}) {
  return { name, moduleIds, versions, settings };
}

test.beforeEach(() => {
  env.reset();
  __test__.resetModuleTranslations();
  __test__.resetInstallationStore();
  env.addModule(MODULE_ID, { title: "Sephral’s Module Loadouts" });
  env.addModule("lib", { title: "Library" });
  env.addModule("heavy", { title: "Heavy", relationships: { requires: [{ id: "lib", type: "module" }] } });
  env.addModule("other", { title: "Other", version: "2.0.0" });
  activate("lib", "heavy", "other");
  env.state.settingsValues.set(`${MODULE_ID}.${__test__.WORLD_PROFILES_SETTING}`, { version: __test__.STORAGE_VERSION, profiles: [] });
});

test.after(() => {
  env.restore();
});

test("compareSides sorts modules into only A, only B and both and names the ones that are not installed", () => {
  const result = __test__.compareSides(side("A", ["x", "y", "gone"]), side("B", ["y", "z", "gone"]), { installed: (id) => id !== "gone" });
  assert.deepEqual(result.onlyA, ["x"]);
  assert.deepEqual(result.onlyB, ["z"]);
  assert.deepEqual(result.both, ["y", "gone"]);
  assert.deepEqual(result.notInstalled, [{ id: "gone", in: "both" }]);
  assert.equal(result.identical, false);
});

test("compareSides reports version differences only for modules both sides have with a version", () => {
  const result = __test__.compareSides(
    side("A", ["x", "y", "z"], { x: "1.0.0", y: "1.0.0" }),
    side("B", ["x", "y", "z"], { x: "1.1.0", y: "1.0.0", z: "3" })
  );
  assert.deepEqual(result.versions, [{ id: "x", a: "1.0.0", b: "1.1.0" }]);
});

test("compareSides compares saved settings by value, leaves out equal ones and tells what a side does not save", () => {
  const result = __test__.compareSides(
    side("A", [], {}, { "m.same": { kind: VALUE, value: { a: 1, b: 2 } }, "m.diff": { kind: VALUE, value: 1 }, "m.only": { kind: VALUE, value: true }, "m.reset": { kind: "default" } }),
    side("B", [], {}, { "m.same": { kind: VALUE, value: { b: 2, a: 1 } }, "m.diff": { kind: VALUE, value: 2 }, "m.reset": { kind: "default" } })
  );
  assert.deepEqual(result.settings.map((entry) => entry.key), ["m.diff", "m.only"]);
  assert.equal(result.settings[1].b.kind, "absent");
});

test("two identical sides are identical", () => {
  const same = () => side("A", ["x"], { x: "1" }, { "m.k": { kind: VALUE, value: 1 } });
  assert.equal(__test__.compareSides(same(), same()).identical, true);
});

test("a loadout compared with the current state reads the running modules, versions and stored settings", () => {
  const saved = __test__.createCurrentProfile({ name: "Saved", moduleIds: ["lib", "heavy"], settings: { mode: "visible", capturedAt: "2026-12-01T00:00:00.000Z", values: { "other.mode": "b" }, defaults: [] } });
  env.state.settingsValues.set(`${MODULE_ID}.${__test__.WORLD_PROFILES_SETTING}`, { version: __test__.STORAGE_VERSION, profiles: [saved] });
  const comparison = __test__.buildLoadoutComparison("current", saved.id);
  assert.ok(comparison.a.isCurrent);
  assert.deepEqual(comparison.onlyA, ["other", MODULE_ID]);
  assert.deepEqual(comparison.onlyB, []);
  assert.deepEqual(comparison.both.sort(), ["heavy", "lib"]);
  // The running world has no stored value here, and the setting is unknown, so it counts as "default".
  assert.equal(comparison.settings.length, 1);
  assert.equal(comparison.settings[0].a.kind, "default");
});

test("buildLoadoutComparison finds loadouts by name and answers null for an unknown one", () => {
  const saved = __test__.createCurrentProfile({ name: "Saved", moduleIds: ["lib"] });
  env.state.settingsValues.set(`${MODULE_ID}.${__test__.WORLD_PROFILES_SETTING}`, { version: __test__.STORAGE_VERSION, profiles: [saved] });
  assert.ok(__test__.buildLoadoutComparison("saved", "current"));
  assert.equal(__test__.buildLoadoutComparison("nope", "current"), null);
});

test("the two argument API returns plain data and the one argument API keeps its shape", () => {
  const saved = __test__.createCurrentProfile({ name: "Saved", moduleIds: ["lib"] });
  env.state.settingsValues.set(`${MODULE_ID}.${__test__.WORLD_PROFILES_SETTING}`, { version: __test__.STORAGE_VERSION, profiles: [saved] });
  const api = __test__.createApi();
  const data = api.compare("Saved", "current");
  assert.deepEqual(Object.keys(data).sort(), ["a", "b", "both", "identical", "notInstalled", "onlyA", "onlyB", "settings", "versions"]);
  assert.deepEqual(Object.keys(api.compare("Saved")).sort(), ["missing", "settings", "toDisable", "toEnable"]);
});

test("the start card is offered below two own loadouts and snapshots do not count", () => {
  const own = (name) => ({ name });
  const snapshot = { name: "snap", auto: true };
  assert.equal(__test__.shouldOfferStartCard({ profiles: [], enabled: true }), true);
  assert.equal(__test__.shouldOfferStartCard({ profiles: [own("a"), snapshot], enabled: true }), true);
  assert.equal(__test__.shouldOfferStartCard({ profiles: [own("a"), own("b")], enabled: true }), false);
  assert.equal(__test__.shouldOfferStartCard({ profiles: [], enabled: false }), false);
});

test("the Minimal starter is this module plus what it needs, Now is the active modules", () => {
  const minimal = __test__.planStarter("minimal", { closure: (ids) => new Set([...ids, "needed"]) });
  assert.deepEqual(minimal.moduleIds, [MODULE_ID, "needed"]);
  const now = __test__.planStarter("now", { activeIds: ["a", "b"], date: new Date(2026, 11, 4) });
  assert.deepEqual(now.moduleIds, ["a", "b"]);
  assert.equal(now.settings, "visible");
});

test("createStarters saves both loadouts tagged as starters, never over an existing name", async () => {
  const saved = await __test__.createStarters(["now", "minimal"], { notify: false });
  assert.equal(saved.length, 2);
  const profiles = __test__.getProfilesForScope(__test__.PROFILE_SCOPES.WORLD).profiles;
  assert.equal(profiles.length, 2);
  assert.ok(profiles.every((profile) => profile.tags.includes("starter")));
  assert.deepEqual(profiles.find((profile) => profile.name === "SML.Starter.Minimal.Name").moduleIds, [MODULE_ID]);
  const again = await __test__.createStarters(["minimal"], { notify: false });
  assert.equal(again[0].name, "SML.Starter.Minimal.Name (2)");
  assert.deepEqual(await __test__.createStarters(["bogus"], { notify: false }), []);
});
