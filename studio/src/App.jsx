import {useEffect} from "react";
import {useStore, getState, closeConsole, escape as escapeCable, togglePlay, stepForward, stepBack, toStart, undoLast, copyDevice, pasteDevice, cutDevice, duplicateDevice, selection, clearSelection, select, selectAll, deleteNodes, deleteLink, deleteConsole, redoLast, restartSimulation} from "./store.js";
import Toolbar from "./components/Toolbar.jsx";
import {Toolbar as EditorBar} from "./components/Editor.jsx";
import NetMap from "./components/Map.jsx";
import Topology from "./components/Topology.jsx";
import Playback from "./components/Playback.jsx";
import {SimDock} from "./components/SimPanel.jsx";
import {Actions, EventList} from "./components/ActionsPanel.jsx";
import DevicePanel from "./components/DevicePanel.jsx";
import Console from "./components/Console.jsx";
import {Guide, Badge} from "./components/Guide.jsx";
import {PortPicker, SerialDialog} from "./components/Cables.jsx";
import {Checks, CheckEditor} from "./components/Checks.jsx";
import Announcer from "./components/Announcer.jsx";

/** Space, arrows and Home drive playback unless the keystroke belongs to a field, button, device or cable. Escape closes the console. */
function useShortcuts() {
  useEffect(() => {
    // Clicking a blank part of a window leaves the focus on the page itself, so remember where the last click was.
    let clickedMap = true, clickedWindow = null;
    const down = e => { clickedMap = !!e.target.closest?.(".stage, .bar"); clickedWindow = e.target.closest?.("dialog, [role=dialog]"); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("focusin", down, true);   // the keyboard too: after a cut the focus is nowhere, and paste must still reach the map
    const on = e => {
      const S = getState();
      if (e.defaultPrevented) return;
      const editing = e.target.closest?.('input, select, textarea, [contenteditable]');
      // Delete, copy, cut, paste, duplicate and select all act on the map only from the map and the bars round it: not from a device window, the console or a dialog.
      const onMap = !editing && !e.target.closest?.("dialog, [role=dialog]") && (e.target === document.body ? clickedMap : !!e.target.closest?.(".stage, .bar"));
      // They take the selected devices, or the device with the keyboard focus when nothing is selected. Not one that was just let go:
      // it keeps the focus, marked, until the focus moves on.
      const device = e.target.closest?.(".node");
      const focused = device && !device.hasAttribute("data-dropped") ? device.dataset.node : undefined;
      const aim = () => { if (focused && !S.selected) select(focused); return selection().length > 0; };
      if (onMap && (e.key === "Delete" || e.key === "Backspace") && !S.selNote && (focused || S.selected || S.selCable)) {
        e.preventDefault();
        if (S.selCable) (S.selCable.kind === "console" ? deleteConsole : deleteLink)(S.selCable.i);
        else if (aim()) deleteNodes(selection());
        return;
      }
      if (!editing && (e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase(), redo = key === "y" || (key === "z" && e.shiftKey);
        const act = !e.shiftKey && {   // with Shift these are the browser's own
          c: () => (focused || !window.getSelection()?.toString()) && aim() && copyDevice(),
          x: () => (focused || !window.getSelection()?.toString()) && aim() && cutDevice(),
          d: () => aim() && duplicateDevice(),
          v: pasteDevice,
          a: () => S.spec?.nodes.length > 0 && (selectAll(), true),
        }[key];
        if (onMap && act && act()) {
          e.preventDefault();
          return;
        }
        // Undo also works from the side panel, but not from the console or a device window: Ctrl+Z means something else there.
        const elsewhere = e.target === document.body ? !!clickedWindow?.getClientRects().length : !!e.target.closest?.("dialog, [role=dialog]");
        if (!elsewhere && (redo ? redoLast() : key === "z" && undoLast())) { e.preventDefault(); return; }
      }
      if (e.key === "Escape" && (["cable", "note", "place"].includes(S.tool) || S.picker || S.serialAsk) && escapeCable()) return;   // cable mode: Esc closes the picker, then leaves the mode
      if (e.key === "Escape" && S.inspect && !e.target.closest?.("input:not([type=checkbox], [type=radio]), textarea")) return;   // the frame inspector closes itself
      if (e.key === "Escape" && getState().console !== null) { closeConsole(); return; }
      if (e.key === "Escape" && getState().selCable && !(e.target.closest && e.target.closest("input, select, textarea")) && escapeCable()) return;
      // The front device window, also from the controls behind it. A dialog, a menu or a field keeps its own Escape.
      if (e.key === "Escape" && !e.target.closest?.('dialog, [role=dialog], [role=menu], .export-menu[open], textarea, select, input:not([type=checkbox], [type=radio]), [contenteditable]')) {
        const close = document.querySelector(".dw-window.active > .dw-title button");
        if (close) { e.preventDefault(); close.click(); return; }
      }
      if (e.key === "Escape" && onMap) {
        clearSelection();
        device?.setAttribute("data-dropped", "");
        return;
      }
      if (e.target.closest && e.target.closest("input, select, textarea, button, summary, label.file, .node, .cable-hit, .annotation, #guideBody")) return;
      if (!getState().sim) return;
      if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if (e.key === "ArrowRight") stepForward();
      else if (e.key === "ArrowLeft") stepBack();
      else if (e.key === "Home") toStart();
    };
    document.addEventListener("keydown", on);
    return () => { document.removeEventListener("keydown", on); window.removeEventListener("pointerdown", down, true); window.removeEventListener("focusin", down, true); };
  }, []);
}

export default function App() {
  const S = useStore();
  useShortcuts();
  useEffect(() => { document.body.dataset.ready = S.ready ? "1" : ""; }, [S.ready]);
  const spec = S.spec;
  return <>
    <a className="skip" href="#map">Skip to the network map</a>
    <Toolbar />
    <main>
      <section className="stage">
        <div id="title" className="title">{spec ? (spec.name || S.name || "Untitled network") : ""}{spec?.about && !S.guide && <small>{spec.about}</small>}</div>
        <div id="errors" className="errors" role="alert" hidden={!S.errors.length}>{S.errors.join("\n")}</div>
        {S.stopped && <div id="simStopped" className="errors sim-stopped" role="alert"><span>The simulation stopped because of an error. Your devices and their settings are kept.</span>
          <button type="button" onClick={restartSimulation}>Restart the simulation</button></div>}
        <EditorBar />
        <NetMap />
        <Playback />
        <Topology />
      </section>
      <aside className="side">
        {S.mode === "sim" && <SimDock S={S} />}
        <Checks />
        <Badge />
        <Guide />
        <Actions />
        <EventList />
        <DevicePanel />
      </aside>
    </main>
    <Console />
    <PortPicker />
    <SerialDialog />
    <CheckEditor />
    <Announcer />
  </>;
}
