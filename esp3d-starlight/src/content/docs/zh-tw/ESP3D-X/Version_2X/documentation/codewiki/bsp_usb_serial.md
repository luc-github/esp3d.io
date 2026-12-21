---
title: "BSP USB 串列模組"
---

# BSP USB 串列模組

`bsp_usb_serial` 模組提供低階的 USB OTG 主機驅動程式，用於 Pibot CNC Pendant 韌體上的 USB 轉串列通訊。它執行於 ESP32-S3 內建的 USB OTG 週邊之上，負責初始化 USB 主機通訊堆疊、管理專屬的 FreeRTOS 事件任務，並註冊一組虛擬序列埠（VCP）驅動程式，涵蓋 CNC 控制器及其配件上最常見的 USB 轉串列轉接晶片組。

本模組位於 USB 串列傳輸堆疊的最底層。上層 — `ESP3DUsbSerialClient`（請參閱 [serial_transports.md](Communication_Transports.md)）— 在此驅動程式的基礎上，實作完整的連線生命週期、RX/TX 緩衝、鮑率協商，以及 GCode 主機整合。

---

## 架構總覽

```mermaid
graph TB
    subgraph HAL["硬體抽象層（bsp_usb_serial）"]
        direction TB
        PHY["USB OTG PHY\n（內部、主機模式）"]
        HOST["ESP-IDF USB Host Library\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n（FreeRTOS - usb_lib）"]
        CDC["CDC-ACM 主機驅動程式\ncdc_acm_host_install"]
        VCP_SVC["VCP 服務\nesp_usb::VCP"]

        subgraph BUILTIN["內建 VCP 驅動程式（ESP-IDF）"]
            FT["FT23x (FTDI)"]
            CP["CP210x (Silicon Labs)"]
            CH34["CH34x (WCH)"]
        end

        subgraph CUSTOM["自訂 VCP 驅動程式（專案）"]
            PL["PL2303 (Prolific)"]
            CH91["CH9102 (WCH)"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["應用層"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

---

## 模組元件

### 檔案結構

| File | Role |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | Host init/deinit, USB lib task, VCP driver registration |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | Custom VCP driver — WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | Custom VCP driver — Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | Custom VCP driver — STM32 native USB VCP |

---

## 核心函式

### `usb_serial.cpp` — 主機生命週期

#### `usb_serial_init()`

Initializes the internal USB OTG PHY in host mode then installs the ESP-IDF USB host library.

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

Must be called before `usb_serial_create_task()`. Returns `ESP_FAIL` if the host cannot be installed.

#### `usb_serial_create_task()`

Creates the `usb_lib` FreeRTOS task and performs full CDC+VCP stack bringup:

1. Pins the `usb_lib_task` to the configured core at `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`.
2. Calls `cdc_acm_host_install(NULL)`.
3. Registers all six VCP drivers (see [VCP Driver Registration](#vcp-驅動程式註冊) below).

Returns `ESP_FAIL` if the task cannot be created or CDC-ACM install fails.

#### `usb_lib_task(void *arg)`

Permanent FreeRTOS task (runs on `ESP3D_USB_LIB_TASK_CORE`). Calls `usb_host_lib_handle_events()` in a blocking loop — wrapped in `try/catch` to absorb spurious exceptions that can occur on device disconnect. Reacts to two event flags:

| Flag | Action |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Calls `usb_host_device_free_all()` |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Logs, continues (supports reconnection) |

#### `usb_serial_deinit()`

Tears down the stack in reverse order:

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **Note:** `usb_host_uninstall()` returns `ESP_ERR_INVALID_STATE` if a device is still connected; the error is logged but deinit continues.

#### `usb_serial_delete_task()`

Attempts `cdc_acm_host_uninstall()` first. If that fails, force-deletes the task handle and returns `ESP_OK` to allow the caller to proceed with teardown regardless.

---

### VCP 驅動程式註冊

All six drivers are registered during `usb_serial_create_task()` via the `esp_usb::VCP::register_driver<T>()` template:

```mermaid
graph LR
    REG["VCP 服務\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n(ESP-IDF 內建)"]
    REG --> CP["CP210x - Silicon Labs\n(ESP-IDF 內建)"]
    REG --> CH34["CH34x - WCH\n(ESP-IDF 內建)"]
    REG --> PL["PL2303 - Prolific\n(專案自訂)"]
    REG --> CH91["CH9102 - WCH\n(專案自訂)"]
    REG --> STM["STM32VCP - STMicroelectronics\n(專案自訂)"]
