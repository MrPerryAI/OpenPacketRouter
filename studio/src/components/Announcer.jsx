import {useEffect, useState} from "react";
import {listen} from "../announce.js";

/** Heard, not seen. Each entry is added to the log once, so only what is new is read. */
export default function Announcer() {
  const [entries, show] = useState([]);
  useEffect(() => listen(text => show(old => [...old.slice(-2), {key: (old.at(-1)?.key ?? 0) + 1, text}])), []);
  return <div id="announcer" className="sr-only" role="log" aria-live="polite" aria-relevant="additions">
    {entries.map(e => <div key={e.key}>{e.text}</div>)}
  </div>;
}
