# Transfer a file and deliver email

**Course:** ITN, Introduction to Networks. **Topic:** Application layer. **Time:** about 25 minutes.

List, download and upload files using FTP, then send an email with SMTP and read it with POP3.

Task list:

- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

Two classmates use a shared server to exchange a worksheet and send a message about it.

| Device | Model | Role |
|---|---|---|
| SERVER | SERVER | File and mail server |
| ALICE | PC | Sender's PC |
| BOB | PC | Recipient's PC |
| SW | switch | LAN switch |

Cables:

- SERVER:GigabitEthernet0 to SW:p1
- ALICE:FastEthernet0 to SW:p2
- BOB:FastEthernet0 to SW:p3

Addressing plan:

| Device | Interface | Address |
|---|---|---|
| SERVER | Gi0 | 192.0.2.10/24 |
| ALICE | Fa0 | 192.0.2.21/24 |
| BOB | Fa0 | 192.0.2.22/24 |

## Start

In Studio, choose **Transfer a file and deliver email** in the Lab list, or open `examples/itn-10-file-transfer-and-email/itn-10-file-transfer-and-email.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/itn-10-file-transfer-and-email/spec.json DEVICE
```

## Tasks

1. **Address the LAN.** Set the three addresses and check that ALICE can reach SERVER.
2. **Prepare the server.** Under Services, start FTP, add the account alice with password class-ftp, and save worksheet.txt with the text Read chapter one. Start Mail and add bob@lab.test with password class-mail.
3. **Transfer files.** On ALICE open Desktop, then FTP. Use SERVER's address and the FTP account. List and get worksheet.txt in passive mode, then put reply.txt in active mode. In Command Prompt, type ftp 192.0.2.10 and sign in. Try dir and get worksheet.txt. Run netstat on SERVER before and after you type quit on ALICE. Which connection closed? In Simulation, follow the SYN packets on ports other than 21 to see which end opens the data connection.
4. **Send and receive a message.** On ALICE open Email. Use 192.0.2.10 as the outgoing server and alice@lab.test as your address. Send Bob a message with subject Worksheet and body File received. On BOB use 192.0.2.10 as the incoming server and sign in as bob@lab.test to receive it. Find the TCP connections to ports 25 and 110.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
ALICE> enable
ALICE> ping 192.0.2.10
```

You should see: The server answers.

```console
ALICE> ftp 192.0.2.10 passive alice class-ftp ls
```

You should see: The directory contains the worksheet.

```text
worksheet.txt
```

```console
ALICE> ftp 192.0.2.10 passive alice class-ftp get worksheet.txt
```

You should see: The downloaded file contains the worksheet text.

```text
Read chapter one.
```

```console
ALICE> ftp 192.0.2.10 active alice class-ftp put reply.txt %22Done.%22
```

You should see: The server accepts the upload.

```text
Uploaded 5 bytes
```

```console
BOB> enable
BOB> ftp 192.0.2.10 passive alice class-ftp get reply.txt
```

You should see: A second client can download the uploaded file.

```text
Done.
```

```console
ALICE> mail send 192.0.2.10 alice@lab.test bob@lab.test %22Worksheet%22 %22File%20received.%22
```

You should see: SMTP accepts the message.

```text
Message sent
```

```console
BOB> mail receive 192.0.2.10 bob@lab.test class-mail
```

You should see: POP3 retrieves the message.

```text
From: alice@lab.test
Subject: Worksheet

File received.
```

## If a check fails

- If FTP refuses the password, check the FTP account on SERVER. The mail account is separate.
- For email, check the recipient address against the mailbox on SERVER, including the domain.
