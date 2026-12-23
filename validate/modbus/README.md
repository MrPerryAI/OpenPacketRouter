# Modbus TCP against real software

`validate/docker/run.sh modbus` (or `python3 validate/modbus/run_modbus.py` where libmodbus, pymodbus and mbpoll are
installed; no root needed).

- The same request frames go to the simulated PLC, to a server made of libmodbus and to a pymodbus server, all holding the
  same tables. Answers must be the same bytes, exceptions included.
- mbpoll and the engine's `modbus` command make the same reads and writes. Requests and answers must be the same bytes.

pymodbus 3.0 departs from the specification for two requests (a coil value that is neither on nor off is accepted, and a
byte count that does not fit gets no answer). The script expects exactly that from it; libmodbus agrees with the engine on
both.

Not compared: functions 4 and 15, which the simulated PLC does not offer (it answers exception 1), and timing.
