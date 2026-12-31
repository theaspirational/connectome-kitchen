# For a probe alone: the names of os that Windows has none of.
import os
for name in ('O_NOFOLLOW', 'O_NONBLOCK', 'O_DIRECTORY'):
    if not hasattr(os, name): setattr(os, name, 0)
if not hasattr(os, 'getuid'): os.getuid = lambda: 0
