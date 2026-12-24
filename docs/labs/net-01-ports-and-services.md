# Open only the ports a server needs

**Course:** NET, Computer Networking task list. **Topic:** Ports and services. **Time:** about 40 minutes.

Match each service to its well-known port and see what happens to a request on a port the router does not allow.

Task list:

- Identify commonly used well-known TCP and UDP ports and their services.
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.
- Implement features of a network firewall, such as application layer vs. network layer, stateful vs. stateless, scanning services, content filtering, signature identification, zones.

## The network

A school office server offers name lookup, time, and email. It also runs an FTP service that nobody in the office needs. A router sits between the office PC and the server. You open the ports the office needs and leave everything else closed.

| Device | Model | Role |
|---|---|---|
| R1 | R2 | Office router |
| OFFICE | PC | Office PC |
| SRV | SERVER | Office server |

Cables:

- OFFICE:FastEthernet0 to R1:GigabitEthernet0/0
- R1:GigabitEthernet0/1 to SRV:GigabitEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| R1 | Gi0/0 | 10.50.1.1/24 |  |
| R1 | Gi0/1 | 10.50.2.1/24 |  |
| OFFICE | Fa0 | 10.50.1.10/24 | 10.50.1.1 |
| SRV | Gi0 | 10.50.2.10/24 | 10.50.2.1 |

## Start

In Studio, choose **Open only the ports a server needs** in the Lab list, or open `examples/net-01-ports-and-services/net-01-ports-and-services.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-01-ports-and-services/spec.json DEVICE
```

## Tasks

1. **Address the network.** Set the addresses and gateways from the plan and bring up both router ports.
2. **Start the services.** On SRV, answer DNS questions for `www.lab.test`, answer time queries with `ntp master 3`, start the FTP service with user `staff` and password `lab50`, and start the mail service with the mailbox `bob@lab.test` and password `mail50`.
3. **Match services to ports.** DNS uses UDP 53, NTP uses UDP 123, SMTP (sending mail) uses TCP 25, POP3 (reading mail) uses TCP 110, and FTP commands use TCP 21. On R1, create the extended list OFFICE-IN with one rule for each of the four services the office needs, from the office subnet 10.50.1.0/24 to SRV. Leave FTP out. Apply the list inbound on Gi0/0.
   Hint: A rule looks like `permit udp 10.50.1.0/24 10.50.2.10:53`. A list drops anything its rules do not permit.
4. **Test each port.** From OFFICE run `nslookup www.lab.test 10.50.2.10` and `ntp query 10.50.2.10`, then send a message to `bob@lab.test` and read it back. Try `ftp` and `ping` to SRV: both should fail. Run `show access-lists` on R1 and read which rules counted matches.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
OFFICE> enable
OFFICE> nslookup www.lab.test 10.50.2.10
```

You should see: DNS answers on UDP 53.

```text
Server:  10.50.2.10
Name:    www.lab.test
Address: 10.50.2.10
```

```console
OFFICE> ntp query 10.50.2.10
```

You should see: NTP answers on UDP 123.

```text
NTP server 10.50.2.10 answered: stratum 3, version 4
```

```console
OFFICE> mail send 10.50.2.10 ann@lab.test bob@lab.test %22Ports%22 %22Open.%22
```

You should see: SMTP is accepted on TCP 25.

```text
Message sent
```

```console
OFFICE> mail receive 10.50.2.10 bob@lab.test mail50
```

You should see: POP3 is accepted on TCP 110.

```text
From: ann@lab.test
Subject: Ports

Open.
```

```console
OFFICE> ftp 10.50.2.10 passive staff lab50 ls
```

You should see: The router drops the FTP request on TCP 21, though the FTP service is running.

```text
% unreachable
```

```console
OFFICE> ping 10.50.2.10
```

You should see: ICMP is not in the list, so ping is dropped.

```console
R1> enable
R1> show access-lists
```

You should see: Each of the four rules has counted matches; FTP has no rule.

## If a check fails

- If a service fails, ping is not a useful test here because the list drops it. Check the port in that service's rule and the address of SRV.
- If every test fails, check that the list is applied inbound on Gi0/0 and not outbound.

## Go further

- Add a rule for FTP and repeat the `ftp` check. Listing files may still fail, because FTP sends them over a second connection. Then read the rule's match count.
