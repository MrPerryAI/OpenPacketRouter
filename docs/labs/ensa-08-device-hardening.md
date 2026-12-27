# Harden a routed office network

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Network management. **Time:** about 40 minutes.

Keep the office network reachable while allowing only the administrator to open remote sessions on the router and switch.

Task list:

- Evaluate issues that affect device security, such as physical security and network access.
- Implement remote management technologies.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

An office PC plugs into an access switch, and the switch uplink connects to the site router. The administrator's PC plugs into a separate routed port so management sessions to the switch cross the router.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Site router |
| SW1 | S8 | Office switch |
| ADMIN | PC | Administrator PC |
| OFFICE | PC | Office PC |

Cables:

- ADMIN:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to SW1:GigabitEthernet0/1
- OFFICE:FastEthernet0 to SW1:FastEthernet0/1

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.18.1.1/24 |  |
| R1 | Gi0/1 | 10.18.30.1/24 |  |
| SW1 | VLAN 30 | 10.18.30.2/24 | 10.18.30.1 |
| ADMIN | Fa0 | 10.18.1.10/24 | 10.18.1.1 |
| OFFICE | Fa0 | 10.18.30.10/24 | 10.18.30.1 |

## Start

In Studio, choose **Harden a routed office network** in the Lab list, or open `examples/ensa-08-device-hardening/ensa-08-device-hardening.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-08-device-hardening/spec.json DEVICE
```

## Tasks

1. **Build the office VLAN and route to it.** On SW1, create VLAN 30 and put Fa0/1 and Gi0/1 in it as access ports. Configure the VLAN 30 interface, the router ports and both PCs using the plan. Bring up the routed ports and the VLAN interface, and set SW1's default gateway.
2. **Protect the local consoles.** On R1 and SW1, set their hostnames, create user `netadmin` with password `net18lab`, and set enable secret `enable18lab`. Turn on password encryption. Require local login on console 0 and set its idle timeout to five minutes. Add a banner reading `Authorised staff only`.
3. **Allow SSH from ADMIN.** On both devices, use domain `lab.example`, generate an RSA identity and select SSH version 2. Create standard ACL 18 permitting ADMIN alone. Set vty lines 0 through 15 to local login and SSH only, with a five-minute idle timeout and ACL 18 as the inbound access class.
4. **Secure the switch ports.** Shut down SW1 Fa0/2 through Fa0/8. Use rapid PVST+ and enable PortFast and BPDU Guard on the OFFICE port Fa0/1. Enable errdisable recovery for BPDU Guard with a 60-second interval.
5. **Test and save.** Use `ssh -l netadmin` from ADMIN to sign into R1 at 10.18.1.1 and SW1 at 10.18.30.2. From OFFICE, try SSH to R1 at 10.18.30.1 and confirm it is refused. Save the configuration on R1 and SW1.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ADMIN> enable
ADMIN> ping 10.18.30.10
```

You should see: ADMIN reaches the office PC across the router.

```console
ADMIN> ping 10.18.30.2
```

You should see: ADMIN reaches the switch management address across the router.

```console
R1> enable
R1> show ip ssh
```

You should see: SSH is ready on R1.

```text
SSH identity ready
Version 2, modulus 2048, identity R1.lab.example, VTY transport ssh
Sign-in: 3 password attempts, within 120 seconds
```

```console
OFFICE> enable
OFFICE> ssh -l netadmin 10.18.30.1
```

You should see: The vty access class refuses SSH from OFFICE.

```text
% SSH connection failed: refused.
```

```console
ADMIN> telnet 10.18.1.1
```

You should see: R1 refuses Telnet even from ADMIN.

```text
% TELNET connection failed: refused.
```

```console
SW1> enable
SW1> show interfaces status
```

You should see: All seven unused FastEthernet ports are disabled.

```text
Port   Name  Status     VLAN  Duplex  Speed   Type
Fa0/1        connected  30    a-full  a-100   copper
Fa0/2        disabled   1     auto    auto    copper
Fa0/3        disabled   1     auto    auto    copper
Fa0/4        disabled   1     auto    auto    copper
Fa0/5        disabled   1     auto    auto    copper
Fa0/6        disabled   1     auto    auto    copper
Fa0/7        disabled   1     auto    auto    copper
Fa0/8        disabled   1     auto    auto    copper
Gi0/1        connected  30    a-full  a-1000  copper
```

```console
SW1> show errdisable recovery
```

You should see: BPDU Guard recovery is enabled with a 60-second interval.

```text
Cause               Auto-recovery
psecure-violation   disabled
bpduguard           enabled
dhcp-rate-limit     disabled
arp-inspection      disabled
security-violation  disabled
storm-control       disabled
Recovery interval: 60 s
```

```console
SW1> show startup-config
```

You should see: The saved switch configuration includes the banner, login rules and BPDU Guard, with the passwords hidden.

```text
hostname SW1
! hardware model S8 (fixed ports; not a command)
!
banner motd ^Authorised staff only^
ip domain-name lab.example
crypto key generate rsa modulus 2048
ip ssh version 2
service password-encryption
enable secret digest 445a8a1b54d83f8f9c7ed5bc54f2e53f0e2a1ecfbdf3015b4f0a5caf99e567ea
username netadmin password 7 371bd7f9d57e563e
!
errdisable recovery cause bpduguard
errdisable recovery interval 60
!
...
```

## If a check fails

- If ADMIN cannot reach the switch, check VLAN 30 membership on both cabled switch ports and SW1's default gateway.
- If the administrator can ping but cannot connect by SSH, check the SSH identity, local user and source address in ACL 18.

## Go further

- In Studio, temporarily replace OFFICE on Fa0/1 with a switch running rapid PVST+. Check `show interfaces status err-disabled` on SW1, then remove the extra switch and observe recovery.
