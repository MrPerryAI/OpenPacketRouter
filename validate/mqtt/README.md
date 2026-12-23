# MQTT against mosquitto

`validate/docker/run.sh mqtt` (or `python3 validate/mqtt/run_mqtt.py` where mosquitto, mosquitto_pub and mosquitto_sub
are installed; no root needed).

mosquitto and its clients talk over the loopback through a relay that records each MQTT packet. The engine runs the same
steps on its own broker and client. For every step both must give the same packets, byte for byte, on each connection, and
the same messages (topic, payload, retain flag) or refusal at each client. The steps cover publishing at QoS 0 and 1,
retained messages and clearing one, `+` and `#`, a wrong password, no user name, keepalive and the last will.

Not compared here:

- TCP and frames on the wire: `validate/tcp` compares the engine's TCP; MQTT adds only its packets.
- The broker's rules: mosquitto has none. They are covered by `cli/test/iot.test.js` and the labs.
- QoS 2, saved sessions and TLS, which the engine does not have.
