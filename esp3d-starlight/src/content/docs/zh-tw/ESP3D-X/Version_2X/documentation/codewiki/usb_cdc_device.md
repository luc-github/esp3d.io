---
title: "USB CDC 裝置模組"
---

# USB CDC 裝置模組

## 模組目的與範圍

**USB CDC 裝置**模組讓 PC 透過開發板的原生 USB 連接埠與它溝通（僅限 ESP32-S2 / S3）。開發板是 USB **裝置**：PC 會看到兩個 CDC-ACM 序列埠。它與 [USB Serial](usb_serial.md) 模組相反，在該模組中開發板是 CNC 控制器 USB-序列晶片的 USB **主機**。

兩個層級：

| 層級 | 路徑 | 角色 |
|---|---|---|
| 驅動程式 | `hardware/drivers_usb_device/usb_cdc_device/` | TinyUSB（`espressif/esp_tinyusb ^1`）的唯一擁有者：安裝、描述子、兩個 CDC 介面、RX 回呼、底層讀取／寫入 |
| 用戶端 | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient`（`usbCdcDeviceClient`）：在 CDC #0 上、擁有自己任務的 `ESP3DClient` |

| CDC 連接埠 | 常數 | 使用對象 |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient`（本頁） |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | log 後端 5（`main/modules/log/usb_cdc/`，請見 [logging_backends](logging_backends.md)） |

此用戶端有兩種角色，由所選的 CNC 輸出用戶端決定：

| 角色 | 時機 | 行為 |
|---|---|---|
| **命令通道**（預設） | 輸出用戶端不是 `usb_cdc_device` | PC 終端機送出 ESP3D 命令與 G-code，在其保持連接埠開啟（DTR）期間，取得直接回覆以及 `all_clients` 廣播的監聽副本。與 telnet `socket_server` 用戶端相同的模式 |
| **CNC 連結** | `[ESP950]USB-CDC`（輸出用戶端 `usb_cdc_device`） | USB 主機端是機台那一側。與 `usb_serial` 用戶端相同的契約：每次連線送一次初始化命令、ping／不活動週期、連線狀態、每一行 G-code 都進佇列（不丟棄監聽副本）。主機必須拉起 DTR |