```

當上層呼叫 `VCP::open()` 時，服務會依序探測已註冊的驅動程式，並選取第一個 VID/PID 與所連接裝置相符的驅動程式。自訂驅動程式會在開啟時，將自己的 `line_coding_set` / `set_control_line_state`（以及選擇性的 `line_coding_get`）回呼函式，直接掛入 `cdc_acm_dev_hdl_t` 介面函式表中。

---

## 自訂 VCP 驅動程式細節

### CH9102（`usb_host_ch9102_vcp.c`）

目標為 WCH CH9102F 與 CH9102X 晶片組（VID `0x1A86`）。這些晶片使用的是廠商專屬的暫存器介面（`CMD_WRITE = 0x9A`），而非標準的 CDC 類別請求。

#### 支援的 PID（自動探測順序）

| PID | 變體 |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### 鮑率演算法

時脈除數公式會計算出一個 16 位元的暫存器值。時脈來源依區間選擇：

| 鮑率範圍 | 時脈來源 | 除數位元組 `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

特殊情況：921 600 bps → `(0xF3, 7)`，307 200 bps → `(0xD9, 7)`。

計算後的值會寫入暫存器 `0x1312`，並設定第 7 位元：`wValue = (factor << 8) | divisor | 0x80`。

#### 線路控制暫存器（LCR — `0x2518`）

| 位元欄位 | 意義 |
|---|---|
| `0x80` | 啟用 RX |
| `0x40` | 啟用 TX |
| `0x20` | Mark/Space 同位元選擇 |
| `0x10` | 偶同位元 |
| `0x08` | 啟用同位元 |
| `0x04` | 2 個停止位元 |
| `0x03/02/01/00` | 8/7/6/5 個資料位元 |

#### 數據機控制（`CMD_MODEM_OUT = 0xA4`）

DTR → 第 5 位元（`0x20`），RTS → 第 6 位元（`0x40`）。兩個訊號都在單一次廠商請求中寫入。

---

### PL2303（`usb_host_pl2303_vcp.c`）

目標為 Prolific PL2303 及其變體（VID `0x067B`）。

#### 支援的 PID（自動探測順序）

| PID 常數 | 變體 |
|---|---------|
| `PL2303_PID` | 標準型 |
| `PL2303_PID_HXD` | HXD 變體 |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### 鮑率

鮑率會拆分成廠商 `SET_LINE_CTL (0x20)` 請求中的 `wValue`（高 16 位元）與 `wIndex`（低 16 位元）欄位，符合 PL2303 HX Linux 驅動程式的通訊協定。

#### 線路控制

所有線路參數（資料位元、同位元、停止位元）都會編碼成一個 16 位元的值，並透過第二個 `SET_LINE_CTL` 請求寫入：

| 參數 | 編碼 |
|---|---|
| 資料位元 | 5→`0x00`、6→`0x01`、7→`0x02`、8→`0x03` |
| 同位元 | None/Odd/Even/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| 停止位元 | 1→`0x00`、2→`0x04` |

#### 數據機控制

DTR 與 RTS 使用各自獨立的廠商請求來設定／清除：

| 訊號 | 設定請求 | 清除請求 |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP（`usb_host_stm32_vcp.c`）

目標為設定成 USB VCP 的 STM32 微控制器（VID `0x0483`）。與 WCH 及 Prolific 晶片不同，STM32 韌體實作的是標準 CDC 類別請求 — 不需要任何廠商命令。

#### 支援的 PID（自動探測順序）

| PID 常數 | 開發板 |
|---|---------|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### 使用的 CDC 類別請求

| 函式 | CDC 請求 | 方向 |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | 類別、介面 OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | 類別、介面 IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | 位元圖：DTR=bit0、RTS=bit1 |

STM32VCP 是本模組中唯一也提供 `line_coding_get` 的驅動程式。

---

## 支援裝置總覽

| 晶片組 | 廠商 | VID | 驅動程式來源 | 備註 |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | ESP-IDF 內建 | 常見的 USB-UART 橋接器 |
| CP210x | Silicon Labs | `0x10C4` | ESP-IDF 內建 | 開發板上非常常見 |
| CH34x | WCH | `0x1A86` | ESP-IDF 內建 | CH340/CH341 系列 |
| PL2303 | Prolific | `0x067B` | 專案自訂 | PL2303、HXD、RSAQ2、DCU11 |
| CH9102F/X | WCH | `0x1A86` | 專案自訂 | 較新的 WCH 橋接器 |
| STM32 VCP | STMicroelectronics | `0x0483` | 專案自訂 | F1/F4/G0/H7/L4 開發板 |

---

