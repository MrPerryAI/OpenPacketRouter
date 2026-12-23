// The two boot monitors, reached by interrupting a start at the console: a router's (`rommon 1 >`) and a switch's (`switch:`).
// Teaching model of what password recovery needs on real equipment: the router's configuration register, the switch's saved
// configuration file renamed aside, and the command that starts the device again.

const HELP = {
  router: [["confreg VALUE", "Set the configuration register: 0x2142 starts without the saved settings, 0x2102 with them"], ["reset", "Start the router again"]],
  switch: [["flash_init", "Make the flash memory ready"], ["dir flash:", "List the files in flash memory"], ["rename OLD NEW", "Rename a file, such as flash:config.text to flash:config.old"], ["boot", "Start the switch"]],
};
export const monitorHelp = kind => HELP[kind].map(([name, what]) => `  ${name.padEnd(16)}${what}`).join("\n");
export const monitorPrompt = (kind, count) => kind === "router" ? `rommon ${count} > ` : "switch: ";

/** Run one line in the boot monitor. Returns {output, changed, started}. */
export function monitorExec(backend, device, line) {
  const kind = backend.kind(device), [word, ...rest] = line.trim().split(/\s+/), command = word.toLowerCase();
  const say = (output, changed = null) => ({output, changed});
  if (command === "?" || command === "help") return say(monitorHelp(kind));
  if (command === (kind === "router" ? "reset" : "boot") && !rest.length) {
    backend.resume(device);
    return {output: `${device} is starting.`, changed: "reload", started: true};
  }
  if (kind === "router" && command === "confreg") {
    if (rest.length !== 1) return say("% Use confreg 0x2142 or confreg 0x2102");
    backend.setRegister(device, rest[0]);
    return say("Type reset to start the router with this setting.", "spec");
  }
  if (kind === "switch") {
    if (command === "flash_init" && !rest.length) return say("Flash memory is ready.");
    if (command === "dir" && rest.join() === "flash:") return say(backend.configFiles(device).join("\n") || "(no files)");
    if (command === "rename" && rest.length === 2) {
      backend.renameStartup(device, rest[0], rest[1]);
      return say("", "spec");
    }
  }
  return say("% The boot monitor does not know that command (type ? to see what it takes)");
}
