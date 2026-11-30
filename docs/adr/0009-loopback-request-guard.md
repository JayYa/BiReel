---
status: accepted
---

# Loopback request guard

The server listens only on `127.0.0.1`, but that alone does not stop a web page from driving the API. A DNS-rebinding page reaches the server under its own hostname and the browser treats it as same-origin, so it could read settings or call `POST /api/settings/deepseek/test` with its own `baseUrl` and receive the saved DeepSeek API Key in the `Authorization` header.

Every request therefore passes a guard before any route: the `Host` header must be `127.0.0.1`, `localhost` or `[::1]` on the port the server is listening on, and an `Origin` header, when present, must be the companion extension's `chrome-extension://` origin or an `http://` loopback origin. Any loopback port is accepted for `Origin` so the Vite dev server (port 5173, proxying with `changeOrigin`) keeps working; another local web server on the same machine is not treated as a threat, since local processes can already read the data directory.
