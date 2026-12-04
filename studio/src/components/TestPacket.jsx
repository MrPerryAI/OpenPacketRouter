// "Test connectivity": one ping between the first two devices that have an address, from the playback bar next to the map, so it is on screen
// whatever the window height. The full control (any pair, protocol, port) is Add PDU in the Actions panel.
import {useStore, addPdu, addressesOf} from "../store.js";

export default function TestPacket() {
  const S = useStore();
  const nodes = S.spec ? S.spec.nodes.filter(n => n.kind !== "switch") : [];
  const from = nodes.find(n => addressesOf(n.name, S).length && nodes.some(m => m !== n && addressesOf(m.name, S).length));
  const to = from && nodes.find(m => m !== from && addressesOf(m.name, S).length);
  const ip = to && addressesOf(to.name, S)[0].ip;
  const why = from ? "" : "Needs two devices that have an IPv4 address.";
  return <button type="button" id="testPacket" className="test-packet" disabled={!from}
    title={from ? `Send one ping from ${from.name} to ${to.name} (${ip}). Add PDU in the Actions panel picks other devices and protocols.` : why}
    aria-label={from ? `Test connectivity: ping from ${from.name} to ${to.name}` : `Test connectivity (unavailable). ${why}`}
    onClick={() => addPdu({src: from.name, dst: ip, proto: "ping"})}>Test connectivity</button>;
}
