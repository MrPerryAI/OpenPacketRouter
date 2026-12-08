# Authenticate wireless users with RADIUS

1. On **AAA → Services → RADIUS**, find the controller at `10.55.0.2` and the two user accounts. The controller and server use the same shared secret.
2. On **WLC1 → Wireless**, find the Staff WLAN and its RADIUS server at `10.55.0.10`.
3. Run the lab. Alice can ping AAA. Bob's password is rejected, so his wireless interface cannot carry IP traffic. In Simulation, filter for **RADIUS** and open the Access-Accept and Access-Reject packets.
4. Open **Bob → Desktop → Wireless** and choose **Staff**. Enter username `bob` and password `bob-class-password`, then connect. Check that Bob can now ping `10.55.0.10`.

This is a teaching model of WPA2-Enterprise. It shows EAP identity, the authentication decision, and session key installation. It abstracts the protected EAP method and uses RADIUS PAP between the controller and the server.

## On a device console

```console
WLC1> enable
WLC1> show wlc wlans
Bob> enable
Bob> show wifi
```
