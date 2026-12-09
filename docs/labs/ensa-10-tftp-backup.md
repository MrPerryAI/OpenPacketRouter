# Back up a router and load an image with TFTP

**Course:** ENSA, Enterprise Networking, Security and Automation. **Topic:** Network management. **Time:** about 30 minutes.

Save the running configuration to a TFTP server, restore it from there, and copy a software image into the router's flash.

Task list:

- Prepare physical and logical network diagrams, baselines, policies, procedures, and configurations and regulations.
- Explain the function of the TCP/IP protocol suite, such as FTP, DHCP, DNS.

## The network

Before an upgrade the team keeps a copy of the router's configuration on a file server and loads the new image from the same server.

| Device | Model | Role |
|---|---|---|
| SITE | R2 | Site router |
| BACKUP | SERVER | TFTP file server |

Cables:

- SITE:GigabitEthernet0/0 to BACKUP:GigabitEthernet0

Addressing plan:

| Device | Interface | Address | Default gateway |
|---|---|---|---|
| SITE | Gi0/0 | 10.18.1.1/24 |  |
| BACKUP | Gi0 | 10.18.1.10/24 | 10.18.1.1 |

## Start

In Studio, choose **Back up a router and load an image with TFTP** in the Lab list, or open `examples/ensa-10-tftp-backup/ensa-10-tftp-backup.opr` with Open project. Every device is cabled and has no configuration.

## Run it from a terminal

```bash
node cli/bin/opr-cli.mjs examples/ensa-10-tftp-backup/spec.json DEVICE
```

## Tasks

1. **Address the link.** Set the addresses in the plan and bring SITE Gi0/0 up. Check that SITE can ping BACKUP.
2. **Start the TFTP service.** On BACKUP, run `service tftp`. Add a practice image of 2048 bytes called `c2900-update.bin` with `tftp file c2900-update.bin %7B%22size%22%3A2048%7D`. In Studio you can add the same file from the TFTP panel under Services.
3. **Back up the configuration.** On SITE, copy the running configuration to the server as `site-confg`: `copy running-config tftp://10.18.1.10/site-confg`. The file now appears on BACKUP.
4. **Copy the image to flash.** On SITE, run `copy tftp://10.18.1.10/c2900-update.bin flash:` and then `show flash:` to see the new file next to the one that was already there.
5. **Restore the configuration.** Change something on SITE (for example, the description of Gi0/0), then run `copy tftp://10.18.1.10/site-confg running-config`. The commands from the file are merged into the running configuration: settings in the file come back, but settings the file does not mention stay as they are.

## Check your work

On a device console (double-click the device, then CLI), run these commands on the devices named. Each result below is what the device prints with the finished configuration.

```console
SITE> enable
SITE> ping 10.18.1.10
```

You should see: SITE can reach the TFTP server.

```console
SITE> show flash:
```

You should see: The image is in SITE's flash.

```text
Files in flash:
   1    12582912  c2900-universalk9-mz.SPA.151-4.M4.bin
   2        2048  c2900-update.bin
67108864 bytes total (54523904 bytes free)
```

## If a check fails

- If a copy times out, check that BACKUP runs the TFTP service and that SITE can ping 10.18.1.10.
- If the server says the file was not found, check the file name: names are case-sensitive.

## The finished configuration

The answer for every device is in [answer.cfg](../../examples/ensa-10-tftp-backup/answer.cfg). Compare it with what you typed using `show running-config`.

## Go further

- Copy the saved startup configuration instead (`copy startup-config tftp://10.18.1.10/startup-confg`) and compare the two files in the TFTP panel.
