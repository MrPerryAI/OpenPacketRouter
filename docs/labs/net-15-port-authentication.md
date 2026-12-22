# Let only known devices use a switch port

**Course:** NET, Computer Networking task list. **Topic:** Port authentication (802.1X). **Time:** about 50 minutes.

Keep switch ports closed until the server accepts the device behind them, and decide what happens when the server cannot be reached.

Task list:

- Differentiate the principals of user authentication, such as PKI, Kerberos, AAA: RADIUS, TACACS+, network access control: 802.1x, CHAP, MS-CHAP, EAP.
- Explain the advanced features of a switch, such as PoE, spanning tree, VLAN, trunking, port mirroring, port authentication.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

A school office has wall ports that anyone can plug into. Staff laptops sign in with an account, the printer cannot sign in, and a visitor's laptop should get nowhere. One server in the management VLAN keeps the accounts.

| Device | Model | Role |
|---|---|---|
| SRV | SERVER | RADIUS server |
| FILES | SERVER | File server for staff |
| LAPTOP | LAPTOP | Staff laptop |
| VISITOR | LAPTOP | Visitor's laptop |
| PRINTER | PC | Office printer |
| SW1 | S8 | Access switch that checks each port |

Cables:

- LAPTOP:FastEthernet0 to SW1:FastEthernet0/1
- VISITOR:FastEthernet0 to SW1:FastEthernet0/2
- PRINTER:FastEthernet0 to SW1:FastEthernet0/3
- FILES:GigabitEthernet0 to SW1:FastEthernet0/4
- SRV:GigabitEthernet0 to SW1:FastEthernet0/8

Addressing plan:

| Device | Switch port | VLAN | IPv4 address | Account and key |
|---|---|---|---|---|
| SW1 |  | 10, 20, 99 | VLAN 10: 10.15.10.2/24, VLAN 99: 10.15.99.2/24 | RADIUS key `Office15Key` |
| SRV | Fa0/8 | 99 | 10.15.99.10/24 |  |
| FILES | Fa0/4 | 20 STAFF | 10.15.20.10/24 |  |
| LAPTOP | Fa0/1 | from the server | 10.15.20.11/24 | `alice`, password `Staff15Pass` |
| VISITOR | Fa0/2 | 10 OFFICE | 10.15.10.40/24 | none |
| PRINTER | Fa0/3 | 10 OFFICE | 10.15.10.30/24 | its MAC address |

## Start

In Studio, choose **Let only known devices use a switch port** in the Lab list, or open `examples/net-15-port-authentication/net-15-port-authentication.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-15-port-authentication/spec.json DEVICE
```

## Tasks

1. **Prepare VLANs and addresses.** On SW1, create VLAN 10 `OFFICE`, VLAN 20 `STAFF` and VLAN 99, give interfaces `vlan 10` and `vlan 99` their addresses, put Fa0/4 in VLAN 20 and Fa0/8 in VLAN 99. Address SRV, FILES, LAPTOP, VISITOR and PRINTER from the plan.
2. **Set up the server.** On SRV, open **Services** and turn on **RADIUS**. Add the client 10.15.99.2 with the key, and the user `alice` with her password and VLAN 20.
3. **Point the switch at the server.** On SW1, run `aaa new-model`, describe the server with `radius server` (`address ipv4` and `key`), set `aaa authentication dot1x default group radius` and turn 802.1X on with `dot1x system-auth-control`.
4. **Close the three user ports.** On Fa0/1, Fa0/2 and Fa0/3 set `switchport mode access`, VLAN 10, `dot1x pae authenticator`, `mab` and `authentication port-control auto`. Set `dot1x timeout tx-period 5` so you do not wait long for devices that cannot sign in.
   Hint: The switch asks for a sign-in three times before it tries the MAC address.
5. **Sign the laptop in.** On LAPTOP, open **Desktop**, **IP Configuration**, and save the account under **802.1X sign-in on the cable**. Then look at `show authentication sessions` on SW1 and ping FILES from the laptop. In Simulation mode you can watch the EAPOL frames and the RADIUS messages.
6. **Let the printer in.** The printer cannot sign in, so the switch offers its MAC address to the server, which refuses it. Read the MAC address in `show authentication sessions`, then add a RADIUS user whose name and password are both that address, written as twelve characters with no colons. On SW1, run `clear authentication sessions interface FastEthernet0/3`.
7. **Keep staff working without the server.** On Fa0/1 add `authentication event server dead action authorize vlan 20`. Unplug SRV, run `clear authentication sessions interface FastEthernet0/1`, wait about half a minute and look at the sessions again. The laptop is let in without being checked, and the visitor is still refused. Plug SRV back in when you are done.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show authentication sessions
```

You should see: The laptop is in VLAN 20 as alice, the printer is let in by its MAC address, and the visitor is refused.

```text
Interface        MAC address        Method  Domain  Status      VLAN  User name
FastEthernet0/1  02:00:00:00:00:03  dot1x   data    Authorized  20    alice
FastEthernet0/2  02:00:00:00:00:04  mab     data    Refused     -     020000000004
FastEthernet0/3  02:00:00:00:00:05  mab     data    Authorized  10    020000000005
```

```console
LAPTOP> enable
LAPTOP> ping 10.15.20.10
```

You should see: The staff laptop reaches the file server.

```console
PRINTER> enable
PRINTER> ping 10.15.10.2
```

You should see: The printer reaches the switch's address in VLAN 10.

```console
VISITOR> enable
VISITOR> ping 10.15.10.2
```

You should see: The visitor's laptop gets no answer.

Unplug the cable from SRV GigabitEthernet0. In Studio, double-click SRV, select the port and choose **Unplug cable**.

```console
SW1> clear authentication sessions interface FastEthernet0/1
```

You should see: With the server unplugged, the laptop's port starts over.

```console
SW1> show authentication sessions interface FastEthernet0/1 details
```

You should see: No server answers, so the port gives the laptop critical access in VLAN 20.

```text
Interface      FastEthernet0/1
MAC address    02:00:00:00:00:03
User name      alice
Status         Authorized
Method         dot1x
Domain         data
VLAN           20
Authorized by  critical access (no server answered)
Session ID     00000004
```

```console
LAPTOP> ping 10.15.20.10
```

You should see: Staff can still work.

## If a check fails

- Nothing is authorized: check that the switch can ping 10.15.99.10 and that the key is the same on both, and that `dot1x system-auth-control` is set.
- The laptop is refused: check the password on SRV and on the laptop, then run `clear authentication sessions` on SW1.
- A port shows no session: the switch asks three times, five seconds apart, before it tries the MAC address. Wait half a minute.

## Go further

- Add `authentication violation restrict` to a port and think about what would happen if someone put a small switch behind it.
