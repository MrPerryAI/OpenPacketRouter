# Keep a site online and filter access

**Course:** NET, Computer Networking task list. **Topic:** Web services. **Time:** about 40 minutes.

See what a load balancer, a web filter and a computer's own firewall each do, and tell their failures apart.

Task list:

- Identify the functions of specialized network devices, such as multilayer switch, content switch, IDS/IPS, load balancer, multifunction network devices, DNS server, bandwidth shaper, proxy server, CSU/DSU.
- Configure hardware and software security devices, such as network-based firewall, host-based firewall, DMZ, IDS, IPS, VPN concentrator.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.

## The network

A shop's website runs on two servers, BLUE and GREEN, so that it stays up when one of them fails. Students should reach the shop but not the games site, and GREEN has a test service running that nobody should reach. The pages say which server sent them, so you can see who answered.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | switch |
| PC1 | PC | Student computer |
| FRONT | SERVER | Shop address (load balancer) and DNS |
| BLUE | SERVER | First web server |
| GREEN | SERVER | Second web server |
| PROXY | SERVER | Web proxy and filter |
| GAMES | SERVER | Games site |

Cables:

- PC1:FastEthernet0 to SW1:FastEthernet0/1
- FRONT:GigabitEthernet0 to SW1:FastEthernet0/2
- BLUE:GigabitEthernet0 to SW1:FastEthernet0/3
- GREEN:GigabitEthernet0 to SW1:FastEthernet0/4
- PROXY:GigabitEthernet0 to SW1:FastEthernet0/5
- GAMES:GigabitEthernet0 to SW1:FastEthernet0/6

Addressing plan:

| Device | Interface | Address | Role |
|---|---|---|---|
| PC1 | Fa0 | 10.22.0.1/24 | Student computer |
| FRONT | Gi0 | 10.22.0.2/24 | Shop address (load balancer) and DNS |
| BLUE | Gi0 | 10.22.0.3/24 | First web server |
| GREEN | Gi0 | 10.22.0.4/24 | Second web server |
| PROXY | Gi0 | 10.22.0.5/24 | Web proxy and filter |
| GAMES | Gi0 | 10.22.0.6/24 | Games site |

## Start

In Studio, choose **Keep a site online and filter access** in the Lab list, or open `examples/net-22-web-services/net-22-web-services.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-22-web-services/spec.json DEVICE
```

## Tasks

