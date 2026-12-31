# For a probe alone: the names of os that Windows has none of.
import os
for name in ('O_NOFOLLOW', 'O_NONBLOCK', 'O_DIRECTORY'):
    if not hasattr(os, name): setattr(os, name, 0)
if not hasattr(os, 'getuid'): os.getuid = lambda: 0
if not hasattr(os, 'pread'):
    def pread(fd, n, at):
        was = os.lseek(fd, 0, 1)
        try: os.lseek(fd, at, 0); return os.read(fd, n)
        finally: os.lseek(fd, was, 0)
    os.pread = pread
