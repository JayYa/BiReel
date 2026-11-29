---
status: accepted
---

# Portable filenames, conservative deletes, private credentials

**Portable filenames.** BiReel applies the strictest filename rules, Windows', on every platform. It removes illegal and ASCII control characters, reserved device names, and trailing dots and spaces. Downloads then stay usable when copied to exFAT drives or Windows network shares, even when BiReel runs on macOS or Linux.

**Conservative Video Folder deletion.** The Video Folder deletion safety checks compare paths case-insensitively on every platform. In these checks a match only ever makes BiReel refuse a delete, so treating case variants as equal is always the conservative choice. It also avoids guessing whether a macOS or Linux volume is case-sensitive. BiReel also refuses to delete the default download directory, the data directory, the home directory, the server's working directory, or any of their ancestors.

**Private credentials.** On POSIX, files that hold credentials are readable by their owner only: `settings.json`, which holds the DeepSeek API key, and the managed cookies file holding the **Synced Cookies** (ADR-0008). The same applies to the data directory that holds them, and an existing directory with looser permissions is tightened. Each write goes to a temporary file created with the private mode. BiReel re-applies the mode with `chmod` before the rename, because the umask can loosen the mode at creation. The final file therefore never exists with looser permissions. Windows keeps its default ACL behaviour, because it has no POSIX permission model worth applying.
