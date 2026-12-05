---
title: "USB CDC Device Module"
---

# USB CDC Device Module

## Module Purpose and Scope

The **USB CDC device** module lets a PC talk to the board over its native USB port (ESP32-S2 / S3 only). The board is the USB **device**: the PC sees two CDC-ACM serial ports. It is the opposite of the [USB Serial](usb_serial.md) module, where the board is the USB **host** of a CNC controller's USB-serial chip.

Two layers:

| Layer | Path | Role |
|---|---|---|
| Driver | `hardware/drivers_usb_device/usb_cdc_device/` | Sole owner of TinyUSB (`espressif/esp_tinyusb ^1`): installation, descriptors, both CDC interfaces, RX callback, low-level read / write |
| Client | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient` (`usbCdcDeviceClient`): an `ESP3DClient` on CDC #0 with its own task |

| CDC port | Constant | Used by |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient` (this page) |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | log backend 5 (`main/modules/log/usb_cdc/`, see [logging_backends](logging_backends.md)) |

The client has two roles, chosen by the selected CNC output client:

| Role | When | Behaviour |
|---|---|---|
| **Command channel** (default) | Output client is not `usb_cdc_device` | A PC terminal sends ESP3D commands and G-code, gets the direct answers and a monitoring copy of the `all_clients` broadcasts while it holds the port open (DTR). Same model as the telnet `socket_server` client |
| **CNC link** | `[ESP950]USB-CDC` (output client `usb_cdc_device`) | The USB host is the machine side. Same contract as the `usb_serial` client: init command once per connection, ping / inactivity cycle, connection status, every G-code line queued (no observer drop). The host must assert DTR |

Feature flag: `ESP3D_USB_CDC_DEVICE_FEATURE` (from the root option `USB_CDC_DEVICE_SERVICE`). Boards using it today: [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) and [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md).

---

## Architecture Overview

```mermaid
graph TD
    PC["PC: terminal or host software\ntwo CDC-ACM ports"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["TinyUSB task\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\ncopy only"]
        RING["static stream buffer\n1 KB, CDC #0 only"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\nRX / TX queues"]
    end

    LOG["log backend 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\ngcode host"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"command channel: target stream"| CMD
    CLIENT -->|"CNC link: target all_clients"| STREAM
    CMD -->|"answers + monitoring copies"| CLIENT
    STREAM -->|"G-code, CNC link role"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## Directory Structure

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

`hardware/drivers_usb_device` is added to `EXTRA_COMPONENT_DIRS` by the board's `board_config.cmake` only when `USB_CDC_DEVICE_SERVICE=ON`; `main/CMakeLists.txt` adds `modules/usb_cdc_device` under the same option.

---

## Driver Layer (`usb_cdc_device.c`)

Compile-time guards: `#error` without a USB OTG controller (`SOC_USB_OTG_SUPPORTED`) or with `CONFIG_TINYUSB_CDC_COUNT < 2`.

