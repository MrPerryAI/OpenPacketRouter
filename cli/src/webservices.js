// The commands of the host firewall, the load balancer, the web filter and the web proxy setting
// (engine/src/hostwall.js and webservices.js; definitions in commands/web.json).
import {listed} from "./aclseq.js";
import * as M from "./model.js";

const pad = (s, w) => String(s).padEnd(w);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? "").length)) + 2);
  return [head.map((h, i) => pad(h, w[i])).join("").trimEnd(), ...rows.map(r => r.map((c, i) => pad(c, w[i])).join("").trimEnd())].join("\n");
};

const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const services = ctx => M.services(ctx.model);
const without = (list, value) => (list || []).filter(x => x !== value);
/** Lists and tables that have been emptied leave the configuration. */
function tidy(object) {
  for (const [key, value] of Object.entries(object)) if (value && typeof value === "object" && !Object.keys(value).length) delete object[key];
}

const IPV6_NOTE = "Only IPv4 is filtered: IPv6 passes.";
const wall = ctx => (services(ctx).hostFirewall ||= {enabled: false});
const balancer = ctx => { const b = services(ctx).balancer; need(b, "Add a web server first: balancer server ADDRESS"); return b; };
/** The filter's settings, starting it if it is off. Its port must be free. */
function filter(ctx) {
  const s = services(ctx), taken = s.tcp?.[8080];
  need(s.filter || !taken, `TCP port 8080 already has this server's ${taken} service, which the web filter would replace. Turn that off first: no service tcp-${taken} 8080`);
  return (s.filter ||= {});
}
/** A site the filter can block: a name, without a final dot. */
function siteName(text) {
  const name = text.toLowerCase().replace(/\.$/, "");
  need(!/^\d{1,3}(\.\d{1,3}){3}$/.test(name), `The web filter matches site names, not addresses. Block the site's name, or block the address on the computer: firewall block out tcp to ${name}`);
  need(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(name), "Enter a site name like games.example.com, without http:// or a path");
  return name;
}
const rulesOf = ctx => services(ctx).hostFirewall?.rules || [];
const ruleNumber = (ctx, n) => { need(+n >= 1 && +n <= rulesOf(ctx).length, `There is no rule ${n}`); return +n - 1; };

