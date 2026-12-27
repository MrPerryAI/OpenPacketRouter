const address = {PC1: "10.32.0.10", SRV: "10.32.0.2"};
const PAGE = "Locker code 4821";

const web = (task, url, text, hint, contains) => ({type: "web", task, from: "PC1", url, result: "the page loads", ...(contains ? {contains} : {}), text, hint});
const inConfig = (task, device, line, text, hint) => ({type: "config", task, device, line, exact: true, text, hint});

export default {
  named: ["SW1"],
  id: "net-32-http-and-https",
  course: "NET",
  topic: "Web services",
  covers: ["encryption", "scanners", "well-known-ports"],
  title: "Compare HTTP and HTTPS in a capture",
  minutes: 30,
  about: "Fetch the same page over HTTP and over HTTPS, read the frames of each, and close the port that shows the page.",
  goal: "See what someone who captures the traffic can read with HTTP, and what is left to read with HTTPS.",
  scenario: "The school's web server has one page with a locker code on it. A technician asks you to show why the server must stop answering over plain HTTP. You capture both kinds of request and compare the frames.",
  roles: {SW1: "Switch", PC1: "Student computer", SRV: "Web server and DNS"},
  nodes: [{name: "SW1", kind: "switch", model: "S8"}, {name: "PC1", kind: "host", model: "PC"}, {name: "SRV", kind: "server", model: "SERVER"}],
  links: [["PC1:FastEthernet0", "SW1:FastEthernet0/1"], ["SRV:GigabitEthernet0", "SW1:FastEthernet0/2"]],
  plan: {columns: ["Device", "Interface", "Address", "Role"], rows: [["PC1", "Fa0", `${address.PC1}/24`, "Student computer"], ["SRV", "Gi0", `${address.SRV}/24`, "Web server and DNS for www.school.lan"]]},
  tasks: [
    {title: "Set up the server", text: `Give PC1 and SRV their addresses from the plan. On SRV run \`ip dns server\`, \`ip host www.school.lan ${address.SRV}\`, \`service tcp-http 80\` and \`http page / Locker%20code%204821\` (\`%20\` stands for a space; in Studio you can type the page on SRV under Services, HTTP). On PC1 run \`ip name-server ${address.SRV}\`. Open \`http://www.school.lan\` in PC1's Web Browser.`},
    {title: "Capture an HTTP request", text: `Switch to Simulation. Under Actions open **Send a packet**, choose From PC1, To SRV, the protocol **HTTP GET**, port 80, and send it. Step forward until the exchange ends. In the event table select the frames marked HTTP and choose **Inspect frame**. Find the request line and the locker code.`},
    {title: "Turn on HTTPS", text: "On SRV run `service tcp-https 443` and `https certificate www.school.lan` (in Studio: Services, HTTP). HTTPS serves the same pages."},
    {title: "Capture an HTTPS request", text: "Send a packet again, this time **HTTPS GET** on port 443. Inspect the frames marked HTTPS (TLS) in order: Client Hello, then Server Hello with the certificate, then the key exchange, then Application Data. Which frame shows the server's name? A packet sent this way goes to an address, so its Client Hello names no server; the certificate does. Look for the locker code. Then open `https://www.school.lan` in PC1's Web Browser: its Client Hello names the server too, and the browser can read the page, because it is one of the two ends."},
    {title: "Stop answering over HTTP", text: "On SRV run `no service tcp-http 80`. From PC1 run `portscan 10.32.0.2 80,443`: port 443 is open and port 80 is closed. Try both addresses in the Web Browser."},
  ],
  answer: {
    PC1: `
      interface FastEthernet0
       ip address ${address.PC1} 255.255.255.0
       exit
      ip name-server ${address.SRV}`,
    SRV: `
      interface GigabitEthernet0
       ip address ${address.SRV} 255.255.255.0
       exit
      ip dns server
      ip host www.school.lan ${address.SRV}
      http page / ${encodeURIComponent(PAGE)}
      service tcp-https 443
      https certificate www.school.lan`,
  },
  practice: [
    {type: "lookup", task: 1, from: "PC1", name: "www.school.lan", address: address.SRV, text: "www.school.lan is SRV's address", hint: "On SRV turn the DNS server on and add the name. PC1 must use SRV as its DNS server."},
    inConfig(3, "SRV", "service tcp-https 443", "SRV serves HTTPS on port 443", "On SRV: service tcp-https 443"),
    inConfig(3, "SRV", "https certificate www.school.lan", "The certificate carries the site's name", "On SRV: https certificate www.school.lan"),
    web(4, "https://www.school.lan", "PC1 can open the page over HTTPS", "Check the DNS name, the HTTPS service and the page.", "4821"),
    {type: "connect", task: 5, from: "PC1", to: address.SRV, port: 80, reach: false, refusal: false, text: "SRV no longer answers on port 80", hint: "On SRV: no service tcp-http 80"},
  ],
  checks: [
    {device: "PC1", command: "browse https://www.school.lan", expect: [/HTTP 200 \(certificate: www\.school\.lan\)/, /Locker code 4821/], says: "The page loads over HTTPS, and the certificate has the site's name."},
    {device: "PC1", command: "browse http://www.school.lan", expect: /connection was refused/, says: "Nothing answers on port 80 any more."},
    {device: "PC1", command: `portscan ${address.SRV} 80,443`, expect: [/open +443/, /closed +80/], says: "Port 443 is open and port 80 is closed."},
  ],
  troubleshooting: [
    "A name does not open: check PC1's DNS server and the name on SRV.",
    "No frames appear: send the packet while Simulation is selected, then step forward.",
    "An HTTPS request to port 80, or an HTTP request to port 443, fails: each service speaks only its own protocol.",
  ],
  further: [
    "On a router between the two, an access list that denies TCP port 443 stops HTTPS and leaves HTTP working. The router reads the port, not the page.",
    "This simulator's HTTPS shows the order of a TLS connection and hides the page from a capture. It is not real encryption and it does not check certificates.",
  ],
};
