# FTP comparison

Run `validate/docker/run.sh ftp` to test the simulator against vsftpd and Python's ftplib on an isolated Linux LAN.

The same active and passive sessions test a refused password, a directory listing, a text download, a binary download spanning multiple TCP segments, and an upload followed by another download. The check compares reply codes in order, directory entries, byte counts and complete file contents.

A second account that may only list and read (vsftpd: `cmds_denied`) checks the refusals, and both accounts' delete and rename replies are compared.
