// The "Did you know?" tips of the loadout manager (library tips.mjs). Pure data: the keys are the usage features of the module.

/** The tips, in the order they come. All of them are for those who manage modules (the manager only opens for them). */
export function managerTips() {
  return [
    { key: "loadoutCompared", text: "SML.Tips.compare", player: false, highlight: "[data-action='compareLoadouts']" },
    { key: "pinnedSaved", text: "SML.Tips.pinned", player: false, highlight: "[data-action='pinnedModules']" },
    { key: "bugHuntStarted", text: "SML.Tips.bugHunt", player: false, highlight: "[data-action='bugHunt']" },
    { key: "loadoutsImported", text: "SML.Tips.import", player: false, highlight: "[data-action='importProfiles']" },
    { key: "checkUndo", text: "SML.Tips.undo", player: false }
  ];
}
