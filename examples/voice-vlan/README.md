# Voice VLAN: an IP phone with a PC behind it

**What it shows:** One switch port carrying two VLANs. SW1's port `p1` is an access port in the data VLAN 10 with a voice VLAN 20 (`switchport voice vlan 20`). A desk IP phone (`PHONE1`, model `IP-PHONE`) sits on it, with a PC (`PC1`) plugged into the phone's own PC port. The switch tells the phone its voice VLAN in CDP; the phone sends its own frames tagged 20 and passes the PC's frames through untagged (VLAN 10). A router (R1, router on a stick) gives each VLAN its own DHCP pool. The phone learns its voice VLAN and address and passes the PC's traffic through. This lab has no call manager, so no calls are made; see [Set up IP phones and make a call](../../docs/labs/net-19-ip-phones.md). The IP phone and CDP have no Linux equivalent, so this lab was not compared with Linux. Tests: `engine/test/phone.test.js`, `cli/test/vlandb-dtp.test.js`.

**The network:** `PHONE1:FastEthernet0` to `SW1:p1`, `PC1:eth0` to `PHONE1:FastEthernet1`, `R1:eth0` to the trunk `SW1:p2` (VLANs 10 and 20).

## Run it

```bash
node engine/bin/openpacketrouter.mjs run examples/voice-vlan/spec.json examples/voice-vlan/actions.json --text
node cli/bin/opr-cli.mjs examples/voice-vlan/spec.json PHONE1 -c enable -c "show phone"
node cli/bin/opr-cli.mjs examples/voice-vlan/spec.json SW1 -c enable -c "show cdp neighbors detail"
```

The student guide is [docs/labs/voice-vlan.md](../../docs/labs/voice-vlan.md).

| Step | What to see |
|---|---|
| wait 5 s | About 1 s after start the phone hears SW1's CDP, learns voice VLAN 20, and asks DHCP for an address tagged 20: `10.0.20.100`. |
| ping PC1 to 10.0.10.1 | The PC is untagged on `p1` (VLAN 10) and has `10.0.10.100`. |
| ping PHONE1 to 10.0.20.1 | The phone's frames are tagged 20 on the cable to the switch. |
