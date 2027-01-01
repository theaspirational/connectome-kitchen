A Connectome agent on Windows 10 (1809 or newer) and Windows 11, 64-bit

1. Extract the whole zip: right click it, Extract All.
2. Open the new folder and double click Install. If Windows warns that it does not know the program, that is because this
   release is not signed: More info, Run anyway.
3. It downloads Bun and Python into its own folder, offers Git where there is none, and asks a few questions about your agent.

It needs no administrator. Everything is in the folder connectome of your profile. The agent starts when you sign in to
Windows and stops when you sign out. In a new window of PowerShell or the command prompt:

  connectome chat        talk to it; /detach leaves it running
  connectome help        everything else
