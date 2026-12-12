// Test-only Linux fallback when unshare is unavailable. Use no inherited IP descriptors.
import { dlopen, ptr, read } from 'bun:ffi';
import assert from 'node:assert/strict';
const { symbols: sec } = dlopen('libseccomp.so.2', {
  seccomp_init: { args: ['u32'], returns: 'ptr' },
  seccomp_syscall_resolve_name: { args: ['ptr'], returns: 'i32' },
  seccomp_rule_add_array: { args: ['ptr', 'u32', 'i32', 'u32', 'ptr'], returns: 'i32' },
  seccomp_load: { args: ['ptr'], returns: 'i32' },
  seccomp_release: { args: ['ptr'], returns: 'void' },
});
const { symbols: libc } = dlopen('libc.so.6', {
  socket: { args: ['i32', 'i32', 'i32'], returns: 'i32' },
  close: { args: ['i32'], returns: 'i32' },
  __errno_location: { args: [], returns: 'ptr' },
});
const ctx = sec.seccomp_init(0x7fff0000);
assert.ok(ctx);
try {
  // struct scmp_arg_cmp for argument 0 != AF_UNIX on Linux x86-64.
  const cmp = Buffer.alloc(24);
  cmp.writeUInt32LE(1, 4);
  cmp.writeBigUInt64LE(1n, 8);
  for (const name of ['socket', 'socketpair', 'io_uring_setup']) {
    const word = Buffer.from(name + '\0');
    const nr = sec.seccomp_syscall_resolve_name(ptr(word));
    assert.ok(nr >= 0);
    assert.equal(sec.seccomp_rule_add_array(ctx, 0x50001, nr, Number(name !== 'io_uring_setup'), ptr(cmp)), 0);
  }
  assert.equal(sec.seccomp_load(ctx), 0);
} finally {
  sec.seccomp_release(ctx);
}
const errno = libc.__errno_location();
for (const family of [2, 10]) {
  const fd = libc.socket(family, 1, 0),
    code = read.i32(errno);
  assert.equal(fd, -1);
  assert.equal(code, 1);
}
const local = libc.socket(1, 1, 0);
assert.ok(local >= 0);
libc.close(local);
const args = process.argv.slice(2);
assert.ok(args[0]?.startsWith('/'));
process.execve(args[0], args, process.env);
throw Error('exec failed');
