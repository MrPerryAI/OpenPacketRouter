// The desktop preload is absent when Studio runs in a browser.
export const desktop = typeof window !== "undefined" && window.oprDesktop?.isDesktop ? window.oprDesktop : null;

let revision = 0;
let previous;
const fingerprint = (spec, actions) => JSON.stringify([spec, actions]);

export function desktopLoaded(spec, actions, type) {
  if (!desktop) return;
  previous = fingerprint(spec, actions);
  desktop.project.changed(++revision, type);
}

export function desktopEdited(spec, actions) {
  if (!desktop) return;
  const next = fingerprint(spec, actions);
  if (next === previous) return;
  previous = next;
  desktop.project.changed(++revision, "edited");
}

export function connectDesktop({getState, specJson, load, newBlankProject, set}) {
  if (!desktop) return;
  desktop.onMenu((action, data) => {
    if (action === "snapshot") return {revision, json: specJson(), actions: JSON.stringify(getState().actions)};
    if (action === "new") return newBlankProject();
    if (action === "load" && load(data.spec, data.actions, data.name, "file")) {
      set({labValue: ""});
      return true;
    }
    return false;
  });
  desktop.project.ready();
}

export const confirmReplace = () => desktop.project.confirmReplace().catch(() => false);
