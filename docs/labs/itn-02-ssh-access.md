# Manage a router over SSH

**Course:** ITN, Introduction to Networks. **Topic:** Basic device configuration. **Time:** about 20 minutes.

Sign in to the router over SSH from ADMIN and verify that the router refuses Telnet.

Task list:

- Implement remote management technologies.
- Evaluate issues that affect device security, such as physical security and network access.
- Explain encryption methods and applications.

## The network

A library technician needs to manage the circulation desk router from an administrator PC. ADMIN and the router R1 are cabled to the same access switch.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Library router |
| SW1 | S8 | Access switch |
| ADMIN | PC | Administrator PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:GigabitEthernet0/1
- ADMIN:FastEthernet0 to SW1:FastEthernet0/1

Addressing plan:

| Device | Interface | IPv4 address |
|---|---|---|
| R1 | GigabitEthernet0/0 | 192.168.12.1/24 |
| ADMIN | FastEthernet0 | 192.168.12.10/24 |

## Start

In Studio, choose **Manage a router over SSH** in the Lab list, or open `examples/itn-02-ssh-access/itn-02-ssh-access.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-02-ssh-access/spec.json DEVICE
```

## Tasks

1. **Set up the management link.** Configure the addresses in the plan and bring up R1's GigabitEthernet0/0. Ping R1 from ADMIN before setting up remote access.
2. **Set the SSH identity.** Set the router hostname to R1 and its domain to `library.example`. Generate the RSA key. SSH uses version 2 by default. Confirm it with `show ip ssh`.
   Hint: `ip domain-name`, `crypto key generate rsa`.
3. **Secure the remote lines.** Create the local account `operator` with the lab secret `Library42`. On VTY lines 0 through 4, select local authentication and allow SSH only.
   Hint: `username` with `secret`, then `login local` and `transport input ssh` under `line vty 0 4`.
4. **Sign in from ADMIN.** Start SSH with the operator account. Enter the lab secret at the Password prompt, check that the prompt changes to R1, and use `exit` to return to ADMIN. Try Telnet to the same address.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ADMIN> enable
ADMIN> ping 192.168.12.1
```

You should see: R1 answers from the local subnet.

```console
R1> enable
R1> show ip ssh
```

You should see: SSH is enabled for R1.library.example.

```text
SSH identity ready
Version 2, modulus 2048, identity R1.library.example, VTY transport ssh
Sign-in: 3 password attempts, within 120 seconds
```

```console
ADMIN> ssh -l operator 192.168.12.1
```

You should see: ADMIN prompts for the operator password.

```console
Password: Library42
```

You should see: Enter the lab secret at the Password prompt. The router accepts the login and shows the R1 prompt.

```text
Connected to R1.
```

```console
ADMIN> exit
```

You should see: The SSH session ends and the ADMIN prompt returns.

```text
Returned from R1.
```

```console
ADMIN> telnet 192.168.12.1
```

You should see: R1 refuses Telnet on the remote lines.

```text
% TELNET connection failed: refused.
```

## If a check fails

- If SSH fails to connect after a successful ping, check the domain, RSA key, and VTY transport settings.
- If the password is rejected, check that the account name matches and the VTY lines use local authentication.

## Go further

- While signed in over SSH, use `show users` to find the operator session on a VTY line.
