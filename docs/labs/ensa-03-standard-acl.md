# Filter source addresses near the destination

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** IPv4 access lists. **Time:** about 25 minutes.

Keep a guest PC away from records while letting it reach the help desk.

Task list:

- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.

## The network

A training center gives staff and guests a shared access switch connected to one router. The records server and help desk server each plug into a separate routed port, so permissions can differ by destination network.

| Device | Model | Role |
|---|---|---|
| R1 | R4 | LAN router |
| SW | S8 | Client switch |
| STAFF | PC | Staff PC |
| GUEST | PC | Guest PC |
| RECORDS | SERVER | Records server |
| HELP | SERVER | Help desk server |

Cables:

- STAFF:FastEthernet0 to SW:FastEthernet0/1
- GUEST:FastEthernet0 to SW:FastEthernet0/2
- SW:GigabitEthernet0/1 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to RECORDS:GigabitEthernet0
- R1:GigabitEthernet0/2 to HELP:GigabitEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.13.1.1/24 |  |
| R1 | Gi0/1 | 10.13.2.1/24 |  |
| R1 | Gi0/2 | 10.13.3.1/24 |  |
| STAFF | Fa0 | 10.13.1.10/24 | 10.13.1.1 |
| GUEST | Fa0 | 10.13.1.20/24 | 10.13.1.1 |
| RECORDS | Gi0 | 10.13.2.10/24 | 10.13.2.1 |
| HELP | Gi0 | 10.13.3.10/24 | 10.13.3.1 |

## Start

In Studio, choose **Filter source addresses near the destination** in the Lab list, or open `examples/ensa-03-standard-acl/ensa-03-standard-acl.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-03-standard-acl/spec.json DEVICE
```

## Tasks

1. **Set up routing between the LANs.** Use the addressing plan and bring up the router ports. Confirm that both PCs can ping both servers before adding filters.
2. **Protect records with a numbered standard ACL.** On R1, add list 10. Deny the guest host 10.13.1.20 first, then permit the 10.13.1.0/24 subnet. Apply the list outbound on Gi0/1.
   Hint: Use a wildcard of 0.0.0.255 for the subnet.
3. **Allow the client subnet to reach the help desk.** Create a standard named list with `ip access-list standard HELP-CLIENTS`. Permit the 10.13.1.0/24 source subnet and leave other sources to the implicit deny. Apply it outbound on Gi0/2.
   Hint: A standard list names the source only: `permit 10.13.1.0 0.0.0.255`.
4. **Compare the results.** Ping both servers from each PC and look up where each list is applied.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
STAFF> enable
STAFF> ping 10.13.2.10
```

You should see: The staff PC can reach the records server.

```console
GUEST> enable
GUEST> ping 10.13.2.10
```

You should see: The guest PC cannot reach the records server.

```console
STAFF> ping 10.13.3.10
```

You should see: The staff PC can reach the help desk.

```console
GUEST> ping 10.13.3.10
```

You should see: The guest PC can still reach the help desk.

```console
R1> enable
R1> show access-lists
```

You should see: List 10 and HELP-CLIENTS are attached to the two server-facing ports.

```text
Standard access list 10 (applied out on GigabitEthernet0/1)
  10  deny host 10.13.1.20 (4 matches)
  20  permit 10.13.1.0 0.0.0.255 (4 matches)
  (implicit deny: anything else is dropped)

Standard access list HELP-CLIENTS (applied out on GigabitEthernet0/2)
  10  permit 10.13.1.0 0.0.0.255 (8 matches)
  (implicit deny: anything else is dropped)
```

## If a check fails

- If the guest can reach records, check that the host deny precedes the subnet permit.
- If the guest loses access to both servers, check that list 10 is outbound on Gi0/1.

## Go further

- Try pinging HELP from RECORDS and explain which rule or implicit action applies.
