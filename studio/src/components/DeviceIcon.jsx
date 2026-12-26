// One device on the map: the inline SVG from assets/icons/, so the CSS variables (--opr-body, --opr-line, --opr-face, --opr-port,
// --opr-up) and the .led / .port classes can recolor it. The caller supplies the <g> (position, class, events).
import router from "../assets/icons/router.svg?raw";
import switchSvg from "../assets/icons/switch.svg?raw";
import l3switch from "../assets/icons/l3switch.svg?raw";
import pc from "../assets/icons/pc.svg?raw";
import laptop from "../assets/icons/laptop.svg?raw";
import server from "../assets/icons/server.svg?raw";
import wlc from "../assets/icons/wlc.svg?raw";
import ap from "../assets/icons/ap.svg?raw";
import wrt from "../assets/icons/wrt.svg?raw";
import cloud from "../assets/icons/cloud.svg?raw";
import firewall from "../assets/icons/firewall.svg?raw";
import hub from "../assets/icons/hub.svg?raw";
import phone from "../assets/icons/phone.svg?raw";
import modem from "../assets/icons/modem.svg?raw";
import lamp from "../assets/icons/lamp.svg?raw";
import lock from "../assets/icons/lock.svg?raw";
import motion from "../assets/icons/motion.svg?raw";
import temperature from "../assets/icons/temperature.svg?raw";
import camera from "../assets/icons/camera.svg?raw";
import plc from "../assets/icons/plc.svg?raw";
import hmi from "../assets/icons/hmi.svg?raw";
import {ART, SCALE, iconKind, iconHalf} from "../iconShape.js";
export {iconKind, iconHalf};

const inner = raw => raw.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const SVG = {router, switch: switchSvg, l3switch, pc, laptop, server, wrt, wlc, ap, cloud, firewall, phone, lamp, lock, motion, temperature, camera, plc, hmi, hub, modem};

export default function DeviceIcon({node, kind}) {
  const k = iconKind(node || kind), a = ART[k], [x0, y0, x1, y1] = a.box;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = a.vb[0] * SCALE, h = a.vb[1] * SCALE;
  return <g className={`icon icon-${k}`}>
    <ellipse className="icon-shadow" cx={0} cy={((y1 - y0) / 2) * SCALE + 1} rx={((x1 - x0) / 2) * SCALE * .8} ry={3} />
    <g className="lift">
      <svg className="device-icon" data-icon={k} x={-cx * SCALE} y={-cy * SCALE} width={w} height={h} viewBox={`0 0 ${a.vb[0]} ${a.vb[1]}`}
        aria-hidden="true" dangerouslySetInnerHTML={{__html: inner(SVG[k])}} />
    </g>
  </g>;
}
