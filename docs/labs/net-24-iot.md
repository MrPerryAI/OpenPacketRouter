# Build a small IoT network with a rule

**Course:** NET, Computer Networking task list. **Topic:** IoT and industrial devices. **Time:** about 45 minutes.

Join small devices to a network of their own, run an MQTT broker for them, and write a rule that switches the lamp from the motion sensor.

Task list:

- Install, configure, and differentiate between common network connectivity devices, including IoT and industrial devices.
- Configure appropriate encryption, configure channels and frequencies, set ESSID and beacon, and verify installation.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.

## The network

A workshop wants its entrance lamp to light when someone walks in. The motion sensor, Motion1, is wired to the switch SW1. The lamp, Lamp1, joins by Wi-Fi through the access point AP1. The server SRV1 is to pass their messages. These devices are to have their own VLAN and wireless network, and are not to open connections to the office.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Router between the two VLANs |
| SW1 | S8 | Workshop switch |
| SRV1 | SERVER | MQTT broker |
| AP1 | AP | Access point for the devices |
| Motion1 | IOT-MOTION | Motion sensor |
| Lamp1 | IOT-LAMP | Wi-Fi lamp |
| PC1 | PC | Office PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- SRV1:GigabitEthernet0 to SW1:FastEthernet0/1
- Motion1:FastEthernet0 to SW1:FastEthernet0/2
- AP1:Ethernet0 to SW1:FastEthernet0/3
- PC1:FastEthernet0 to SW1:FastEthernet0/4

Addressing plan:

| VLAN | Use | SW1 ports | Gateway on R1 | Addresses |
|---|---|---|---|---|
| 10 | OFFICE | Fa0/4 | Gi0/0.10, 10.24.10.1/24 | PC1 10.24.10.21 |
| 30 | IOT | Fa0/1, Fa0/2, Fa0/3 | Gi0/0.30, 10.24.30.1/24 | SRV1 10.24.30.10, devices by DHCP |

## Start

In Studio, choose **Build a small IoT network with a rule** in the Lab list, or open `examples/net-24-iot/net-24-iot.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-24-iot/spec.json DEVICE
```

## Tasks

1. **Give the devices their own VLAN.** On SW1 create VLAN 10 (OFFICE) and VLAN 30 (IOT), put the ports in them as in the plan and make Gi0/1 a trunk. On R1 bring up Gi0/0 and create the two subinterfaces. Create a DHCP pool named IOT for 10.24.30.0/24, excluding 10.24.30.1 through 10.24.30.20.
2. **Set up the wireless network.** On AP1 set the SSID to Workshop-IoT with WPA2 and the passphrase bright-porch-24. On Lamp1 join that network and get an address by DHCP.
   Hint: The lamp's wireless commands start with `wifi`; its interface is Wlan0.
3. **Address the rest.** Give SRV1 the address 10.24.30.10/24. Give PC1 the address 10.24.10.21/24 and the gateway 10.24.10.1. Motion1 takes its address by DHCP.
4. **Run the broker.** On SRV1 turn on the MQTT broker and add the user workshop with the password Lamp-Light-24. Point Motion1 and Lamp1 at the broker and have both sign in.
   Hint: On the devices the commands start with `iot`. `show mqtt` on SRV1 lists who is connected.
5. **Write the rule.** On SRV1 add a rule: when home/motion1/state is on, send on to home/lamp1/set. Add a second rule that sends off when it is off. Then make something move at Motion1 and watch the lamp.
   Hint: `sense motion` on Motion1, or its Device tab.
6. **Keep the devices out of the office.** On R1 stop VLAN 30 from reaching 10.24.10.0/24 with an access list on Gi0/0.30, and let everything else through.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
Lamp1> enable
Lamp1> show wifi
```

You should see: The lamp is on the devices' wireless network.

```text
State        associated
SSID         Workshop-IoT
Channel      1
BSSID        02:00:00:00:00:0f
Security     WPA2-PSK
```

```console
SRV1> enable
SRV1> show mqtt
```

You should see: Both devices are connected to the broker.

```text
MQTT broker on TCP port 1883
Users: workshop

Rules:
  1. when home/motion1/state = on, send on to home/lamp1/set
  2. when home/motion1/state = off, send off to home/lamp1/set

Connected clients:
  Motion1 (10.24.30.21)
  Lamp1 (10.24.30.22), listening to home/lamp1/set

Last message on each topic:
  home/motion1/status: online (retained)
  home/motion1/state: off (retained)
...
```

```console
Motion1> enable
Motion1> sense motion
```

You should see: The sensor notices movement.

```text
Motion sensor
Movement: yes
Topic: home/motion1
Broker: 10.24.30.10 (connected)
```

```console
Lamp1> show device
```

You should see: The rule has switched the lamp on.

```text
Smart lamp
Light: on
Topic: home/lamp1
Broker: 10.24.30.10 (connected)
```

```console
Lamp1> show device
```

You should see: The movement is over, and the second rule has switched the lamp off.

```text
Smart lamp
Light: off
Topic: home/lamp1
Broker: 10.24.30.10 (connected)
```

```console
Lamp1> ping 10.24.10.21
```

You should see: The lamp cannot reach the office PC.

## If a check fails

- `show wifi` on Lamp1 says whether it found the network and whether the passphrase matched.
- A device that says it is not authorized has no user name, or one that differs from the broker's.
- A lamp that stays off: compare the rule's topics with what `show mqtt` on SRV1 lists. Capital letters matter.
- No address on a device: check its switch port is in VLAN 30 and that the pool matches Gi0/0.30.

## Go further

- Pull the cable from Motion1 and wait a minute. What does the broker hold on home/motion1/status, and who wrote it?
- In Simulation mode, enter `no iot broker` and then `iot broker 10.24.30.10` on Motion1 so that it signs in again, show only TCP, and use Inspect frame on the rows from Motion1 that carry data (76 B) until the layer 7 details begin `MQTT CONNECT`. What do they say about the password? Who should share this network?
