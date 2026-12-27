# Device security

**What it shows.** Protect the switch and router consoles, set up SSH on their management addresses, and verify which changes survive a restart.

**The network.** PC1 is `192.0.2.10`, SW1 is `192.0.2.2` on VLAN 10, and R1 is `192.0.2.1`. Open **Device security** from the **Lab** picker.

## On a device console

Double-click a device and open **CLI**, or use a run button where one is shown. Type `?` at any prompt for help.

In the PC1 device console, ping both management addresses.

```console
PC1> ping 192.0.2.2
PC1> ping 192.0.2.1
```

## Configure the switch and router

On SW1, enter the following commands. Use the same sequence on R1 and give it its own banner. Both devices already have non-default hostnames.

```text
enable
configure terminal
banner motd ^Practice devices. Authorized students only.^
enable secret lab-enable
username student secret lab-student
service password-encryption
no ip domain-lookup
ip domain-name training.example
crypto key generate rsa modulus 2048
ip ssh version 2
line console 0
 password lab-console
 login
 exec-timeout 5
 logging synchronous
exit
line vty 0 4
 login local
 transport input ssh
end
copy running-config startup-config
show startup-config
```

Open a fresh local console. Read the banner and enter `lab-console` when prompted. Enter `enable` and supply `lab-enable` at the next prompt. Check the running configuration. Find the console password's `7` form and the enable secret's digest. The `7` form is reversible and provides no security.

## Connect and compare the two transports

In the PC1 console, run `ssh -l student 192.0.2.2` and enter `lab-student`. Try `show users`, then use `exit` to return. Repeat for `192.0.2.1`. In Studio, inspect a TCP payload going to port 22 and look for the bytes displayed in hexadecimal.

Try `telnet 192.0.2.2` from PC1. SW1 refuses it because its VTY allows SSH. From SW1's privileged console, enter configuration mode, select `line vty 0 4`, and enter `transport input all`. Leave configuration mode, repeat Telnet, and sign in with the same username and password. In Studio, look at a payload going to TCP port 23 and find the readable login text.

## Save, change, and reload

Keep SW1's Telnet change unsaved. From its privileged console, enter `reload`; when it asks `Save? [yes/no]`, answer `no`, so the change stays unsaved. Look for the original banner and the console password prompt again. From PC1, verify that SW1 accepts SSH and refuses Telnet. On R1, make an unsaved banner change, reload, and check which banner appears when you sign in again.

Sign-in traffic uses simulated TCP. After authentication, the simulator runs the target CLI locally. The displayed SSH bytes illustrate what an observer can see with encrypted transport.

## Run it from a terminal

Make a writable copy of the lab spec for the terminal CLI. In the terminal, save and close each device console before opening the next one so it reads the updated spec.

Developer notes are in [Lab files](../../examples/device-security/README.md).

To open a device console from the repository root:

```bash
node cli/bin/opr-cli.mjs PATH/TO/COPY/spec.json DEVICE
```
