// A frame being played, drawn on its cable. Its place is a function of `progress` (0 at the sending device, 1 at the
// receiver), so the next step can animate or restyle it freely.
export default function PacketToken({kind, from, to, progress}) {
  const x = from.x + (to.x - from.x) * progress, y = from.y + (to.y - from.y) * progress;
  return <g className="packet-token" data-kind={kind}>
    <circle className="packet" r={8} cx={x} cy={y} fill={`var(--pkt-${kind})`} />
  </g>;
}
