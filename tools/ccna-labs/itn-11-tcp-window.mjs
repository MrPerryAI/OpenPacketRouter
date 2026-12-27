import {ping} from "./lib.mjs";

const upload = {do: "tcp", src: "PC", dst: "192.0.2.10", port: 9, size: 101360, discard: true, pause: 1, flights: true};
export default {
  id: "itn-11-tcp-window", course: "ITN", topic: "Transport layer", covers: ["tcpip-suite"],
  title: "Watch TCP slow down after a loss",
  about: "Count the segments in each burst of an upload. Repeat it with one segment missing.",
  minutes: 15,
  goal: "Use a capture to explain how acknowledgments and loss change the number of segments TCP can send at once.",
  scenario: "A PC uploads 70 segments to a server. Each trip across the link takes 20 milliseconds.",
  roles: {PC: "Sender", SERVER: "Receiver"},
  nodes: [{name: "PC", kind: "host", model: "PC"}, {name: "SERVER", kind: "server", model: "SERVER"}],
  links: [["PC:FastEthernet0", "SERVER:GigabitEthernet0", 20]],
  actions: [upload, {do: "dropOnce", cable: "PC:FastEthernet0", dataSegment: 35}, {...upload, size2: 144600, gap: 1, cwnd: true}],
  tasks: [
    {title: "Set up the sender", text: "Give PC 192.0.2.20/24. Each full segment carries 1,448 bytes. How many segments make up 101,360 bytes?"},
    {title: "Connect the receiver", text: "Give SERVER 192.0.2.10/24. Ping it from PC. How long does a round trip take?"},
    {title: "Run both uploads", text: "In configuration mode on SERVER enter `service tcp-discard 9`. The server acknowledges the data without sending a copy back. The two uploads under Actions ran when the lab opened, before PC had an address, so they failed. Select Simulation, then **Run the actions again** under Actions: the network starts again with your settings. Step through the first upload. Count only data leaving PC before the first acknowledgment returns (a data frame shows 1448 B, a bare acknowledgment shows ACK). Predict the next two counts if each acknowledgment frees one place and adds another. Check for bursts of 10, 20 and 40. The next upload loses segment 35. Step through the repeated acknowledgments and find the resend. Now click PC and scroll the right column down to **TCP congestion window**. The table is there only while a connection is open, so select a frame of the upload first. Select the data frames that leave PC before the resend: the window climbs to 40. Select the resend: the window reads 44 and the Slow-start threshold 22, half of it. The window drops to 22 when the resend is acknowledged, but no frame shows it: PC sends nothing more until its one-second pause is over. Count the bursts now: the first is 10 again, because TCP starts carefully after a pause. The second goes up to the threshold of 22. By how much does each burst after that grow?"},
  ],
  answer: {
    PC: "interface fa0\n ip address 192.0.2.20 255.255.255.0",
    SERVER: "interface gi0\n ip address 192.0.2.10 255.255.255.0\n exit\n service tcp-discard 9",
  },
  practice: [
    {type: "config", task: 1, text: "PC uses the sender address", device: "PC", line: "ip address 192.0.2.20 255.255.255.0", exact: true, hint: "Check the address and mask on PC."},
    {type: "ping", task: 2, text: "PC can reach SERVER", from: "PC", to: "192.0.2.10", hint: "Check both addresses and masks."},
    {type: "connect", task: 3, text: "SERVER accepts uploads on port 9", from: "PC", to: "192.0.2.10", port: 9, hint: "Start the discard service."},
  ],
  checks: [ping("PC", "192.0.2.10", "The receiver answers."), {device: "SERVER", command: "netstat -a", expect: "0.0.0.0:9 ", says: "The server listens on TCP port 9."}],
  troubleshooting: ["If the transfer is refused, use netstat -a on SERVER to check that port 9 is open."],
};
