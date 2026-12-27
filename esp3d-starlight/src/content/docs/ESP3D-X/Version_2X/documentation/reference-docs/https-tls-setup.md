---
title: "HTTPS / TLS setup — self-signed certificate"
---

> Applies to: ESP32-S3 + PSRAM builds with `HTTPS_SERVICE=ON`
> Last updated: 2026-04-16

---

## Overview

When `HTTPS_SERVICE=ON` the HTTP service looks for a certificate and private key
on LittleFS at startup:

```
/fs/cert/server.crt   ← PEM certificate (self-signed, or CA-signed)
/fs/cert/server.key   ← PEM private key (unencrypted)
```

- **Files found** → server starts in HTTPS mode. WebSocket endpoints (`/ws`,
  `/wsdata`) automatically become `wss://` — no extra configuration needed.
- **Files absent** → server falls back to plain HTTP so you can upload the cert
  via WebDAV or the WebUI file manager, then reboot.

---

## Prerequisites

Install **OpenSSL** (any platform):

| Platform | Install |
|----------|---------|
| Windows | [Win64 OpenSSL](https://slproweb.com/products/Win32OpenSSL.html) or `winget install ShiningLight.OpenSSL` |
| macOS | `brew install openssl` (already present on most systems) |
| Linux | `sudo apt install openssl` |

Verify: `openssl version` → should print `OpenSSL 3.x.x …`

---

## Step 1 — Generate the private key

```bash
openssl genrsa -out server.key 2048
```

- RSA 2048 bits — compatible with all browsers and ESP-IDF mbedTLS defaults.
- The key is **unencrypted** (no `-aes256` passphrase). mbedTLS on the ESP32
  cannot prompt for a passphrase at runtime.

**ECDSA alternative** (smaller, faster handshake, saves ~4 KB crypto scratch):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out server.key
```

---

## Step 2 — Generate the self-signed certificate

```bash
openssl req -new -x509 \
  -key server.key \
  -out server.crt \
  -days 3650 \
  -subj "/CN=esp32pendant" \
  -addext "subjectAltName=IP:192.168.1.x,DNS:esp32pendant.local"
```

Replace `192.168.1.x` with the pendant's static IP (or the IP it typically
gets from your router) and `esp32pendant.local` with its mDNS hostname.

`-days 3650` = 10 years. Browsers will warn on expiry but will not refuse to
connect (the user clicks "Accept risk" once per browser).

### What to put in `-subj` and `subjectAltName`

| Field | Value | Why |
|-------|-------|-----|
| `CN` | any label (e.g. `esp32pendant`) | Displayed in browser cert dialog |
| `IP:…` | pendant's LAN IP | Chrome/Firefox require SAN for IP access |
| `DNS:…` | pendant's mDNS name | Allows `https://esp32pendant.local/` |

If you do not know the IP in advance, omit `IP:` and use only the DNS name,
or use a wildcard: `DNS:*.local` (accepted by most LAN browsers).

### Quick one-liner (no SAN — for testing only)

```bash
openssl req -new -x509 -key server.key -out server.crt -days 3650 \
  -subj "/CN=esp32pendant"
```

Browsers will show a warning without SAN, but the connection is still encrypted.

---

## Step 3 — Verify the files

```bash
# Check the certificate
openssl x509 -in server.crt -noout -text | grep -E "Subject|Not After|Alt"

# Check the key matches the certificate
openssl x509 -noout -modulus -in server.crt | openssl md5
openssl rsa  -noout -modulus -in server.key | openssl md5
# Both lines must print the same MD5 hash.
# For ECDSA keys use: openssl ec -noout -pubout -in server.key | openssl md5
```

Expected output (RSA example):

```
        Subject: CN=esp32pendant
        Not After : Apr 15 2036 ...
            IP Address:192.168.1.42, DNS:esp32pendant.local
(stdin)= a3f2c1...   ← same on both lines
(stdin)= a3f2c1...
```

---

## Step 4 — Upload the files to the pendant

The pendant must be running (HTTPS_SERVICE=ON, no cert yet → HTTP fallback).

### Option A — WebDAV (recommended)

Mount the pendant's WebDAV share in your file manager or with `cadaver` / WinSCP:

```
http://<pendant-ip>/webdav/
```

Create the `/cert/` directory and upload both files:

```
/cert/server.crt
/cert/server.key
```

### Option B — WebUI file manager

Open `http://<pendant-ip>/` in a browser, navigate to the **Files** section,
create the `/cert/` directory, and upload `server.crt` then `server.key`.

### Option C — curl

```bash
# Create /cert/ directory first (WebDAV MKCOL)
curl -X MKCOL http://<pendant-ip>/webdav/cert/

# Upload certificate
curl -T server.crt http://<pendant-ip>/webdav/cert/server.crt

# Upload private key
curl -T server.key http://<pendant-ip>/webdav/cert/server.key
```

---

## Step 5 — Reboot

After upload, reboot the pendant (power cycle or `[ESP444]` command).

On the next boot the HTTP service will:
1. Read `/fs/cert/server.crt` and `/fs/cert/server.key` into PSRAM buffers.
2. Call `httpd_ssl_start()` — server runs on `https://<ip>:<port>/`.
3. Log: `TLS cert loaded: cert=NNN B  key=NNN B`

The boot log should show:

```
I: Starting HTTPS server on port: '80'
I: TLS cert loaded: cert=1423 B  key=1702 B
```

(Port 80 is the default HTTP port setting; HTTPS can run on any port.)

---

## Browser trust

Self-signed certificates are not trusted by browsers by default.
Options for LAN use:

### Permanently trust the cert (recommended for daily use)

Import `server.crt` into the browser's / OS's trusted certificate store:

| Platform | Steps |
|----------|-------|
| **Windows** | Double-click `server.crt` → Install → **Local Machine** → **Trusted Root Certification Authorities** |
| **macOS** | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain server.crt` |
| **Linux (Chrome/Chromium)** | Settings → Privacy → Manage certificates → Authorities → Import |
| **Firefox** | `about:config` → `security.enterprise_roots.enabled = true`, then import into OS store (above) |
| **Android** | Settings → Security → Install certificate → CA certificate |

### One-time exception

Browse to `https://<pendant-ip>/`, click **Advanced** → **Proceed anyway**.
The exception persists per browser profile. Sufficient for occasional access.

### "Not secure" warning and Brotli compression

Even when the browser shows the **"Not secure"** padlock (untrusted self-signed
cert), the connection is still **encrypted HTTPS**. Two practical consequences:

| Feature | Behaviour |
|---------|-----------|
| **Brotli** (`index.html.br`) | Served correctly — the browser sends `Accept-Encoding: br` on any HTTPS connection, trusted or not. |
| **HSTS / CSP upgrade** | Applied — the `upgrade-insecure-requests` and `Strict-Transport-Security` headers are sent regardless of cert trust. |
| **WebSocket (`wss://`)** | Works — the same TLS session covers WebSocket upgrades. |

The "not secure" label means the browser cannot **verify the server's identity**
(no trusted CA chain). It does **not** mean the data is unencrypted.

Brotli serving requires:
- `HTTPS_SERVICE=ON` in the build
- A `.br` file present on LittleFS alongside or instead of the `.gz` counterpart
  (e.g. `/fs/index.html.br`)
- The server running in HTTPS mode (cert + key present at boot)

On plain HTTP fallback (no cert), the server will serve `.gz` or the raw file;
`.br` files on the filesystem are ignored.

---

## Renewing or replacing the certificate

1. Generate a new `server.crt` / `server.key` pair (Steps 1–2).
2. Upload via WebDAV or WebUI (pendant is running in HTTP fallback if the old
   cert was deleted, or in HTTPS if the old cert is still valid).
3. Reboot.

To force HTTP fallback (e.g. to replace via HTTP after cert expiry):
- Delete `/fs/cert/server.crt` **or** `/fs/cert/server.key` from the WebUI
  file manager.
- Reboot → pendant starts in HTTP fallback mode.
- Upload the new pair, reboot again.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Pendant boots in HTTP after cert upload | File missing or wrong path | Check exact paths: `/cert/server.crt` and `/cert/server.key` (no leading `/fs/`) in WebUI; LittleFS adds the `/fs` prefix internally |
| Boot log: `No TLS cert/key at /fs/cert/server.crt` | Files not found on LittleFS | Re-upload, verify with WebUI file list |
| Boot log: `Failed to allocate cert/key buffers` | PSRAM not initialised | Check `CONFIG_SPIRAM=y` in sdkconfig |
| Browser: `ERR_CERT_COMMON_NAME_INVALID` | SAN missing or wrong IP/DNS | Regenerate cert with correct `subjectAltName` |
| Browser: `ERR_CERT_AUTHORITY_INVALID` | Self-signed not trusted | Import cert into OS/browser trust store (see above) |
| `openssl … modulus` MD5 mismatch | Key does not match cert | Regenerate both files together |
| WebDAV upload fails with 401 | Authentication enabled | Provide credentials: `curl -u admin:password -T …` |

---

## Security notes

- The private key (`server.key`) grants access to decrypt all TLS traffic.
  Keep it confidential — do not share it outside your LAN.
- LittleFS on flash is not encrypted. On a LAN pendant this is acceptable;
  physical access to the board already gives full flash access.
- For higher security, use a CA-signed certificate (e.g. Let's Encrypt with
  a local DNS challenge) and set a short validity period.
- Do not reuse the same key for multiple devices.

---

---

## CNC WebSocket client over `wss://` (Phase 2)

When the CNC controller (FluidNC, grblHAL…) has TLS enabled on its WebSocket
endpoint, prefix the CNC address with `wss://` in the pendant settings.

### How to enable

In the pendant WebUI or `[ESP410]` command, set the **CNC server address** field to:

```
wss://192.168.1.42
```

instead of the plain:

```
192.168.1.42
```

The pendant detects the `wss://` prefix at startup, strips it, and enables TLS
on the outgoing `esp_websocket_client` connection. The `ws://` prefix is also
accepted (explicit plain WebSocket). Any value without a prefix defaults to `ws://`.

### TLS verification policy for the CNC link

The CNC-side certificate is **not verified** (no CA cert check,
`skip_cert_common_name_check = true`). This is intentional for LAN use:

- The CNC controller typically has a self-signed cert with no matching CA.
- The goal is **encryption of the CNC traffic**, not mutual authentication.
- For stricter setups, embed the CNC controller's CA cert and set
  `cfg.cert_pem` in `esp3d_websocket_client.cpp`.

### Independent of `HTTPS_SERVICE`

The `wss://` CNC client works regardless of whether the pendant's own HTTP
server is running HTTPS or plain HTTP. The two TLS contexts are completely
separate.

---

## See also

- [features.md §9.1](features-matrix.md) — HTTPS memory analysis and PSRAM requirement
- [feature_resource_matrix.md](feature-resource-matrix.md) — WiFi / HTTPS coexistence
- [esp32_memory_constraints.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — PSRAM allocation rules
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — WebSocket test tools
