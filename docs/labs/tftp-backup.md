# Back up a router with TFTP

R1 reaches the server at `198.51.100.10` through R2. In Studio, open **Back up a router with TFTP**. Open R1's **CLI**. On SRV, open **Services** and choose **TFTP** to see the files.

## On a device console

Enter privileged mode and check that the server answers.

```console
R1> enable
R1> ping 198.51.100.10
```

Start a copy. Enter `198.51.100.10` for the server address and `r1-backup.cfg` for the destination file name.

```text
copy running-config tftp:
```

Open `r1-backup.cfg` on SRV and find the uplink description.

## Erase the saved settings and restart

On R1, run these commands. If prompted to save, enter `no`. Press Enter to confirm the restart.

```text
erase startup-config
reload
```

After the restart R1 asks whether to run the guided first-time setup: answer `no`. Then reenter the interface address and route so R1 can reach the server again. Add a banner to check what the merge preserves.

```text
enable
configure terminal
banner motd #Lab router#
interface eth0
 ip address 192.0.2.1 255.255.255.0
 no shutdown
exit
ip route 198.51.100.0 255.255.255.0 192.0.2.2
end
```

## Restore the configuration

Copy the backup into the running configuration. The uplink description returns and the banner stays. Copy the same backup to startup configuration and check which settings will be used at the next boot.

```text
copy tftp://198.51.100.10/r1-backup.cfg running-config
show running-config
copy tftp://198.51.100.10/r1-backup.cfg startup-config
show startup-config
```

## Copy an image to flash

Copy the practice image to flash and check its size.

```text
copy tftp://198.51.100.10/c2900-training-update.bin flash:
dir flash:
```

Inspect the exchange in Simulation. The read request goes to UDP port 69. The server uses a different port for the rest of the transfer. Look for three 512-byte data blocks and an empty block that signals the end of the file.

Save and reopen the project to check that the image is still there. Upload a copy to SRV, then delete the local file.

```text
copy flash:c2900-training-update.bin tftp://198.51.100.10/r1-image.bin
delete flash:c2900-training-update.bin
dir flash:
```

The router and switch file systems are teaching models. The image files are practice data and cannot boot a device.
