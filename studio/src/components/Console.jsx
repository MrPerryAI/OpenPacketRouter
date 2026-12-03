// The multi-tab CLI console: a draggable window running the project's CLI (cli/) on the engine backend, one tab per device.
import {useEffect, useRef, useState} from "react";
import {useStore, closeConsole, switchTab, closeTab, consoleSession, consoleEnter, consoleComplete, consoleHelp, consoleHistory, consolePrompt, consoleAbort} from "../store.js";

export default function Console() {
  const S = useStore(), c = consoleSession(), open = S.console !== null;
  const [value, setValue] = useState("");
  const input = useRef(null), out = useRef(null), box = useRef(null);
  useEffect(() => { if (open) input.current?.focus(); }, [S.focusTick, open]);
  useEffect(() => { setValue(""); }, [S.console, c?.cli.closed]);
  useEffect(() => { if (out.current) out.current.scrollTop = out.current.scrollHeight; }, [c && c.log, S.console]);

  const key = e => {
    if (!c) return;
    if (c.cli.busy) {   // a ping or traceroute holds the console: keys are not taken, Ctrl-Shift-6 (Ctrl-^) stops it
      if (e.ctrlKey && (e.key === "^" || e.key === "6" || e.code === "Digit6" || e.key === "\x1e")) { e.preventDefault(); consoleAbort(); }
      else if (!(e.ctrlKey || e.metaKey) && e.key.length === 1 || e.key === "Enter" || e.key === "Backspace") e.preventDefault();
      return;
    }
    if (e.key === "Enter") { const line = value; setValue(""); consoleEnter(line); }
    else if (c.cli.authenticating || c.cli.closed || c.lookupTimer) return;
    else if (e.key === "Tab") { e.preventDefault(); setValue(consoleComplete(value)); }
    else if (e.key === "?") { e.preventDefault(); consoleHelp(value); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); setValue(consoleHistory(e.key === "ArrowUp" ? -1 : 1)); }
    else if (e.key === "z" && e.ctrlKey) { e.preventDefault(); setValue(""); consoleEnter("end"); }
  };
  const drag = e => {                                           // drag the console by its title bar
    if (e.target.closest("button")) return;
    const el = box.current, r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = ev => { el.style.left = `${Math.max(0, Math.min(innerWidth - 80, ev.clientX - dx))}px`; el.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy))}px`;
      el.style.right = "auto"; el.style.bottom = "auto"; };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  return <section id="console" className="console" hidden={!open} ref={box}>
    <div className="console-head" onPointerDown={drag}><span id="consoleTitle">{c ? `Console: ${c.cli.device}` : "Console"}</span><button id="consoleClose" title="Close the console" onClick={closeConsole}>✕</button></div>
    <div id="consoleTabs" className="console-tabs" role="tablist" aria-label="Open consoles">
      {[...S.sessions.keys()].map(name => <div key={name} className={`tab${name === S.console ? " on" : ""}`} data-tab={name} role="tab" aria-selected={name === S.console} onClick={() => switchTab(name)}>
        <span>{name}</span><button title="Close this console" aria-label={`Close console ${name}`} onClick={e => { e.stopPropagation(); closeTab(name); }}>✕</button>
      </div>)}
    </div>
    <pre id="consoleOut" className="console-out" ref={out}>{c ? c.log : ""}</pre>
    <div className="console-in"><span id="consolePrompt">{c?.cli.busy ? "" : consolePrompt(c)}</span>
      <input id="consoleInput" ref={input} type={c?.cli.hiddenInput ? "password" : "text"} readOnly={!!(c?.cli.closed || c?.lookupTimer || c?.cli.busy)} placeholder={c?.cli.closed ? "Press Enter to start a session" : c?.cli.busy ? "Busy: Ctrl-Shift-6 stops the ping or traceroute" : undefined} autoComplete="off" spellCheck={false} aria-label="Command" value={value} onChange={e => setValue(e.target.value)} onKeyDown={key} />
      {c?.cli.busy && <button id="consoleAbort" title="Stop the running ping or traceroute (Ctrl-Shift-6)" onClick={() => { consoleAbort(); input.current?.focus(); }}>Stop (Ctrl-Shift-6)</button>}</div>
  </section>;
}
