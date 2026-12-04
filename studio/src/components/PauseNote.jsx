// Auto-play changes the frame counter and the step text many times a second, so those live regions are silent while it runs. This one line is
// spoken once when playback stops, saying where it stopped.
import {useEffect, useRef, useState} from "react";

export default function PauseNote({S}) {
  const [note, setNote] = useState(""), was = useRef(S.playing), at = useRef("");
  const n = S.sim ? S.sim.steps.length : 0;
  at.current = n ? `Paused at frame ${S.step + 1} of ${n}.` : "Paused.";
  useEffect(() => {
    if (S.playing) setNote("");
    else if (was.current) setNote(at.current);
    was.current = S.playing;
  }, [S.playing]);
  return <span className="sr-only" role="status" id="pauseNote">{note}</span>;
}
