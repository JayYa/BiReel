# Portable filenames, conservative deletes, private credentials

**Portable filenames.** BiReel applies the strictest filename rules, Windows', on every platform: it removes illegal and ASCII control characters, reserved device names, and trailing dots and spaces. Downloads then stay usable when copied to exFAT drives or Windows network shares, even when BiReel runs on macOS or Linux.

**Conservative Video Folder deletion.** The Video Folder deletion safety checks compare paths case-insensitively on every platform. A match only ever makes BiReel refuse a delete, so treating case variants as equal is always the conservative choice, and it avoids guessing whether a macOS or Linux volume is case-sensitive. BiReel also refuses to delete a directory it or the user depends on, or any ancestor of one.

**Private credentials.** On POSIX, files that hold credentials (`settings.json` with the DeepSeek API key, and the **Synced Cookies**, ADR-0008) and the data directory holding them are readable by their owner only, and a looser existing directory is tightened. Writes go through a temporary file whose mode is re-applied with `chmod` before the rename, because the umask can loosen it at creation, so the final file never exists with looser permissions. Windows keeps its default ACLs, because it has no POSIX permission model worth applying.
