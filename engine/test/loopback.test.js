import test from "node:test";
import assert from "node:assert/strict";
import {Nat} from "../src/nat.js";
import {loadSpec} from "../src/index.js";

test("PAT can borrow a loopback address on an outside link", () => {
  const net = loadSpec({version:1,nodes:[{kind:"router",name:"R",ifaces:{Loopback0:"192.0.2.1/32",wan:"10.0.0.2/24"}}],links:[]});
  const nat = new Nat(net.node("R"), {inside:["lan"],outside:["wan"],overload:{interface:"Loopback0"}});
  const packet = {src:"10.1.1.2",dst:"203.0.113.2",proto:"udp",udp:{sport:2000,dport:53}};
  assert.equal(nat.post(null,"lan","wan",packet).src,"192.0.2.1");
});

test("loopbacks supply router IDs, GRE endpoints and both ends of an iBGP session", () => {
  const nodes = [1,2].map(id => {
    const peer = 3-id;
    return {name:"R"+id,kind:"router",
      ifaces:{eth0:"192.0.2."+id+"/24",Loopback0:"10.0.0."+id+"/32",Tunnel0:"172.16.0."+id+"/30"},
      ifaces6:{Loopback0:"2001:db8::"+id+"/128"},
      routes:[["10.0.0."+peer+"/32","192.0.2."+peer]],
      tunnels:{Tunnel0:{source:"Loopback0",destination:"10.0.0."+peer}},
      ospf:{networks:["Loopback0"]}, ospf6:{interfaces:{Loopback0:{}}},
      eigrp:{asn:1,networks:["Loopback0"]},
      bgp:{asn:65001,networks:[],neighbors:[{ip:"10.0.0."+peer,remoteAs:65001,updateSource:"Loopback0"}]}};
  });
  const net = loadSpec({version:1,nodes,links:[["R1:eth0","R2:eth0"]]});
  net.run(30);
  const r = net.node("R1");
  for (const id of [r.ospf.routerId(), r.ospf6.rid, r.eigrp.routerId(), r.bgp.routerId(), r.tunnels.sourceAddress(nodes[0].tunnels.Tunnel0)]) assert.equal(id,"10.0.0.1");
  assert.equal(r.bgp.neighbors()[0].state,"Established");
});
