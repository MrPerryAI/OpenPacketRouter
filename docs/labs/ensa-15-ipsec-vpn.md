# Encrypt the link between two offices with IPsec

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Site-to-site VPN. **Time:** about 45 minutes.

Protect the traffic between two office LANs so that the provider can carry it but not read it.

Task list:

- Explain encryption methods and applications.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Categorize common WAN technology types and properties.

## The network

The head office and a branch each have a router connected to the same internet provider. Both offices use NAT to reach the internet. Traffic between the two offices must now cross the provider encrypted. The simulator shows the negotiation and the packet sizes of real IPsec, but it does not actually encrypt anything.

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
| HQ | Gi0/0 | 10.15.1.1/24 |  |
| HQ | Gi0/1 | 203.0.113.1/30 | 203.0.113.2 |
| ISP | Gi0/0 | 203.0.113.2/30 |  |
| ISP | Gi0/1 | 198.51.100.2/30 |  |
| BRANCH | Gi0/1 | 198.51.100.1/30 | 198.51.100.2 |
| BRANCH | Gi0/0 | 10.15.2.1/24 |  |
| HPC | Fa0 | 10.15.1.10/24 | 10.15.1.1 |
| BPC | Fa0 | 10.15.2.10/24 | 10.15.2.1 |

## Start

In Studio, choose **Encrypt the link between two offices with IPsec** in the Lab list, or open `examples/ensa-15-ipsec-vpn/ensa-15-ipsec-vpn.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-15-ipsec-vpn/spec.json DEVICE
```

## Tasks

1. **Address the network.** Give every cabled interface and both PCs their addresses from the plan, and bring up the router interfaces. Add a default route to the provider on HQ and on BRANCH.
2. **Give each office internet access.** On each office router, translate the office LAN to the address of the provider-facing interface. Use extended access list 101 to say which packets are translated. It must not translate packets that go to the other office, so deny those first and then permit the rest of the LAN.
   Hint: `access-list 101 deny ip` (this LAN) (other LAN), then `access-list 101 permit ip` (this LAN) `any`, then `ip nat inside source list 101 interface g0/1 overload`. Mark the interfaces with `ip nat inside` and `ip nat outside`.
3. **Agree how to protect the negotiation.** On both office routers create ISAKMP policy 10 with AES 256, SHA-256, a pre-shared key and group 14. Then give each router the key `Office-Link-15` for the address of the other router.
   Hint: `crypto isakmp policy 10`, then `encryption aes 256`, `hash sha256`, `authentication pre-share` and `group 14`. The key: `crypto isakmp key ... address ...`.
4. **Say how to protect the data, and which data.** On each router create transform set SITE with `esp-aes 256` and `esp-sha256-hmac`. Make access list 110 permit traffic from this office's LAN to the other office's LAN. The two routers' lists must be mirror images of each other.
5. **Put it together and apply it.** Create crypto map VPN, entry 10, with the other router as peer, your transform set and list 110. Apply the map to the interface that faces the provider.
   Hint: `crypto map VPN 10 ipsec-isakmp`, then `set peer`, `set transform-set SITE` and `match address 110`. On the interface: `crypto map VPN`.
6. **Bring the tunnel up.** Ping from HPC to BPC. The first packet is lost while the routers negotiate. Then check `show crypto isakmp sa` and `show crypto ipsec sa` on HQ and compare the packet counters after another ping.
7. **Look at what the provider sees.** Open a packet on a cable next to the provider. Find the outer addresses and the ESP header. Look for the PCs' addresses, and explain where they went. Then ping 203.0.113.2 from HPC and compare: which list sent this packet through NAT instead?

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
HPC> enable
HPC> ping 10.15.2.10
```

You should see: The head office PC reaches the branch PC.

```console
BPC> enable
BPC> ping 10.15.1.10
```

You should see: The branch PC reaches the head office PC.

```console
HQ> enable
HQ> show crypto isakmp sa
```

You should see: HQ and BRANCH have an ISAKMP security association.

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
  local ident (address/prefix, protocol):  10.15.1.0/24, ip
  remote ident (address/prefix, protocol): 10.15.2.0/24, ip
  current peer 198.51.100.1
  #pkts encaps: 7, #pkts decaps: 7
  #send errors: 1, #recv errors: 0
  inbound ESP SPI:  0x769025FA
  outbound ESP SPI: 0xAF92A318
    transform: esp-aes 256 esp-sha256-hmac, tunnel mode, 3597 s of its lifetime left
```

```console
HPC> ping 203.0.113.2
```

You should see: The head office PC still reaches the provider through NAT.

## If a check fails

- NAT on a device in the path between the two VPN routers is not supported. NAT on the VPN routers themselves is supported.
- `show crypto isakmp sa` empty: no packet has matched the crypto map. Check the access list, that the map is on the provider-facing interface, and that NAT is not translating the packets first.
- The state stops at MM_NO_STATE: the two ISAKMP policies have nothing in common. It stops at MM_KEY_EXCH: the pre-shared keys differ.
- The state is QM_IDLE but `show crypto ipsec sa` has no security association: the transform sets differ, or the two access lists are not mirror images. `debug crypto ipsec` says which.
- The same picture for less than a minute, and then `show crypto isakmp sa` is empty: the other router has forgotten this association, for example because it was reloaded. It is given up after three tries, and the next ping negotiates again.
- After the other router reloads, traffic may go only one way. While you ping, check `show crypto ipsec sa` here. If encaps rise but decaps stay flat, look for an unknown SPI in `show logging` on both routers: the router that reloaded reports it. Run `clear crypto sa` and `clear crypto isakmp` here, then ping again. `crypto isakmp keepalive 10` makes a router notice a silent peer by itself.

## Go further

- Turn on `debug crypto isakmp`, run `clear crypto isakmp` and `clear crypto sa` on HQ, and ping again. Match each line with a step of the negotiation.
- Protect a GRE tunnel instead of using a crypto map: `crypto ipsec profile`, `set transform-set`, and on the tunnel `tunnel protection ipsec profile`.
