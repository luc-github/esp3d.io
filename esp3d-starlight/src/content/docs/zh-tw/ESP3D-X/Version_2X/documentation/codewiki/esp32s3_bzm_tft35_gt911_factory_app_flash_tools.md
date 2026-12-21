---
title: "ESP32-S3 BZM TFT35 GT911 — 工廠應用燒錄工具"
---

# ESP32-S3 BZM TFT35 GT911 — 工廠應用燒錄工具

**esp32s3_bzm_tft35_gt911** 工廠應用程式的 flash-tools 子模組。  
本開發板的所有生產與開發燒錄流程都由兩支 Python 腳本處理：功能完整的多模式協調器（`flash_all.py`），以及專注於單一分割區的工具程式（`flash_factory.py`）。

---

## 目錄

1. [用途與範圍](#1-用途與範圍)
2. [模組架構](#2-模組架構)
3. [腳本參考](#3-腳本參考)
   - 3.1 [`flash_all.py` — 多模式協調器](#31-flash_allpy--多功能模式協調器)
   - 3.2 [`flash_factory.py` — 工廠分割區工具程式](#32-flash_factorypy--出廠分割區工具)
4. [燒錄模式參考](#4-燒錄模式參考)
5. [ESP32-S3 燒錄記憶體配置](#5-esp32-s3-快閃記憶體配置)
6. [序列埠與偏移位址自動偵測](#6-連接埠與偏移量自動偵測)
7. [資料流程](#7-資料流程)
8. [相依性](#8-相依套件)
9. [使用範例](#9-使用範例)
10. [跨開發板一致性](#10-跨開發板一致性)
11. [相關模組](#11-相關模組)

---

## 1. 用途與範圍

flash-tools 子模組提供主機端的 Python 腳本，供生產階段與韌體開發期間，透過 USB-UART 對 **ESP32-S3 BZM TFT35 GT911** 開發板進行燒錄。

這兩支腳本涵蓋三個不同的生命週期階段：

| 階段 | 腳本 | 燒錄至 flash 的內容 |
|---|---|---|
| **初始佈署** | `flash_all.py --recovery` | 自訂 bootloader + 分割區表 + 工廠還原應用程式 |
| **完整重新燒錄** | `flash_all.py --full --fw <bin>` | Bootloader + 分割區表 + 工廠還原應用程式 + 主韌體 |
| **韌體更新（開發）** | `flash_all.py --fw <bin>` | 僅主韌體二進位檔（app0 槽位） |
| **僅工廠重新燒錄** | `flash_factory.py` | 僅工廠還原分割區 |

這兩支腳本都依賴 **esptool**（以 `python -m esptool` 方式呼叫），並會盡可能自動偵測序列埠與工廠分割區偏移位址，一般情況下無須手動組裝指令。

---

## 2. 模組架構

### 2.1 在工廠應用模組樹中的位置

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>（父模組）"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>ST7796 驅動程式 · GFX 繪圖渲染器"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>按鈕 · 編碼器 · GT911 觸控"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>救援介面 · OTA 還原 · SD 更新"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · LVGL flush · 觸控回呼"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 元件之間的關係

```mermaid
graph LR
    subgraph HOST ["主機端（Python 3）"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Python 程式庫"]
        ESPTOOL["esptool（pip）"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["ESP32-S3 Flash（8 MB）"]
        F_BOOT["0x001000 - Bootloader"]
        F_PART["0x00C000 - 分割表"]
        F_APP0["0x020000 - app0（主韌體）"]
        F_FACTORY["0x7A0000 - factory（救援）"]
    end

    FA -- 讀取 --> CSV
    FA -- 讀取 --> BOOT
    FA -- 讀取 --> PART
    FA -- 讀取 --> FACT
    FA -- 讀取 --> FW
    FF -- 讀取 --> CSV
    FF -- 讀取 --> FACT
    FA -- 呼叫 --> ESPTOOL
    FF -- 呼叫 --> ESPTOOL
    FA -- 使用 --> SERIAL
    FF -- 使用 --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 鮑率" --> TARGET
```

---

## 3. 腳本參考

### 3.1 `flash_all.py` — 多功能模式協調器

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

主要的燒錄工具，透過互相排斥的模式涵蓋所有部署情境。

#### CLI 介面

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port` / `-p` | 自動偵測 | 序列埠（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | 傳遞給 esptool 的 UART 鮑率 |
| `--recovery` | — | 生產線初始設定模式 |
| `--full` | — | 完整重新燒錄模式；需要 `--fw-file` 或 `--fw` |
| `--fw FILE` / `--firmware FILE` | — | 僅開發韌體模式 |
| `--fw-file FILE` | — | 韌體二進位檔路徑（`--full` 的替代寫法） |

#### 主要內部函式

| 函式 | 用途 |
|---|---|
| `main()` | 參數解析、模式分派、流程協調 |
| `find_factory_offset()` | 解析 `partitions*.csv`，取得 `factory` 項目的偏移量 |
| `find_esp32_port()` | 掃描序列埠；比對 CP210x、CH340、CH910、FTDI 描述子 |
| `check_file(path, name)` | 驗證所需的二進位檔是否存在，並列印其大小 |
| `flash(port, baud, files)` | 組建並執行 `esptool write_flash` 指令 |

#### 硬編碼的燒錄常數

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

出廠分割區的偏移位址**不是**寫死於燒錄命令中；它一律由 `find_factory_offset()` 在執行階段解析，並針對 8 MB 快閃配置提供 `0x7A0000` 作為備用值。

---

### 3.2 `flash_factory.py` — 出廠分割區工具

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

一支單一用途的精簡腳本，只燒錄出廠（救援）分割區。適用於：
- 重新燒錄救援分割區，而不影響主韌體。
- 生產線工作流程中，只有救援映像檔已更新的情況。

#### CLI 介面

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port` / `-p` | 自動偵測 | 序列埠 |
| `--bin` / `-b` | `installer/factory.bin` | 要燒錄的二進位檔 |
| `--baud` | `460800` | UART 鮑率 |
| `--offset` / `-o` | 自動從 CSV 偵測 | 出廠分割區偏移量 |

#### 主要內部函式

| 函式 | 用途 |
|---|---|
| `main()` | 參數解析、檔案驗證、呼叫 esptool |
| `find_factory_offset()` | 在 `partitions*.csv` 與 `boards/*/partitions*.csv` 中搜尋 `factory` 子類型 |
| `find_esp32_port()` | 與 `flash_all.py` 相同的埠偵測啟發式方法 |

> **與 `flash_all.py` 的差異：** 當 `find_factory_offset()` 找不到符合的 CSV 時，`flash_factory.py` 會回傳 `None` 並以可處理的錯誤訊息結束，要求使用者手動傳入 `--offset`。`flash_all.py` 則會默默回退為 `0x7A0000`。

---

## 4. 燒錄模式參考

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[解析參數]
    PARSE --> PORT{已指定連接埠？}
    PORT -- 否 --> AUTOPORT[自動偵測 USB-UART 埠]
    PORT -- 是 --> MODE
    AUTOPORT --> MODE

    MODE{模式？}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["驗證：\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- OK --> REC_FLASH["燒錄：\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Verify:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Flash:\n0x20000 firmware"]

    REC_CHECK -- 失敗 --> ERR([結束代碼 1])
    FULL_CHECK -- 失敗 --> ERR
    FW_CHECK -- 失敗 --> ERR

    REC_FLASH --> DONE([完成 / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

---

## 5. ESP32-S3 快閃記憶體配置

這些指令碼所使用的位址常數，對應於 bootloader 與分割區 CSV 之間所約定的固定分割區配置。

```
┌──────────────────────────────────────────────────────────────┐
│  Address     Region                       Script constant     │
├──────────────────────────────────────────────────────────────┤
│  0x000000    (unused by these scripts)                        │
│  0x001000    Bootloader               ← BOOTLOADER_OFFSET     │
│  0x00C000    Partition table          ← PARTITIONS_OFFSET     │
│  0x010000    OTA data (otadata)                               │
│  0x020000    app0 / main firmware     ← APP0_OFFSET           │
│  ...         Filesystem partitions                            │
│  0x7A0000    factory / recovery       ← find_factory_offset() │
│              (8 MB layout default)                            │
└──────────────────────────────────────────────────────────────┘
```

> **注意：** 出廠分割區的偏移量是在執行階段動態從 `partitions*.csv` 讀取的。數值 `0x7A0000` 是 8 MB 快閃記憶體配置的備用預設值。在使用 `--offset` 覆寫之前，務必先核對該版本所隨附的 CSV，以確認正確的偏移量，特別是當開發板使用 4 MB 快閃記憶體時（典型備用值：`0x320000`）。

---

## 6. 連接埠與偏移量自動偵測

### 6.1 序列埠偵測

兩個腳本使用相同的啟發式判斷方式：走訪 `serial.tools.list_ports.comports()`，並比對已知的 ESP32 USB-UART 晶片描述子。

**比對關鍵字：** `CP210`、`CH340`、`CH910`、`FTDI`、`USB Serial`、`USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{Description matches\nknown ESP32 chip?}
    MATCH -- 是 --> RETURN[傳回 port.device]
    MATCH -- 否 --> NEXT[下一個埠]
    NEXT --> MATCH
    NEXT -- "沒有更多的埠" --> FALLBACK{有列出任何埠嗎？}
    FALLBACK -- 是 --> FIRST["Return ports[0].device\n(first available fallback)"]
    FALLBACK -- 否 --> ERR["Exit 1:\nno port detected\nUse --port to specify"]
```

### 6.2 出廠分割區偏移偵測

`find_factory_offset()` 會走訪符合 glob 模式的 CSV 檔案，將每一行非註解行解析為逗號分隔的分割區描述項，並傳回第一個其**子類型**欄位等於 `factory`（不區分大小寫）的條目的偏移欄位。

**搜尋模式（依序）：**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(僅限 flash_factory.py)*

```mermaid
flowchart TD
    GLOBS["Glob 模式：\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[遍歷符合的檔案]
    ITER --> OPEN[開啟 CSV 檔案]
    OPEN --> LINE[讀取一行]
    LINE --> SKIP{是註解或空白？}
    SKIP -- 是 --> LINE
    SKIP -- 否 --> SPLIT["以逗號分割 → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'？"}
    CHECK -- 是 --> RETURN["傳回 parts[3]\n（偏移字串）"]
    CHECK -- 否 --> LINE
    ITER -- "任何檔案中皆無符合項目" --> DEFAULT["flash_all.py → '0x7A0000'（備用）\nflash_factory.py → None → Exit 1"]
```

---

## 7. 資料流程

### 7.1 端對端燒錄順序（`--full` 模式）

```mermaid
sequenceDiagram
    participant Dev as 開發者 / CI
    participant FA as flash_all.py
    participant FS as installer/ 目錄
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 開發板

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: 解析參數並驗證模式
    FA->>FA: 自動偵測序列埠
    FA->>CSV: find_factory_offset()
    CSV-->>FA: 偏移量（例如 "0x7A0000"）

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: 所有檔案已驗證

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART @ 460800 鮑率
    HW-->>EST: 燒錄 ACK
    EST-->>FA: 子程序結束 0
    FA-->>Dev: "燒錄成功！"
```

### 7.2 僅限出廠流程（`flash_factory.py`）

```mermaid
sequenceDiagram
    participant Op as 操作者
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 開發板

    Op->>FF: python flash_factory.py

    FF->>FF: 自動偵測序列埠
    FF->>CSV: find_factory_offset()
    CSV-->>FF: 偏移量

    FF->>FF: 驗證 factory.bin 是否存在並列印大小
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART @ 460800 鮑率
    HW-->>EST: 燒錄 ACK
    EST-->>FF: subprocess 結束代碼 0
    FF-->>Op: "出廠分割區燒錄成功！"
```

---

## 8. 相依套件

### 8.1 執行階段（Host）

| 相依套件 | 版本 | 用途 |
|---|---|---|
| Python 3 | ≥ 3.7 | 指令碼解譯器 |
| `esptool` | ≥ 4.x | 透過 `python -m esptool` 進行燒錄寫入 |
| `pyserial` | ≥ 3.x | 序列埠列舉（`serial.tools.list_ports`） |

安裝方式：

```bash
pip install esptool pyserial
```

### 8.2 輸入檔案

除非透過 CLI 覆寫，否則所有二進位輸入檔案都預期放在相對於指令稿位置的 `installer/` 目錄中。

| 檔案 | 產生者 | 說明 |
|---|---|---|
| `installer/bootloader.bin` | ESP-IDF factory app 建置 | 含 OTA 資料備份勾點的客製 bootloader |
| `installer/partitions.bin` | ESP-IDF factory app 建置 | 已編譯的二進位分割區表 |
| `installer/factory.bin` | ESP-IDF factory app 建置 | 救援／出廠應用程式二進位檔 |
| `<firmware>.bin` | 主吊掛（pendant）韌體建置 | 主吊掛應用程式；路徑由呼叫端提供 |

> `installer/` 目錄及其二進位檔是由 [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) 中所述的建置流程所產生。

### 8.3 分割區表 CSV

兩個指令稿都會搜尋 `partitions*.csv`，以動態解析 factory 分割區的偏移量。此 CSV 是開發板 ESP-IDF 專案的一部份，也會被建置系統使用。若手動提供了 `--offset`，則燒錄時不需要 CSV。

---

## 9. 使用範例

### 9.1 首次開發板佈署（救援模式）

燒錄 bootloader、分割區表以及 factory 救援應用程式。主韌體槽位保持未燒錄；開發板在首次上電時會啟動進入救援 UI。

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 完整出廠燒錄（Full Mode）

燒錄所有分割區，包含主韌體。用於生產線的最終燒錄，或將開發板完整還原。

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 開發用韌體更新

僅將主韌體二進位檔燒錄到位址 `0x20000` 的 `app0` 槽。這是開發期間最快的迭代方式；factory 分割區、分割區表與 bootloader 都會保持原樣。

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 僅更新出廠分割區

只重新燒錄 recovery／出廠分割區——例如在更新 recovery UI 或出廠 App 行為之後。

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 鮑率覆寫

當 USB 轉接器或線材在 460800 鮑率下不夠穩定時：

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. 跨開發板一致性

燒錄工具的這套模式（`flash_all.py` + `flash_factory.py`）在此儲存庫中的每個開發板變體上都完全相同地重複使用。所有變體共用相同的函式簽名、晶片偵測啟發式判斷方式，以及 `installer/` 目錄的慣例。

```mermaid
graph TD
    TMPL["共用燒錄工具模式\nflash_all.py + flash_factory.py"]

    TMPL --> B1["esp32_2432s028r/Factory/tools/"]
    TMPL --> B2["esp32_3248s035c/Factory/tools/"]
    TMPL --> B3["esp32_3248s035r/Factory/tools/"]
    TMPL --> B4["esp32s3_4827s043c/Factory/tools/"]
    TMPL --> B5["esp32s3_8048s043c/Factory/tools/"]
    TMPL --> B6["esp32s3_8048s050c/Factory/tools/"]
    TMPL --> B7["esp32s3_8048s070c/Factory/tools/"]
    TMPL --> B8["esp32s3_8048_touch_lcd_7/Factory/tools/"]
    TMPL --> B9["esp32s3_hmi43v3/Factory/tools/"]
    TMPL --> B10["esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/"]
    TMPL --> B11["pibot_pendant_v1_0/Factory/tools/"]
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← 此模組"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Board-specific differences are limited to:
- **出廠分割區偏移量** — 由各開發板自己的 `partitions*.csv` 解析決定。
- **晶片目標字串** — `flash_all.py` 會傳入 `--chip esp32`；esptool 的自動偵測即可透明地處理 ESP32-S3，不需要針對開發板別做覆寫。

---

## 11. 相關模組

| 模組 | 文件 | 關係 |
|---|---|---|
| 出廠還原應用程式 | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | 產出這些腳本所燒錄的 `installer/factory.bin`；實作 OTA 還原與 SD 更新的使用者介面 |
| 出廠顯示子系統 | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 連結進 `factory.bin` 的 ST7796 SPI 顯示驅動程式與 GFX 算繪器 |
| 出廠輸入子系統 | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 連結進 `factory.bin` 的按鍵、旋轉編碼器與 GT911 觸控 |
| 開發板建置系統 | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | 產生這些腳本所使用的所有 `installer/` 二進位檔 |
| 開發板支援套件 | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | 主韌體二進位檔所使用的 BSP，`--fw` / `--full` 模式會將其寫入 `app0` |
| 出廠開機載入程式 | [factory_bootloader.md](factory_bootloader.md) | 寫入於 `0x1000` 的客製開機載入程式；實作開機時按鍵觸發的 OTA 資料備份 |
| 一般工具指南 | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 全專案的工具參考，包含燒錄輔助程式、WebSocket 測試與橋接腳本 |
| 出廠文件 | [docs/Factory/](docs/Factory/) | 高階的出廠流程與供貨（provisioning）工作流程文件 |
