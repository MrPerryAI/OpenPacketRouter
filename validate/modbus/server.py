#!/usr/bin/env python3
"""server.py PORT TABLES-JSON: a Modbus TCP server (pymodbus) holding the same tables as the simulated PLC."""
import json
import sys

from pymodbus.datastore import ModbusSequentialDataBlock, ModbusServerContext, ModbusSlaveContext
from pymodbus.server import StartTcpServer

tables = json.loads(sys.argv[2])
store = ModbusSlaveContext(
    co=ModbusSequentialDataBlock(0, tables["coils"]), di=ModbusSequentialDataBlock(0, tables["inputs"]),
    hr=ModbusSequentialDataBlock(0, tables["registers"]), ir=ModbusSequentialDataBlock(0, [0]), zero_mode=True)
StartTcpServer(context=ModbusServerContext(slaves=store, single=True), address=("127.0.0.1", int(sys.argv[1])))
