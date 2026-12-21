---
title: "FYSETC WiFi Pro — 開發板支援套件（BSP）"
---

# FYSETC WiFi Pro — 開發板支援套件（BSP）

## 簡介

`fysetc_wifi_pro_bsp` 模組是 **FYSETC WiFi Pro** 開發板的開發板支援套件（BSP）。與本專案中其他所有支援的開發板不同，FYSETC WiFi Pro 是一個**無頭（headless）WiFi + SD 橋接器**：它沒有顯示器、沒有觸控螢幕，也沒有實體輸入控制元件。它唯一的用途，就是透過 WiFi（WebUI、WebDAV、mDNS、SSDP）共用工具的 SD 卡槽，讓 CNC 工具機具備無線連線能力。

由於沒有顯示硬體，這個 BSP 是整個程式碼庫中最小的——`board_init()` 只是記錄開發板身分並回傳 `ESP_OK`。所有複雜性都集中在硬體引腳配置、SD 多工切換機制，以及以 WiFi 為主的 sdkconfig 調整上。

---

## 開發板總覽

| 屬性                | 值                                           |
|---------------------|----------------------------------------------|
| **MCU**             | ESP32（Xtensa LX6 雙核心，240 MHz）          |
| **Flash**           | 4 MB（DIO，80 MHz）                          |
| **PSRAM**           | 無                                           |
| **Display**         | 無                                           |
| **Touch**           | 無                                           |
| **Hardware input**  | 無（無按鈕、編碼器、電位器）                 |
| **Connectivity**    | WiFi（STA + 備援）、UART（主控台／序列埠）   |
| **Storage**         | 透過 SPI 的 SD 卡（與 CNC MCU 共用）         |
| **Default hostname**| `FYSETC-WIFI-PRO`                            |
| **Board identifier**| `FYSETC_WIFI_PRO`                            |
| **Version**         | v1.0                                         |

---

## 架構

### 系統脈絡

FYSETC WiFi Pro 位於 CNC 工具機與使用者的 WiFi 網路之間。它實體插入 CNC 工具機的 SD 卡座，並在自身與 CNC MCU 之間多工切換 SPI SD 匯流排。

```mermaid
graph TD
    subgraph WiFi["WiFi 網路"]
        Browser["瀏覽器 / WebUI"]
        WebDAVClient["WebDAV 用戶端"]
        Discovery["mDNS / SSDP 探索"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["WiFi 通訊堆疊 (STA)"]
        WebServer["HTTP / WebUI 伺服器"]
        WebDAVSvc["WebDAV 服務"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["SD 共用服務\n(SPI MUX)"]
        Serial["UART 序列埠"]
        BSP["BSP：board_init()"]
    end

    subgraph CNC["CNC 機台"]
        CNCMCU["CNC MCU\n(Marlin / grbl / FluidNC ...)"]
        SDCard["SD 卡"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|探索| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|透過 GPIO26 的 SPI MUX| SDCard
    CNCMCU -->|SPI CS| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### 模組架構

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h: 引腳\ntasks_def.h: 任務\nsd_def.h: SD 設定\nserial_def.h: UART 設定"]
    end

    subgraph Platform["核心平台"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["應用服務"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI 共用)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|記錄身分識別| esp3d_log
    board_init -->|傳回 ESP_OK| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|sd_def.h 設定| board_init
    SerialClient -->|serial_def.h 設定| board_init
```

---

## BSP 檔案結構

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## BSP 公開 API

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` 是 `ESP3DX::begin()` 會呼叫的唯一必要進入點。在此開發板上它刻意保持精簡：只記錄開發板名稱與版本，然後立即回傳 `ESP_OK`。沒有顯示器、LVGL、觸控或硬體控制子系統需要初始化。

> **為什麼如此精簡？**
> 本專案中的其他開發板都會在 `board_init()` 內初始化 LVGL、其顯示器驅動程式與觸控控制器。FYSETC WiFi Pro 沒有任何這類週邊裝置，因此除了識別用的記錄之外，此函式什麼也不做。所有真正的初始化都由應用層（`ESP3DX::begin()`）處理。

### 顯示器佔位函式（`#if ESP3D_DISPLAY_FEATURE`）

