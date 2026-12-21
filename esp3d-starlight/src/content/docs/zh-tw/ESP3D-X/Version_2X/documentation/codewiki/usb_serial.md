---
title: "USB 序列模組"
---

# USB 序列模組

`usb_serial` 模組為 Pibot CNC Pendant 韌體提供低階的 USB OTG 主機模式序列通訊。它以主機模式初始化 ESP32-S3 內建的 USB OTG 週邊，安裝 ESP-IDF 的 USB Host 函式庫與 CDC-ACM 主機驅動程式，並註冊一系列虛擬序列埠（Virtual COM Port，VCP）晶片驅動程式，這些驅動程式加起來涵蓋了 CNC 控制板上最常見的 USB 轉序列轉接器。它實作於 `hardware/drivers_usb_otg/usb_serial/`，並由應用層的 [`ESP3DUsbSerialClient`](Communication_Transports.md) 使用，該元件負責緩衝、重新連線以及 GCode 管線整合。

---

## 模組目的與範圍

| 關注事項 | 擁有者 |
|---|---|
| USB PHY 初始化（主機模式） | 本模組 |
| USB Host 函式庫生命週期 | 本模組 |
| CDC-ACM 主機驅動程式安裝 | 本模組 |
| VCP 驅動程式註冊（6 種晶片組） | 本模組 |
| USB 主機事件迴圈（`usb_lib_task`） | 本模組 |
| 裝置開啟／鮑率／控制線協商 | 本模組（VCP 驅動程式） |
| 連線輪詢、RX 緩衝、GCode 管線 | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| 開發板層級引腳定義與 BSP 整合 | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## 架構總覽

