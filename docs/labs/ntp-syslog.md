# Time and logs from a server

R1 asks SRV (`192.0.2.10`) for the time and sends its event messages to SRV. In Studio, open **Time and logs from a server**, then open R1's **CLI**.

## On a device console

Open R1's CLI and enter privileged mode.

```console
R1> enable
```

## Check the time source

R1 asks the server for the time a few seconds after it starts, then every 64 seconds. Let the network run for about ten seconds, then run:

```console
R1> show ntp status
R1> show ntp associations
```

The status shows the clock as synchronized at one stratum above the server (the server is stratum 2, so R1 is 3). The `*` in the associations list marks the server the clock follows. If R1 cannot reach the server, the status says the clock is not synchronized.

This is a simplified model: a real client waits for several agreeing answers before it trusts a server, and the simulation has no wall-clock time to correct.

## Send messages to a server

R1 already sends messages to SRV. Cause an event, then find it:

```text
configure terminal
interface eth0
shutdown
no shutdown
end
```

Open **Services** on SRV and look at the syslog messages. Each line starts with the priority, then the time, device name and the message text.

Messages at the trap level (informational by default) and more serious are sent. To send fewer messages, set a lower level:

```text
configure terminal
logging trap warnings
```

## Add a second server

```text
configure terminal
ntp server 192.0.2.11
end
show ntp associations
```

The second server never answers, so it shows no stratum and zero answers.
