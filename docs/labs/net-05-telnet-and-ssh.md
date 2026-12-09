# Manage two routers with Telnet and SSH

**Course:** NET, Computer Networking task list. **Topic:** Remote management. **Time:** about 35 minutes.

Set up each remote login method, connect with it and compare what each one protects.

Task list:

- Implement remote management technologies.
- Evaluate issues that affect device security, such as physical security and network access.
- Explain encryption methods and applications.
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

A server closet holds an old router and a new one on the same management LAN. The old router only supports Telnet. The new router supports SSH. An administrator PC manages both from the same switch.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Management switch |
| LEGACY | R2 | Old router, Telnet |
| MODERN | R2 | New router, SSH |
| ADMIN | PC | Administrator PC |

Cables:

- ADMIN:FastEthernet0 to SW1:FastEthernet0/1
- LEGACY:GigabitEthernet0/0 to SW1:FastEthernet0/2
- MODERN:GigabitEthernet0/0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Interface | IPv4 address | Remote login |
|---|---|---|---|
| ADMIN | Fa0 | 10.80.1.10/24 |  |
| LEGACY | Gi0/0 | 10.80.1.1/24 | Telnet, line password `closet80` |
| MODERN | Gi0/0 | 10.80.1.2/24 | SSH version 2, user `admin80`, secret `Mgmt80Lab` |

## Start

In Studio, choose **Manage two routers with Telnet and SSH** in the Lab list, or open `examples/net-05-telnet-and-ssh/net-05-telnet-and-ssh.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-05-telnet-and-ssh/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Set the addresses from the plan and bring up the router ports. Ping both routers from ADMIN.
2. **Allow Telnet on the old router.** On LEGACY set the hostname, then the password `closet80` on the remote lines 0 to 4, require it with `login`, and allow only Telnet with `transport input telnet`. Telnet sends everything, including the password, as readable text. Use it only on a network you control, and only where nothing else is possible.
3. **Allow SSH on the new router.** On MODERN set the hostname, the domain `closet.example`, generate an RSA key, select SSH version 2, create the user `admin80` with the secret `Mgmt80Lab`, then on the remote lines require the local user and allow only SSH. SSH encrypts the session, including the login.
4. **Connect to each router.** From ADMIN run `telnet 10.80.1.1` and enter the password. Run `exit` to come back. Then run `ssh -l admin80 10.80.1.2` and enter the secret. On each router run `show users` while a session is open.
5. **Try the wrong protocol.** From ADMIN try `ssh` to LEGACY and `telnet` to MODERN. Each router refuses a protocol its remote lines do not allow.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ADMIN> enable
ADMIN> ping 10.80.1.1
```

You should see: LEGACY answers.

```console
ADMIN> ping 10.80.1.2
```

You should see: MODERN answers.

```console
ADMIN> telnet 10.80.1.1
```

You should see: ADMIN prompts for the line password.

```console
Password: closet80
```

You should see: LEGACY accepts the line password over Telnet.

```text
Connected to LEGACY.
```

```console
LEGACY> enable
LEGACY> show users
```

You should see: LEGACY lists the remote session on a vty line.

```console
ADMIN> exit
```

You should see: The Telnet session ends.

```console
ADMIN> ssh -l admin80 10.80.1.2
```

You should see: ADMIN prompts for the password of admin80.

```console
Password: Mgmt80Lab
```

You should see: MODERN accepts the user over SSH.

```text
Connected to MODERN.
```

```console
ADMIN> exit
```

You should see: The SSH session ends.

```console
ADMIN> telnet 10.80.1.2
```

You should see: MODERN refuses Telnet.

```text
% TELNET connection failed: refused.
```

```console
ADMIN> ssh -l admin80 10.80.1.1
```

You should see: LEGACY refuses SSH.

```text
% SSH connection failed: refused.
```

## If a check fails

- If Telnet times out, check the address of LEGACY and ping it first.
- If SSH is refused on MODERN, check the domain name, the RSA key and `transport input ssh` on the remote lines.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/net-05-telnet-and-ssh/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Make LEGACY refuse Telnet from every address except ADMIN with an access list on its remote lines.
