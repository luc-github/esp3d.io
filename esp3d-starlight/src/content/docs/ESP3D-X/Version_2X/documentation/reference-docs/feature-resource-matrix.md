---
title: "Feature and resource compatibility matrix"
---

**Audience:** firmware developers  
**Last updated:** March 21, 2026  

This document complements [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md), [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), and the CMake feature flags in `CMakeLists.txt` / `cmake/sanity_check.cmake`. It maps **which features can coexist**, which are **mutually exclusive at build time**, and which should **throttle or pause** each other at runtime when they share the radio, lwIP, heap, or flash bus.

---

## 1. Legend (cell semantics)

| Symbol | Meaning |
|--------|---------|
| **OK** | Supported together; no special coordination beyond normal task design. |
| **BUILD⊥** | Mutually exclusive **CMake options** — configure one or the other (sanity check fails if both on). |
| **RISK** | Allowed in principle but **contention** (CPU, lwIP buffers, heap fragmentation) can cause latency, `EAGAIN`, or OOM — see notes. |
| **THROTTLE** | One side should **yield bandwidth or CPU** while the other holds priority (policy, not always enforced in code yet). |
| **PAUSE** | One side should **defer work** until the other finishes (similar spirit to FS `accessFS` / `releaseFS`). |
| **NO (runtime)** | Not viable on this product configuration (e.g. insufficient DRAM) even if compile-time flags could be forced. |
| **POLICY** | **Target product configuration**: combination is discouraged or should be disabled in a future build/runtime guard; may still compile today. |

---

## 2. CNC transport vs WiFi role (intended product model)

**CNC link** (exactly one logical path to the machine controller) is one of:

- **Socket client** — TCP over **WiFi** STA to the CNC (FluidNC, etc.).
- **WebSocket client** — `ws://` over **WiFi** STA to the CNC when `WS_CLIENT_SERVICE` is ON (`SOCKET_CLIENT_SERVICE` must be OFF). See [websocket_client.md](../codewiki/websocket_client.md).
- **Serial** — UART to the CNC.
- **USB serial** — USB CDC to the CNC (when enabled).
- **Bluetooth** — SPP or BLE GATT to the CNC (when `BT_SERVICE` is used instead of WiFi).

### 2.1 WiFi must not be “shared” when the CNC uses the socket client

**Product rule:** if **socket client** is the CNC transport, **WiFi STA should be reserved for that TCP session** — not simultaneously used as a general **remote** channel (HTTP server, WebUI, WebDAV, discovery, heavy uploads). Otherwise lwIP, CPU, and heap contention fight the realtime GCode channel (see §4.2 in the matrix below).

**Preferred SKU:**

| CNC transport | WiFi STA purpose | Typical CMake posture |
|---------------|------------------|----------------------|
| **Socket client** | **CNC only** (outbound TCP) | `SOCKET_CLIENT_SERVICE=ON`, **`WEB_SERVICES=OFF`** (and dependent options off): no parallel “remote over WiFi” on the same firmware. |
| **Serial or USB serial** | **Remote** (browser, tools) | `WIFI_SERVICE=ON`, `WEB_SERVICES=ON`, **`SOCKET_CLIENT_SERVICE=OFF`** (optional **`WS_CLIENT_SERVICE=ON`** if CNC speaks WebSocket instead of raw TCP — still **BUILD⊥** with `SOCKET_CLIENT_SERVICE`). |
| **Bluetooth** | N/A on this board with WiFi | **BUILD⊥** with `WIFI_SERVICE` (no PSRAM). CNC over BT implies **no** concurrent WiFi stack for remote on the same image. |

So: **either** WiFi carries the CNC link **or** WiFi carries remote services — **not both** at product level, even though the codebase may still allow both flags for bring-up and tests.

### 2.2 Build vs runtime

- **`sanity_check.cmake` (enforced):** with `SOCKET_CLIENT_SERVICE` **ON**, **`SSDP_SERVICE`**, **`WEBUI_SERVER`**, **`WS_SERVER_SERVICE`**, and **`WS_CLIENT_SERVICE`** (outgoing WebSocket to CNC) must be **OFF** (CMake `FATAL_ERROR` if any is on).
- **Still allowed together:** `SOCKET_CLIENT_SERVICE` + `WEB_SERVICES` with only lightweight HTTP paths (no WebUI bundle, no SSDP, no WS data server) — subject to §4.2 **RISK**; prefer `WEB_SERVICES OFF` for the strict CNC-only SKU.
- **Runtime:** optional future “busy” responses on HTTP when socket CNC mode is active — not implemented here.
- **Documentation / reviews:** new features that add WiFi traffic should assume **serial/USB CNC + WiFi remote** *or* **WiFi CNC-only**, unless PSRAM or a different product splits radios.

