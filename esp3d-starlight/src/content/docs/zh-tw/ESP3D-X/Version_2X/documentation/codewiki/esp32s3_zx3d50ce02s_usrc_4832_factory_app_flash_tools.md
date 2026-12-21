---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## 簡介

本模組提供**主機端 Python 燒錄工具**，用於 ESP32-S3 ZX3D50CE02S USRC 4832 電路板的工廠佈建與復原流程。其中包含兩個腳本，可在開發或生產用電腦上執行，並透過 USB-UART 與目標裝置通訊，使用 `esptool` 將韌體映像直接寫入 ESP32-S3 的快閃記憶體。

這些工具支援三種不同的部署情境：

| 情境 | 腳本 | 說明 |
|----------|--------|-------------|
| **首次佈建** | `flash_all.py --recovery` | 寫入 bootloader + 分割表 + 工廠復原應用程式 |
| **完整燒錄** | `flash_all.py --full` | 以單一次操作寫入所有分割區 + 主韌體 |
| **韌體更新（開發）** | `flash_all.py --fw` | 僅將主韌體二進位檔寫入 `app0` |
| **工廠重新燒錄** | `flash_factory.py` | 僅還原工廠復原分割區 |

這些工具是**生產流程的進入點**——它們是新電路板上首先執行的程式，或是在需要復原時所執行的程式。它們與 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) 文件中所述的工廠復原應用程式搭配運作，該應用程式提供裝置端的 SD 卡更新流程，而這些腳本會在一開始安裝它。

---

## 模組在工廠應用程式階層中的位置

本模組是此電路板完整工廠應用程式模組家族中的一個葉節點子模組。

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>（父層）"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>ST7796 i80 驅動程式 + GFX 圖形層"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>按鈕、編碼器、觸控"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>還原選單、SD 更新、OTA 管理"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>主機端燒錄腳本 － 此模組"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

燒錄工具是其他兄弟模組所產出內容的**部署機制**。顯示、輸入與復原子模組所編譯出的二進位檔會被打包進 `factory.bin`，再由這些指令碼寫入裝置。

---

## 檔案結構

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **`installer/` 目錄**：此目錄未納入版本庫。它由建置流程在建置燒錄工具之前填入（請參閱 [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)）。

---

## 快閃記憶體對映

指令碼會寫入固定位址，這些位址必須與內建於 `partitions.bin` 中的分割區表格對齊。此配置以 8 MB 快閃記憶體為目標：

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3 Flash (8 MB total)"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / Reserved"]
    B["0x1000 - 0xBFFF  (44 KB)  Secondary Bootloader  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  Partition Table + OTA Data  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 main firmware  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  Flash FS / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  Factory Recovery App  ← factory.bin  (offset auto-detected)"]
  end
```

### 位址常數（`flash_all.py`）

| 常數 | 數值 | 目標 |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | 第二個 bootloader |
| `PARTITIONS_OFFSET` | `0xC000` | 分割區表（位於 bootloader 上方 44 KB） |
| `APP0_OFFSET` | `0x20000` | 主應用程式（`app0` OTA 槽） |
| 出廠偏移量 | 自動從 CSV 偵測 | 出廠還原分割區（8 MB 時預設為 `0x7A0000`） |

出廠分割區偏移量**并非寫死**——兩個腳本都會在執行期解析專案的 `partitions*.csv` 檔案，以找出正確位址，因此這些工具能對應不同開發板變體之間的版面配置變更。

---

## 腳本架構

### `flash_all.py` — 多模式燒錄工具

#### 函式分解

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|解析參數| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|缺少 --port| FP["find_esp32_port()\nAuto-detect via\nserial.tools.list_ports"]
    MAIN -->|--recovery 或 --full| FFO["find_factory_offset()\nParse partitions*.csv\nfor factory subtype"]
    MAIN -->|驗證每個二進位檔| CF["check_file(path, name)\nAssert exists + print size"]
    MAIN -->|組裝檔案清單| FL["Build list of\n(offset, path) pairs\nbased on selected mode"]
    MAIN -->|執行| FLASH["flash(port, baud, files)\nInvoke esptool via subprocess"]

    FLASH -->|"success"| OK["輸出 success + 以 0 結束"]
    FLASH -->|"CalledProcessError"| ERR["輸出 error + 以 1 結束"]
    FLASH -->|"FileNotFoundError"| NOESP["未安裝 esptool\n輸出 pip install 安裝提示 + 結束"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### 操作模式決策流程

```mermaid
flowchart TD
    START([開始 flash_all.py]) --> PARSE[解析 CLI 參數]
    PARSE --> PORT{--port\n有指定嗎？}
    PORT -->|否| AUTOPORT[find_esp32_port\n自動偵測 USB-UART]
    PORT -->|是| USEPORT[使用指定的埠]
    AUTOPORT --> PORTOK{找到埠嗎？}
    PORTOK -->|否| EXIT1([exit 1 - 未偵測到埠])
    PORTOK -->|是| USEPORT

    USEPORT --> MODE{模式？}

    MODE -->|--recovery| RECOV["Load:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["Load:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["Load:\nfirmware.bin only"]

    RECOV --> OFFSET[find_factory_offset\nparse partitions*.csv]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file 檢查每個二進位檔]
    FW --> CHECK

    CHECK --> VALID{All files\nexist?}
    VALID -->|否| EXIT2([exit 1 - 缺少檔案])
    VALID -->|是| FLASHCMD["flash()\nesptool write_flash\n偏移 二進位 ..."]

    FLASHCMD --> RESULT{esptool\n結果？}
    RESULT -->|成功| SUCCESS([燒錄成功 - exit 0])
    RESULT -->|錯誤| EXIT3([exit 1 - 燒錄失敗])
