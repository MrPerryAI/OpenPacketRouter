# Get an address and resolve a name

**Course:** ITN, Introduction to Networks. **Topic:** Network services. **Time:** about 25 minutes.

Verify that each PC receives its own lease and can use the DNS server advertised by DHCP.

Task list:

- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.
- Evaluate the proper use of addressing technologies and addressing schemes, including: subnetting: classful vs. classless, NAT, PAT, SNAT, public vs. private, DHCP, addressing schemes (unicast, multicast, broadcast).

## The network

A makerspace wants two shared PCs to get their network settings automatically and reach the inventory server by name. Both PCs and the server are cabled to SW1 on the same LAN. The server provides DHCP and DNS on this LAN.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Makerspace switch |
| INVENTORY | SERVER | DHCP and DNS server |
| PC1 | PC | First DHCP client |
| PC2 | PC | Second DHCP client |

Cables:

- INVENTORY:GigabitEthernet0 to SW1:GigabitEthernet0/1
- PC1:FastEthernet0 to SW1:FastEthernet0/1
- PC2:FastEthernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | IPv4 address | DNS server |
|---|---|---|---|
| INVENTORY | GigabitEthernet0 | 192.168.90.53/24 |  |
| PC1 | FastEthernet0 | DHCP from 192.168.90.100–192.168.90.109/24 | 192.168.90.53 via DHCP |
| PC2 | FastEthernet0 | DHCP from 192.168.90.100–192.168.90.109/24 | 192.168.90.53 via DHCP |

## Start

In Studio, choose **Get an address and resolve a name** in the Lab list, or open `examples/itn-09-dns-and-dhcp-client/itn-09-dns-and-dhcp-client.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-09-dns-and-dhcp-client/spec.json DEVICE
```

## Tasks

1. **Set up the DNS server.** Assign INVENTORY its static address. Enable its DNS service and add the name inventory.makerspace.example for 192.168.90.53.
   Hint: Use `ip dns server` and `ip host`.
2. **Define the DHCP pool.** On INVENTORY, create a pool named MAKERS with a range from 192.168.90.100 through 192.168.90.109 and a /24 mask. Offer 192.168.90.53 as the DNS server. Leave the gateway unset because this LAN has no router.
   Hint: Under `ip dhcp pool`, use `range`, `netmask`, and `dns-server`.
3. **Request a lease from each PC.** Configure FastEthernet0 on each PC to use `ip address dhcp`. Use `ipconfig /all` on both PCs and compare the leased addresses, subnet mask, and DNS setting.
4. **Resolve and reach the server.** Use `nslookup` on PC1 to find the address of inventory.makerspace.example. Ping the name from PC2 and compare the reply address with the lookup result.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> ipconfig /all
```

You should see: PC1 has an address from the pool, a /24 mask, and 192.168.90.53 as its DNS server.

```text
IP configuration for PC1

Adapter FastEthernet0
  Address source ... DHCP
  MAC address ...... 02:00:00:00:00:0c
  IPv4 address ..... 192.168.90.100
  Subnet mask ...... 255.255.255.0
  Default gateway .. 
  DHCP state ....... bound
  DHCP server ...... 192.168.90.53
  Lease time ....... 3600 s
  Lease expires in . 3579 s
  Renew in (T1) .... 1779 s
  Rebind in (T2) ... 3129 s
...
```

```console
PC2> enable
PC2> ipconfig /all
```

You should see: PC2 also has settings from the pool.

```text
IP configuration for PC2

Adapter FastEthernet0
  Address source ... DHCP
  MAC address ...... 02:00:00:00:00:0d
  IPv4 address ..... 192.168.90.101
  Subnet mask ...... 255.255.255.0
  Default gateway .. 
  DHCP state ....... bound
  DHCP server ...... 192.168.90.53
  Lease time ....... 3600 s
  Lease expires in . 3579 s
  Renew in (T1) .... 1779 s
  Rebind in (T2) ... 3129 s
...
```

```console
INVENTORY> enable
INVENTORY> show ip dhcp binding
```

You should see: The server lists two distinct leased addresses.

```text
Address         Client MAC         Pool    Lease  Time left
192.168.90.100  02:00:00:00:00:0c  MAKERS  3600   3579 s
192.168.90.101  02:00:00:00:00:0d  MAKERS  3600   3579 s
```

```console
PC1> nslookup inventory.makerspace.example
```

You should see: The lookup returns 192.168.90.53 for inventory.makerspace.example.

```text
Server:  192.168.90.53
Name:    inventory.makerspace.example
Address: 192.168.90.53
```

```console
PC2> ping inventory.makerspace.example
```

You should see: The name resolves and the inventory server replies.

## If a check fails

- If a PC has no lease, check that its port uses DHCP and that the pool range is on the server's subnet.
- If an IP ping to 192.168.90.53 works but the name lookup fails, check the offered DNS server and the record on INVENTORY.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/itn-09-dns-and-dhcp-client/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Use `ipconfig /release` on one PC and check the bindings on INVENTORY. Use `ipconfig /renew` to request a lease again.