```mermaid
graph TB
    subgraph AppLayer["應用層"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["USB 序列硬體驅動程式（此模組）\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - USB 主機事件迴圈"]
        CDC["CDC-ACM 主機驅動程式\ncdc_acm_host_install()"]
        VCPSVC["VCP 服務\nesp_usb::VCP"]

        subgraph BUILTIN["內建 VCP 驅動程式（ESP-IDF）"]
            FT["FT23x\n（FTDI）"]
            CP["CP210x\n（Silicon Labs）"]
            CH34["CH34x\n（WCH）"]
        end

        subgraph CUSTOM["自訂 VCP 驅動程式（專案）"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["ESP-IDF USB 堆疊"]
        PHY["USB OTG PHY\n(內部、主機模式)"]
        HOSTLIB["usb_host 函式庫"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## 目錄結構

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> FT23x、CP210x 與 CH34x 由 ESP-IDF `usb_host` 元件內建的 VCP 驅動程式處理。這些晶片體不需要自訂的 `.c` 檔案。

---

## 元件關係

```mermaid
graph LR
    subgraph BSP["硬體抽象層"]
        BSP_USB["bsp_usb_serial\n（BSP 元件群組）"]
    end

    subgraph MOD["usb_serial 模組"]
        CORE["usb_serial.cpp\n（初始化 / 任務 / 註冊）"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["通訊傳輸"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["CNC 協定與 GCode 引擎"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## 核心函式

### `usb_serial_init()`

初始化 USB host 堆疊。必須在任何 VCP 裝置被打開之前呼叫一次。

```c
esp_err_t usb_serial_init();
```

內部順序：
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

PHY 控制代碼存放在模組私有的 `phy_hdl` 靜態變數中；`skip_phy_setup = true` 可防止 host 函式庫重新設定已初始化完成的 PHY。

---

### `usb_serial_create_task()`

建立 `usb_lib` 的 FreeRTOS 任務，並完成堆疊的啟動作業。

```c
esp_err_t usb_serial_create_task();
```

執行的步驟：
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — 綁定至 `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. 六次 `VCP::register_driver<T>()` 呼叫（依序為：FT23x、CP210x、CH34x、PL2303、CH9102、STM32VCP）

若工作無法建立，或 CDC-ACM 安裝失敗，則回傳 `ESP_FAIL`。

---

### `usb_lib_task(void *arg)`

永久性的 FreeRTOS 工作。阻塞於 `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)`，並回應函式庫事件：

| 事件旗標 | 動作 |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | 呼叫 `usb_host_device_free_all()`，在沒有任何用戶端持有已開啟的控制代碼時釋放裝置記憶體 |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | 記錄該事件；並繼續迴圈，以支援不需重新開機的热重新連線 |

`usb_host_lib_handle_events()` 呼叫被包在 `try/catch(...)` 區塊中，以吸收 IDF USB 堆疊在某些熱拔出競態條件下所產生的非預期 C++ 例外。捕捉此例外可防止工作當掉，並保留重新連線的能力。

---

### `usb_serial_deinit()`

以相反順序拆除整個 USB 堆疊：

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

會先嘗試 `cdc_acm_host_uninstall()`。若失敗（例如裝置仍處於作用中狀態），則會強制刪除任務控制代碼並回傳 `ESP_OK`，讓呼叫端能繼續進行解除安裝程序。

---

## 初始化順序

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB 主機函式庫
    participant CDC as CDC-ACM 驅動程式
    participant VCP as VCP 服務

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [主機模式]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop USB 主機事件迴圈 (usb_lib_task)
        Host-->>Mod: event_flags
        alt 無用戶端
            Mod->>Host: usb_host_device_free_all()
        else 全部閒置
            Mod->>Mod: 記錄並繼續
        end
    end
```

---

## VCP 驅動程式介面

每個 VCP 驅動程式在成功呼叫 `cdc_acm_host_open()` 之後，會透過覆寫 `cdc_acm_dev_hdl_t` 控制代碼上的三個函式指標，接入 CDC-ACM 架構：

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

這種 hook 模式意味著上層對 `cdc_acm_host_line_coding_set()` 與 `cdc_acm_host_set_control_line_state()` 的呼叫，會透明地分派到正確的晶片專屬通訊協定，而無需在 `ESP3DUsbSerialClient` 中做任何修改。

### VCP 開啟流程（共同模式）

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"pid == PID_AUTO?"}
    LOOP["走訪 supported_pids[]\n對每個項目呼叫 cdc_acm_host_open()"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"ESP_OK?"}
    HOOK["寫入 intf_func 回呼：\nline_coding_set\nset_control_line_state\n[line_coding_get - 僅限 STM32]"]
    RET_OK["回傳 ESP_OK + handle"]
    RET_FAIL["回傳 ESP_ERR_NOT_FOUND"]

    OPEN --> AUTO
    AUTO -->|是| LOOP
    AUTO -->|否| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|是| HOOK --> RET_OK
    OK -->|否 - 所有 PID 都已用盡| RET_FAIL
```

---

## 自訂 VCP 驅動程式

### CH9102（WCH CH9102F / CH9102X）

**檔案：** `ch9102/usb_host_ch9102_vcp.c`  
**VID：** `0x1A86` | **自動偵測 PID：** `CH9102F_PID`、`CH9102X_PID`

使用針對暫存器介面的廠商專屬請求（`CMD_WRITE = 0x9A`），而非標準的 CDC 類別請求。

#### 鮑率編碼

依鮑率區間選出時脈前置分頻器 `b`，再以四捨五入取最接近整數的方式計算出 8 位元因子 `a`：

| 鮑率範圍 | 時脈來源 | 前置分頻器 `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

兩種寫死的特殊情況：`921 600 bps → (0xF3, 7)`、`307 200 bps → (0xD9, 7)`。

結果透過 `CH9102_CMD_WRITE` 廠商請求，以 `(factor << 8) | divisor | 0x80` 的形式寫入暫存器 `0x1312`。

#### 線路控制暫存器（`0x2518`）

| 位元 | 意義 |
|---|---|
| `0x80` | 啟用 RX |
| `0x40` | 啟用 TX |
| `0x20` | 標記／空白同位檢查選擇 |
| `0x10` | 偶數同位檢查 |
| `0x08` | 啟用同位檢查 |
| `0x04` | 2 個停止位元（清除時為 1 個停止位元） |
| `0x03/02/01/00` | 8/7/6/5 個資料位元 |

#### 數據機控制

`CMD_MODEM_OUT (0xA4)` — DTR → bit 5（`0x20`），RTS → bit 6（`0x40`）。兩者皆在同一個廠商請求中寫入。

---

### PL2303（Prolific PL2303 系列）

**檔案：** `pl2303/usb_host_pl2303_vcp.c`  
**VID：** `0x067B` | **自動偵測 PID：** `PL2303_PID`、`PL2303_PID_HXD`、`PL2303_PID_RSAQ2`、`PL2303_PID_DCU11`

使用與 Linux PL2303 HX 驅動程式通訊協定一致的廠商類別請求（請求類型 `0x40`）。

#### 鮑率

32 位元鮑率被拆到廠商 `SET_LINE_CTL (0x20)` 請求的兩個欄位中：
- `wValue` = 鮑率的高 16 位元
- `wIndex` = 鮑率的低 16 位元

#### 線路控制字

資料位元、同位檢查與停止位元以 OR 組合成一個 16 位元值，並透過第二個 `SET_LINE_CTL` 請求寫入：

| 參數 | 數值編碼 |
|---|---|
| 資料位元 | 5→`0x00`、6→`0x01`、7→`0x02`、8→`0x03` |
| 同位檢查 | 無／奇數／偶數／標記／空白 → `0x00/0x08/0x18/0x28/0x38` |
| 停止位元 | 1→`0x00`、2→`0x04` |

#### 數據機控制

DTR 與 RTS 分別由四個獨立的廠商寫入請求來設定與清除：

| 訊號 | 設定 | 清除 |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP（STMicroelectronics）

**檔案：** `stm32/usb_host_stm32_vcp.c`  
**VID：** `0x0483` | **自動偵測 PID：** F4 Discovery、F1 Bluepill、G0/H7/L4 Nucleo

啟用 USB VCP 週邊功能的 STM32 韌體呈現為標準 CDC 裝置。所有控制皆使用 `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE` — 沒有廠商命令。

| 功能 | CDC 請求 | 方向 |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | 類別、介面 OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | 類別、介面 IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | 位元圖：DTR = bit 0、RTS = bit 1 |

> STM32VCP 是**本模組中唯一實作 `line_coding_get` 的驅動程式**，讓主機可以讀回裝置的即時組態。

---

## 支援的晶片組總覽

| 晶片組 | 供應商 | VID | 驅動程式來源 | 自動偵測 PID |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | ESP-IDF 內建 | 是 |
| CP210x | Silicon Labs | `0x10C4` | ESP-IDF 內建 | 是 |
| CH34x | WCH | `0x1A86` | ESP-IDF 內建 | 是 |
| PL2303 | Prolific | `0x067B` | 專案自訂 | PL2303、HXD、RSAQ2、DCU11 |
| CH9102F/X | WCH | `0x1A86` | 專案自訂 | CH9102F、CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | 專案自訂 | F1/F4/G0/H7/L4 開發板 |

---

## 裝置連線資料流

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP 服務
    participant Driver as 已匹配的 VCP 驅動程式
    participant CDC as CDC-ACM 主機

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice 控制代碼 _vcp_ptr

    Client->>Driver: line_coding_set() - 鮑率／資料位元／同位檢查／停止位元
    Client->>Driver: set_control_line_state() - DTR=true，RTS=true
    Client->>Client: sendInitCommand()

    loop RX 資料接收
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → 推入 RX 佇列 → GCode 主機
    end

    alt 熱中斷連線
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: 於 handle() / end() 中延遲拆除\n以避免與 tx_blocking() 產生競態
    end
```

---

## FreeRTOS 任務總覽

| 任務名稱 | 功能 | 堆疊常數 | 優先權常數 | 核心常數 |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

這三個常數都定義於 `usb_serial_def.h`。此任務會在 USB 序列服務的整個生命週期內執行。它不可被餓死——一旦被阻塞，就會延遲裝置列舉、連線中斷偵測與資源清理。

如需並行任務拓撲的完整檢視，請參閱 [通訊傳輸](Communication_Transports.md)。

---

## 相依性圖

```mermaid
graph TD
    subgraph This["usb_serial（硬體驅動程式）"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF 元件"]
        usb_host["usb/usb_host.h\n（安裝／解除安裝／事件）"]
        cdc_acm["usb/cdc_acm_host.h\n（安裝／開啟／傳送）"]
        usb_phy["esp_private/usb_phy.h\n（PHY 控制）"]
        cdc_common["esp_private/cdc_host_common.h\n（intf_func 鉤子）"]
        usb_types["usb/usb_types_ch9.h\n（請求類型遮罩）"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["應用程式"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["日誌記錄"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### 主要外部相依性

| 標頭檔 | ESP-IDF 元件 | 用途 |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | 主機函式庫安裝、事件分派、裝置釋放 |
| `usb/cdc_acm_host.h` | `usb_host` | CDC-ACM 類別驅動程式、自訂要求 API |
| `esp_private/usb_phy.h` | `usb_host` | 內部 OTG PHY 生命週期 |
| `esp_private/cdc_host_common.h` | `usb_host` | 供 `intf_func` 掛鉤使用的 `cdc_acm_dev_hdl_t` 內部實作 |
| `usb/vcp.hpp` + 晶片標頭檔 | `usb_host` | VCP 服務登錄 + FT23x / CP210x / CH34x 驅動程式 |
| `freertos/task.h` | FreeRTOS | 工作建立、綁定、刪除 |
| `esp3d_log` | `esp3d_log` 元件 | 結構化記錄 — 請參閱 [logging](esp3d_log.md) |

---

## a14 變更（`main/modules/usb_serial/`）

- **自身回覆立即傳送。** 收到的訊息會經過 `processRxMsg()`，而 `process()` 會先呼叫 `sendOwnAnswer()`：針對在此連線收到的指令所做出的長回覆（`[ESP400]`、`[ESP0]`、`[ESP740]`…）會一次寫出，而不是讓 TX 佇列溢位。傳輸層的寫入已抽離為 `writeTxMsg()`，與 `handle()` 的 TX 排空共用。
- **低記憶體准入與遺失行。** 每一行收到的資料會先經過 `rxAdmit()`（被拒絕的行會刻意丢弃）；配置失敗會呼叫 `esp3d_rx_line_lost()`，而未傳送給 CNC 的行會呼叫 `esp3d_tx_line_lost()`（其 `ok` 永遠不會回來，S21）。請參閱 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。
- 超過傳輸緩衝區（`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`）大小的訊息會以區塊方式傳送；寫入作業在擁有 TX 路徑的工作上執行（`handle()` 或直接回覆路徑）。
- 主機端（此 OTG client）與裝置端（新的 USB CDC 裝置 client）共用一個 OTG 控制器，兩者在建置時互斥；請參閱 [Communication_Transports.md](Communication_Transports.md)。

---

## 設計備註

### `usb_lib_task` 中的例外處理

`usb_host_lib_handle_events()` 的呼叫刻意包在 `try/catch(...)` 中。ESP-IDF USB 堆疊有一個已知的問題，會在裝置熱拔除時拋出非預期的 C++ 例外。吸收這些例外可讓工作存活下來以便重新連線，而不需要重新啟動韌體。

### 延後銷毀中斷連線

當 `CDC_ACM_HOST_DEVICE_DISCONNECTED` 觸發時，事件會送達 USB 主機工作的內容 — 而不是擁有 TX 互斥鎖的應用程式工作。因此 `handle_event()` 只會設定 `_connected = false` 與 `_disconnect_pending = true`。`CdcAcmDevice` 的解構子之後會在持有 `_tx_mutex` 的 `handle()` 或 `end()` 中被呼叫，避免與進行中的 `tx_blocking()` 呼叫產生競態。

### PHY 擁有權

`usb_serial_init()` 透過 `usb_new_phy()` 取得內部 OTG PHY 的專屬擁有權。該控制代碼會存放在模組私有的 `phy_hdl` 靜態變數中，並直到 `usb_serial_deinit()` 才會釋放。呼叫 `usb_host_install()` 時傳入 `skip_phy_setup = true`，可確保主機函式庫不會重新設定已初始化過的 PHY。

### 單一實體限制

`usb_host_install()` 在 ESP-IDF 中是全域單例。若未先呼叫 `usb_serial_deinit()` 就第二次呼叫 `usb_serial_init()`，會傳回 `ESP_ERR_INVALID_STATE`。此模組沒有防範機制；呼叫端須負責正確的生命週期管理。

---

## 建置時啟用

USB 序列驅動程式會透過功能旗標系統有條件地編譯（請參閱 [`Build Toolchain`](Build_and_Development_Tools.md)）。控制選項通常是開發板的 `CMakeLists.txt` 中的 `USB_SERIAL_SERVICE`。

**平台限制：** USB OTG 主機模式需要 ESP32-S3 內建的 OTG PHY。原版 ESP32 並不提供。在不支援的開發板上啟用此功能，會導致開機時 PHY 初始化失敗。

**與藍牙互斥：** 在沒有 PSRAM 的版本上，由於 RAM 壓力，USB 主機堆疊與藍牙堆疊無法共存。`cmake/sanity_check.cmake` 會在建置時強制執行此互斥（完整的限制矩陣請參閱 [`Hardware Abstraction Layer`](bsp.md)）。

---

## 相關文件

- [bsp_usb_serial.md](bsp_usb_serial.md) — 此模組在 BSP 層的元件群組視圖（同層驅動程式、開發板初始化鉤子）
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`：取用此驅動程式的應用程式層；涵蓋連線工作、RX/TX 緩衝、初始化指令序列，以及 ping 保活
- [bsp.md](bsp.md) — 完整的硬體抽象層總覽與同層驅動程式群組
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 開發板初始化序列與傳輸層選擇
- [logging.md](esp3d_log.md) — 本模組各處使用的 `esp3d_log` / `esp3d_log_e` 巨集慣例


## 設計文件（儲存庫）

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
