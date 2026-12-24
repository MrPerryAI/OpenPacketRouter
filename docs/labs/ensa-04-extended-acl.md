# Filter web, echo and management traffic

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** IPv4 access lists. **Time:** about 35 minutes.

Allow readers to reach the web service while reserving TCP echo and router management for the administrator.

Task list:

- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.
- Identify commonly used well-known TCP and UDP ports and their services.

## The network

A community media center has a reader PC and an administrator PC on a shared switch. The switch plugs into the router's client port, and a server offering web and TCP echo services plugs into its other port.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Policy router |
| SW | S8 | Client switch |
| ADMIN | PC | Administrator PC |
| READER | PC | Reader PC |
| WEB | SERVER | Web and echo server |

Cables:

- ADMIN:FastEthernet0 to SW:FastEthernet0/1
- READER:FastEthernet0 to SW:FastEthernet0/2
- SW:GigabitEthernet0/1 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to WEB:GigabitEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.14.1.1/24 |  |
| R1 | Gi0/1 | 10.14.2.1/24 |  |
| ADMIN | Fa0 | 10.14.1.10/24 | 10.14.1.1 |
| READER | Fa0 | 10.14.1.20/24 | 10.14.1.1 |
| WEB | Gi0 | 10.14.2.10/24 | 10.14.2.1 |

## Start

In Studio, choose **Filter web, echo and management traffic** in the Lab list, or open `examples/ensa-04-extended-acl/ensa-04-extended-acl.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-04-extended-acl/spec.json DEVICE
```

## Tasks

1. **Address the devices and start the services.** Use the addressing plan and bring up both routed ports. On WEB, enable TCP echo on port 7 and HTTP on port 80. Serve the text `Reading room` at path `/` with `http page / Reading%20room`; %20 stands for the space.
2. **Filter client requests.** On R1, create CLIENT-IN. Permit TCP from the client subnet to WEB port 80, TCP from ADMIN to WEB port 7, ICMP from ADMIN to WEB, and TCP from the client subnet to the router’s own port 22. Apply it inbound on Gi0/0 and let the implicit deny cover other traffic.
   Hint: Name the port after the destination, for example `permit tcp 10.14.1.0 0.0.0.255 host 10.14.2.10 eq 80`.
3. **Filter server replies.** Create CLIENT-OUT and apply it outbound on Gi0/0. Permit TCP from WEB to the client subnet only when the ACK or RST flag is set, permit ICMP from WEB to ADMIN, and permit established TCP from the router’s port 22 to the client subnet.
   Hint: Add `established` after the TCP endpoints.
4. **Restrict remote logins.** On R1, set the name with `hostname R1` (the RSA key needs it). Create the local user `operator` with password `ops14lab`, set the domain to `lab.example`, generate an RSA identity and select SSH version 2. Set vty lines 0 through 15 to use local login and SSH. Apply a numbered standard ACL 14 with `access-class` to allow only ADMIN to open a session. Try `ssh -l operator 10.14.1.1` from both PCs and sign in from ADMIN.
5. **Test the ports in Studio.** In the right panel, open Send a packet. Send HTTP GET requests for `/` from both PCs to WEB on port 80. Both should succeed. Send a TCP connection to WEB port 7 from each PC and confirm that only ADMIN gets an echo.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ADMIN> enable
ADMIN> ping 10.14.2.10
```

You should see: ADMIN can ping WEB.

```console
READER> enable
READER> ping 10.14.2.10
```

You should see: READER cannot ping WEB.

```console
R1> enable
R1> show access-lists
```

You should see: The client port has both directional filters, including the web and echo port rules and the TCP return rule.

```text
Standard access list 14 (used by VTY sign-in)
  10  permit host 10.14.1.10
  (implicit deny: anything else is dropped)

Extended access list CLIENT-IN (applied in on GigabitEthernet0/0)
  10  permit tcp 10.14.1.0 0.0.0.255 host 10.14.2.10 eq 80
  20  permit tcp host 10.14.1.10 host 10.14.2.10 eq 7
  30  permit icmp host 10.14.1.10 host 10.14.2.10 (4 matches)
  40  permit tcp 10.14.1.0 0.0.0.255 host 10.14.1.1 eq 22
  (implicit deny: anything else is dropped)

Extended access list CLIENT-OUT (applied out on GigabitEthernet0/0)
  10  permit tcp host 10.14.2.10 10.14.1.0 0.0.0.255 established
  20  permit icmp host 10.14.2.10 host 10.14.1.10 (4 matches)
...
```

```console
WEB> enable
WEB> show running-config
```

You should see: WEB has both services configured.

```console
READER> ssh -l operator 10.14.1.1
```

You should see: The router refuses the reader's SSH connection.

```text
% SSH connection failed: refused.
```

```console
R1> show running-config
```

You should see: The vty configuration applies list 14 to incoming sessions.

## If a check fails

- If HTTP fails for both PCs, check the port 80 permit and the established TCP rule in the reverse direction.
- If ADMIN cannot open an SSH session, compare the source address in list 14 with the addressing plan and check `show ip ssh`.

## Go further

- Try initiating a TCP connection from WEB to a TCP echo service on ADMIN and explain why the first SYN is denied.
