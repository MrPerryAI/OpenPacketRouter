# Compare HTTP and HTTPS in a capture

**Course:** NET, Computer Networking task list. **Topic:** Web services. **Time:** about 30 minutes.

See what someone who captures the traffic can read with HTTP, and what is left to read with HTTPS.

Task list:

- Explain encryption methods and applications.
- Use network scanners, such as packet sniffers, intrusion detection software, Intrusion prevention software, and port scanners.
- Identify commonly used well-known TCP and UDP ports and their services.

## The network

The school's web server has one page with a locker code on it. A technician asks you to show why the server must stop answering over plain HTTP. You capture both kinds of request and compare the frames.

| Device | Model | Role |
|---|---|---|
| SW1 | S8 | Switch |
| PC1 | PC | Student computer |
| SRV | SERVER | Web server and DNS |

Cables:

- PC1:FastEthernet0 to SW1:FastEthernet0/1
- SRV:GigabitEthernet0 to SW1:FastEthernet0/2

Addressing plan:

| Device | Interface | Address | Role |
|---|---|---|---|
| PC1 | Fa0 | 10.32.0.10/24 | Student computer |
| SRV | Gi0 | 10.32.0.2/24 | Web server and DNS for www.school.lan |

## Start

In Studio, choose **Compare HTTP and HTTPS in a capture** in the Lab list, or open `examples/net-32-http-and-https/net-32-http-and-https.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/net-32-http-and-https/spec.json DEVICE
```

## Tasks

1. **Set up the server.** Give PC1 and SRV their addresses from the plan. On SRV run `ip dns server`, `ip host www.school.lan 10.32.0.2`, `service tcp-http 80` and `http page / Locker%20code%204821` (`%20` stands for a space; in Studio you can type the page on SRV under Services, HTTP). On PC1 run `ip name-server 10.32.0.2`. Open `http://www.school.lan` in PC1's Web Browser.
2. **Capture an HTTP request.** Switch to Simulation. Under Actions open **Send a packet**, choose From PC1, To SRV, the protocol **HTTP GET**, port 80, and send it. Step forward until the exchange ends. In the event table select the frames marked HTTP and choose **Inspect frame**. Find the request line and the locker code.
3. **Turn on HTTPS.** On SRV run `service tcp-https 443` and `https certificate www.school.lan` (in Studio: Services, HTTP). HTTPS serves the same pages.
4. **Capture an HTTPS request.** Send a packet again, this time **HTTPS GET** on port 443. Inspect the frames marked HTTPS (TLS) in order: Client Hello, then Server Hello with the certificate, then the key exchange, then Application Data. Which frame shows the server's name? A packet sent this way goes to an address, so its Client Hello names no server; the certificate does. Look for the locker code. Then open `https://www.school.lan` in PC1's Web Browser: its Client Hello names the server too, and the browser can read the page, because it is one of the two ends.
5. **Stop answering over HTTP.** On SRV run `no service tcp-http 80`. From PC1 run `portscan 10.32.0.2 80,443`: port 443 is open and port 80 is closed. Try both addresses in the Web Browser.

## Check your work

In Studio, **Check my work** tries the main results on a copy of your network and tells you which are not done yet. It does not change your network and nothing is scored.

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
PC1> enable
PC1> browse https://www.school.lan
```

You should see: The page loads over HTTPS, and the certificate has the site's name.

```text
HTTP 200 (certificate: www.school.lan)
Locker code 4821
```

```console
PC1> browse http://www.school.lan
```

You should see: Nothing answers on port 80 any more.

```text
Could not open the page: the connection was refused
```

```console
PC1> portscan 10.32.0.2 80,443
```

You should see: Port 443 is open and port 80 is closed.

```text
Scan of 10.32.0.2: 2 ports tried
open     443
closed   80
```

## If a check fails

- A name does not open: check PC1's DNS server and the name on SRV.
- No frames appear: send the packet while Simulation is selected, then step forward.
- An HTTPS request to port 80, or an HTTP request to port 443, fails: each service speaks only its own protocol.

## Go further

- On a router between the two, an access list that denies TCP port 443 stops HTTPS and leaves HTTP working. The router reads the port, not the page.
- This simulator's HTTPS shows the order of a TLS connection and hides the page from a capture. It is not real encryption and it does not check certificates.
