import {flushSync} from "react-dom";
import {createRoot} from "react-dom/client";
import DeviceWindows from "./components/DeviceWindow/index.jsx";
import App from "./App.jsx";
import {init, api, showErrors} from "./store.js";
import {simulate, tcpRecovery} from "./sim.js";
import {renderGuide} from "./guide.js";
import "./style.css";

createRoot(document.getElementById("root")).render(<><App /><DeviceWindows /></>);

// window.studio: the seam tests and scripts use. Each call renders before it returns (flushSync), so a script can act and then read the page.
const wrapped = {};
for (const [k, v] of Object.entries(api)) wrapped[k] = typeof v === "function" ? (...a) => { let r; flushSync(() => { r = v(...a); }); return r; } : v;
window.studio = {...wrapped, sim: {simulate, tcpRecovery}, renderGuide};
init().catch(e => { showErrors([String(e.stack || e)]); document.body.dataset.ready = "error"; });
