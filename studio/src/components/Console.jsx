// The multi-tab CLI console: a draggable window running the project's CLI (cli/) on the engine backend, one tab per device.
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {arrowKeys} from "./roving.js";
import {useStore, closeConsole, switchTab, closeTab, consoleSession, pasteCommands, consoleEnter, consoleComplete, consoleHelp, consoleHistory, consolePrompt, consoleAbort} from "../store.js";

export function ConsoleBanner({id, device}) {
  return <>{device}{">  "}<span id={id}>Type ? for help. Ctrl+Space completes commands.</span>{"\n\n"}</>;
}

const tabId = name => `consoleTab-${name.replace(/\s/g, "_")}`;   // aria-owns separates ids with spaces

export default function Console() {
  const S = useStore(), c = consoleSession(), open = S.console !== null;
  const [value, setValue] = useState("");
  const input = useRef(null), out = useRef(null), box = useRef(null), opener = useRef(null), tabKeys = useRef(false);   // tabKeys: an arrow key moved to another tab, so focus stays on the tab strip
  useLayoutEffect(() => {
    if (open) {
      const active = document.activeElement;
      if (!box.current.contains(active)) opener.current = active;
      if (!tabKeys.current) input.current?.focus();
    } else {
      opener.current?.focus();
      opener.current = null;
    }
  }, [S.focusTick, open]);
  useEffect(() => { setValue(""); }, [S.console, c?.cli.closed]);
  useEffect(() => { if (out.current) out.current.scrollTop = out.current.scrollHeight; }, [c && c.log, S.console]);

  const canComplete = c && !c.cli.busy && !c.cli.authenticating && !c.cli.closed && !c.lookupTimer && !c.more;
  const complete = () => setValue(consoleComplete(value));
  const key = e => {
    if (!c) return;
    if (c.cli.toolActive && e.ctrlKey && e.key === "c" && !window.getSelection()?.toString()) {
      e.preventDefault(); setValue(""); consoleAbort(); return;
    }
    if (c.cli.busy) {   // a ping or traceroute holds the console: keys are not taken, Ctrl-Shift-6 (Ctrl-^) stops it
      if (e.ctrlKey && (e.key === "^" || e.key === "6" || e.code === "Digit6" || e.key === "\x1e")) { e.preventDefault(); consoleAbort(); }
      else if (!(e.ctrlKey || e.metaKey) && e.key.length === 1 || e.key === "Enter" || e.key === "Backspace") e.preventDefault();
      return;
    }
    if (e.key === "Enter") { const line = value; setValue(""); consoleEnter(line); }
    else if (c.cli.authenticating || c.cli.closed || c.lookupTimer) return;
    else if (canComplete && ((e.key === " " && e.ctrlKey) || (e.key === "Tab" && !e.ctrlKey && value.trim())) && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      if (e.key !== "Tab" || c.cli.complete(value).options.length === 1) complete();
    }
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
  return <section id="console" className="console" role="dialog" aria-labelledby="consoleTitle" hidden={!open} ref={box}
    onKeyDown={e => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeConsole();
    }}>
    <div className="console-head" onPointerDown={drag}><span id="consoleTitle">{c ? `Console: ${c.cli.device}` : "Console"}</span><button id="consoleClose" aria-label="Close the console" onClick={closeConsole}>✕</button></div>
    <div id="consoleTabs" className="console-tabs" onKeyDown={e => { tabKeys.current = !!arrowKeys(e, '[role="tab"]'); }} onKeyUp={() => { tabKeys.current = false; }} onPointerDown={() => { tabKeys.current = false; }}>
      {/* the list owns the tabs only: a close button beside each is not a tab */}
      <span className="sr-only" role="tablist" aria-label="Open consoles" aria-owns={[...S.sessions.keys()].map(tabId).join(" ")} />
      {[...S.sessions.keys()].map(name => <div key={name} role="presentation" className={`tab${name === S.console ? " on" : ""}`} data-tab={name}>
        <button role="tab" id={tabId(name)} aria-controls="consoleOut" aria-selected={name === S.console} tabIndex={name === S.console ? 0 : -1} onClick={() => switchTab(name)}><span>{name}</span></button>
        <button title="Close this console" aria-label={`Close console ${name}`} onClick={() => { closeTab(name); input.current?.focus(); }}>✕</button>
      </div>)}
    </div>
    <pre id="consoleOut" className="console-out" ref={out} role="tabpanel" aria-labelledby={S.console ? tabId(S.console) : undefined}>{c && <><ConsoleBanner id="consoleCompleteHint" device={c.cli.device} />{c.log}</>}</pre>
    <div className="console-in"><span id="consolePrompt">{c?.cli.busy ? "" : consolePrompt(c)}</span>
      <input onPaste={e => pasteCommands(e, setValue)} id="consoleInput" ref={input} type={c?.cli.hiddenInput ? "password" : "text"} readOnly={!!(c?.cli.closed || c?.lookupTimer || c?.cli.busy)} placeholder={c?.cli.closed ? "Press Enter to start a session" : c?.cli.busy ? "Busy: Ctrl-Shift-6 stops the ping or traceroute" : undefined} autoComplete="off" spellCheck={false} aria-label="Command" aria-describedby="consoleCompleteHint" aria-keyshortcuts="Control+Space" value={value} onChange={e => setValue(e.target.value)} onKeyDown={key} />
      <button className="cli-complete" disabled={!canComplete} onClick={complete}>Complete</button>
      {c?.cli.busy && <button id="consoleAbort" title="Stop the running ping or traceroute (Ctrl-Shift-6)" onClick={() => { consoleAbort(); input.current?.focus(); }}>Stop (Ctrl-Shift-6)</button>}
    </div>
  </section>;
}