## 初始化與卸載時序

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>（應用層）
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB 主機函式庫
    participant Task as usb_lib_task
    participant CDC as CDC-ACM 驅動程式
    participant VCP as VCP 服務

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - 主機模式
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: 註冊 FT23x、CP210x、CH34x
    Init->>VCP: 註冊 PL2303、CH9102、STM32VCP
    Init-->>App: ESP_OK

    loop USB 事件迴圈
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: 記錄並繼續（支援重新連線）
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## 裝置連線流程

```mermaid
sequenceDiagram
    participant Conn as 連線任務<br/>（esp3d_usb_serial_connection_task）
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP 服務
    participant Driver as 相符的 VCP 驅動程式<br/>（CH9102 / PL2303 / STM32 / …）
    participant CDC as CDC-ACM 主機

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: 掛載 intf_func 回呼函式\n(line_coding_set, set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice 控制代碼

    Client->>Driver: line_coding_set() - 鮑率 / 格式
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop RX 資料
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → 推入 RX 佇列
    end

    alt 裝置中斷連線事件
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## 相依性

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF 元件"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["應用層"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["記錄"]
        esp3d_log["esp3d_log\n核心平台"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### 外部相依套件

| 相依套件 | 來源 | 用途 |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | USB host 函式庫（安裝、事件迴圈、裝置管理） |
| `usb/cdc_acm_host.h` | ESP-IDF | CDC-ACM class host 驅動程式 |
| `esp_private/usb_phy.h` | ESP-IDF | 內部 USB OTG PHY 控制 |
| `esp_private/cdc_host_common.h` | ESP-IDF | 用於掛載 `intf_func` 的 `cdc_acm_dev_hdl_t` 內部結構 |
| `usb/vcp.hpp` + 各晶片標頭檔 | ESP-IDF | VCP 抽象層 + 內建的 FT23x、CP210x、CH34x |
| `freertos/task.h` | ESP-IDF | 工作建立、綁定核心、刪除 |
| `esp3d_log` | Core Platform | 結構化日誌（請參閱 [logging.md](esp3d_log.md)） |

---

## FreeRTOS 工作總覽

| 工作名稱 | 函式 | 堆疊 | 優先權 | 核心 |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

工作常數定義於 `usb_serial_def.h`。此工作會在 USB 序列服務的整個生命週期內持續執行，且不得被餓死，因為它驅動了所有 USB host 事件，包含裝置列舉與中斷連線。

---

## 設計備註

### `usb_lib_task` 中的例外處理

對 `usb_host_lib_handle_events()` 的呼叫被包在 `try/catch(...)` 之中。這是刻意為之：ESP-IDF 已知的問題可能在裝置熱抽離事件中產生虚假的 C++ 例外。捕捉這些例外可防止工作當掉，並保留重新連線的能力。

### 延遲中斷連線

當 `CDC_ACM_HOST_DEVICE_DISCONNECTED` 觸發時，`ESP3DUsbSerialClient::handle_event()` 並不會直接銷毀 `CdcAcmDevice`（該事件來自 USB host 工作的內容）。改為設定 `_connected = false` 與 `_disconnect_pending = true`。實際的裝置銷毀會延後到 `handle()` 或 `end()` 執行，因為它們持有 TX mutex，可以在不與阻塞式的 `tx_blocking()` 路徑產生競爭的情況下安全地釋放物件。

### PHY 擁有權

`usb_serial_init()` 透過 `usb_new_phy()` 取得內部 USB OTG PHY 的專屬擁有權，並向 `usb_host_install()` 傳入 `skip_phy_setup = true`，以防止 host 函式庫重新設定 PHY。該控制代碼儲存在模組私有的 `phy_hdl` 靜態變數中，且僅在 `usb_serial_deinit()` 中釋放。

### 自訂驅動程式掛載模式

三個專案自訂驅動程式共用相同的整合模式：

1. 使用各晶片專屬的 VID 與 PID，透過 `cdc_acm_host_open()` 開啟 CDC-ACM 裝置。
2. 取得原始的 `cdc_acm_dev_hdl_t`。
3. 以晶片專屬的實作覆寫 `intf_func.line_coding_set` 與 `intf_func.set_control_line_state`（STM32 還包含 `line_coding_get`）。

這意味著 CDC-ACM host 層的公開呼叫 `cdc_acm_host_line_coding_set()` 與 `cdc_acm_host_set_control_line_state()`，會透明地分派到正確的晶片協定，而上層完全不需要任何修改。

---

## 相關文件

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`：使用此驅動程式的應用層 USB 序列用戶端
- [bsp.md](bsp.md) — 完整的 BSP 模組總覽與同層驅動程式模組
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 決定使用哪種傳輸方式的開發板初始化順序
- [logging.md](esp3d_log.md) — `esp3d_log` / `esp3d_log_e` 巨集參考
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 跨傳輸方式的連線生命週期與狀態碼
