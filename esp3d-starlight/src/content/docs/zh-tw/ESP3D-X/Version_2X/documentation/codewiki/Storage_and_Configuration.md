---
title: "儲存與設定模組"
---

# 儲存與設定模組

## 目的

`Storage_&_Configuration` 模組（`main/modules/`）提供統一且記憶體安全的存取介面，用於存取 ESP32 手持控制器上所有永久儲存裝置與設定資料。它將內部快閃記憶體與 SD 卡檔案系統抽象化在單一類 POSIX API 之後，在開機期間處理所有來自 SD 卡的韌體與資源更新作業，解析 INI 風格的設定檔，並管理選擇性的感測器硬體輪詢。其他所有會讀寫檔案的模組——HTTP 處理常式、GCode host、更新畫面、翻譯服務——都必須經過這一层。

---

## 架構總覽

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP 處理常式]
        CMD[ESP 指令\n720 / 740 / 780]
        GH[GCode 主機]
        UI[CNC 檔案畫面]
        TRANS[翻譯服務]
        MACRO[巨集管理員]
    end

    subgraph Storage_Configuration["儲存與設定"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n（路徑路由器）\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Flash 後端"]
            FLH["flashFs · ESP3DFlash\n掛載點：/fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["SD 後端（ESP3D_SD_CARD_FEATURE）"]
            SDDRV["sd · ESP3DSd\n掛載點：/sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n（休眠中 - 無使用中的 SKU）"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## Sub-module Detail

### 1. 檔案系統 — 三層路徑路由器

```mermaid
graph LR
    path([路徑參數]) --> pfx{前置詞？}
    pfx -->|"/fs/..."| FLASH["flashFs\n(內部快閃記憶體)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(SD 卡)"]
    pfx -->|"/"| ROOT["虛擬根目錄\n列出 fs/ 與 sd/"]
    pfx -->|其他| ERR["NULL / false"]
```

**Tier 1 — 路由器**（`esp3d_globalfs.h`）：檢查路徑前置詞，並派送到正確的後端。提供統一的類 POSIX API（`open`、`close`、`exists`、`remove`、`rename`、`opendir`、`readdir`、`stat`、`getSpaceInfo`）。

**Tier 2 — 後端**：
- `ESP3DFlash`（`esp3d_flash.h`）：內部快閃記憶體，掛載點 `/fs`，分割區標籤 `flashfs`。使用 `uint16_t` 巢狀計數器進行存取控制。
- `ESP3DSd`（`esp3d_sd.h`）：SD 卡，掛載點 `/sd`。使用 `pthread_mutex_t` 加上看門狗計數器，以安全地進行並行存取與長時間存取。

**Tier 3 — 實作**（於編譯期選擇，每種儲存介質一種）：
- Flash：`esp_flash_fatFs.cpp`（`ESP3D_FATFS_FEATURE`）或 `esp_flash_littleFs.cpp`（`ESP3D_LITTLEFS_FEATURE`）
- SD：`esp_sd_spi.cpp`（`SD_INTERFACE_TYPE=0`）或 `esp_sd_sdio.cpp`（`SD_INTERFACE_TYPE=1`）

---

### 2. 更新服務

在 LVGL 啟動之前，**於開機時執行一次**。每次開機週期會依優先順序偵測並執行一次來自 SD 卡的更新：

```mermaid
flowchart LR
    P1["① 韌體\nesp3dfw.bin\n→ OTA 分割區"]
    P2["② 設定\nesp3dcnf.ini\n→ NVS"]
    P3["③ 資源\nui_resources.bin\n→ ui_resources 分割區"]
    P4["④ theme_colors\nesp3dtheme.ini\n→ ui_resources 分割區"]
    P5["⑤ language_packs\n/ui_*.lng\n→ ui_resources 分割區"]
    P6["⑥ resource_patches\n/esp3dres/*.bin|*.fnt\n→ ui_resources 分割區"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

After each update the source file is renamed to `.ok` (success, with secrets scrambled for config) or `.bad` (failure), and the device reboots. Progress is pushed to the LVGL Update Screen via `ESP3DValues`.

---

### 3. 設定檔 — INI 解析器

`ESP3DConfigFile` (`esp3d_config_file.h`) is a lightweight INI parser operating entirely on fixed-size stack buffers (no heap allocation). Used by:

| Caller | File | Action |
|---|---|---|
| Update Service | `/sd/esp3dcnf.ini` | Parse all settings → NVS; revoke with secrets masked |
| Translation Service | `/fs/*.lng` | Parse language key/value pairs |
| UIManager | `/sd/esp3dtheme.ini` | Parse theme token overrides |
| Macro Manager | `/fs/macros.ini` | Parse stored GCode macro list |

Two modes: **full-scan with callback** (`processingFunction_t`) or **single-key lookup** (`processFile(section, key, buf, size)`). `revokeFile()` atomically replaces the original with a sanitized copy masking protected keys (passwords, tokens, PINs).

---

### 4. 感測器（休眠）

`ESP3DSensor` (`esp3d_sensor.h`) manages periodic polling of one compile-time-selected hardware sensor — DHT11/22, BMP280/BME280, or ADC analog. Results are normalized into `ESP3DSensorData` and exposed via `[ESP210]` command and mDNS. **No board currently enables `SENSOR_SERVICE`**; this is reserved groundwork for future SKUs.

---

## 相依性關係圖

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n(NVS)"]
    RES["esp3d_resources\n(ui_resources 分割區)"]
    VAL["ESP3DValues\n(可觀察值)"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["更新畫面\n(LVGL)"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

---

## 核心元件參考

| 元件 | 檔案 | 說明 |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | 路徑路由門面（façade）— 所有呼叫者的建議進入點 |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | 內部快閃記憶體檔案系統驅動程式 |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | 具備看門狗與互斥鎖的 SD 卡檔案系統驅動程式 |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | 板級 SD 引腳／介面設定結構 |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | 開機時 SD 更新協調器 |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | INI 風格檔案解析器與撤銷器（revoker） |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | 感測器輪詢門面（休眠中） |

## 相關文件

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — 共用 SD 匯流排協定（ESP32 ↔ MCU 所有權交接）
- `docs/guides/esp32_memory_constraints.md` — 堆積記憶體預算；SD／快閃記憶體配置規則
- `docs/guides/ui_resources_guide.md` — 由更新服務驗證的 UI 資源分割區格式
- `docs/ui_resources/development.md` — 二進位格式、分割區結構與補丁機制
- `main/core/includes/esp3d_settings.h` — 更新服務與感測器模組所讀取的 NVS 設定
- `main/modules/values/esp3d_values.h` — 用於向 LVGL 回報更新進度的可觀察（Observable）系統

## 相關模組

- [sensors](sensors.md)


## 設計文件（儲存庫）

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
