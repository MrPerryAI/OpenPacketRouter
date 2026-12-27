# Err-disable and port security

Teaching model: follows the documented behaviour of err-disable and port security on Cisco-style switches, not compared frame for frame with real
equipment. The data path of port security (which frame is dropped and when) is the Linux-validated one (`validate/portsec`); the lifecycle around it
(on/off, err-disable, recovery, sticky addresses) is the teaching model.

## One mechanism for every cause

A port that a switch feature takes down by itself is **err-disabled**. The engine has one mechanism for all causes (`Switch.errdisable` in
`engine/src/network.js`), so a later feature does not build its own:

| Piece | Where |
| --- | --- |
| Take a port down for a cause | `switch.errdisable(port, cause)`: records `{cause, since}`, takes the cable down, arms the recovery timer if the cause is listed |
| List | `switch.errdisabledPorts()`: `[{port, cause, since, recoversIn}]` (`recoversIn` is seconds, or `null` when there is no auto-recovery) |
| Bring a port back | `switch.errdisableRecover(port[, cause])`: administrator or timer; the cause cleans up its own state there |
| Administrator `shutdown` | clears the err-disable (the port becomes administratively down); `no shutdown` then starts clean |
| Recovery settings | node key `errdisable: {"recovery": ["psecure-violation"], "interval": 300}`; CLI `errdisable recovery cause CAUSE`, `errdisable recovery interval SECONDS`, `show errdisable recovery` |
| Valid causes | `ERRDISABLE_CAUSES` in `engine/src/spec.js` |
| Display | `show interfaces status` (status `err-disabled`) and `show interfaces status err-disabled` (cause and time left) read `state().errdisabled` |

Causes so far: `psecure-violation` (port security), `bpduguard` (a BPDU on a guarded port under rstp, pvst or rapid-pvst), `dhcp-rate-limit` (more DHCP packets per second than `ip dhcp snooping limit rate`), `security-violation` (a second device on an 802.1X port), `arp-inspection` (more ARP packets per second than `ip arp inspection limit rate`, default 15), `storm-control` (broadcasts over the limit on a port with `storm-control action shutdown`). Err-disabling a port-channel takes every member cable down.

To add a cause (for example loop guard): add its name to `ERRDISABLE_CAUSES`, call `this.errdisable(port, "bpduguard")` where the
guard trips, and, if the cause keeps state of its own, clean it in `errdisableRecover` and `adminShutdown`. Nothing else is needed: the status
display, the recovery timer, the spec validation and `errdisable recovery cause` follow from the list. Add the cause's word to the CLI definitions
(`errdisable recovery cause WORD`, `show.errdisable-recovery`) and to `cli/src/portsec.js` `CAUSES`.

A switch that is held by a shutdown is not err-disabled any more: `show interfaces status` says `disabled`. In this engine a shut switch port keeps its
carrier (it is "blocked"); recovering an err-disabled port by `shutdown` brings the carrier back for that reason.

## Port security

* Physical ports only: a port in a port-channel cannot have it, and a port that has it cannot join one.
* `switchport port-security` turns it on; before that, `maximum`, `violation` and `mac-address` are accepted and kept, but nothing is limited
  (spec: `enabled: false`). Once on: maximum 1, violation shutdown.
* `violation protect` drops; `restrict` drops, counts and logs; `shutdown` also err-disables the port (cause `psecure-violation`).
* Recover: `shutdown` then `no shutdown` (even typed back to back), or `errdisable recovery cause psecure-violation` and wait the interval
  (300 s unless `errdisable recovery interval`). Dynamic secured addresses are forgotten when the port recovers or is shut.
* `switchport port-security mac-address MAC` secures a fixed address (spec `addresses`). With `mac-address sticky` the addresses the port learns are
  kept (spec `stickyAddresses`), appear in `show running-config` as `mac-address sticky MAC`, and are written into the configuration by `write`.
* Both kinds count toward the maximum.
* Secure addresses expire only where `switchport port-security aging time` is set (`aging type`, `aging static`); sticky addresses never do.
* `show port-security`, `show port-security interface IFNAME`, `show port-security address` (type configured, sticky or dynamic), all with `| json`.
