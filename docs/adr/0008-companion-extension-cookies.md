---
status: accepted
---

# Companion Extension pushes YouTube cookies instead of reading or uploading them

YouTube's bot checks bite hard on the proxy exits BiReel's users reach it through, so inspecting and downloading need the user's YouTube login. The login already lives in the browser that opens BiReel, but the BiReel page runs on `127.0.0.1`: the same-origin policy and HttpOnly keep it from reading youtube.com cookies. Only a browser extension can read them. BiReel therefore ships its own Chromium **Companion Extension** in `extension/`, loaded unpacked once. It pushes the `.youtube.com` cookies to the local server, which stores them as the single managed cookies file, the **Synced Cookies**.

- **Push, not pull.** The extension probes BiReel's identity endpoint on `127.0.0.1:3179–3199`, because the server falls back to the next free port in that range when 3179 is taken (a random port only when all are taken, with a console warning that the extension cannot sync). It then POSTs the cookies. The server accepts them only from `Origin: chrome-extension://<id>`, with the ID pinned by the manifest `key`. Web pages cannot forge that Origin. The manifest `key` is the public key in `extension/key.pub.txt`, and the server pins the ID derived from it as `COMPANION_EXTENSION_ID` in `src/server/syncedCookies.ts`; changing one without the other breaks the sync. A pull over `externally_connectable` was rejected because any page on `127.0.0.1`, such as another local dev server, could then ask the extension for the cookies.
- **Mirror the browser.** The extension syncs on startup, on youtube.com cookie changes (debounced 5 s), every 30 minutes, and on demand from its popup. Logging out pushes an empty set, which clears the **Synced Cookies**; BiReel then runs without login rather than erroring, since the user chose to be logged out (only "never synced" is an error). When BiReel is not running, the sync fails silently and the next trigger retries.
- **Metadata beside, not inside.** yt-dlp may rewrite a `--cookies` file when it exits, so the last sync time and cookie count live in a sidecar file next to the **Synced Cookies**.
- **No silent fallback.** If the Cookie Source is the extension but nothing has been synced yet, inspecting and downloading fail with install guidance instead of running without cookies. A missing yt-dlp still wins: the yt-dlp module runs `yt-dlp --version` first and reports the missing binary, because the sync guidance would not help.

## Considered Options

- **`--cookies-from-browser` for Chromium browsers**: rejected. On Windows the running browser locks the cookie database (yt-dlp #7271), and App-Bound Encryption blocks decryption even when the browser is closed. Firefox has neither problem, so the browser Cookie Source remains for Firefox only.
- **Uploaded `cookies.txt`**: removed. It needs a third-party exporter and a manual re-export whenever the cookies expire. Saved settings in file mode, or in browser mode with a Chromium browser, migrate to none, and BiReel deletes the old uploaded file.
- **CDP remote debugging, a dedicated browser profile, a bookmarklet**: rejected. Chromium no longer allows remote debugging on the default profile, a separate profile still hits App-Bound Encryption, and a bookmarklet cannot read HttpOnly cookies.
- **PO Token provider without login**: deferred. It may help with bot checks but cannot replace a login, and it tracks BotGuard changes. It can be layered on later.