```

#### `flash()` — esptool 呼叫

`flash()` 函式會組建並執行下列實際生效的命令：

```sh
python -m esptool \
    --chip esp32 \
    --port <port> \
    --baud 460800 \
    --before default_reset \
    --after hard_reset \
    write_flash \
    <offset1> <binary1> [<offset2> <binary2> ...]
```

> **⚠️ 晶片參數注意事項**：`flash_all.py` 會傳入 `--chip esp32`。對於 ESP32-S3 目標，`--chip esp32s3` 才是嚴格正確的數值。新版 `esptool` 無論此旗標為何都會自動偵測晶片，但為了嚴謹正確起见，仍建議明確傳入 `esp32s3`。`flash_factory.py` 則完全省略 `--chip`，並依賴 esptool 的自動偵測。

---

### `flash_factory.py` — 出廠分割區重新燒錄工具

一支更簡單、單一用途的指令碼，僅還原出廠救援分割區。當救援應用程式已損毀，或需要在不必重新佈建整台裝置的情況下進行更新時，相當實用。

#### 功能拆解

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|解析參數| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|驗證二進位檔| CHECK2["os.path.isfile(args.bin)\ncheck installer/factory.bin"]
    MAIN2 -->|無 --offset| FFO2["find_factory_offset()\nSearch multiple CSV patterns"]
    MAIN2 -->|無 --port| FP2["find_esp32_port()\nAuto-detect port"]
    MAIN2 -->|執行| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["Search patterns:\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["Parse CSV lines\nFind subtype == 'factory'\nReturn offset string"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### 與 `flash_all.py` 的主要差異

| 功能 | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **模式** | `--recovery` / `--full` / `--fw` | 單一模式（僅 factory） |
| **晶片旗標** | `--chip esp32`（寫死） | 無（esptool 自動偵測） |
| **重設序列** | `--before default_reset --after hard_reset` | 未指定（esptool 預設值） |
| **手動偏移位址** | 不支援 | 支援 `--offset` 覆寫 |
| **CSV 搜尋深度** | 2 層 glob | 3 層 glob（搜尋範圍較廣） |
| **多個檔案** | 支援 N 組 offset+binary 配對 | 僅限單一檔案 |
| **備用偏移位址** | 回傳 `0x7A0000` | 回傳 `None` → 以錯誤結束 |

---

## 連接埠自動偵測

兩個腳本共用相同的 `find_esp32_port()` 邏輯，用來探索裝置的序列埠：

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["掃描每個連接埠的\n描述＋製造商"]
    SCAN --> MATCH{"符合任一\n關鍵字嗎？"}

    MATCH -->|"CP210x"| RET[傳回 port.device]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|沒有符合的關鍵字| FALLBACK["傳回第一個\n可用的連接埠"]
    FALLBACK --> NONE{Any port\navailable?}
    NONE -->|否| NULL[傳回 None - exit 1]
    NONE -->|是| RET
```

關鍵字清單涵蓋 ESP32 開發板上最常見的 USB 對 UART 橋接晶片。比對時不分大小寫，並套用在 `port.description` 與 `port.manufacturer` 串接後的字串上。

---

## 出廠偏移位址探索

兩個腳本皆會在執行階段解析 CSV 分割區表，以判斷出廠分割區的快閃記憶體位址。CSV 格式遵循 ESP-IDF 標準的分割區表結構：

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

剖析器會略過註解行（`#`）與空白行，以逗號分隔，比對 `SubType == "factory"`（不分大小寫）。若找不到 CSV，`flash_all.py` 會退回使用 `0x7A0000`（8 MB flash 配置的預設值）。`flash_factory.py` 沒有退回機制，會直接以錯誤結束，在這種情況下必須手動提供 `--offset`。

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["Iterate matching\nCSV files"]
    FILES --> READLINE["讀取每一行"]
    READLINE --> SKIP{"Comment '#'\nor empty?"}
    SKIP -->|是| READLINE
    SKIP -->|否| SPLIT["Split by comma\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'?"}
    MATCH3 -->|否| READLINE
    MATCH3 -->|是| RETURN["Return parts[3]\n(offset string)"]
    RETURN --> DONE([找到偏移值])
    FILES -->|已耗盡| DEFAULT["flash_all.py: return '0x7A0000'\nflash_factory.py: return None - exit"]
