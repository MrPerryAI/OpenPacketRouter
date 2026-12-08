import {useState} from "react";
import {configureDevice, liveNetwork} from "../../store.js";
import {apJoinState, securityLabel} from "../../wireless.js";
import {wirelessWord} from "../../../../cli/src/wireless.js";

const ids = Array.from({length: 16}, (_, i) => String(i + 1));
const formFor = (id, wlan = {}) => ({
  id, ssid: wlan.ssid ?? "", psk: wlan.security?.wpa2psk ?? "",
  security: wlan.security === "enterprise" ? "enterprise" : wlan.security?.wpa2psk === undefined ? "open" : "wpa2",
  vlan: wlan.vlan ?? "", enabled: wlan.enabled !== false,
});

function RadiusTarget({node}) {
  const radius = node.wlc?.radius;
  const [error, setError] = useState("");
  function save(commands) {
    const result = configureDevice(node.name, commands);
    setError(result.error.replace(/^%\s*/, ""));
    return !result.error;
  }
  return <>
    <h4>RADIUS server</h4>
    <form className="dw-form ap-form" onSubmit={event => {
      event.preventDefault();
      const fields = event.currentTarget.elements;
      if (save([`wlc radius ${fields.address.value.trim()} secret ${wirelessWord(fields.secret.value)}`])) fields.secret.value = "";
    }}>
      <label>RADIUS IPv4 address<input name="address" key={radius?.address} defaultValue={radius?.address} required /></label>
      <label>Shared secret<input name="secret" type="password" autoComplete="new-password" required /></label>
      <button type="submit">Save RADIUS server</button>
      {radius && <button type="button" onClick={() => save(["no wlc radius"])}>Remove RADIUS server</button>}
    </form>
    {error && <p role="alert">{error}</p>}
  </>;
}

export default function WlanController({node}) {
  const wlans = node.wlc?.wlans || {};
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(() => formFor(ids.find(id => !wlans[id]) ?? ""));
  const [error, setError] = useState("");
  const available = ids.filter(id => id === editing || !wlans[id]);
  const id = available.includes(form.id) ? form.id : available[0] ?? "";
  const state = liveNetwork()?.wireless.controllers().find(wlc => wlc.node === node.name);

  function edit(id) {
    setEditing(id);
    setForm(formFor(id ?? "", wlans[id]));
    setError("");
  }

  function apply(event) {
    event.preventDefault();
    const command = `wlan ${id}`;
    const commands = [
      `${command} ssid ${wirelessWord(form.ssid)}`,
      form.security === "wpa2" ? `${command} security wpa2-psk ${wirelessWord(form.psk)}` :
        `${command} security ${form.security === "enterprise" ? "wpa2-enterprise" : "open"}`,
      form.vlan ? `${command} vlan ${form.vlan}` : `no ${command} vlan`,
      form.enabled ? `no ${command} disable` : `${command} disable`,
    ];
    const {error} = configureDevice(node.name, commands);
    setError(error.replace(/^%\s*/, ""));
    if (!error) {
      setEditing(id);
      setForm({...form, id});
    }
  }

  function remove(id) {
    const {error} = configureDevice(node.name, [`no wlan ${id}`]);
    if (!error && editing === id) edit(null);
    setError(error.replace(/^%\s*/, ""));
  }

  return <>
    <h3>WLANs</h3>
    {Object.keys(wlans).length > 0 && <div className="dw-table-scroll"><table className="dw-table">
      <thead><tr><th scope="col">ID</th><th scope="col">SSID</th><th scope="col">Security</th><th scope="col">VLAN</th>
        <th scope="col">State</th><th scope="col">Clients</th><th scope="col">Actions</th></tr></thead>
      <tbody>{Object.entries(wlans).map(([id, wlan]) => <tr key={id}>
        <td>{id}</td><td>{wlan.ssid}</td><td>{securityLabel(wlan.security === "enterprise" ? "WPA2-Enterprise" : wlan.security === "open" ? "open" : "WPA2-PSK")}</td>
        <td>{wlan.vlan ?? "Untagged"}</td><td>{wlan.enabled === false ? "Disabled" : "Enabled"}</td>
        <td>{state?.wlans.find(w => w.id === Number(id))?.clients.length ?? 0}</td>
        <td><button aria-label={`Edit WLAN ${id}`} onClick={() => edit(id)}>Edit</button>{" "}
          <button aria-label={`Remove WLAN ${id}`} onClick={() => remove(id)}>Remove</button></td>
      </tr>)}</tbody>
    </table></div>}
    {id && <form className="dw-form ap-form" onSubmit={apply}>
      <label>WLAN ID<select value={id} disabled={editing !== null} onChange={e => setForm({...form, id: e.target.value})}>
        {available.map(id => <option key={id}>{id}</option>)}
      </select></label>
      <label>SSID<input value={form.ssid} onChange={e => setForm({...form, ssid: e.target.value})} required /></label>
      <label>Security<select value={form.security} onChange={e => setForm({...form, security: e.target.value})}>
        <option value="open">Open</option><option value="wpa2">WPA2 personal</option><option value="enterprise">WPA2-Enterprise</option>
      </select></label>
      {form.security === "wpa2" && <label>Passphrase<input type="password" autoComplete="new-password"
        value={form.psk} onChange={e => setForm({...form, psk: e.target.value})} required minLength={8} maxLength={63} /></label>}
      <label>VLAN<input type="number" min={1} max={4094} value={form.vlan} onChange={e => setForm({...form, vlan: e.target.value})} placeholder="Untagged" /></label>
      <label className="wlc-enabled"><input type="checkbox" checked={form.enabled} onChange={e => setForm({...form, enabled: e.target.checked})} /> Enabled</label>
      <button type="submit">{editing ? "Save WLAN" : "Add WLAN"}</button>
      {editing && Object.keys(wlans).length < ids.length && <button type="button" onClick={() => edit(null)}>New WLAN</button>}
    </form>}
    {error && <p role="alert">{error}</p>}
    <RadiusTarget node={node} />
    <h4>Lightweight access points</h4>
    {state?.aps.length ? <div className="dw-table-scroll"><table className="dw-table">
      <thead><tr><th scope="col">Access point</th><th scope="col">Address</th><th scope="col">State</th><th scope="col">Clients</th></tr></thead>
      <tbody>{state.aps.map(ap => <tr key={ap.node}><td>{ap.node}</td><td>{ap.address ?? "—"}</td>
        <td>{apJoinState(ap.state)}</td><td>{ap.clients}</td></tr>)}</tbody>
    </table></div> : <p>No access points have selected this controller.</p>}
  </>;
}

export function LapController({node}) {
  const [address, setAddress] = useState(node.controller ?? "");
  const [error, setError] = useState("");
  const ap = liveNetwork()?.wireless.lightweightAps().find(ap => ap.node === node.name);
  function apply(event) {
    event.preventDefault();
    const value = address.trim();
    const {error} = configureDevice(node.name, [value ? `controller ${value}` : "no controller"]);
    setError(error.replace(/^%\s*/, ""));
  }
  return <>
    <h3>Controller</h3>
    <form className="dw-form ap-form" onSubmit={apply}>
      <label>Controller IPv4 address<input value={address} onChange={e => setAddress(e.target.value)} placeholder="None" /></label>
      <button type="submit">Apply</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <p role="status">{apJoinState(ap?.state)}</p>
  </>;
}
