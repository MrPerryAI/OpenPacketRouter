const address = {PC1: "10.22.0.1", FRONT: "10.22.0.2", BLUE: "10.22.0.3", GREEN: "10.22.0.4", PROXY: "10.22.0.5", GAMES: "10.22.0.6"};
const roles = {PC1: "Student computer", FRONT: "Shop address (load balancer) and DNS", BLUE: "First web server", GREEN: "Second web server", PROXY: "Web proxy and filter", GAMES: "Games site"};
const devices = Object.keys(address);
const port = name => name === "PC1" ? "FastEthernet0" : "GigabitEthernet0";
const setAddress = (name, ...more) => [`interface ${port(name)}`, `ip address ${address[name]} 255.255.255.0`, "exit", ...more].join("\n");
const page = word => ["service tcp-http 80", `http page / ${word}`];

const answer = {
  PC1: setAddress("PC1", "ip name-server 10.22.0.2", "proxy 10.22.0.5"),
  FRONT: setAddress("FRONT", "ip dns server", "ip host shop.example.com 10.22.0.2", "ip host play.example.com 10.22.0.6",
    "balancer server 10.22.0.3", "balancer server 10.22.0.4"),
  BLUE: setAddress("BLUE", ...page("Blue")),
  GREEN: setAddress("GREEN", ...page("Green"), "service tcp-echo 7", "firewall block in tcp port 7", "firewall on"),
  PROXY: setAddress("PROXY", "ip name-server 10.22.0.2", "webfilter block play.example.com"),
  GAMES: setAddress("GAMES", ...page("Games")),
};

const web = (task, url, result, text, hint, contains) => ({type: "web", task, from: "PC1", url, result, ...(contains ? {contains} : {}), text, hint});
const inConfig = (task, device, line, text, hint) => ({type: "config", task, device, line, exact: true, text, hint});
const loads = "the page loads", blocked = "the web filter blocks it";

const practice = [
  web(1, "10.22.0.3", loads, "PC1 can open BLUE's page", "Check the addresses, then BLUE's web service and its page.", "Blue"),
  web(1, "10.22.0.4", loads, "PC1 can open GREEN's page", "Check GREEN's address, web service and page.", "Green"),
  web(1, "10.22.0.6", loads, "PC1 can open the games page", "Check the address of GAMES, its web service and its page.", "Games"),
  {type: "lookup", task: 1, from: "PC1", name: "shop.example.com", address: "10.22.0.2", text: "shop.example.com is FRONT's address", hint: "On FRONT turn the DNS server on and add the name. PC1 must use 10.22.0.2 as its DNS server."},
  {type: "lookup", task: 1, from: "PC1", name: "play.example.com", address: "10.22.0.6", text: "play.example.com is the games server's address", hint: "On FRONT add ip host play.example.com 10.22.0.6."},
  inConfig(2, "FRONT", "balancer server 10.22.0.3", "BLUE is in the pool", "On FRONT: balancer server 10.22.0.3"),
  inConfig(2, "FRONT", "balancer server 10.22.0.4", "GREEN is in the pool", "On FRONT: balancer server 10.22.0.4"),
  web(2, "shop.example.com", loads, "PC1 can open the shop", "Is the BLUE cable back in? Look at show balancer on FRONT."),
  {type: "ping", task: 3, from: "PC1", to: "10.22.0.3", text: "BLUE is connected again", hint: "Plug BLUE's cable back in and give the switch port half a minute."},
  inConfig(4, "PC1", "proxy 10.22.0.5", "PC1 uses the web proxy", "On PC1: proxy 10.22.0.5"),
  web(4, "play.example.com", blocked, "The games site is blocked", "Block play.example.com on PROXY. PROXY needs a DNS server to find the other sites."),
  inConfig(5, "GREEN", "service tcp-echo 7", "GREEN runs the test echo service", "On GREEN: service tcp-echo 7"),
  ...["PC1", "FRONT"].map(from => ({type: "connect", task: 5, from, to: "10.22.0.4", port: 7, reach: false, text: `${from} cannot reach GREEN's echo service`, hint: "On GREEN, block incoming TCP port 7 for every computer, with no rule above it that lets it in, and turn the firewall on."})),
  {type: "connect", task: 5, from: "PC1", to: "10.22.0.4", port: 80, text: "GREEN still serves web pages", hint: "Block only port 7."},
];

const browse = (site, expect, says) => ({device: "PC1", command: `browse ${site}.example.com`, expect, says});