```

---

## 外部依賴

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nEspressif 燒錄工具"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"標準函式庫"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\n目標裝置"]
    SCRIPTS -->|"讀取"| CSV["partitions*.csv\n分割區表格配置"]
    SCRIPTS -->|"讀取"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**安裝執行環境需求：**

```sh
pip install esptool pyserial
```

兩個套件都必須存在於執行腳本所使用的 Python 環境中。`esptool` 是以 Python 模組方式呼叫（`python -m esptool`），而非當作一般的 shell 命令，以確保一律使用作用中虛擬環境裡的版本。

---

## 使用參考

### `flash_all.py`

```sh
# First-time board provisioning (recovery mode)
python flash_all.py --recovery

# Provisioning with an explicit port
python flash_all.py --recovery --port COM3           # Windows
python flash_all.py --recovery --port /dev/ttyUSB0   # Linux/macOS

# Full flash: recovery partitions + main firmware in one pass
python flash_all.py --full --fw path/to/firmware.bin
python flash_all.py --full --fw-file path/to/firmware.bin   # alternate flag

# Development: update main firmware only (leaves factory app intact)
python flash_all.py --fw path/to/firmware.bin

# Custom baud rate
python flash_all.py --recovery --port /dev/ttyUSB0 --baud 115200
```

### `flash_factory.py`

```sh
# Auto-detect port and offset from CSV
python flash_factory.py

# Specify port only
python flash_factory.py --port COM3

# Custom binary path
python flash_factory.py --port /dev/ttyUSB0 --bin my_factory.bin

# Manual offset override (skip CSV parsing)
python flash_factory.py --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

### 參數參考

**`flash_all.py`**

| 參數 | 預設值 | 說明 |
|----------|---------|-------------|
| `--recovery` | — | 模式：燒錄 bootloader + 分割區 + factory |
| `--full` | — | 模式：燒錄全部內容，包含韌體 |
| `--fw FILE` / `--firmware FILE` | — | 模式：僅將韌體燒錄到 `app0` |
| `--fw-file FILE` | — | 韌體二進位檔路徑（與 `--full` 搭配使用） |
| `--port` / `-p` | 自動偵測 | 序列埠 |
| `--baud` | `460800` | 鮑率 |

**`flash_factory.py`**

| 參數 | 預設值 | 說明 |
|----------|---------|-------------|
| `--port` / `-p` | 自動偵測 | 序列埠 |
| `--bin` / `-b` | `installer/factory.bin` | factory 二進位檔路徑 |
| `--baud` | `460800` | 鮑率 |
| `--offset` / `-o` | 由 CSV 自動偵測 | factory 分割區的燒錄偏移量 |

---

## 完整的佈建工作流程

下方的序列圖說明燒錄工具如何納入新板子的端對端佈建流程：

```mermaid
sequenceDiagram
    participant PC as 開發用電腦
    participant TOOL as flash_all.py
    participant ESP as ESP32-S3 裝置
    participant FLASH as SPI 快閃記憶體

    Note over PC: 建置流程產生：<br/>bootloader.bin、partitions.bin、<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port()－自動偵測
    TOOL->>TOOL: find_factory_offset()－解析 CSV
    TOOL->>TOOL: check_file() × 3－驗證二進位檔

    TOOL->>ESP: esptool --before default_reset（進入下載模式）
    TOOL->>FLASH: 寫入 0x1000 ← bootloader.bin
    TOOL->>FLASH: 寫入 0xC000 ← partitions.bin
    TOOL->>FLASH: 寫入 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset（開機進入出廠應用程式）

    ESP->>ESP: 開機 → 出廠救援應用程式啟動
    Note over ESP: 可使用螢幕功能表：<br/>SD 更新、OTA 開機選擇

    Note over PC: 之後：部署主韌體
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: 寫入 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → 啟動主韌體
```

---

## 跨開發板通用模式

本模組遵循專案中所有開發板皆採用的相同模式。相同的雙腳本結構（`flash_all.py` + `flash_factory.py`）也出現在：

- [`factory_tools.md`](factory_tools.md) — 涵蓋 `esp32_2432s028r`、`esp32_3248s035c/r`、`esp32s3_4827s043c`、`esp32s3_8048s043c/050c/070c`、`esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) — PiBot Pendant V1.0 版本
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) — BZM TFT35 GT911 版本

各開發板之間的差異僅限於分割區配置（CSV）以及由此產生的 factory 分割區偏移量——除此之外，腳本邏輯在所有開發板上完全相同。任何針對燒錄工具模式的修正或改進，都應該一致地套用到所有開發板上。

---

## 參見

| 文件 | 關係 |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 上層模組 — factory app 完整總覽 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | 這些腳本所安裝的 factory app 二進位檔 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | factory app 內部使用的 ST7796 i80 顯示驅動程式 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | factory app 內部使用的按鍵、編碼器與觸控輸入 |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 開發板支援套件 — 硬體引腳定義與 LVGL 整合 |
| [`factory_tools.md`](factory_tools.md) | 套用於專案中所有其他開發板的相同燒錄工具模式 |
