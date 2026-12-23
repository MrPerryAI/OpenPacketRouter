# Repair a broken IPsec VPN

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Troubleshooting. **Time:** about 50 minutes.

Use the state of the negotiation, the packet counters and debug output to find each fault, and prove each fix.

Task list:

- Explain encryption methods and applications.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Categorize common WAN technology types and properties.
- Implement network troubleshooting methodologies.

## The network

The IPsec VPN between the head office and a branch was set up in a hurry and has never carried a packet. Both offices use NAT to reach the internet, and that must keep working. All cables and addresses are correct. The simulator shows the negotiation and the packet sizes of real IPsec, but it does not actually encrypt anything.

| Device | Model | Role |
|---|---|---|
| HQ | R2 | Head office router |
| ISP | R2 | Provider router |
| BRANCH | R2 | Branch router |
| HPC | PC | Head office PC |
| BPC | PC | Branch PC |

Cables:

- HPC:FastEthernet0 to HQ:GigabitEthernet0/0
- HQ:GigabitEthernet0/1 to ISP:GigabitEthernet0/0
- ISP:GigabitEthernet0/1 to BRANCH:GigabitEthernet0/1
- BRANCH:GigabitEthernet0/0 to BPC:FastEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| HQ | Gi0/0 | 10.16.1.1/24 |  |
| HQ | Gi0/1 | 203.0.113.1/30 | 203.0.113.2 |
| ISP | Gi0/0 | 203.0.113.2/30 |  |
| ISP | Gi0/1 | 198.51.100.2/30 |  |
| BRANCH | Gi0/1 | 198.51.100.1/30 | 198.51.100.2 |
| BRANCH | Gi0/0 | 10.16.2.1/24 |  |
| HPC | Fa0 | 10.16.1.10/24 | 10.16.1.1 |
| BPC | Fa0 | 10.16.2.10/24 | 10.16.2.1 |

## Start

In Studio, choose **Repair a broken IPsec VPN** in the Lab list, or open `examples/ensa-16-ipsec-faults/ensa-16-ipsec-faults.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-16-ipsec-faults/spec.json DEVICE
```

## Tasks

1. **Start a conversation.** Ping from HPC to BPC and from BPC to HPC. Then run `show crypto isakmp sa` and `show crypto ipsec sa` on both routers. Neither router even starts to negotiate. Begin with BRANCH: look at which interface its crypto map is on.
   Hint: `show crypto map` names the interface each map is on.
2. **Watch HQ's packets leave.** On HQ, ping from the PC and run `show ip nat translations` and `show access-lists`. A packet that is translated first has a new source address, and the crypto access list no longer matches it. Put a deny line in list 101 ahead of the permit.
   Hint: `ip access-list extended 101`, then `5 deny ip 10.16.1.0/24 10.16.2.0/24`.
3. **Read the state of phase 1.** Turn on `debug crypto isakmp` on BRANCH with `terminal monitor`, ping again, and read what BRANCH says. MM_NO_STATE means the two policies have nothing in common.
4. **Read it again.** When the policies match, the negotiation gets further and stops at MM_KEY_EXCH. Find out why, and set the key on the router that has it wrong.
5. **Check phase 2.** `show crypto isakmp sa` now says QM_IDLE, but the PCs still cannot talk. Use `debug crypto ipsec` and compare `show access-lists` on both routers.
6. **Prove it.** Ping in both directions, then show that the counters in `show crypto ipsec sa` rise, and that HPC still reaches 203.0.113.2 through NAT. For each fault write the symptom, the command that showed it and the command that fixed it.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HPC> enable
HPC> ping 10.16.2.10
```

You should see: The head office PC reaches the branch PC.

```console
BPC> enable
BPC> ping 10.16.1.10
```

You should see: The branch PC reaches the head office PC.

```console
BRANCH> enable
BRANCH> show crypto map
```

You should see: BRANCH's crypto map is on the interface that faces the provider.

```text
Crypto map VPN 10
  Peer: 203.0.113.1
  Transform set: SITE
  Access list: 110
  Interfaces using map VPN: GigabitEthernet0/1
```

```console
HQ> enable
HQ> show access-lists
```

You should see: HQ's NAT list leaves traffic for the branch alone.

```text
Extended access list 101 (used by NAT)
  5  deny ip 10.16.1.0 0.0.0.255 10.16.2.0 0.0.0.255 (8 matches)
  10  permit ip 10.16.1.0 0.0.0.255 any
  (implicit deny: anything else is dropped)

Extended access list 110 (used by crypto map VPN 10)
  10  permit ip 10.16.1.0 0.0.0.255 10.16.2.0 0.0.0.255 (8 matches)
  (implicit deny: anything else is dropped)
```

```console
HQ> show crypto isakmp sa
```

You should see: Phase 1 is up.

```text
Destination   Source       State    Conn-id  Status
198.51.100.1  203.0.113.1  QM_IDLE  1001     ACTIVE
```

```console
HQ> show crypto ipsec sa
```

You should see: Traffic between the offices is being encrypted and decrypted.

```text
interface: GigabitEthernet0/1
  Crypto map tag: VPN, local addr 203.0.113.1
  local ident (address/prefix, protocol):  10.16.1.0/24, ip
  remote ident (address/prefix, protocol): 10.16.2.0/24, ip
  current peer 198.51.100.1
  #pkts encaps: 7, #pkts decaps: 7
  #send errors: 1, #recv errors: 0
  inbound ESP SPI:  0x769025FA
  outbound ESP SPI: 0xAF92A318
    transform: esp-aes 256 esp-sha256-hmac, tunnel mode, 3597 s of its lifetime left
```

```console
HQ> show running-config
```

You should see: HQ still translates internet traffic with NAT.

## If a check fails

- Fix one thing, ping again, and read the state again. A later fault shows only after the earlier ones are gone.
- An old failed negotiation stays listed for a minute as ACTIVE (deleted). `clear crypto isakmp` removes it.

## Go further

- Break the link again with a transform set that differs on one router, and compare what you see with the access list fault.