export default {
  named: ["SW1"],
  id: "net-22-web-services",
  course: "NET",
  topic: "Web services",
  covers: ["specialized-devices", "security-devices", "firewall-features"],
  title: "Keep a site online and filter access",
  minutes: 40,
  about: "Share a site between two web servers, survive one failing, block a site and close a port.",
  goal: "See what a load balancer, a web filter and a computer's own firewall each do, and tell their failures apart.",
  scenario: "A shop's website runs on two servers, BLUE and GREEN, so that it stays up when one of them fails. Students should reach the shop but not the games site, and GREEN has a test service running that nobody should reach. The pages say which server sent them, so you can see who answered.",
  roles,
  nodes: [{name: "SW1", kind: "switch", model: "S8"}, ...devices.map((name, i) => ({name, kind: i ? "server" : "host", model: i ? "SERVER" : "PC"}))],
  links: devices.map((d, i) => [`${d}:${port(d)}`, `SW1:FastEthernet0/${i + 1}`]),
  plan: {columns: ["Device", "Interface", "Address", "Role"], rows: devices.map(d => [d, d === "PC1" ? "Fa0" : "Gi0", `${address[d]}/24`, roles[d]])},
  tasks: [
    {title: "Set up the network", text: "Give each computer and server its address from the plan. On BLUE, GREEN and GAMES start a web service on port 80 (`service tcp-http 80`) and give each the page `/` with the text Blue, Green or Games (`http page / Blue`). On FRONT turn on the DNS server (`ip dns server`) and add `ip host shop.example.com 10.22.0.2` and `ip host play.example.com 10.22.0.6`. On PC1 use `ip name-server 10.22.0.2`."},
    {title: "Share the shop between two servers", text: "On FRONT add both web servers to the pool: `balancer server 10.22.0.3` and `balancer server 10.22.0.4`. On PC1 run `browse shop.example.com` twice and compare the pages. On FRONT run `show balancer` and read how many requests each server has served."},
    {title: "Lose a server", text: "Unplug BLUE's cable and wait about ten seconds. FRONT tests each server every five seconds. Run `show balancer` on FRONT, then `browse shop.example.com` on PC1 twice. Plug the cable back in. The switch needs about half a minute before the port forwards frames (spanning tree), so wait 40 seconds, then check that BLUE is up and takes requests again."},
    {title: "Block the games site", text: "On PROXY set `ip name-server 10.22.0.2` and `webfilter block play.example.com`. On PC1 set `proxy 10.22.0.5`, so that its web requests go through PROXY. Open `http://shop.example.com` and `http://play.example.com` in PC1's Web Browser, then run `show webfilter` on PROXY to see who asked for what. The filter reads the name in the request: would it stop `browse 10.22.0.6`? Try it."},
    {title: "Close a port on GREEN", text: "On GREEN start a test echo service (`service tcp-echo 7`). From PC1 run `portscan 10.22.0.4 7,80`: both ports are open. On GREEN add `firewall block in tcp port 7`, then `firewall on`. Scan again, and read the rule's packet count with `show firewall` on GREEN."},
  ],
  answer,
  practice,
  checks: [
    browse("shop", "Blue", "BLUE answers the first request."),
    browse("shop", "Green", "GREEN takes the next one."),
    {device: "FRONT", command: "show balancer", expect: [/10\.22\.0\.3 +down/, /10\.22\.0\.4 +up/], says: "With BLUE's cable out, the balancer has marked it down.", unplug: "BLUE:GigabitEthernet0", wait: 10, sayWait: true},
    browse("shop", "Green", "GREEN answers."),
    browse("shop", "Green", "GREEN answers again: BLUE gets no requests while it is down."),
    {device: "FRONT", command: "show balancer", expect: [/10\.22\.0\.3 +up/, /10\.22\.0\.4 +up/], says: "With the cable back, BLUE is up again. The switch needs about half a minute before its port forwards.", plug: "BLUE:GigabitEthernet0", wait: 40, sayWait: true},
    browse("play", [/HTTP 403/, /Page blocked/], "The filter sends its block page instead of the games site."),
    browse("shop", /HTTP 200/, "The shop still loads through the proxy."),
    {device: "PROXY", command: "show webfilter", expect: [/play\.example\.com\/ +blocked/, /shop\.example\.com\/ +allowed/], says: "The log names the computer, the page and the decision."},
    {device: "PC1", command: "portscan 10.22.0.4 7,80", expect: [/open +80/, /filtered +7/], says: "Port 80 is open and port 7 gives no answer."},
    {device: "GREEN", command: "show firewall", expect: /1 +block +in +tcp +7 +any +[1-9]/, says: "The rule has counted the packets it dropped."},
  ],
  troubleshooting: [
    "A name does not open: check PC1's DNS server, the DNS names on FRONT and, once the proxy is set, PROXY's DNS server.",
    "A server stays down on FRONT: open its page by address from PC1, and check its web service and firewall.",
    "`show balancer` still shows the old state: the servers are tested every five seconds, so wait and run it again.",
  ],
  further: [
    "On FRONT set `balancer sticky` and run `browse shop.example.com` several times: the same server answers. Turn it off with `no balancer sticky`.",
    "Block by category and time: `webfilter category games play.example.com`, `webfilter block-category games`, then `webfilter hours 08:00 15:00` and `clock set 09:00:00 22 December 2026`.",
  ],
};
