"""Test-only fallback when Linux network namespaces cannot be created.

Install an inherited, fail-closed seccomp filter: no new non-UNIX sockets,
no io_uring escape. The harness supplies no inherited IP descriptors.
"""
import ctypes as C
import errno
import os
import socket
import sys

class Comparison(C.Structure):
    _fields_ = [('arg', C.c_uint), ('op', C.c_int), ('a', C.c_uint64), ('b', C.c_uint64)]

seccomp = C.CDLL('libseccomp.so.2')
seccomp.seccomp_init.argtypes = [C.c_uint32]
seccomp.seccomp_init.restype = C.c_void_p
seccomp.seccomp_syscall_resolve_name.argtypes = [C.c_char_p]
seccomp.seccomp_rule_add_array.argtypes = [C.c_void_p, C.c_uint32, C.c_int, C.c_uint, C.POINTER(Comparison)]
seccomp.seccomp_load.argtypes = [C.c_void_p]
seccomp.seccomp_release.argtypes = [C.c_void_p]
allow, denied = 0x7fff0000, 0x00050000 | errno.EPERM
ctx = seccomp.seccomp_init(allow)
if not ctx:
    sys.exit('could not initialize the test seccomp filter')
for name, cmp in [(b'socket', Comparison(0, 1, socket.AF_UNIX, 0)),
                  (b'socketpair', Comparison(0, 1, socket.AF_UNIX, 0)),
                  (b'io_uring_setup', None)]:
    nr = seccomp.seccomp_syscall_resolve_name(name)
    if nr < 0 or seccomp.seccomp_rule_add_array(ctx, denied, nr, int(cmp is not None), C.byref(cmp) if cmp else None) != 0:
        sys.exit('could not add test seccomp rule: ' + name.decode())
if seccomp.seccomp_load(ctx) != 0:
    sys.exit('could not load the test seccomp filter')
seccomp.seccomp_release(ctx)
for family in (socket.AF_INET, socket.AF_INET6):
    try:
        with socket.socket(family):
            sys.exit('the test seccomp filter did not block IP sockets')
    except OSError as err:
        if err.errno != errno.EPERM:
            raise
with socket.socket(socket.AF_UNIX):
    pass
os.execv(sys.argv[1], sys.argv[1:])
