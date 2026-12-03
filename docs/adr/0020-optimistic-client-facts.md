# The client assumes disk facts hold, and the server checks them on submit

The browser previews which Job commands are available with the same lifecycle transitions as the server, but it cannot inspect the server's disk. It assumes every disk-backed fact holds (the download directory is usable, the Source Subtitle and Video Folder exist, a download retry stays in the current Video Folder); the server gathers the real facts on submit (ADR-0018) and rejects the command when an assumption is wrong.
