import {homePortLabel, homeRouterOfPart} from "./homeRouter.js";
import {shortName} from "../../engine/src/models.js";

/** Does the line from p to q pass through the box round (x, y)? */
function crosses(p, q, x, y, hw, hh) {
  let from = 0, to = 1;
  for (const [start, step, low, high] of [[p.x, q.x-p.x, x-hw, x+hw], [p.y, q.y-p.y, y-hh, y+hh]]) {
    if (!step) { if (start < low || start > high) return false; continue; }
    const a = (low-start)/step, b = (high-start)/step;
    from = Math.max(from, Math.min(a,b)); to = Math.min(to, Math.max(a,b));
    if (from > to) return false;
  }
  return true;
}

// Keep the labels legible when Fit shrinks the drawing. Prefer a tag right
// on the cable, then try positions beside its port before moving farther away.
// With `near` (a crowded map) a name that finds no room beside its port is left off: the line back to the port would
// read as one more cable, and the port light still names the port.
export function portLabels(spec, pos, geometry, scale, footprint, fixed, near = false) {
  if (!spec) return [];
  const occupied = [];
  for (const n of spec.nodes) {
    if (!pos[n.name] || homeRouterOfPart(spec, n.name)) continue;
    const {x,y} = pos[n.name], {hw,hh,lw,labelH} = footprint(n);
    occupied.push({x,y,hw,hh}, {x, y:y+hh+labelH*scale/2, hw:lw*1.25*scale, hh:labelH*scale/2});
  }
  // During a drag, reserve the labels of stationary cables before placing the moving ones.
  if (fixed) for (let i = 0; i < geometry.length; i++) {
    if (geometry[i] && geometry[i] === fixed.geometry[i]) {
      for (const tag of Object.values(fixed.tags[i])) {
        if (tag) occupied.push({x: tag.x, y: tag.y, hw: tag.width * scale / 2, hh: 8 * scale});
      }
    }
  }
  // Each cable as a few straight pieces: a tag on another cable would name the wrong port.
  const cables = geometry.map(g => g && [0,.25,.5,.75,1].map(g.at));
  const onCable = (own, x, y, hw, hh) => cables.some((line, k) => line && k !== own && line.some((q, n) => n && crosses(line[n-1], q, x, y, hw, hh)));
  const place = (g, side, own) => {
    const end = g.info[side], P = side === "a" ? g.A : g.B;
    const u = side === "a" ? g.uA : g.uB, ex = side === "a" ? g.exA : g.exB;
    const text = homePortLabel(spec, end.node, end.iface) || shortName(end.iface);
    const width = text.length * 7.6 + 9, hw = width * scale / 2, hh = 8 * scale;
    const x0 = P.x + u.x * (ex + 5), y0 = P.y + u.y * (ex + 5);
    const angle = Math.atan2(u.y,u.x);
    const [first, then] = near ? [[1, 1.3, 1.6], [1, 1.3, 1.6]] : [[1, 1.3, 1.6, 2.2, 3], [1, 1.3, 1.6, 2.2, 3, 3.8, 4.6, 5.5]];
    for (const [clear, radii] of [[true, first], [false, then]]) for (const radius of radii) for (const turn of [0,.5,-.5,1,-1,1.5,-1.5,2,-2,2.5,-2.5,3,-3,3.5,-3.5,4]) {
      const a = angle + turn * Math.PI / 4;
      const x = x0 + Math.cos(a)*(hw+8*scale)*radius, y = y0 + Math.sin(a)*(hh+8*scale)*radius;
      if (occupied.some(b => Math.abs(b.x-x) < hw+b.hw+2*scale && Math.abs(b.y-y) < hh+b.hh+scale)) continue;
      if (clear && onCable(own, x, y, hw, hh)) continue;
      occupied.push({x,y,hw,hh});
      return {x,y,x0,y0,width,text};
    }
  };
  return geometry.map((g, k) => g && (g === fixed?.geometry[k] ? fixed.tags[k] : {a:place(g,"a",k), b:place(g,"b",k)}));
}
