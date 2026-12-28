// Where the CLI finds the engine. In a repository checkout the engine sits next to the CLI; installed from npm it is
// the @openpacketrouter/engine dependency (which npm may place beside the CLI or inside its node_modules).
// Every engine module the CLI uses is loaded here, once, so the rest of the CLI imports from this file.
// No node: imports here: the Studio loads the CLI in a browser too, where the sibling path always resolves.

const load = (name) => import("../../engine/src/" + name).catch(() => import("@openpacketrouter/engine/src/" + name));

export const [addr, addr6, spec, yaml, models, management, dhcp, logbus, clock, cdp, pdu, acl, files, tftp, apps, ftp, mail, deviceClock, poe, dtp, aaaConfig, duplex, socketsMod, gre, ipsec, cable, hostwall, netmgmt, snmp, pcap, dnsrecords, speed, radio, things, igmp, vtp, qos] = await Promise.all(["addr.js", "addr6.js", "spec.js", "yaml.js", "models.js", "management.js", "dhcp.js", "logbus.js", "clock.js", "cdp.js", "pdu.js", "acl.js", "files.js", "tftp.js", "apps.js", "ftp.js", "mail.js", "device-clock.js", "poe.js", "dtp.js", "aaa-config.js", "duplex.js", "sockets.js", "gre.js", "ipsec.js", "cable.js", "hostwall.js", "netmgmt.js", "snmp.js", "pcap.js", "dnsrecords.js", "speedtest.js", "radio.js", "things.js", "igmp.js", "vtp.js", "qos.js"].map(load));