`board_init.h` 將 `get_lvgl_display()` 與 `get_lvgl_lock()` 佔位函式放在 `ESP3D_DISPLAY_FEATURE` 編譯旗標之後。此旗標在此開發板上永遠是 `OFF`（在 `board_config.cmake` 中強制設定），因此這些佔位函式永遠不會在正式版本中被編譯。

---

## 硬體設定（`board_config.h`）

### UART（主控台／序列 CNC 連線）

| 符號 | 數值 | 說明 |
|-------------------------|-----------------|-------------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1      | 傳送                      |
| `UART_RX_PIN`           | GPIO_NUM_3      | 接收                       |
| `UART_PORT_IDX`         | UART_NUM_0      | 硬體 UART 埠            |
| `UART_BAUD_RATE_BPS`    | 115200          | 預設鮑率             |
| `UART_RX_BUFFER_SIZE`   | 512 位元組       | 硬體 RX 環形緩衝區       |
| `UART_TX_BUFFER_SIZE`   | 0（未緩衝）  | 寫入為同步        |
| `UART_RX_FLUSH_TIMEOUT` | 1500 ms         | RX 閒置清除逾時         |

### SD 卡 SPI

| 符號 | 數值 | 說明 |
|-------------------------|--------------|---------------------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2   | SPI MISO（D0）                         |
| `SD_MOSI_PIN`           | GPIO_NUM_15  | SPI MOSI（CMD）                        |
| `SD_CLK_PIN`            | GPIO_NUM_14  | SPI 時鐘（CLK）                       |
| `SD_CS_PIN`             | GPIO_NUM_26  | SPI 晶片選取 / **MUX 選取線** |
| `SD_SPI_HOST_IDX`       | SPI2_HOST    | ESP-IDF SPI 主機                      |
| `SD_SPI_FREQ_HZ`        | 20 MHz       | SPI 時鐘頻率                   |
| `SD_MAX_TRANSFER_SIZE`  | 4096 位元組   | DMA 傳輸上限                    |
| `SD_ALLOCATION_SIZE`    | 4096 位元組   | FatFS 叢集配置單位         |

### SD 共用匯流排（MUX）

FYSETC WiFi Pro 使用**軟體多工**方式，讓 ESP32 與 CNC MCU 共用 SD 卡。沒有獨立的 MUX 積體電路——CS 線本身即擔任匯流排仲裁者。

| 符號 | 數值 | 說明 |
|------------------------------|-------------|----------------------------------------------------|
| `SD_SHARED_MUX_PIN`          | GPIO_NUM_26 | 與 CS 相同——驅動 MUX 選取                     |
| `SD_SHARED_MUX_ESP_VALUE`    | LOW (0)     | ESP32 擁有 SD 匯流排                              |
| `SD_SHARED_MUX_IDLE_VALUE`   | HIGH (1)    | CNC MCU 擁有 SD 匯流排（ESP32 處於閒置）              |
| `SD_SHARED_SWITCH_DELAY_MS`  | 10 ms       | MUX 切換後的穩定延遲                    |
| `SD_WATCHDOG_MS`             | 300 000 ms  | 強制釋放前的最大持有時間                |
| `SD_CS_SENSE_PIN`            | GPIO_NUM_32 | 偵測 CNC MCU 的 CS 動作——LOW 表示 MCU 忙碌 |
| `SD_CS_SENSE_ACTIVE_VALUE`   | LOW (0)     | 表示 MCU 正在主動驅動 SD CS 線   |
| `SD_POWER_PIN`               | GPIO_NUM_27 | SD 卡電源控制                              |
| `SD_POWER_ACTIVE_VALUE`      | LOW (0)     | LOW = SD 已通電                                |
| `SD_SHARED_D1_PIN`           | GPIO_NUM_4  | SDIO D1 隔離（MCU 擁有匯流排時為 INPUT_PULLUP） |
| `SD_SHARED_D2_PIN`           | GPIO_NUM_12 | SDIO D2 隔離（MCU 擁有匯流排時為 INPUT_PULLUP） |

