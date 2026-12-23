# Check an office network against its records

**Course:** NET, Computer Networking task list. **Topic:** Network documentation. **Time:** about 35 minutes.

Find every place where the network and the records disagree, correct the network, and save it.

Task list:

- Evaluate the network based on configuration management documentation, such as wiring schematics; physical and logical network diagrams; baselines; policies, procedures, and configurations to network devices and infrastructure; and job logs.
- Prepare physical and logical network diagrams, baselines, policies, procedures, and configurations and regulations.
- Evaluate issues that affect device security, such as physical security and network access.

## The network

You look after the network of a small accounting office. Everything seems to work, and the yearly review is tomorrow. You have three records. Where an approved entry in the change log is newer than the port map, the change log wins.

**Policy**

- A port in use is an access port in VLAN 10, and its description is the name of the device on it.
- A port not in use is shut down, in VLAN 999, and has no description.
- Addresses are as listed in the port map.
- R1 is managed over SSH only. Its only account is `admin`.
- Configurations are saved on the device after every change.

**Change log**

- 3 November: Ben moved to the window desk. His cable now goes to Fa0/5. Approved by the office manager. The port map is not yet updated.
- 10 November: account `vendor` added to R1 for the phone installer's visit of 12 November. To be removed after the visit.
- 17 November: the installer's visit of 12 November was completed.
- 1 December: a visitor asked for a network port to show slides. Request refused.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Office router |
| SW1 | S8 | Office switch |
| ANNA | PC | Anna's computer |
| BEN | PC | Ben's computer |
| PRINTER | PC | Printer |
| FILES | SERVER | File server |
| LAPTOP | LAPTOP | A laptop |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- ANNA:FastEthernet0 to SW1:FastEthernet0/1
- BEN:FastEthernet0 to SW1:FastEthernet0/5
- PRINTER:FastEthernet0 to SW1:FastEthernet0/3
- FILES:GigabitEthernet0 to SW1:FastEthernet0/4
- LAPTOP:FastEthernet0 to SW1:FastEthernet0/6

Addressing plan:

| SW1 port | Device (port map of 1 October) | Address |
|---|---|---|
| Gi0/1 | R1 Gi0/0 | 10.29.10.1/24 |
| Fa0/1 | ANNA | 10.29.10.21/24 |
| Fa0/2 | BEN | 10.29.10.22/24 |
| Fa0/3 | PRINTER | 10.29.10.30/24 |
| Fa0/4 | FILES | 10.29.10.10/24 |
| Fa0/5 to Fa0/8 | not in use |  |

## Start

In Studio, choose **Check an office network against its records** in the Lab list, or open `examples/net-29-check-the-records/net-29-check-the-records.opr` with Open project. Every device is cabled and configured, but the network has faults you must find.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-29-check-the-records/spec.json DEVICE
```

## Tasks

1. **Collect what the network says.** On SW1 run **show vlan brief**, **show interfaces status** and **show interfaces description**. On each computer and the printer run **show ip interface brief**. On R1 run `show running-config`.
2. **List the differences.** Set what you found beside the port map, the policy and the change log. For each difference, write down what the record says, what the network does, and which record you relied on. Not every difference from the port map is wrong.
   Hint: Read the change log against the policy too: an entry can leave work to be done later.
3. **Correct the network.** Change the network so that it meets the policy and the approved changes. Do not move cables.
4. **Save.** Save the configuration on R1 and on SW1.
5. **Update the records.** Use + Note above the map (on a phone, inside Add device) to write the new port map lines for Ben's two ports beside SW1. Save the project, so the note travels with the network.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SW1> enable
SW1> show vlan brief
```

You should see: The ports in use are in VLAN 10 and all the others are in VLAN 999.

```text
VLAN  Name                Status  Access ports
1     default             active  -
10    OFFICE              active  Fa0/1, Fa0/3, Fa0/4, Fa0/5, Gi0/1
999   UNUSED              active  Fa0/2, Fa0/6, Fa0/7, Fa0/8
1002  fddi-default        active  -
1003  token-ring-default  active  -
1004  fddinet-default     active  -
1005  trnet-default       active  -
```

```console
SW1> show interfaces description
```

You should see: Each port in use is named after its device. The others are shut down and have no name.

```text
Interface  Status                 Protocol  Description
Fa0/1      up                     up        ANNA
Fa0/2      administratively down  down
Fa0/3      up                     up        PRINTER
Fa0/4      up                     up        FILES
Fa0/5      up                     up        BEN
Fa0/6      administratively down  down
Fa0/7      administratively down  down
Fa0/8      administratively down  down
Gi0/1      up                     up        R1
```

```console
PRINTER> enable
PRINTER> show ip interface brief
```

You should see: The printer has the address in the port map.

```text
Interface  Address         Method  Admin  Link
Fa0        10.29.10.30/24  manual  up     up
```

```console
R1> enable
R1> show running-config
```

You should see: The account list meets the policy.

```console
R1> show running-config
```

You should see: The remote lines meet the policy.

```console
R1> show startup-config
```

You should see: The saved configuration is the corrected one.

```console
SW1> show startup-config
```

You should see: The switch has saved the corrected ports.

## If a check fails

- A computer that lost its connection after your change was probably on a port you took out of use. Check the change log for where it is plugged in now.
- If Check my work says a device is not saved, save it again after your last change.

## Go further

- Which of the differences could you have found without logging in to any device? Which would a wiring diagram never show?
