# Linux box for the root/namespace validations (OpenPacketRouter engine vs real Linux).
# Build and run from the repo root with validate/docker/run.sh (see docs/docker-validation.md).
# The repo is bind-mounted at /repo, so the image only holds tools, not code.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-numpy python3-pytest python3-jsonschema iproute2 ethtool util-linux procps kmod tcpdump ppp pppoe ca-certificates dnsmasq-base busybox frr nftables lldpd conntrack ntpdate python3-ntp keepalived radvd iputils-ping tftp-hpa tftpd-hpa vsftpd freeradius mosquitto mosquitto-clients python3-pymodbus python3-serial python3-serial-asyncio mbpoll \
 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/sh oprftp \
 && echo oprftp:ftp-validation | chpasswd \
 && useradd --create-home --shell /bin/sh oprreader \
 && echo oprreader:ftp-validation | chpasswd
WORKDIR /repo
CMD ["bash"]