export const WEB_HANDLERS = {
  "hostwall.enable": (ctx, args, on) => {
    wall(ctx).enabled = on === "on";
    return on === "on" ? {out: IPV6_NOTE} : undefined;
  },
  "hostwall.default": (ctx, args, incoming) => { wall(ctx).incoming = incoming; },
  "hostwall.rule": (ctx, [protocol, ...rest], spec) => {
    const [action, direction, hasPort] = spec.split("/");
    const port = hasPort === "1" ? +rest.shift() : undefined, remote = rest[0];
    need(!(port && protocol === "icmp"), "ICMP has no ports");
    const rule = {action, direction, ...(protocol === "any" ? {} : {protocol}), ...(port ? {port} : {}), ...(remote ? {remote} : {})};
    const list = wall(ctx).rules ||= [];
    if (!listed(list, rule)) list.push(rule);
  },
  "hostwall.move": (ctx, [from, to]) => {
    const i = ruleNumber(ctx, from), j = ruleNumber(ctx, to), rules = rulesOf(ctx);
    rules.splice(j, 0, ...rules.splice(i, 1));
  },
  "hostwall.no-rule": (ctx, [n]) => {
    rulesOf(ctx).splice(ruleNumber(ctx, n), 1);
    tidy(services(ctx).hostFirewall);
  },
  "hostwall.clear": ctx => { need(services(ctx).hostFirewall, "The firewall has no settings"); delete services(ctx).hostFirewall; },

  "proxy.set": (ctx, [address]) => { services(ctx).webProxy = address; },
  "proxy.clear": ctx => { need(services(ctx).webProxy, "No web proxy is set"); delete services(ctx).webProxy; },

  "balancer.add": (ctx, [address]) => {
    const own = Object.values(M.interfaces(ctx.model)).some(i => JSON.stringify(i).includes(`"ip":"${address}"`));
    need(!own, `${address} is this server's own address: add the other web servers`);
    const taken = services(ctx).tcp?.[80];
    need(!taken, `TCP port 80 already has this server's ${taken} service, which the load balancer would replace. Turn that off first: no service tcp-${taken} 80`);
    const secure = Object.entries(services(ctx).tcp || {}).find(([, program]) => program === "https")?.[0];
    need(!secure, `The load balancer carries HTTP only, so it cannot be used while this server serves HTTPS. Turn HTTPS off first: no service tcp-https ${secure}`);
    const b = services(ctx).balancer ||= {pool: []};
    if (!b.pool.includes(address)) b.pool.push(address);
  },
  "balancer.remove": (ctx, [address]) => {
    const b = balancer(ctx);
    need(b.pool.includes(address), `${address} is not in the pool`);
    b.pool = without(b.pool, address);
    if (!b.pool.length) delete services(ctx).balancer;
  },
  "balancer.method": (ctx, args, method) => { balancer(ctx).method = method; },
  "balancer.sticky": (ctx, args, on) => { const b = balancer(ctx); if (on === "on") b.sticky = true; else delete b.sticky; },
  "balancer.clear": ctx => { need(services(ctx).balancer, "The load balancer is not set up"); delete services(ctx).balancer; },

  "webfilter.on": ctx => { filter(ctx); },
  "webfilter.site": (ctx, [site], change) => {
    const name = change === "add" ? siteName(site) : site.toLowerCase().replace(/\.$/, ""), f = filter(ctx);
    if (change === "remove") need(f.sites?.includes(name), `${name} is not on the blocked list`);
    f.sites = [...without(f.sites, name), ...(change === "add" ? [name] : [])];
    tidy(f);
  },
  "webfilter.category": (ctx, [category, site], change) => {
    const name = change === "add" ? siteName(site) : site.toLowerCase().replace(/\.$/, ""), f = filter(ctx), list = f.categories?.[category];
    if (change === "add") (f.categories ||= {})[category] = [...without(list, name), name];
    else {
      need(list?.includes(name), `${name} is not in the ${category} category`);
      f.categories[category] = without(list, name);
      if (!f.categories[category].length) removeCategory(f, category);
    }
    tidy(f);
  },
  "webfilter.no-category": (ctx, [category]) => {
    const f = filter(ctx);
    need(f.categories?.[category], `There is no category called ${category}`);
    removeCategory(f, category);
    tidy(f);
  },
  "webfilter.blocked": (ctx, [category], change) => {
    const f = filter(ctx);
    if (change === "add") need(f.categories?.[category], `There is no category called ${category}: add a site to it first (webfilter category ${category} SITE)`);
    else need(f.blocked?.includes(category), `The ${category} category is not blocked`);
    f.blocked = [...without(f.blocked, category), ...(change === "add" ? [category] : [])];
    tidy(f);
  },
  "webfilter.hours": (ctx, [start, end]) => {
    need(start !== end, "The two times must be different");
    Object.assign(filter(ctx), {start, end});
  },
  "webfilter.no-hours": ctx => { need(services(ctx).filter, "The web filter is not on"); const f = filter(ctx); delete f.start; delete f.end; },
  "webfilter.clear": ctx => { need(services(ctx).filter, "The web filter is not on"); delete services(ctx).filter; },
};

function removeCategory(f, category) {
  delete f.categories[category];
  f.blocked = without(f.blocked, category);
}

const clock = time => new Date(time).toISOString().slice(11, 19);