> 完整的共用 SD 仲裁狀態機與擁有權通訊協定，請參見 [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## SD 共用匯流排——資料流

```mermaid
sequenceDiagram
    participant ESP as ESP32（WiFi Pro）
    participant MUX as GPIO26（CS / MUX）
    participant SENSE as GPIO32（CS 感測）
    participant SD as SD 卡
    participant MCU as CNC MCU

    Note over ESP,MCU: 閒置狀態：MCU 持有匯流排（GPIO26 為 HIGH）

    MCU->>MUX: 將 CS 設為 LOW（啟動 SPI 傳輸）
    SENSE-->>ESP: GPIO32 變為 LOW，ESP 偵測到 MCU 忙碌
    MCU->>SD: SPI 傳輸（讀取 / 寫入）
    MCU->>MUX: 放開 CS 至 HIGH（傳輸完成）
    SENSE-->>ESP: GPIO32 變為 HIGH，匯流排已釋放

    ESP->>MUX: 將 GPIO26 設為 LOW（ESP 取得匯流排）
    ESP->>SD: SPI 交易（WebDAV 讀取／寫入）
    ESP->>MUX: 設定 GPIO26 為 HIGH（釋放匯流排）

    Note over MCU: MCU 可能隨時重新取回匯流排
```

---

## 與顯示器開發板的比較

與專案中其他所有開發板相比，此 BSP 是刻意大幅精簡的。下表將它與典型的顯示器開發板（例如 `pibot_pendant_v1_0_bsp`）進行比較：

| BSP 功能                         | FYSETC WiFi Pro | 顯示器開發板（典型）         |
|----------------------------------|:---------------:|:------------------------:|
| `board_init()`                   | ✓               | ✓                        |
| `init_lvgl()`                    | —               | ✓                        |
| `lvgl_flush_cb()`                | —               | ✓                        |
| `notify_lvgl_flush_ready()`      | —               | ✓（SPI 顯示器開發板）    |
| `disp_on_vsync_event()`          | —               | ✓（RGB 顯示器開發板）    |
| `increase_lvgl_tick()`           | —               | ✓                        |
| `init_touch_controller()`        | —               | ✓                        |
| `touch_read_cb()`                | —               | ✓                        |
| `button_read_cb()`               | —               | ✓（僅 pibot）            |
| `encoder_read_cb()`              | —               | ✓（僅 pibot）            |
| `potentiometer_read_cb()`        | —               | ✓（僅 pibot）            |
| `control_event_t`                | —               | ✓                        |
| `control_events_init()`          | —               | ✓                        |
| SD 卡（SPI、共用 MUX）           | ✓               | 選配（部分開發板）        |
| 出廠應用程式                     | —               | ✓（多數開發板）           |
| 自訂 bootloader                  | —               | ✓（pibot、cam 開發板）   |
| `TFT_UI_SERVICE`                 | OFF（強制）     | ON                       |
| `TFT_TOUCH_SERVICE`              | OFF（強制）     | ON                       |
| `BUZZER_SERVICE`                 | OFF（強制）     | 選配                     |
| `WIFI_SERVICE`                   | ON              | 選配                     |

UI 系統、LVGL 任務與顯示驅動程式的文件**不適用**於此開發板。這些系統的說明請參見 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 與 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 建置系統

### CMake 開發板選擇（`board_config.cmake`）

當傳遞 `FYSETC_WIFI_PRO=ON` 給 CMake 時：

- 目標鎖定為 `esp32`。
- `MEMORY_4_MB=ON` 為**必要**——任何其他記憶體大小都會觸發 CMake 致命錯誤。
- `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 與 `BUZZER_SERVICE` 會**強制設為 OFF**。
- `SD_CARD_SERVICE` 與 `SD_SHARED_SERVICE` 會**強制設為 ON**。
- 所有硬體輸入旗標（`HARDWARE_BUTTONS`、`HARDWARE_ENCODER`、`HARDWARE_SWITCH`、`HARDWARE_POTENTIOMETER`）皆設為 OFF。
- 編譯期定義：`-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`、`-DESP3D_FALLBACK_MODE="1"`。

### IDF 元件（`components/bsp/CMakeLists.txt`）

BSP 元件的相依性極少——沒有顯示驅動程式、沒有 LVGL、沒有觸控函式庫：

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### 建置變體（`build_scripts/variants.py`）

此開發板**只有一個生產用變體**，**沒有工廠用變體**：

| 變體名稱           | 說明                                                                       |
|--------------------|----------------------------------------------------------------------------|
| `4mb_wifi_generic` | 完整 WiFi 橋接：Serial + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA   |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**在 `4mb_wifi_generic` 中啟用的功能：**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** 表示韌體不會解析 CNC 專屬的回應（沒有位置追蹤、沒有 GCode host 狀態機）。開發板純粹作為一個具備 WebUI 的被動式 WiFi SD 橋接器。何時會啟用 CNC 韌體目標，請參見 [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。

### 建置

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

---

## 分割表（Partition Layout）

4 MB 快閃記憶體使用自訂的分割表。bootloader 已延伸為 48 KB（分割表從偏移位址 `0xC000` 開始），以容納 IDF 5.x 的 bootloader 大小：

| Name      | Type | SubType | Offset    | Size    | Purpose                        |
|-----------|------|---------|-----------|---------|--------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | ESP3D 設定（NVS）              |
| otadata   | data | ota     | 0x010000  | 8 KB    | OTA 槽位選擇                   |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | 主應用程式                     |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI ＋ 設定檔（SPIFFS）      |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **重要：** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` 必須在 sdkconfig 中設定。它已在 `sdkconfig.4mb.wifi` 中預先設定好，並會在全新建置時自動套用。

---

## FreeRTOS 任務配置

> **沒有 LVGL 任務。** 此開發板不執行任何 UI 任務。兩個核心都完全可用於網路與資料處理。

| 任務                          | 堆疊     | 核心 | 優先權 | 設定符號群組              |
|-------------------------------|----------|------|----------|---------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0        | `NETWORK_*`               |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10       | `UART_*`                  |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5        | `ESP3D_SOCKET_*`          |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5        | `ESP3D_SOCKET_CLIENT_*`   |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5        | `ESP3D_RENDERING_*`       |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14       | `ESP3D_GCODE_HOST_*`      |
| `streamTask`                  | 8 192 B  | 1    | 0        | `STREAM_*`                |
| httpd（IDF 內部）             | 8 192 B  | 任意 | —        | `ESP3D_HTTP_STACK_SIZE`   |
| wifi_scan / server_scan       | 4 096 B  | 任意 | idle+1   | 暫時性、未綁定核心        |

```mermaid
graph LR
    subgraph Core0["核心 0：網路"]
        N["networkTask\npri=0, 4 KB"]
        U["serial_rx_task\npri=10, 4 KB"]
        S["socket_rx_task\npri=5, 4 KB"]
        SC["socket_client_rx\npri=5, 8 KB"]
    end
    subgraph Core1["核心 1：資料處理"]
        R["rendering_rx_task\npri=5, 4 KB"]
        G["gcode_host_task\npri=14, 4 KB"]
        ST["streamTask\npri=0, 8 KB"]
    end
    subgraph Unpinned["未綁定（暫時性）"]
        W["wifi_scan\n4 KB, idle+1"]
        SS["server_scan\n4 KB, idle+1"]
    end
```

串流區塊大小會依 PSRAM 容量而調整。由於此開發板沒有 PSRAM，`STREAM_CHUNK_SIZE` 為 1024 位元組（請參閱 `tasks_def.h`）。

---

## sdkconfig 重點（`sdkconfig.4mb.wifi`）

| Setting                                | Value   | Rationale                                        |
|----------------------------------------|---------|--------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`           | 4MB     | 開發板限制                                       |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`  | y       | 追求輸送量所需的最高 CPU 頻率                    |
| `CONFIG_PARTITION_TABLE_OFFSET`        | 0xC000  | 容納 48 KB 的 bootloader                         |
| `CONFIG_SPIRAM`（未設定）              | —       | 此開發板沒有 PSRAM                               |
| `CONFIG_FATFS_LFN_STACK`              | y       | 支援長檔名且不需堆積配置                         |
| `CONFIG_FATFS_SECTOR_4096`            | y       | 現代 SD 卡的磁區大小                             |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`        | 1024    | WebUI 需要較大的請求標頭                         |
| `CONFIG_HTTPD_WS_SUPPORT`             | y       | httpd 中的 WebSocket 支援                        |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM`| 5       | 靜態 WiFi 緩衝區——減少堆積碎片                   |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`    | y       | 靜態 TX 緩衝區                                   |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`       | y       | SD SPI ISR 可在 WiFi 快取壓力下正常運作          |
| `CONFIG_UART_ISR_IN_IRAM`             | y       | UART ISR 可在 flash 快取未命中時正常運作         |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`      | y       | 捕捉 `std::bad_alloc` 所需                       |
| `CONFIG_ESP_GDBSTUB_ENABLED`          | y       | GDB 遠端除錯支援                                 |

關於靜態 WiFi 緩衝區對堆積碎片的影響，請參閱 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## SD 共用服務設定（`sd_def.h`）

`sd_def.h` 標頭檔定義了 `esp3dSdConfig` 結構，供 `ESP3DSD::begin()` 使用：

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

共用 SD 仲裁邏輯（`GPIO32` 上的 CS 偵測、`GPIO27` 上的電源控制、`GPIO4`/`GPIO12` 上的 D1/D2 隔離）由 BSP 之上的 SD Shared Service 層處理。BSP 不會直接呼叫任何仲裁函式。完整的擁有權協定請參見 [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## Flash 參數（`flash_params.json`）

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

`build_one.py` 在呼叫 `esptool.py` 時會使用此設定。這顆經典款 ESP32 必須使用 DIO 模式（而非 ESP32-S3 所使用的 QIO）。

---

## 初始化流程

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log：FYSETC WiFi Pro v1.0\n無頭模式 WiFi+SD 主機板"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nNVS 初始化"]
    F --> G["ESP3DValues::begin()\n可觀察系統初始化"]
    G --> H["ESP3DNetwork::begin()\nWiFi STA 啟動"]
    H --> I["網路服務啟動\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 用於 CNC 序列連結"]
```

BSP 的職責到步驟 E 為止，之後的一切都由應用核心（`ESP3DX`）驅動。這是刻意如此的設計：無螢幕開發板沒有需要設置的顯示硬體，而所有其他服務（SD、UART、WiFi）都會依據 BSP 標頭檔中定義的設定結構體自行完成初始化。

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | ESP32 與 CNC 主控制器之間的 SD 匯流排仲裁協定 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性、WiFi/CNC 傳輸使用模型 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 完整的硬體／連線／服務 x SKU 矩陣 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積區碎片、WiFi RAM 預算、靜態緩衝區策略 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 如何新增或修改開發板 BSP |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸生命週期與連線狀態系統 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode 主機（在 TARGET_FW_NONE 模式下未啟用） |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 顯示驅動程式架構（不適用於此開發板） |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI 畫面系統（不適用於此開發板） |
