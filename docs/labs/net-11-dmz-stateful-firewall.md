# Build a DMZ with a stateful firewall

**Course:** NET, Computer Networking task list. **Topic:** Firewalls and zones. **Time:** about 30 minutes.

Let the office reach the internet and the web server, let the internet reach only the web server's web port, and keep the DMZ from starting anything towards the office.

Task list:

- Configure hardware and software security devices, such as network-based firewall, host-based firewall, DMZ, IDS, IPS, VPN concentrator.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.
- Identify the functions of specialized network devices, such as multilayer switch, content switch, IDS/IPS, load balancer, multifunction network devices, DNS server, bandwidth shaper, proxy server, CSU/DSU.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

A small company runs its public web server in a separate DMZ network. One firewall joins the office network (inside), the internet (outside) and the DMZ. A firewall drops every packet between zones until a policy permits it, and it remembers the connections it permitted, so replies come back without extra rules.

| Device | Model | Role |
|---|---|---|
| FW | FW | Firewall |
| PC1 | PC | Office PC |
| WEB | SERVER | Public web server |
| OUTSIDE | SERVER | Host on the internet |

Cables:

- PC1:FastEthernet0 to FW:GigabitEthernet0/0
- OUTSIDE:GigabitEthernet0 to FW:GigabitEthernet0/1
- WEB:GigabitEthernet0 to FW:GigabitEthernet0/2

Addressing plan:

| Device | Interface | Address | Default gateway | Zone |
|---|---|---|---|---|
| FW | Gi0/0 | 10.50.1.1/24 |  | inside |
| FW | Gi0/1 | 203.0.113.1/24 |  | outside |
| FW | Gi0/2 | 10.50.2.1/24 |  | dmz |
| PC1 | Fa0 | 10.50.1.10/24 | 10.50.1.1 |  |
| WEB | Gi0 | 10.50.2.10/24 | 10.50.2.1 |  |
| OUTSIDE | Gi0 | 203.0.113.50/24 | 203.0.113.1 |  |

## Start

In Studio, choose **Build a DMZ with a stateful firewall** in the Lab list, or open `examples/net-11-dmz-stateful-firewall/net-11-dmz-stateful-firewall.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-11-dmz-stateful-firewall/spec.json DEVICE
```

## Tasks

1. **Address the network.** Give every device its address from the plan and bring up the firewall ports. On WEB, start a web service on TCP port 80 and an echo service on port 22. Then ping WEB from PC1: it does not answer, because a firewall forwards nothing until its interfaces are in zones and a policy permits the traffic.
2. **Put each firewall port in its zone.** On FW, put Gi0/0 in zone inside, Gi0/1 in zone outside and Gi0/2 in zone dmz.
   Hint: In interface configuration mode: `zone inside`.
3. **Write the policy for the office.** Let the inside zone send anything to the outside. Towards the DMZ, permit TCP to the web server's port 80 and ICMP, so the office can browse and ping.
   Hint: `policy inside to outside permit ip any any`. A port goes after the address: `10.50.2.10:80`.
4. **Write the policy for the internet.** Permit the outside zone to reach only TCP port 80 of the web server. Write nothing from the outside to the inside and nothing from the DMZ to the inside: the default is to drop.
5. **Watch the firewall remember.** Ping the internet host from PC1, then show the connections FW remembers. Check that the DMZ cannot reach the office, and that the internet can open port 80 on WEB but not port 22.
   Hint: `portscan 10.50.2.10 22,80` on OUTSIDE tries both ports and says which are open and which are filtered.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ping 203.0.113.50
```

You should see: The office PC reaches the internet host.

```console
FW> enable
FW> show firewall sessions
```

You should see: The firewall remembers the ping, from the inside zone to the outside zone.

```text
Proto  Source      Destination   Zones              State        Expires in
icmp   10.50.1.10  203.0.113.50  inside to outside  established  29s
icmp   10.50.1.10  203.0.113.50  inside to outside  established  30s
icmp   10.50.1.10  203.0.113.50  inside to outside  established  30s
icmp   10.50.1.10  203.0.113.50  inside to outside  established  30s
```

```console
PC1> ping 10.50.2.10
```

You should see: The office PC reaches the web server.

```console
WEB> enable
WEB> ping 10.50.1.10
```

You should see: The DMZ cannot reach the office.

```console
OUTSIDE> enable
OUTSIDE> ping 10.50.1.10
```

You should see: The internet cannot reach the office.

```console
OUTSIDE> portscan 10.50.2.10 22,80
```

You should see: From the internet only port 80 of the web server answers; port 22 is filtered, which means dropped without a reply.

```text
Scan of 10.50.2.10: 2 ports tried
open     80
filtered 22
Filtered ports gave no answer: something between here and the host drops those connections.
```

```console
FW> show firewall policy
```

You should see: The zones and the rule for the internet are in place.

```text
Mode: stateful (replies to permitted connections pass by themselves)
Zone inside: GigabitEthernet0/0
Zone outside: GigabitEthernet0/1
Zone dmz: GigabitEthernet0/2

From inside to outside
  10  permit ip any any (4 matches)
  anything else: dropped

From inside to dmz
  10  permit tcp any 10.50.2.10:80
  20  permit icmp any any (4 matches)
  anything else: dropped

...
```

## If a check fails

- If nothing crosses the firewall, show firewall policy lists the zones. A port with no zone drops everything.
- If the web server is reachable from the office but not from the internet, check the outside to dmz policy and the address in it.
- If a reply never arrives, remember that policies describe who may start a connection: the reply of a permitted connection needs no rule.

## Go further

- Run `firewall stateless` on FW and ping the internet host from PC1 again. Why does it fail now, and what rule would make it work?
