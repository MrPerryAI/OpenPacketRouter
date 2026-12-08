# Wireless VLANs and RADIUS

Run `validate/docker/run.sh wireless` from the repository root. CI runs the same comparison.

- The RADIUS check sends the engine's Access-Request bytes to FreeRADIUS in a Linux network namespace. It compares the ordered frames in each direction, including Ethernet addresses, ARP operations and addresses, UDP endpoints, and every byte of the RADIUS payload. The cases cover acceptance, a wrong password, an unknown account, and a mismatched shared secret. FreeRADIUS uses a local password file and returns a Message-Authenticator.
- The WLAN VLAN check replaces each associated station's data path with a Linux bridge access port. It compares the ping outcome and exact frame counts on every direction of every link. The two WLANs share an uplink trunk. The cases probe each WLAN in both directions and attempt to cross to the other VLAN.

The comparisons cover the wired authentication and bridging behavior. AP discovery, the simulated radio, and the modeled EAP method are covered by engine and Studio tests.
