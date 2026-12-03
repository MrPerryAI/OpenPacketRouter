// A frame in flight: the envelope from assets/icons/packet.svg, colored by protocol through --pkt. Its place is a function of
// `progress` along the cable (a function from 0..1 to a point, so curved cables work); the current step's envelope is
// ringed (packet-selected.svg). Clicking it opens the PDU inspector.
import packetSvg from "../assets/icons/packet.svg?raw";
import selectedSvg from "../assets/icons/packet-selected.svg?raw";
import {openInspector} from "../store.js";

const inner = raw => raw.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const ENV = inner(packetSvg), ENV_SEL = inner(selectedSvg);

export default function PacketToken({kind, point, progress, current, step, opacity = 1, lost, pdu}) {
  const {x, y} = point(progress);
  return <g className={`packet-token${current ? " current" : ""}${lost ? " lost" : ""}`} data-kind={kind} data-step={step} data-pdu={pdu ? "1" : undefined} transform={`translate(${x.toFixed(1)},${y.toFixed(1)})`}
    style={{"--pkt": `var(--pkt-${kind})`, opacity}} role="button" aria-label={`Open the ${kind.toUpperCase()} frame in the inspector`}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); openInspector(step); }}>
    <title>{`Frame ${step + 1} (${kind}): click to inspect`}</title>
    <circle className="packet-hit" r={15} />
    <g transform={`scale(1.15)`}>
      <svg className="envelope" x={-12} y={-9} width={24} height={18} viewBox="0 0 24 18" aria-hidden="true" dangerouslySetInnerHTML={{__html: current ? ENV_SEL : ENV}} />
    </g>
  </g>;
}
