// What a form typed into a device, with passwords, keys and passphrases hidden, for the "Equivalent commands" pane.
const HIDDEN = "••••";
const RULES = [
  [/^((?:ftp|mail|mqtt) user \S+|iot login \S+) .+$/, `$1 ${HIDDEN}`],
  [/^(ftp \S+ \S+ \S+|mail receive \S+ \S+) \S+/, `$1 ${HIDDEN}`],
  [/^(snmp-server user) .+$/, `$1 ${HIDDEN}`],
  [/^(crypto isakmp key|no crypto isakmp key) .+?( address .*)$/, `$1 ${HIDDEN}$2`],
  // a keyword that is followed by the secret, which may hold spaces; `crypto key` and `tunnel key` are not secrets
  [/^(?!(?:no )?(?:crypto|tunnel) )(.*?(?:^| )(?:password|secret|psk|wpa2-psk|pre-shared-key|authentication-key|md5|community|key)(?: (?:7|digest))?) (?!••••).+$/, `$1 ${HIDDEN}`],
];

export const maskSecrets = line => RULES.reduce((out, [pattern, to]) => out.replace(pattern, to), line);
