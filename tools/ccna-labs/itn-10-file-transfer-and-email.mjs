import {ping} from "./lib.mjs";

const encode = text => encodeURIComponent(JSON.stringify(text));

export default {
  id: "itn-10-file-transfer-and-email",
  course: "ITN",
  topic: "Application layer",
  covers: ["tcpip-suite"],
  title: "Transfer a file and deliver email",
  about: "Use FTP, SMTP and POP3 on a small LAN. Compare who starts each TCP connection.",
  minutes: 25,
  goal: "List, download and upload files using FTP, then send an email with SMTP and read it with POP3.",
  scenario: "Two classmates use a shared server to exchange a worksheet and send a message about it.",
  roles: {SERVER: "File and mail server", ALICE: "Sender's PC", BOB: "Recipient's PC", SW: "LAN switch"},
  nodes: [
    {name: "SERVER", kind: "server", model: "SERVER"},
    {name: "ALICE", kind: "host", model: "PC"},
    {name: "BOB", kind: "host", model: "PC"},
    {name: "SW", kind: "switch"},
  ],
  links: [["SERVER:GigabitEthernet0", "SW:p1"], ["ALICE:FastEthernet0", "SW:p2"], ["BOB:FastEthernet0", "SW:p3"]],
  plan: {
    columns: ["Device", "Interface", "Address"],
    rows: [["SERVER", "Gi0", "192.0.2.10/24"], ["ALICE", "Fa0", "192.0.2.21/24"], ["BOB", "Fa0", "192.0.2.22/24"]],
  },
  tasks: [
    {title: "Address the LAN", text: "Set the three addresses and check that ALICE can reach SERVER."},
    {title: "Prepare the server", text: "Under Services, start FTP, add the account alice with password class-ftp, and save worksheet.txt with the text Read chapter one. Start Mail and add bob@lab.test with password class-mail."},
    {title: "Transfer files", text: "On ALICE open Desktop, then FTP. Use SERVER's address and the FTP account. List and get worksheet.txt in passive mode, then put reply.txt in active mode. In Command Prompt, type ftp 192.0.2.10 and sign in. Try dir and get worksheet.txt. Run netstat on SERVER before and after you type quit on ALICE. Which connection closed? In Simulation, follow the SYN packets on ports other than 21 to see which end opens the data connection."},
    {title: "Send and receive a message", text: "On ALICE open Email. Use 192.0.2.10 as the outgoing server and alice@lab.test as your address. Send Bob a message with subject Worksheet and body File received. On BOB use 192.0.2.10 as the incoming server and sign in as bob@lab.test to receive it. Find the TCP connections to ports 25 and 110."},
  ],
  answer: {
    SERVER: `
      interface gi0
       ip address 192.0.2.10 255.255.255.0
      service ftp
      ftp user alice class-ftp
      ftp file worksheet.txt ${encode("Read chapter one.")}
      service mail
      mail user bob@lab.test class-mail`,
    ALICE: `
      interface fa0
       ip address 192.0.2.21 255.255.255.0`,
    BOB: `
      interface fa0
       ip address 192.0.2.22 255.255.255.0`,
  },
  practice: [
    {type: "ping", task: 1, text: "ALICE can reach the server", from: "ALICE", to: "192.0.2.10", hint: "Check the addresses and masks."},
    {type: "ping", task: 1, text: "BOB can reach the server", from: "BOB", to: "192.0.2.10", hint: "Check BOB's address."},
    {type: "connect", task: 3, text: "The server accepts file transfer connections", from: "ALICE", to: "192.0.2.10", port: 21, hint: "Turn the file service on."},
    {type: "connect", task: 4, text: "The server accepts mail for sending", from: "ALICE", to: "192.0.2.10", port: 25, hint: "Turn the mail service on."},
    {type: "connect", task: 4, text: "The server accepts connections for reading mail", from: "BOB", to: "192.0.2.10", port: 110, hint: "The same mail service handles both."},
    {type: "file", task: 2, text: "SERVER has worksheet.txt", device: "SERVER", name: "worksheet.txt", hint: "Save the file under FTP."},
    {type: "config", task: 2, text: "SERVER has the FTP account alice", device: "SERVER", line: "ftp user alice class-ftp", exact: true, hint: "Add the account under FTP."},
    {type: "config", task: 2, text: "SERVER has a mailbox for Bob", device: "SERVER", line: "mail user bob@lab.test class-mail", exact: true, hint: "Add the mailbox under Mail."},
  ],
  checks: [
    ping("ALICE", "192.0.2.10", "The server answers."),
    {device: "ALICE", command: "ftp 192.0.2.10 passive alice class-ftp ls", expect: "worksheet.txt", says: "The directory contains the worksheet."},
    {device: "ALICE", command: "ftp 192.0.2.10 passive alice class-ftp get worksheet.txt", expect: "Read chapter one.", says: "The downloaded file contains the worksheet text."},
    {device: "ALICE", command: `ftp 192.0.2.10 active alice class-ftp put reply.txt ${encode("Done.")}`, expect: "Uploaded 5 bytes", says: "The server accepts the upload."},
    {device: "BOB", command: "ftp 192.0.2.10 passive alice class-ftp get reply.txt", expect: "Done.", says: "A second client can download the uploaded file."},
    {device: "ALICE", command: `mail send 192.0.2.10 alice@lab.test bob@lab.test ${encode("Worksheet")} ${encode("File received.")}`, expect: "Message sent", says: "SMTP accepts the message."},
    {device: "BOB", command: "mail receive 192.0.2.10 bob@lab.test class-mail", expect: ["Subject: Worksheet", "File received."], says: "POP3 retrieves the message."},
  ],
  troubleshooting: [
    "If FTP refuses the password, check the FTP account on SERVER. The mail account is separate.",
    "For email, check the recipient address against the mailbox on SERVER, including the domain.",
  ],
};
