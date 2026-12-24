# Check router logins on a server

**Course:** NET, Computer Networking task list. **Topic:** Authentication servers. **Time:** about 45 minutes.

Have a router ask a server who may sign in, keep a local account for when the server cannot be reached, and see what each protocol shows on the wire.

Task list:

- Differentiate the principals of user authentication, such as PKI, Kerberos, AAA: RADIUS, TACACS+, network access control: 802.1x, CHAP, MS-CHAP, EAP.
- Configure network access security, such as access control lists, filtering, and VPN tunneling and encryption.
- Implement remote management technologies.

## The network

A company keeps administrator accounts on one server so that a new password does not have to be typed into every router. The router still needs one local account for the day the server is down.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Management switch |
| R1 | R2 | Router that asks the server |
| SRV | SERVER | Authentication server |
| ADMIN | PC | Administrator PC |

Cables:

- R1:GigabitEthernet0/0 to SW1:FastEthernet0/1
- SRV:GigabitEthernet0 to SW1:FastEthernet0/2
- ADMIN:FastEthernet0 to SW1:FastEthernet0/3

Addressing plan:

| Device | Interface | IPv4 address | Accounts and key |
|---|---|---|---|
| R1 | Gi0/0 | 10.90.1.1/24 | local user `local90`, secret `Spare90Lab` |
| SRV | Gi0 | 10.90.1.10/24 | user `netadmin`, password `Server90Lab`; key `Shared90Key` |
| ADMIN | Fa0 | 10.90.1.20/24 |  |

## Start

In Studio, choose **Check router logins on a server** in the Lab list, or open `examples/net-14-server-logins/net-14-server-logins.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-14-server-logins/spec.json DEVICE
```

## Tasks

1. **Address the devices.** Set the addresses from the plan, name the router R1 and bring its port up. Ping the router from ADMIN.
2. **Set up the server.** On SRV, open **Services**. Under **TACACS+**, turn the service on, add the client 10.90.1.1 with the key, and add the user `netadmin` with full access. Do the same under **RADIUS**. In a console, the same settings are `tacacs service`, `tacacs client`, `tacacs user` and `radius server`, `radius client`, `radius user`.
3. **Prepare SSH and the local account.** On R1, set the domain `corp.example`, generate an RSA key, select SSH version 2, create `local90` with `username local90 privilege 15 secret Spare90Lab`, and allow only SSH on lines 0 to 4.
4. **Turn on server checks.** On R1, run `aaa new-model`. Use the names SRV-TACACS and SRV-RADIUS. Describe the server twice with `tacacs server` and `radius server`, each with `address ipv4` and `key`. Then set `aaa authentication login default group tacacs+ local`, `aaa authorization exec default group tacacs+ local` and `aaa accounting exec default start-stop group tacacs+`. Keep your console session open until a second login works, or you may lock yourself out.
5. **Sign in with the server account.** From ADMIN run `ssh -l netadmin 10.90.1.1`. Look at the accounting log on SRV, then `exit`.
6. **See that a refusal is final.** While the server is connected, try `ssh -l local90 10.90.1.1`. It fails, although the password is right on R1: the server answered and said no, so R1 does not go on to `local`.
7. **Unplug the server.** Unplug the cable from SRV and try `local90` again. After a few seconds without an answer R1 uses its own list and lets you in.
8. **Compare what travels on the cable.** Plug the server back in. Sign in as `netadmin` again and open a TACACS+ frame: only the header can be read. Then on R1 set `aaa authentication login default group radius local`, sign in again and open the RADIUS Access-Request: the user name can be read, the password cannot.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ADMIN> enable
ADMIN> ping 10.90.1.1
```

You should see: R1 answers.

```console
ADMIN> ssh -l netadmin 10.90.1.1
```

You should see: R1 asks for the password of netadmin.

```console
Password: Server90Lab
```

You should see: The server accepts netadmin.

```text
Connected to R1.
```

```console
SRV> enable
SRV> show accounting log
```

You should see: SRV has a record that netadmin's session started.

```text
00:00:56  start  netadmin  from 10.90.1.1  TACACS+
```

```console
ADMIN> exit
```

You should see: The session ends.

```console
ADMIN> ssh -l local90 10.90.1.1
```

You should see: R1 asks for the password of local90.

```console
Password: Spare90Lab
```

You should see: The server does not know local90 and refuses. R1 does not try its local account.

```text
% Credentials did not match. Try again.
```

```console
Password: Spare90Lab
```

You should see: The second try is refused too.

```console
Password: Spare90Lab
```

You should see: After three tries the connection ends.

Unplug the cable from SRV GigabitEthernet0. In Studio, double-click SRV, open **Physical**, select the port and choose **Unplug cable**.

```console
ADMIN> ssh -l local90 10.90.1.1
```

You should see: With the server unplugged, R1 still asks for a password.

```console
Password: Spare90Lab
```

You should see: The server does not answer, so R1 checks its local account.

```text
Connected to R1.
```

```console
R1> enable
R1> show tacacs
```

You should see: R1 counted the accepted login and the one that got no answer.

```text
TACACS+ server SRV-TACACS: 10.90.1.10, port 49
  State       not answering
  Requests    5
  Accepted    1
  Refused     3
  No answer   1
```

## If a check fails

- If the server account is refused, check the password on SRV. A refusal never falls back to the local account.
- If every server login takes several seconds and then fails, the server is not answering: compare the key on both devices and check that SRV lists R1's address as a client.
- If you are locked out of R1, reload it before saving the configuration.

## Go further

- Save the configuration, set a wrong key on R1 and predict which account works before you try it.
