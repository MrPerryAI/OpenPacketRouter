#!/usr/bin/env python3
"""libmodbus_server.py PORT TABLES-JSON: a Modbus TCP server made of libmodbus (the library mbpoll is built on), holding the
same tables as the simulated PLC. The library is used directly: its own answers are what is compared."""
import ctypes
import json
import sys


class Mapping(ctypes.Structure):     # modbus_mapping_t of libmodbus 3.1
    _fields_ = [(name, ctypes.c_int) for name in ("nb_bits", "start_bits", "nb_input_bits", "start_input_bits", "nb_input_registers",
                                                   "start_input_registers", "nb_registers", "start_registers")] + \
               [("tab_bits", ctypes.POINTER(ctypes.c_uint8)), ("tab_input_bits", ctypes.POINTER(ctypes.c_uint8)),
                ("tab_input_registers", ctypes.POINTER(ctypes.c_uint16)), ("tab_registers", ctypes.POINTER(ctypes.c_uint16))]


lib = ctypes.CDLL("libmodbus.so.5")
lib.modbus_new_tcp.restype = ctypes.c_void_p
lib.modbus_mapping_new.restype = ctypes.POINTER(Mapping)
lib.modbus_tcp_listen.argtypes = [ctypes.c_void_p, ctypes.c_int]
lib.modbus_tcp_accept.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
lib.modbus_receive.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
lib.modbus_reply.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int, ctypes.POINTER(Mapping)]
lib.modbus_close.argtypes = [ctypes.c_void_p]

tables = json.loads(sys.argv[2])
context = lib.modbus_new_tcp(b"127.0.0.1", int(sys.argv[1]))
mapping = lib.modbus_mapping_new(len(tables["coils"]), len(tables["inputs"]), len(tables["registers"]), 0)
for field, name in (("tab_bits", "coils"), ("tab_input_bits", "inputs"), ("tab_registers", "registers")):
    for i, value in enumerate(tables[name]):
        getattr(mapping.contents, field)[i] = int(value)
listener = ctypes.c_int(lib.modbus_tcp_listen(context, 1))
query = ctypes.create_string_buffer(260)
while lib.modbus_tcp_accept(context, ctypes.byref(listener)) >= 0:
    while (length := lib.modbus_receive(context, query)) >= 0:
        if length:
            lib.modbus_reply(context, query, length, mapping)
    lib.modbus_close(context)