| Function | Behaviour |
|---|---|
| `usb_cdc_device_init()` | Idempotent. Creates the static RX stream buffer (`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 bytes), installs TinyUSB with NULL descriptors (Kconfig defaults: Espressif VID, TinyUSB PID scheme, strings from the board sdkconfig), bus powered, no VBUS monitoring, then initializes CDC #0 and CDC #1 with the same RX callback. Never uninstalled at runtime |
| `usb_cdc_device_connected(port)` | `tud_ready()` (enumerated, not suspended) **and** `tud_cdc_n_connected(port)` (DTR asserted) |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | CDC #0 only: reads the stream buffer, waits at most `timeout_ms` for the first byte. Any other port returns 0 |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | Returns 0 at once if the port is not connected. Queues with `tinyusb_cdcacm_write_queue()`, pushes with a non-blocking `tinyusb_cdcacm_write_flush(itf, 0)`; when the TX FIFO is full, waits one tick and retries until `timeout_ms` or disconnection. Returns the bytes queued (partial write possible) |
| `usb_cdc_device_rx_overruns()` | Bytes lost on CDC #0 because the stream buffer was full |

RX callback (TinyUSB task context): reads 64-byte chunks until the interface is empty; CDC #0 bytes go to the stream buffer without blocking (the excess is counted as overruns); CDC #1 input is drained and dropped so the host never stalls. No allocation, no blocking, no log in the callback.

**USB PHY ownership.** Once TinyUSB is installed it owns the USB PHY: USB-Serial-JTAG and esptool auto-reset are gone, flashing needs BOOT + RESET. The board's `sdkconfig.usb_cdc_device` therefore sets `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` (primary console stays on UART0; the console is never routed to a TinyUSB port).

---

## Client Layer (`ESP3DUsbCdcDeviceClient`)

### Lifecycle

| Caller | When | Call |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | after `esp3dXstream.begin()`, if the client is not started yet | setting `esp3d_usb_cdc_on` ON → `usbCdcDeviceClient.begin()`; OFF → `usb_cdc_device_init()` only (the log port CDC #1 keeps working). A failure does not fail the boot |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | output client is `usb_cdc_device` | `begin()` whatever `[ESP935]` says; `end()` when the output client changes |
| `[ESP935]ENABLE` | client not started | stores ON, then `begin()` |
| `[ESP935]CLOSE` | | `end()` after the answer is sent (so a terminal on the USB port itself receives it) |

`begin()`: `end()` first, `usb_cdc_device_init()`, RX queue limit 4096 bytes, RX / TX mutexes, then the task `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` from the board `tasks_def.h`: 4096 bytes, 5, core 0 on the 1.47" boards). Every failure path destroys what was created.

`end()`: stops the task loop, clears both queues, waits up to 1 s for the task to exit (force delete after that), then destroys the mutexes. A call from the client's own task (a command processed by the task itself) does not wait: the loop sees `_isRunning == false` and exits. The TinyUSB driver stays installed.

### Task loop

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"connected != _session?"}
    SES -->|yes| SC["sessionChanged()"]
    SES -->|no| READ
    SC --> READ["usb_cdc_device_read\n64 bytes, wait 10 ms"]
    READ --> OVR{"new overruns?"}
    OVR -->|yes| LOST["warning + esp3d_rx_buffer_lost()"]
    OVR -->|no| CON
    LOST --> CON{"connected?"}
    CON -->|no| HD
    CON -->|yes| LINE["assemble lines\npush to RX queue"]
    LINE --> HD["handle()\n1 RX message, up to 8 TX messages\nCNC link keep-alive"]
    HD --> LOOP
```

### Line assembly (`readData()`)

- Static buffer `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]` (512 on the 1.47" boards): no allocation in the RX path.
- A line ends on `\n` or `\r`, or when the buffer is full. A lone end char (second half of `\r\n`, empty line) is skipped.
- A partial line without end char is pushed after 1500 ms idle (`RX_FLUSH_TIME_OUT`), as telnet does.
- **Command channel only:** a realtime byte (see `esp3d_rx_is_line_start_realtime()`: `?` `!` `~` `0x18`, any byte ≥ `0x80`, target list) at the **start** of a line is pushed at once as a one-byte realtime + high priority message (bypasses the gcode host queue, see `docs/architecture/esp3d_message_priority_system.md`). Inside a line it stays data (a command or password may contain `!` or `?`). In the CNC link role the bytes are controller output, never commands.
- Commands are accepted only inside a session (DTR asserted).
- Driver overruns (static ring full while the heap may be fine) are case B of the overflow model ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)): `esp3d_rx_buffer_lost(usb_cdc_device)` purges that source's queued commands; on the CNC link the flow is reset and the streams stop (a lost response may be an `ok`).

### RX message routing (`pushMsgToRxQueue()`)