功能旗標：`ESP3D_USB_CDC_DEVICE_FEATURE`（來自根選項 `USB_CDC_DEVICE_SERVICE`）。目前使用它的開發板：[ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 與 [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)。

---

## 架構總覽

```mermaid
graph TD
    PC["PC：終端機或主機軟體\n兩個 CDC-ACM 連接埠"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["TinyUSB 任務\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\n僅複製"]
        RING["靜態串流緩衝區\n1 KB，僅 CDC #0"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\nRX / TX 佇列"]
    end

    LOG["log 後端 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\ngcode 主機"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"命令通道：目標 stream"| CMD
    CLIENT -->|"CNC 連結：目標 all_clients"| STREAM
    CMD -->|"回覆 + 監聽副本"| CLIENT
    STREAM -->|"G-code、CNC 連結角色"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## 目錄結構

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

## 驅動層（`usb_cdc_device.c`）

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

## 客戶端層（`ESP3DUsbCdcDeviceClient`）

### Lifecycle

| Caller | When | Call |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | after `esp3dXstream.begin()`, if the client is not started yet | setting `esp3d_usb_cdc_on` ON → `usbCdcDeviceClient.begin()`; OFF → `usb_cdc_device_init()` only (the log port CDC #1 keeps working). A failure does not fail the boot |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | output client is `usb_cdc_device` | `begin()` whatever `[ESP935]` says; `end()` when the output client changes |
| `[ESP935]ENABLE` | client not started | stores ON, then `begin()` |
| `[ESP935]CLOSE` | | `end()` after the answer is sent (so a terminal on the USB port itself receives it) |

`begin()`: `end()` first, `usb_cdc_device_init()`, RX queue limit 4096 bytes, RX / TX mutexes, then the task `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` from the board `tasks_def.h`: 4096 bytes, 5, core 0 on the 1.47" boards). Every failure path destroys what was created.

`end()`: stops the task loop, clears both queues, waits up to 1 s for the task to exit (force delete after that), then destroys the mutexes. A call from the client's own task (a command processed by the task itself) does not wait: the loop sees `_isRunning == false` and exits. The TinyUSB driver stays installed.

### 任務迴圈

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"已連線 != _session？"}
    SES -->|是| SC["sessionChanged()"]
    SES -->|否| READ
    SC --> READ["usb_cdc_device_read\n64 位元組，等待 10 ms"]
    READ --> OVR{"有新的溢位？"}
    OVR -->|是| LOST["警告 + esp3d_rx_buffer_lost()"]
    OVR -->|否| CON
    LOST --> CON{"已連線？"}
    CON -->|否| HD
    CON -->|是| LINE["組裝資料行\n推送至 RX 佇列"]
    LINE --> HD["handle()\n1 則 RX 訊息，最多 8 則 TX 訊息\nCNC 連線保活"]
    HD --> LOOP
```

### 行組裝（`readData()`）

- 靜態緩衝區 `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]`（在 1.47" 開發板上為 512）：RX 路徑中不做任何配置。
- 一行在 `\n` 或 `\r` 結束，或在緩衝區額滿時結束。單獨出現的結束字元（`\r\n` 的後半、空行）會被跳過。
- 沒有結束字元的不完整行，在閒置 1500 ms 後（`RX_FLUSH_TIME_OUT`）推送出去，與 telnet 的作法相同。
- **僅命令通道：**位於行**開頭**的即時字元（見 `esp3d_rx_is_line_start_realtime()`：`?` `!` `~` `0x18`、任何 ≥ `0x80` 的字元、目標清單）會立刻以單一位元組的即時＋高優先權訊息推送（繞過 gcode 主機佇列，見 `docs/architecture/esp3d_message_priority_system.md`）。在行中間時它仍視為資料（命令或密碼可能包含 `!` 或 `?`）。在 CNC 連結角色中，這些位元組是控制器輸出，絕不是命令。
- 命令僅在工作階段內（DTR 已拉起）才被接受。
- 驅動程式溢位（靜態環形緩衝區已滿，但 heap 可能仍足夠）屬於溢位模型的案例 B（[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）：`esp3d_rx_buffer_lost(usb_cdc_device)` 會清除該來源佇列中的命令；在 CNC 連結上會重設流量並讓串流停止（遺失的回覆可能是一個 `ok`）。

### RX 訊息路由（`pushMsgToRxQueue()`）

1. 在進行任何配置前先做低記憶體准入檢查（`rxAdmit()`）：被拒絕的行是刻意丟棄的。
2. 驗證（僅在 `ESP3D_AUTHENTICATION_FEATURE` 且未設定 `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` 時，且僅命令通道）：每一行都會經過 `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`。訪客只能送 ESP 命令；被拒絕的行會收到 `error: authentication required, use [ESP500] pwd=<password>`。權限等級會保留到連接埠關閉、`[ESP500]LOGOUT`（`logout()`）或密碼錯誤為止。
3. 訊息目標：命令通道用 `stream`；CNC 連結用 `all_clients`（像序列用戶端一樣廣播控制器輸出，讓 gcode 主機與主控台都能收到）。來源 `usb_cdc_device`，類型 `unique`。
4. RX 佇列已滿：先立刻處理較舊的訊息直到有空間，再重試一次；最後仍失敗則呼叫 `esp3d_rx_line_lost()`。

### TX 路徑

- `process(msg)`：
  - 針對在此連接埠上輸入的命令之回覆會立刻送出（`sendOwnAnswer()`），否則較長的回覆會造成佇列溢位；
  - **CNC 連結**：依優先權進佇列，絕不因長度而丟棄（gcode 主機的流量控制會限制數量）；佇列失敗時呼叫 `esp3d_tx_line_lost()`；
  - **命令通道、訪客**：只接收來源為 `command` 的回覆，沒有機台串流或其他監聽副本；
  - **命令通道**：當監聽副本會超過 TX 佇列上限時即丟棄（觀察者策略，與 telnet 相同），會計數並每秒最多回報一次（`USB CDC terminal too slow: N message(s) dropped`）。
- `writeTxMsg()`：`usb_cdc_device_write(CDC #0, ..., 100 ms)`。在 CNC 連結上，部分寫入（主機停止讀取、連接埠關閉）會呼叫 `esp3d_tx_line_lost()`：重設流量、讓串流停止，絕不會默默截斷 G-code 行。
- `esp3dCommands`（`main/core/esp3d_commands.cpp`）：當有終端機連線時，`all_clients` 廣播會複製給此用戶端，絕不會回傳給它的來源，且在 `usb_cdc_device` 作為 CNC 輸出時絕不複製（否則副本會以 G-code 的形式送到控制器）。

### 工作階段（`sessionChanged()`）

`usb_cdc_device_connected(CDC #0)` 狀態改變（DTR 拉起／放下、拔出、暫停）會開啟一個乾淨的工作階段：不完整行被丟棄，驗證狀態回到訪客。

| 角色 | 開啟連接埠時 | 關閉連接埠時 |
|---|---|---|
| 命令通道 | 歡迎文字**僅在開發版本**（`ESP3D_LOG`）出現：開啟連接埠的主機軟體不應收到非請求的文字 | 清空 TX 佇列 |
| CNC 連結 | 重設活動計時器、送出初始化命令、`connection_status` = `"C"`（控制器回覆初始化命令後 `server_status` 變成 `"C"`）。沒有歡迎文字 | 清空 TX 佇列，`connection_status` 與 `server_status` = `"?"` |

### CNC 連結保活（`handle()`，僅顯示版本）

與 `usb_serial` 用戶端相同的數值，因為 USB 主機可能在後端機台已停止運作時仍保持連接埠開啟：

| 常數 | 數值 | 動作 |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 秒未收到資料 | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 秒未收到資料（grblHAL 歸零週期：若歸零逾時設定更長則以其為準，`gcodeHostService.linkSilenceTimeoutMs()`） | `connection_status` 與 `server_status` = `"?"`，重新啟用初始化命令；下一次收到資料時再送出 |

`sendInitCommand()` 會將 `esp3dGcodeHandler.getInitCommand()` 直接寫入 TX 佇列（不經過 gcode 主機），每次連線執行一次；空的初始化指令會被跳過。

---

## 設定

| 項目 | 位置 | 值 / 規則 |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | 根目錄的 `CMakeLists.txt` | 預設為 `OFF`；在 1.47" 開發板變體中為 ON |
| 建置規則 | `cmake/sanity_check.cmake` | 僅限 ESP32-S2 / S3 目標；開發板必須自行啟用（`BOARD_USB_CDC_DEVICE_SUPPORTED`，USB 連接器接在原生 GPIO19/20 且這些接腳未被占用）；與 `USB_SERIAL_SERVICE` 互斥（主機與裝置共用同一個 OTG 控制器）；`ESP3D_LOG_BACKEND=5` 需要它 |
| sdkconfig | 開發板的 `sdkconfig.usb_cdc_device` | 在第一次設定時附加（欲切換請清空建置目錄）；`TINYUSB_CDC_COUNT=2`、CDC RX / TX 緩衝區 512、任務位於核心 0、次要主控台為 NONE |
| `esp3d_usb_cdc_on` | NVS 設定，預設為 `1`（ON） | 開機時啟用指令通道；`[ESP935]`，也可用 `[ESP400]` / `[ESP401]` 編輯 |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`、`_TASK_SIZE`、`_TASK_PRIORITY`、`_TASK_CORE` | 開發板的 `tasks_def.h` | 在 1.47" 開發板上為 512 / 4096 / 5 / 0 |

---

## 指令與狀態

| 指令 / 輸出 | 效果 |
|---|---|
| `[ESP935]` | 顯示 `ENABLED` / `DISABLED` 以及 `Connected` / `Not connected` |
| `[ESP935]ENABLE` | 儲存為 ON 並立即啟動用戶端 |
| `[ESP935]DISABLE` | 儲存為 OFF：從下次開機起用戶端保持停止（驅動程式仍會為記錄連接埠安裝） |
| `[ESP935]CLOSE` | 停止用戶端，直到下次開機或執行 `ENABLE` |
| `[ESP950]USB-CDC` | 選取 USB CDC 裝置作為 CNC 輸出用戶端 |
| `[ESP420]` | `usb_cdc`：`ON (connected)`、`ON (not connected)` 或 `OFF` |
| `[ESP500]LOGOUT` | 呼叫 `usbCdcDeviceClient.logout()` |
| mDNS TXT | `usb-cdc=enabled`（與 `usb` 相同的位置，請參見 [mdns](mdns.md)） |
| 小型 UI | 當沒有 WiFi / BT 連線作用中且已連接終端機時，遠端連線圖示顯示 **USB**（`ESP3DSmallUi`） |

指令參考請見 [esp3d_commands](esp3d_commands.md)。

---

## 設計備註

- **RX 路徑中不配置記憶體**：驅動程式環形緩衝區與行緩衝區皆為靜態；只有在通過低記憶體准入檢查之後，才會配置 `ESP3DMessage`。
- **寫入有上限**：即使終端機保持開啟連接埠卻不讀取，用戶端任務每則訊息的阻塞時間也不會超過 `TX_TIMEOUT_MS`（100 ms），且每次迴圈最多傳送 8 則 TX 訊息，讓 RX 能持續被處理。
- **1 KB 驅動程式環形緩衝區**：可容納數行手動輸入或貼上的指令。從 PC 大量串流 G-code 並非指令通道的目標。
- **全域驅動程式生命週期**：TinyUSB 只安裝一次並保持安裝狀態；`end()` 只會停止用戶端。

---

## 相關文件

- [Communication_Transports](Communication_Transports.md) — 所有傳輸方式、共用契約
- [usb_serial](usb_serial.md) — USB 主機（OTG）傳輸
- [logging_backends](logging_backends.md) — CDC #1 上的記錄後端 5
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md)、[esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — 使用它的開發板

## 設計文件（儲存庫）

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