---

## 3. Build-time mutual exclusions (sanity_check / product rules)

These are enforced or assumed by the build; the matrix below does not repeat every pair.

| Pair | Reason |
|------|--------|
| **WiFi** vs **BT** (`WIFI_SERVICE` vs `BT_SERVICE`) | No PSRAM on target: WiFi + BT stacks cannot coexist in internal DRAM. Also radio/coexistence complexity. See [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §1. |
| **Socket server** vs **Socket client** | Same product role conflict: incoming TCP server vs outgoing TCP to CNC. |
| **File upload under BT** | Runtime **NO**: ~10 KB DRAM budget makes large POST/multipart buffers unsafe; uploads are disabled / avoided on BT paths. |
| **Socket client** + **SSDP / WEBUI_SERVER / WS_SERVER_SERVICE / WS_CLIENT_SERVICE** | **BUILD⊥** (`sanity_check.cmake`): cannot enable with `SOCKET_CLIENT_SERVICE`. |
| **Socket client** + **WEB_SERVICES** (HTTP only, no WebUI/SSDP/WS server) | **POLICY** / **RISK** (§2.1, §4.2): allowed at configure time; still competes on lwIP/heap. |

---

## 4. Cross-feature matrix (high level)

Rows and columns are **major subsystems**. Read the intersection; empty diagonal is **OK** with self.

### 4.1 Radio / transport (who can be “on”)

|  | **WiFi STA** | **BT (SPP/BLE)** | **Serial / USB serial** |
|--|:------------:|:----------------:|:-----------------------:|
| **WiFi STA** | — | **BUILD⊥** | **OK** (independent hardware) |
| **BT (SPP/BLE)** | **BUILD⊥** | — | **OK** |
| **Serial / USB serial** | **OK** | **OK** | — |

### 4.2 WiFi stack: concurrent network consumers (runtime)

All of these share **lwIP**, the **CPU**, and often **heap** for buffers. Technically they can be enabled together; **§2.1** marks **socket client + HTTP/WS/WebDAV** as **POLICY** (should not ship as the default pendant SKU). The matrix uses **RISK** for the technical contention if both remain on.

|  | **mDNS** | **SSDP** | **HTTP server** | **WebSocket server** | **WebDAV** | **Socket client (CNC)** | **NTP / notifications** |
|--|:--------:|:--------:|:---------------:|:--------------------:|:----------:|:----------------------:|:------------------------:|
| **mDNS** | — | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** |
| **SSDP** | **OK** | — | **OK** | **OK** | **OK** | **OK** | **OK** |
| **HTTP server** | **OK** | **OK** | — | **RISK** | **RISK** | **RISK** | **OK** |
| **WebSocket server** | **OK** | **OK** | **RISK** | — | **RISK** | **RISK** | **OK** |
| **WebDAV** | **OK** | **OK** | **RISK** | **RISK** | — | **RISK** | **OK** |
| **Socket client (CNC)** | **OK** | **OK** | **RISK** | **RISK** | **RISK** | — | **OK** |
| **NTP / notifications** | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** | — |

**RISK** here means: heavy **uploads** (HTTP POST multipart, WebDAV PUT) plus **binary WebSocket** traffic plus **socket client TX** can produce long **`EAGAIN`** stretches, dropped pacing, or fragmentation under load — not a compile error, but a **scheduling and buffer** problem.

### 4.3 Storage and bus

|  | **Flash FS (LittleFS)** | **SD card** | **HTTP file serving** | **Firmware upload / OTA** |
|--|:----------------------:|:-------------:|:---------------------:|:--------------------------:|
| **Flash FS** | — | **OK** (different buses on typical boards) | **RISK** (flash bus + cache) | **PAUSE** other flash writers |
| **SD card** | **OK** | — | **OK** / **RISK** | **OK** |
| **HTTP file serving** | **RISK** | **OK** / **RISK** | — | **THROTTLE** |
| **Firmware upload** | **PAUSE** | varies | **THROTTLE** | — |

Flash contention detail: [ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).  
Application-level **single-writer** style for flash: `ESP3DFlash::accessFS` / `releaseFS` in `main/modules/filesystem/esp3d_flash.cpp` (nesting counter + optional BSP hook).

---

## 5. “Tickets” — arbitration policy (design target)

This section describes **intended** behavior so future code changes stay consistent. It mirrors the **FS access** idea: a logical **lease** on a shared resource, not necessarily a single global mutex for everything.

### 5.1 Resource classes

1. **NET_BULK_IN** — large inbound transfers (HTTP POST upload, WebDAV PUT, WebSocket binary bulk from client).  
2. **NET_BULK_OUT** — large outbound (file download, WebUI chunk stream).  
3. **NET_REALTIME** — CNC socket client stream, time-sensitive GCode / status (when product is in “streaming” or “job active” mode).  
4. **FS_FLASH** — already covered by `accessFS` / `releaseFS` for flash-backed FS.

### 5.2 Priority when *not* streaming CNC data

When there is **no active high-priority realtime stream** from/to the CNC over the socket client:

| Holder | Others |
|--------|--------|
| **NET_BULK_IN** (upload) | Socket client may **THROTTLE** (smaller slices, longer backoff on `EAGAIN`); WebSocket **broadcasts** may **THROTTLE** or coalesce. |
| **NET_BULK_OUT** (download) | Same class of **RISK** with uploads; prefer **one big bulk** at a time where possible. |

Rationale: maintenance uploads (WebUI, macros) should **complete**; the socket client can tolerate slightly lower throughput when not streaming.

### 5.3 Priority when *streaming* (job-like realtime)

When **NET_REALTIME** is active (continuous or high-rate CNC traffic):

| Rule | Detail |
|------|--------|
| **PAUSE** | **NET_BULK_IN** (HTTP/WS/WebDAV uploads) should **not run** concurrently — reject with 503 / busy, or queue until stream ends. |
| **THROTTLE** | **NET_BULK_OUT** (large downloads) should **slow down** (smaller TCP windows, delayed reads, fewer parallel chunks) so lwIP and CPU leave headroom for the socket client and UI. |
| **OK** | Small control plane (REST commands, status JSON) may remain enabled if proven light. |

This matches the user expectation: **streaming blocks uploads**; **downloads are degraded**, not necessarily forbidden.

### 5.4 API sketch (implementation optional)

Until a central module exists, treat this as a **checklist** for handlers:

- `acquireNetTicket(NetTicketClass c)` / `releaseNetTicket(NetTicketClass c)` — refcount or priority enum; **no** busy-wait in LVGL context.  
- HTTP multipart handler: on start POST → `acquire(NET_BULK_IN)`; on completion/error → `release`.  
- WebSocket bulk path: same.  
- Socket client: before sustained TX loop, `acquire(NET_REALTIME)` or consult ticket state to adjust chunk size and `EAGAIN` backoff.  
- **Interaction with FS:** uploading **to flash** still requires `accessFS` on the filesystem object; **network ticket** and **FS ticket** are orthogonal but both may be needed for “upload to LittleFS”.

### 5.5 Relation to `accessFS` / `releaseFS`

| Mechanism | Scope |
|-----------|--------|
| `ESP3DFlash::accessFS` / `releaseFS` | **Serializes flash FS operations** and signals “FS busy” state. |
| **Net tickets** (proposed) | **Serializes or prioritizes lwIP-heavy work** so CNC realtime and uploads do not starve each other. |

Use **both** when an upload writes to flash: net lease avoids competing TCP streams; FS lease avoids concurrent LittleFS writers/readers conflicting with UI or other file ops.

---

## 6. Maintenance

When adding a new CMake `OPTION()` or a new network service:

1. Update **§3** if it is mutually exclusive with an existing feature.  
2. Revisit **§2** if the CNC transport vs WiFi responsibility model changes.  
3. Add a **row/column** in **§4** if it shares radio, lwIP, heap, or flash in a new way.  
4. If behavior is **policy** (streaming vs idle), document it in **§5** before changing handler code.

---

## See also

- [features.md](features-matrix.md) — hardware / services SKU matrix vs root `CMakeLists.txt`; **§9** = implementation backlog (TLS, time, Lua, …).  
- [features_ui.md](ui-features-matrix.md) — TFT / LVGL UI × SKU; UI slice of §9 backlog.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — heap, BT vs WiFi, fragmentation.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — transports and status model.  
- http_service_refactoring.md — HTTP architecture.  
- `cmake/sanity_check.cmake` — enforced exclusions.