1. Low-memory admission (`rxAdmit()`) before any allocation: a refused line is dropped on purpose.
2. Authentication (only when `ESP3D_AUTHENTICATION_FEATURE` and not `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE`, command channel only): every line goes through `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`. A guest may only send ESP commands; a refused line gets `error: authentication required, use [ESP500] pwd=<password>`. The level is kept until the port closes, `[ESP500]LOGOUT` (`logout()`) or a wrong password.
3. Message target: `stream` on the command channel; `all_clients` on the CNC link (controller output broadcast like the serial client's, so the gcode host and the consoles get it). Origin `usb_cdc_device`, type `unique`.
4. RX queue full: older messages are processed at once until there is room, then one retry; a final failure calls `esp3d_rx_line_lost()`.

### TX path

- `process(msg)`:
  - an answer to a command typed on this port is sent at once (`sendOwnAnswer()`), a long one would overflow the queue;
  - **CNC link**: queued by priority, never dropped by size (the gcode host flow control bounds the volume); a queue failure calls `esp3d_tx_line_lost()`;
  - **command channel, guest**: only answers from `command` origin, no machine stream or other monitoring copy;
  - **command channel**: monitoring copy dropped when it would exceed the TX queue limit (observer policy, like telnet), counted and reported at most once per second (`USB CDC terminal too slow: N message(s) dropped`).
- `writeTxMsg()`: `usb_cdc_device_write(CDC #0, ..., 100 ms)`. On the CNC link, a partial write (host stopped reading, port closed) calls `esp3d_tx_line_lost()`: flow reset, streams stopped, never a silently truncated G-code line.
- `esp3dCommands` (`main/core/esp3d_commands.cpp`): `all_clients` broadcasts are copied to this client while a terminal is connected, never back to its origin, and never when `usb_cdc_device` is the CNC output (the copies would reach the controller as G-code).

### Sessions (`sessionChanged()`)

A change of `usb_cdc_device_connected(CDC #0)` (DTR up / down, unplug, suspend) starts a clean session: partial line dropped, authentication back to guest.

| Role | Port opened | Port closed |
|---|---|---|
| Command channel | Welcome text **only in dev builds** (`ESP3D_LOG`): host software opening the port must not receive unsolicited text | TX queue cleared |
| CNC link | Activity timers reset, init command sent, `connection_status` = `"C"` (`server_status` turns `"C"` when the controller answers the init command). No welcome text | TX queue cleared, `connection_status` and `server_status` = `"?"` |

### CNC link keep-alive (`handle()`, display builds only)

Same values as the `usb_serial` client, because the USB host can keep the port open while the machine behind it is dead:

| Constant | Value | Action |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s without received data | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s without received data (grblHAL homing cycle: homing timeout setting if longer, `gcodeHostService.linkSilenceTimeoutMs()`) | `connection_status` and `server_status` = `"?"`, init command re-armed; the next received data sends it again |

`sendInitCommand()` writes `esp3dGcodeHandler.getInitCommand()` straight to the TX queue (not through the gcode host), once per connection; an empty init command is skipped.

---

## Configuration

| Item | Where | Value / rule |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | root `CMakeLists.txt` | `OFF` by default; ON in the 1.47" board variants |
| Build rules | `cmake/sanity_check.cmake` | ESP32-S2 / S3 target only; the board must opt in (`BOARD_USB_CDC_DEVICE_SUPPORTED`, USB connector on native GPIO19/20 with those pins free); exclusive with `USB_SERIAL_SERVICE` (host and device share one OTG controller); `ESP3D_LOG_BACKEND=5` requires it |
| sdkconfig | board `sdkconfig.usb_cdc_device` | appended on the first configure (clean build dir to toggle); `TINYUSB_CDC_COUNT=2`, CDC RX / TX buffers 512, task on core 0, secondary console NONE |
| `esp3d_usb_cdc_on` | NVS setting, default `1` (ON) | command channel at boot; `[ESP935]`, also editable with `[ESP400]` / `[ESP401]` |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, `_TASK_SIZE`, `_TASK_PRIORITY`, `_TASK_CORE` | board `tasks_def.h` | 512 / 4096 / 5 / 0 on the 1.47" boards |

---

## Commands and Status

| Command / output | Effect |
|---|---|
| `[ESP935]` | Shows `ENABLED` / `DISABLED` and `Connected` / `Not connected` |
| `[ESP935]ENABLE` | Stores ON and starts the client now |
| `[ESP935]DISABLE` | Stores OFF: the client stays stopped from the next boot (the driver is still installed for the log port) |
| `[ESP935]CLOSE` | Stops the client until the next boot or `ENABLE` |
| `[ESP950]USB-CDC` | Selects the USB CDC device as the CNC output client |
| `[ESP420]` | `usb_cdc`: `ON (connected)`, `ON (not connected)` or `OFF` |
| `[ESP500]LOGOUT` | Calls `usbCdcDeviceClient.logout()` |
| mDNS TXT | `usb-cdc=enabled` (same slot as `usb`, see [mdns](mdns.md)) |
| Small UI | remote link icon shows **USB** when no WiFi / BT link is active and a terminal is connected (`ESP3DSmallUi`) |

See [esp3d_commands](esp3d_commands.md) for the command reference.

---

## Design Notes

- **No allocation in the RX path**: driver ring and line buffer are static; only the `ESP3DMessage` is allocated, after the low-memory admission.
- **Bounded writes**: a terminal that keeps the port open without reading never blocks the client task longer than `TX_TIMEOUT_MS` (100 ms) per message, and at most 8 TX messages are sent per loop so RX keeps being served.
- **1 KB driver ring**: holds several typed or pasted command lines. Bulk G-code streaming from the PC is not a goal of the command channel.
- **Global driver lifecycle**: TinyUSB is installed once and stays installed; `end()` only stops the client.

---

## Related Documentation

- [Communication_Transports](Communication_Transports.md) — all transports, shared contract
- [usb_serial](usb_serial.md) — USB host (OTG) transport
- [logging_backends](logging_backends.md) — log backend 5 on CDC #1
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md), [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — boards using it

## Design documents (repository)

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
