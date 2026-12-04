import {setTimeout as wait} from "node:timers/promises";
import {createSession} from "../app-dist/cli/src/index.js";
import {engineBackend} from "../app-dist/cli/src/backends/engine.js";

export function projectTerminal(spec) {
  const backend = engineBackend(spec);
  const devices = backend.devices();
  let session, executing = false;
  const status = output => ({output, prompt: session.closed ? "" : session.prompt(), hidden: session.hiddenInput});
  return {
    devices,
    connect(device) {
      if (executing) throw new Error("Wait for the current command.");
      if (typeof device !== "string" || !devices.includes(device)) throw new Error("Choose a device in this project.");
      session?.close();
      session = createSession(backend, device);
      return status(session.greeting);
    },
    async input(line) {
      if (!session || session.closed || executing) throw new Error("Connect to a device before entering commands.");
      if (typeof line !== "string" || line.length > 8192 || /[\x00-\x1f\x7f]/.test(line)) throw new Error("Enter a single command line (up to 8192 characters).");
      executing = true;
      try {
        const result = session.exec(line);
        if (result.delayMs) await wait(result.delayMs);
        return status(result.output);
      } finally { executing = false; }
    },
    close() { session?.close(); },
  };
}
