// The default command set: every definition file in this folder. Works in Node and in browsers (JSON modules).
// A host that wants fewer commands can pass its own list to createSession({definitions}).
import base from "./base.json" with {type: "json"};
import interfaces from "./interfaces.json" with {type: "json"};
import ipRouting from "./ip-routing.json" with {type: "json"};
import switching from "./switching.json" with {type: "json"};
import services from "./services.json" with {type: "json"};
import rip from "./rip.json" with {type: "json"};
import ripng from "./ripng.json" with {type: "json"};
import show from "./show.json" with {type: "json"};
import acl6 from "./acl6.json" with {type: "json"};
import acl from "./acl.json" with {type: "json"};
import lldp from "./lldp.json" with {type: "json"};
import cdp from "./cdp.json" with {type: "json"};
import vtp from "./vtp.json" with {type: "json"};
import course from "./course.json" with {type: "json"};
import vrrp from "./vrrp.json" with {type: "json"};
import hsrp from "./hsrp.json" with {type: "json"};
import telephony from "./telephony.json" with {type: "json"};
import nat from "./nat.json" with {type: "json"};
import firewall from "./firewall.json" with {type: "json"};
import exec from "./exec.json" with {type: "json"};
import web from "./web.json" with {type: "json"};
import iot from "./iot.json" with {type: "json"};
import ospf from "./ospf.json" with {type: "json"};
import ospf6 from "./ospf6.json" with {type: "json"};
import cables from "./cables.json" with {type: "json"};
import pvst from "./pvst.json" with {type: "json"};
import l2sec from "./l2sec.json" with {type: "json"};
import igmp from "./igmp.json" with {type: "json"};

import classic from "./classic.json" with {type: "json"};
import management from "./management.json" with {type: "json"};
import logging from "./logging.json" with {type: "json"};

import bgp from "./bgp.json" with {type: "json"};
import eigrp from "./eigrp.json" with {type: "json"};
import wireless from "./wireless.json" with {type: "json"};
import aaa from "./aaa.json" with {type: "json"};
import poe from "./poe.json" with {type: "json"};
import dot1x from "./dot1x.json" with {type: "json"};
import tunnel from "./tunnel.json" with {type: "json"};
import vpn from "./vpn.json" with {type: "json"};
import monitoring from "./monitoring.json" with {type: "json"};
import wan from "./wan.json" with {type: "json"};
import qos from "./qos.json" with {type: "json"};

export const DEFINITIONS = [base, interfaces, ipRouting, switching, services, rip, ripng, acl, acl6, nat, firewall, lldp, cdp, vtp, vrrp, hsrp, show, exec, ospf, ospf6, cables, classic, management, logging, pvst, l2sec, igmp, bgp, eigrp, wireless, aaa, poe, dot1x, tunnel, vpn, telephony, web, monitoring, wan, iot, course, qos];
