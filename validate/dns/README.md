# DNS records vs dnsmasq

`run_kernel_dns.py` asks the same questions of the engine's DNS server and of a real dnsmasq started with the options
`opr-cli --render linux` writes: A, AAAA, a chain of CNAMEs, MX, PTR, TXT, a name that has only other types (NOERROR with
no records), an unknown name (NXDOMAIN), capitals and a trailing dot. It compares the response code, the answer records
and the frames on every cable direction. An address the server holds under a name
answers a reverse lookup on both without a PTR record. dnsmasq is told that `lan`, `in-addr.arpa` and `ip6.arpa` are its own
(`--local`); without that it answers REFUSED for a name it does not have.

Not compared:

- NS records: dnsmasq has no option that serves them.
- TXT text with a comma in it: dnsmasq's option splits it into several strings.
- A CNAME whose target the server does not hold: dnsmasq does not serve such an alias.
- Time to live, header flags and message sizes: the engine models one fixed time to live and does not build DNS packets byte by byte.
