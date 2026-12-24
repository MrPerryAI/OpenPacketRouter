import {ping} from "./lib.mjs";

export default {
  id: "ensa-17-loopbacks", course: "ENSA", topic: "OSPF",
  covers: ["routing-protocols", "routing-tables-paths"],
  title: "Reach a router by its loopback",
  about: "Advertise a stable IPv4 address with OSPF.",
  minutes: 15,
  goal: "Reach a loopback from a second router and identify its host route.",
  scenario: "A monitoring station needs one address for a router even as its physical links change.",
  roles: {EDGE: "Monitored router", CORE: "Monitoring site", SW: "Transit switch"},
  nodes: [{name:"EDGE",kind:"router",model:"R4321"}, {name:"CORE",kind:"router",model:"R4331"}, {name:"SW",kind:"switch",model:"S2960"}],
  links: [["EDGE:GigabitEthernet0/0/0","SW:GigabitEthernet0/1"],["CORE:GigabitEthernet0/0/0","SW:GigabitEthernet0/2"]],
  plan: {columns:["Device","Interface","Address"], rows:[
    ["EDGE","G0/0/0","10.0.0.1/30"], ["CORE","G0/0/0","10.0.0.2/30"], ["EDGE","Loopback0","192.0.2.7/24"]]},
  tasks: [
    {title:"Connect both routers",text:"Set the transit addresses and bring up both Gigabit ports. Leave SW at its defaults."},
    {title:"Create a loopback",text:"On EDGE enter `interface loopback 0` and assign the address in the plan. Check its state with `show ip interface brief`."},
    {title:"Advertise the addresses",text:"Start OSPF on both routers in area 0. Include the transit network and the loopback. OSPF needs about a minute. Then compare the mask on EDGE with the learned prefix on CORE: a /32, called a host route, is a route to one address."},
  ],
  answer: {
    EDGE: `interface g0/0/0
 ip address 10.0.0.1 255.255.255.252
 no shutdown
interface loopback 0
 ip address 192.0.2.7 255.255.255.0
router ospf
 network 10.0.0.0/30 area 0
 network 192.0.2.0/24 area 0`,
    CORE: `interface g0/0/0
 ip address 10.0.0.2 255.255.255.252
 no shutdown
router ospf
 network 10.0.0.0/30 area 0`,
  },
  practice: [
    {type:"ping",task:1,text:"CORE reaches EDGE",from:"CORE",to:"10.0.0.1",hint:"Bring up both transit interfaces."},
    {type:"config",task:2,text:"EDGE has the loopback address",device:"EDGE",under:"interface Loopback0",line:"ip address 192.0.2.7 255.255.255.0",hint:"Use a /24 mask on Loopback0."},
    {type:"route",task:3,text:"CORE learns a host route",device:"CORE",prefix:"192.0.2.7/32",protocol:"ospf",hint:"Include Loopback0 in OSPF on EDGE."},
  ],
  checks: [
    {device:"CORE",command:"show ip route",expect:/O\s+192\.0\.2\.7\/32/,says:"OSPF learned a route to one address."},
    ping("CORE","192.0.2.7","CORE reaches Loopback0."),
  ],
  troubleshooting:["If CORE learns no route, check that both transit ports are in area 0."],
  further:["Set `ip ospf network point-to-point` on Loopback0 and check the learned mask again. CORE now learns a /24, so Check my work shows the host route step as not done."],
};