1. **Set up the network.** Give each computer and server its address from the plan. On BLUE, GREEN and GAMES start a web service on port 80 (`service tcp-http 80`) and give each the page `/` with the text Blue, Green or Games (`http page / Blue`). On FRONT turn on the DNS server (`ip dns server`) and add `ip host shop.example.com 10.22.0.2` and `ip host play.example.com 10.22.0.6`. On PC1 use `ip name-server 10.22.0.2`.
2. **Share the shop between two servers.** On FRONT add both web servers to the pool: `balancer server 10.22.0.3` and `balancer server 10.22.0.4`. On PC1 run `browse shop.example.com` twice and compare the pages. On FRONT run `show balancer` and read how many requests each server has served.
3. **Lose a server.** Unplug BLUE's cable and wait about ten seconds. FRONT tests each server every five seconds. Run `show balancer` on FRONT, then `browse shop.example.com` on PC1 twice. Plug the cable back in. The switch needs about half a minute before the port forwards frames (spanning tree), so wait 40 seconds, then check that BLUE is up and takes requests again.
4. **Block the games site.** On PROXY set `ip name-server 10.22.0.2` and `webfilter block play.example.com`. On PC1 set `proxy 10.22.0.5`, so that its web requests go through PROXY. Open `http://shop.example.com` and `http://play.example.com` in PC1's Web Browser, then run `show webfilter` on PROXY to see who asked for what. The filter reads the name in the request: would it stop `browse 10.22.0.6`? Try it.
5. **Close a port on GREEN.** On GREEN start a test echo service (`service tcp-echo 7`). From PC1 run `portscan 10.22.0.4 7,80`: both ports are open. On GREEN add `firewall block in tcp port 7`, then `firewall on`. Scan again, and read the rule's packet count with `show firewall` on GREEN.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> browse shop.example.com
```

You should see: BLUE answers the first request.

```text
HTTP 200
Blue
```

```console
PC1> browse shop.example.com
```

You should see: GREEN takes the next one.

```text
HTTP 200
Green
```

Unplug the cable from BLUE GigabitEthernet0. In Studio, double-click BLUE, open **Physical**, select the port and choose **Unplug cable**.

Wait 10 seconds (`wait 10` in a terminal).

```console
FRONT> enable
FRONT> show balancer
```

You should see: With BLUE's cable out, the balancer has marked it down.

```text
Method: round robin
Web server  State  In progress  Served  Last test
10.22.0.3   down   0            1       no answer
10.22.0.4   up     0            1       answered 200
```

```console
PC1> browse shop.example.com
```

You should see: GREEN answers.

```text
HTTP 200
Green
```

```console
PC1> browse shop.example.com
```

You should see: GREEN answers again: BLUE gets no requests while it is down.

```text
HTTP 200
Green
```

Plug the cable back into BLUE GigabitEthernet0. In Studio, double-click BLUE, open **Physical**, select the port and choose **Replug cable**.

Wait 40 seconds (`wait 40` in a terminal).

```console
FRONT> show balancer
```

You should see: With the cable back, BLUE is up again. The switch needs about half a minute before its port forwards.

```text
Method: round robin
Web server  State  In progress  Served  Last test
10.22.0.3   up     0            1       answered 200
10.22.0.4   up     0            3       answered 200
```

```console
PC1> browse play.example.com
```

You should see: The filter sends its block page instead of the games site.

```text
HTTP 403
Page blocked

The web filter does not allow play.example.com: the site is on the blocked list.
```

```console
PC1> browse shop.example.com
```

You should see: The shop still loads through the proxy.

```text
HTTP 200
Blue
```

```console
PROXY> enable
PROXY> show webfilter
```

You should see: The log names the computer, the page and the decision.

```text
Web filter: on, TCP port 8080
Blocks all day
Blocked sites: play.example.com

Time      Client     Page asked for     Decision
00:00:51  10.22.0.1  shop.example.com/  allowed
00:00:53  10.22.0.1  shop.example.com/  allowed
00:01:05  10.22.0.1  shop.example.com/  allowed
00:01:07  10.22.0.1  shop.example.com/  allowed
00:01:49  10.22.0.1  play.example.com/  blocked
00:01:51  10.22.0.1  shop.example.com/  allowed
```

```console
PC1> portscan 10.22.0.4 7,80
```

You should see: Port 80 is open and port 7 gives no answer.

```text
Scan of 10.22.0.4: 2 ports tried
open     80
filtered 7
Filtered ports gave no answer: something between here and the host drops those connections.
```

```console
GREEN> enable
GREEN> show firewall
```

You should see: The rule has counted the packets it dropped.

```text
Firewall: on
Incoming traffic that no rule matches: allowed
Replies to this computer's own traffic are always allowed.
Only IPv4 is filtered: IPv6 passes.
Rule  Action  Direction  Protocol  Port  Other computer  Packets
1     block   in         tcp       7     any             3
```

## If a check fails

- A name does not open: check PC1's DNS server, the DNS names on FRONT and, once the proxy is set, PROXY's DNS server.
- A server stays down on FRONT: open its page by address from PC1, and check its web service and firewall.
- `show balancer` still shows the old state: the servers are tested every five seconds, so wait and run it again.

## Go further

- On FRONT set `balancer sticky` and run `browse shop.example.com` several times: the same server answers. Turn it off with `no balancer sticky`.
- Block by category and time: `webfilter category games play.example.com`, `webfilter block-category games`, then `webfilter hours 08:00 15:00` and `clock set 09:00:00 22 December 2026`.