export const WEB_SHOWS = {
  "show.hostfirewall": ctx => {
    const config = services(ctx).hostFirewall, hits = ctx.state().firewallHits || [];
    if (!config) return {json: {enabled: false, rules: []}, text: "Firewall: off"};
    const rules = (config.rules || []).map((r, i) => ({number: i + 1, ...r, packets: hits[i] || 0}));
    const json = {enabled: config.enabled, incoming: config.incoming || "allow", rules};
    const text = [`Firewall: ${config.enabled ? "on" : "off"}`, `Incoming traffic that no rule matches: ${json.incoming === "block" ? "blocked" : "allowed"}`,
      "Replies to this computer's own traffic are always allowed.", IPV6_NOTE,
      rules.length ? table(["Rule", "Action", "Direction", "Protocol", "Port", "Other computer", "Packets"],
        rules.map(r => [r.number, r.action, r.direction || "in", r.protocol || "any", r.port || "any", r.remote || "any", r.packets])) : "No rules."];
    return {json, text: text.join("\n")};
  },
  "show.proxy": ctx => {
    const address = services(ctx).webProxy || null;
    return {json: {proxy: address}, text: address ? `Web proxy: ${address}, port 8080` : "Web proxy: none (pages are fetched directly)"};
  },
  "show.balancer": ctx => {
    const config = services(ctx).balancer;
    if (!config) return {json: null, text: "The load balancer is not set up"};
    const live = ctx.state().balancer || [];
    const servers = config.pool.map(address => {
      const m = live.find(x => x.address === address);
      return {address, state: m?.healthy === true ? "up" : m?.healthy === false ? "down" : "not checked yet", seen: m?.seen || "-", active: m?.active || 0, served: m?.total || 0};
    });
    const json = {method: config.method === "least" ? "least-connections" : "round-robin", sticky: !!config.sticky, servers};
    const text = [`Method: ${config.method === "least" ? "least connections" : "round robin"}${config.sticky ? ", each client stays on one server" : ""}`,
      table(["Web server", "State", "In progress", "Served", "Last test"], servers.map(s => [s.address, s.state, s.active, s.served, s.seen]))];
    return {json, text: text.join("\n")};
  },
  "show.webfilter": ctx => {
    const config = services(ctx).filter;
    if (!config) return {json: null, text: "The web filter is off"};
    const requests = (ctx.state().webLog || []).map(e => ({time: clock(e.time), client: e.client, site: e.site, path: e.path, decision: e.reason ? "blocked" : "allowed", ...(e.reason ? {reason: e.reason} : {})}));
    const text = ["Web filter: on, TCP port 8080",
      config.start ? `Blocks from ${config.start} to ${config.end} on this server's clock` : "Blocks all day",
      `Blocked sites: ${config.sites?.join(", ") || "none"}`,
      ...Object.entries(config.categories || {}).map(([name, list]) => `Category ${name} (${config.blocked?.includes(name) ? "blocked" : "allowed"}): ${list.join(", ")}`),
      "", requests.length ? table(["Time", "Client", "Page asked for", "Decision"], requests.map(r => [r.time, r.client, r.site + r.path, r.decision])) : "No requests yet."];
    return {json: {...config, requests}, text: text.join("\n")};
  },
};

/** Configuration lines of `show running-config`. */
export function webLines(model) {
  const {hostFirewall: wallConfig, balancer: pool, filter: f, webProxy} = M.services(model), out = [];
  if (wallConfig) {
    out.push(`firewall ${wallConfig.enabled ? "on" : "off"}`);
    if (wallConfig.incoming) out.push(`firewall default ${wallConfig.incoming}`);
    for (const r of wallConfig.rules || []) {
      const direction = r.direction || "in";
      out.push(`firewall ${r.action} ${direction} ${r.protocol || "any"}${r.port ? ` port ${r.port}` : ""}${r.remote ? ` ${direction === "in" ? "from" : "to"} ${r.remote}` : ""}`);
    }
  }
  if (pool) {
    out.push(...pool.pool.map(address => `balancer server ${address}`));
    if (pool.method) out.push(`balancer method ${pool.method === "least" ? "least-connections" : "round-robin"}`);
    if (pool.sticky) out.push("balancer sticky");
  }
  if (f) {
    out.push("webfilter on", ...(f.sites || []).map(site => `webfilter block ${site}`));
    for (const [name, list] of Object.entries(f.categories || {})) out.push(...list.map(site => `webfilter category ${name} ${site}`));
    out.push(...(f.blocked || []).map(name => `webfilter block-category ${name}`));
    if (f.start) out.push(`webfilter hours ${f.start} ${f.end}`);
  }
  if (webProxy) out.push(`proxy ${webProxy}`);
  return out.length ? [...out, "!"] : [];
}
