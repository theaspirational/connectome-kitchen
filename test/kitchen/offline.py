"""Run a fixture and all its children with IP sockets unavailable, without user namespaces."""
import ctypes as c
import errno
import os
import socket
import sys

lib = c.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
assert ctx.value
number = lib.seccomp_syscall_resolve_name(b"socket")
assert number >= 0


class Comparison(c.Structure):
    _fields_ = [("arg", c.c_uint), ("op", c.c_int), ("value", c.c_uint64), ("unused", c.c_uint64)]


for family in (socket.AF_INET, socket.AF_INET6):
    comparison = Comparison(0, 4, family, 0)  # SCMP_CMP_EQ
    status = lib.seccomp_rule_add_array(ctx, 0x50000 | errno.ENETDOWN, number, 1, c.byref(comparison))
    assert status == 0
status = lib.seccomp_load(ctx)
assert status == 0
for family in (socket.AF_INET, socket.AF_INET6):
    try:
        socket.socket(family)
    except OSError as error:
        assert error.errno == errno.ENETDOWN
    else:
        raise RuntimeError("IP sockets still available")
os.execv(sys.argv[1], sys.argv[1:])
