// One device on the map, drawn by this one component. Today it draws simple shapes; the next step swaps in the SVG icons from
// assets/icons/{router,switch,l3switch,pc,laptop,server,ap,cloud,firewall,hub}.svg without touching the Map.
// The caller supplies the <g> (position, class, events); this draws what is inside it. Shapes carry class "shape" for styling.

/** Half width and half height of each icon: where a cable meets the device and where port dots sit. */
export const ICON_HALF = {switch: [34, 16], router: [24, 24], server: [24, 22], host: [28, 18]};
export const iconHalf = kind => ICON_HALF[kind] || ICON_HALF.host;

export default function DeviceIcon({kind}) {
  switch (kind) {
    case "switch":
      return <g className="icon icon-switch">
        <rect className="shape" x={-34} y={-16} width={68} height={32} rx={4} />
        <path className="glyph" d="M-22 -5h44M-22 5h44" /></g>;
    case "router":
      return <g className="icon icon-router">
        <circle className="shape" r={24} />
        <path className="glyph" d="M-13 -5h26M-13 5h26M8 -9l5 4-5 4M-8 1l-5 4 5 4" /></g>;
    case "server":
      return <g className="icon icon-server">
        <rect className="shape" x={-24} y={-22} width={48} height={44} rx={3} />
        <path className="glyph" d="M-16 -9h32M-16 3h32M-16 15h32" /></g>;
    default:   // host (pc, laptop, ...)
      return <g className="icon icon-host">
        <rect className="shape" x={-28} y={-18} width={56} height={36} rx={10} />
        <rect className="glyph" x={-14} y={-9} width={28} height={16} rx={2} /></g>;
  }
}
