import {useEffect} from "react";
import {useStore, getState, closeConsole, escape as escapeCable, togglePlay, stepForward, stepBack, toStart, undoDelete, undoAnnotations, redoAnnotations, restartSimulation} from "./store.js";
import Toolbar from "./components/Toolbar.jsx";
import {Toolbar as EditorBar} from "./components/Editor.jsx";
import NetMap from "./components/Map.jsx";
import Topology from "./components/Topology.jsx";
import Playback from "./components/Playback.jsx";
import {Actions, EventList} from "./components/ActionsPanel.jsx";
import DevicePanel from "./components/DevicePanel.jsx";
import Console from "./components/Console.jsx";
import {Guide, Badge} from "./components/Guide.jsx";
import {PortPicker, SerialDialog} from "./components/Cables.jsx";
import {Checks, CheckEditor} from "./components/Checks.jsx";

/** Space, arrows and Home drive playback unless the keystroke belongs to a field, button, device or cable. Escape closes the console. */
function useShortcuts() {
  useEffect(() => {
    const on = e => {
      if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && !e.altKey && !e.target.closest?.('input, select, textarea, [contenteditable]')) {
        const key = e.key.toLowerCase(), redo = key === "y" || (key === "z" && e.shiftKey);
        if (redo ? redoAnnotations() : key === "z" && (undoDelete() || undoAnnotations())) { e.preventDefault(); return; }
      }
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && (getState().tool === "cable" || getState().tool === "place" || getState().picker || getState().serialAsk) && escapeCable()) return;   // cable mode: Esc closes the picker, then leaves the mode
      if (e.key === "Escape" && getState().console !== null) { closeConsole(); return; }
      if (e.key === "Escape" && getState().selCable && !(e.target.closest && e.target.closest("input, select, textarea")) && escapeCable()) return;
      if (e.target.closest && e.target.closest("input, select, textarea, button, summary, label.file, .node, .cable-hit, .annotation")) return;
      if (!getState().sim) return;
      if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if (e.key === "ArrowRight") stepForward();
      else if (e.key === "ArrowLeft") stepBack();
      else if (e.key === "Home") toStart();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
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
  </>;
}
