// The optional desktop bridge. The Electron preload exposes window.oprDesktop; in a browser it is absent and nothing here runs.
// Projects use the one-file format from store.js (projectToFile / fileToProject): the desktop app only reads and writes that file
// (openProject returns its text, saveProject takes its text). The bridge adds the menu commands and the window's document state.
export const desktop = typeof window !== "undefined" && window.oprDesktop?.isDesktop ? window.oprDesktop : null;

let reported;
/** Tell the window title and the close prompt whether there are unsaved changes (only when the value changes). */
export function reportDirty(dirty) {
  if (!desktop || reported === dirty) return;
  reported = dirty;
  desktop.documentState?.({dirty});
}

/** A new document is on screen: `fromFile` when it came from a file the desktop app just opened (so Save can write back to it). */
export function reportLoaded(fromFile) {
  if (!desktop) return;
  reported = false;
  desktop.documentState?.({loaded: true, fromFile: !!fromFile, dirty: false});
}

/** Native File menu commands arrive here; each one runs the same Studio function the toolbar button runs. */
export function connectDesktop({specJson, getState, newBlankProject, openDesktopProject, saveProject}) {
  if (!desktop) return;
  desktop.onMenu(async action => {
    if (action === "snapshot") return {json: specJson(), actions: JSON.stringify(getState().actions)};
    if (action === "new") { newBlankProject(); return true; }
    if (action === "open") { await openDesktopProject(); return true; }
    if (action === "save") { await saveProject(); return true; }
    return null;
  });
  desktop.ready();
}
