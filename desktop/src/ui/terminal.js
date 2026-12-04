import {Terminal} from "/vendor/xterm.mjs";
import {FitAddon} from "/vendor/addon-fit.mjs";

const api = window.oprDesktop.terminal;
const output = new Terminal({disableStdin: true, convertEol: true, screenReaderMode: true, scrollback: 2000});
const fit = new FitAddon();
const panel = document.querySelector("#output");
output.loadAddon(fit);
output.open(panel);
new ResizeObserver(() => fit.fit()).observe(panel);
const devices = document.querySelector("#device");
const connect = document.querySelector("#connect");
const form = document.querySelector("form");
const prompt = document.querySelector("#prompt");
const line = document.querySelector("#line");
let busy = false;

function print(result) {
  if (result.output) output.writeln(result.output);
  prompt.textContent = result.prompt || "Disconnected";
  line.type = result.hidden ? "password" : "text";
  line.disabled = !result.prompt;
}

async function interact(task) {
  if (busy) return;
  busy = connect.disabled = line.disabled = true;
  try { print(await task()); }
  catch (error) { output.writeln(error.message); line.disabled = prompt.textContent === "Disconnected"; }
  finally { busy = connect.disabled = false; if (!line.disabled) line.focus(); }
}

connect.addEventListener("click", () => interact(() => api.connect(devices.value)));
form.addEventListener("submit", event => {
  event.preventDefault();
  if (busy || line.disabled) return;
  const command = line.value;
  line.value = "";
  output.writeln(prompt.textContent + (line.type === "password" ? "" : command.replace(/[\x00-\x1f\x7f]/g, "")));
  void interact(() => api.input(command));
});
const names = await api.devices();
devices.replaceChildren(...names.map(name => new Option(name, name)));
if (!names.length) {
  connect.disabled = devices.disabled = true;
  output.writeln("Add a device in Studio, then reopen the terminal.");
}
