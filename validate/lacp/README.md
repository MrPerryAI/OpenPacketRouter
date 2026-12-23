# LACP link aggregation vs Linux bonds (802.3ad)

Run: `validate/docker/run.sh lacp`. CI step: "LACP port-channels vs real Linux bonds (802.3ad, states, LACPDUs, hash per cable)".

Case `lacp` (`lacp.json`, `lacp.steps.json`): two switches joined by three cables in a port-channel (a kernel bond enslaved to each bridge); waits, pings, a cable cut and restored. It reuses the step runner of `validate/aging`.

Case `static` uses a Linux balance-xor bond and `channel-group 1 mode on`. The final two pings run with only p5 connected. Both directions must use that cable.

**Compared**
- Each member's carrier, LACP actor state byte and partner state byte (sync, collecting, distributing, the short/long timeout bit).
- Which kinds of LACPDU each cable direction carried in a window.
- Data frames per cable direction per ping, so the transmit hash (kernel `xmit_hash_policy layer2`, with the engine's MAC addresses on the kernel interfaces) is checked frame for frame, including broadcast flooding through the channel and failover after a cut.

**Not compared**
- LACPDU send times (the kernel's timers drift by hundreds of milliseconds under load): windows sit on plateaus and only the sets of PDU kinds are compared.
- Hash policies other than layer2; a channel of more or fewer than three members.
