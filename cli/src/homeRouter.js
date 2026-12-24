export const homeRouterParts = name => ({router: name, lan: `${name}-LAN`, ap: `${name}-AP`});

/** True when `name` is the router of a home router: its switch and access point exist beside it. */
export function isHomeRouter(spec, name) {
  const p = homeRouterParts(name), find = n => spec.nodes.find(x => x.name === n);
  const inside = n => String(find(n)?.about ?? "").startsWith("Home router:");   // names alone could be a student's own devices
  return find(p.router)?.kind === "router" && inside(p.lan) && inside(p.ap);
}

const PART = /^(.+)-(LAN|AP)$/;

/** The router a hidden part (NAME-LAN or NAME-AP) belongs to, or null. */
export function homeRouterOfPart(spec, name) {
  const m = PART.exec(name);
  return m && isHomeRouter(spec, m[1]) ? m[1] : null;
}
