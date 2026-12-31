"""A stand-in for the module Windows has no equal of, for a probe alone: a lock on one byte far past the file's end."""
import errno, msvcrt, os
LOCK_SH, LOCK_EX, LOCK_NB, LOCK_UN = 1, 2, 4, 8
def flock(f, how):
    fd = f if isinstance(f, int) else f.fileno(); at = os.lseek(fd, 0, 1); os.lseek(fd, 1 << 30, 0)
    try:
        if how & LOCK_UN: msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            try: msvcrt.locking(fd, msvcrt.LK_NBLCK if how & LOCK_NB else msvcrt.LK_LOCK, 1)
            except OSError: raise BlockingIOError(errno.EWOULDBLOCK, 'locked')
    finally: os.lseek(fd, at, 0)
