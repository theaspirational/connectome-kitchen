"""Runs a command at a pseudo-terminal and answers cues in order (the interview's terminal tests).
usage: python3 -I pty-drive.py <log> <seconds> [<cue> <answer>]... -- <command> [args...]
Each answer is sent, with a carriage return, once its cue appears after the previous answer. Exits with the command's
exit status, or 124 when it has not ended within <seconds>."""
import os, pty, select, sys, time
args = sys.argv[1:]
log, limit = args.pop(0), float(args.pop(0))
split = args.index('--')
pairs, command = args[:split], args[split + 1:]
cues = list(zip(pairs[0::2], pairs[1::2]))
pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
out = open(log, 'wb')
seen = b''
deadline = time.time() + limit
status = None
while True:
    if time.time() > deadline:
        os.kill(pid, 9); os.waitpid(pid, 0); status = 124; break
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b''
        if not data:
            break
        out.write(data); out.flush()
        seen += data
        while cues:
            # A cue that starts with ? is a question that may not come: the one after it is then the next.
            first = [(seen.find(cue.lstrip('?').encode()), n) for n, (cue, _) in enumerate(cues[:next((n for n, (cue, _) in enumerate(cues) if cue[0] != '?'), len(cues)) + 1])]
            first = min((each for each in first if each[0] >= 0), default=None)
            if first is None: break
            del cues[:first[1]]
            cue, answer = cues.pop(0)
            cue = cue.lstrip('?')
            seen = seen[seen.index(cue.encode()) + len(cue):]
            time.sleep(0.2)
            os.write(fd, answer.encode() + b'\r')
    else:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = os.waitstatus_to_exitcode(st); break
while status is None: # it has closed the terminal; it may still run on without it
    done, st = os.waitpid(pid, os.WNOHANG)
    if done: status = os.waitstatus_to_exitcode(st)
    elif time.time() > deadline: os.kill(pid, 9); os.waitpid(pid, 0); status = 124
    else: time.sleep(0.05)
out.close()
sys.exit(status if status >= 0 else 1)
