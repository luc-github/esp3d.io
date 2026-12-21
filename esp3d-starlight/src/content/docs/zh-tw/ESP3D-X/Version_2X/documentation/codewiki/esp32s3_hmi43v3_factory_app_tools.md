---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

供 **ESP32-S3 HMI 4.3" V3** 出廠應用程式使用的電腦端（Host 端）Python 開發工具。本模組提供四支腳本，涵蓋完整的出廠工作流程：電路板初始燒錄、韌體更新、顯示字型產生，以及截圖除錯。所有腳本皆在開發者的電腦上執行——不會被編譯進韌體中。

---

## 目錄

1. [模組背景](#1-模組背景)
2. [工具總覽](#2-工具總覽)
3. [架構與元件關係](#3-架構與元件關係)
4. [工具參考](#4-工具參考)
   - [flash_all.py — 完整燒錄编排](#41-flash_allpy--完整燒錄流程編排)
   - [flash_factory.py — 出廠分割區燒錄](#42-flash_factorypy--燒錄出廠分割區)
   - [generate_font.py — 點陣字型產生器](#43-generate_fontpy--點陣字型產生器)
   - [snap2png.py — 快照轉換器](#44-snap2pngpy--快照轉換器)
5. [資料與流程](#5-資料與流程)
   - [燒錄工作流程](#51-燒錄工作流程)
   - [字型產生管線](#52-字型產生流程)
   - [快照除錯工作流程](#53-快照除錯工作流程)
6. [先決條件與安裝](#6-先決條件與安裝)
7. [使用範例](#7-使用範例)
8. [跨板卡通用模式](#8-跨開發板模式)

---

## 1. 模組背景

本模組位於 `esp32s3_hmi43v3` 板階層中的最底層，屬於出廠應用程式子樹的一部分：

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**與同級模組的關鍵關係：**

| 同級模組 | 與本模組的關係 |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` 會轉換在開發板上由 `gfx_snapshot_begin`、`gfx_snapshot_end` 與 `snap_write` 所產生的原始檔案 |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` 會佈建 `app_main` 所需的完整韌體堆疊；`snap_find_next_number` 會命名 `snap2png.py` 所取用的原始檔案 |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | 快照會寫入由 `sdcard_mount/unmount` 管理的 SD 卡；燒錄指令碼會參照與韌體存放在一起的分割區 CSV |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` 會產生 C 字型表格，供針對此 BSP 建置的工廠韌體中的 `gfx_draw_char/string` 使用 |

---

## 2. 工具總覽

| 指令碼 | 位置 | 用途 | 主要相依性 |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | 完整的開發板佈建 — 救援式、完整或僅韌體燒錄 | `esptool`、`pyserial` |
| `flash_factory.py` | `Factory/tools/` | 單一用途的工廠分割區燒錄，並自動偵測偏移量 | `esptool`、`pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | 將 TTF 或系統字型轉譯為供工廠應用程式使用的 C 點陣圖陣列 | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | 將開發板上擷取的 RGB565 原始快照檔案轉換為 PNG | `Pillow` |

所有指令碼都是獨立的執行檔（`#!/usr/bin/env python3`），並接受 `--help`。

---

## 3. 架構與元件關係

### 3.1 模組相依性圖

```mermaid
graph TD
    subgraph HOST["開發者主機電腦"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|呼叫| ET[esptool]
        FA -->|連接埠掃描| PS[pyserial]
        FF -->|呼叫| ET
        FF -->|連接埠掃描| PS
        GF -->|影像轉譯| PIL[Pillow / PIL]
        S2P -->|影像輸出| PIL

        FA -->|解析| CSV[partitions*.csv]
        FF -->|解析| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[SD 卡：snapXXX.raw]
    end

    subgraph FW_SRC["出廠韌體原始碼"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|產生| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|編譯進| FCT
    FONT_C -.->|由…使用| GFX

    SNAP_SRC -.->|將原始像素寫入 SD| SNAP
    SNAP -->|上位端讀取| S2P
    S2P -->|產生| PNG[screenshot.png]
```

### 3.2 Flash 位址對應表

出廠分割區的偏移位址**并非寫死**在腳本中——它是透過解析 `partitions*.csv` 偵測出來的。常數 `0x7A0000` 僅作為最後手段的備用值。

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 元件互動總覽

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools（僅主機端）"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((開發者)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|串列 UART| CHIP[ESP32-S3 晶片]
    FF -->|串列 UART| CHIP

    GF -->|C 原始碼檔案| BUILD[idf.py build]
    BUILD -->|內嵌字型表| FCT[factory.bin]
    FA -->|燒錄 factory.bin| FCT

    CHIP -->|gfx_snapshot 寫入 .raw| SD[SD 卡]
    SD -->|開發者複製到 PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. 工具參考

### 4.1 `flash_all.py` — 完整燒錄流程編排

**路徑：** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

主要的燒錄配置腳本。它處理三種互相排斥的燒錄模式，由一組必填參數來選取。所有二進位檔案都會在任何燒錄作業開始前先進行驗證，以避免發生部分寫入的情況。

#### 模式

| 旗標 | 寫入的二進位檔 | 使用情境 |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | 首次配置開發板，或從損壞的 OTA 狀態還原 |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | 含 factory 映像檔與正式韌體的完整乾淨安裝 |
| `--fw FILE` | 僅韌體 → 於 `0x20000` 寫入 `app0` | 開發迭代期間快速地僅重新燒錄韌體 |

#### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 參數解析、模式分派、燒錄前檔案檢查、序列埠解析、結束代碼傳遞 |
| `flash(port, baud, files)` | 由 `(offset, path)` 元組清單組出 `esptool write_flash` 指令；透過 `subprocess.run(check=True)` 執行 |
| `find_factory_offset()` | 解析 `partitions*.csv` 的萬用字元路徑以找出 factory 項目；若找不到 CSV 則回傳 `"0x7A0000"` |
| `find_esp32_port()` | 掃描 `serial.tools.list_ports` 尋找 CP210x / CH340 / FTDI 轉接器；找不到時退回使用第一個可用的序列埠 |
| `check_file(path, name)` | 驗證檔案是否存在並列印檔案大小；在任何燒錄作業開始前，會对所有二進位檔呼叫此函式 |

#### 固定燒錄位址

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### 安裝程式目錄結構

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### CLI 參考

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — 燒錄出廠分割區

**路徑：** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

一支專門用來只重新燒錄出廠救援分割區的腳本。當開機程式與主韌體已經安裝完成、只需要更新救援映像檔時，這個腳本相當好用。

#### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 解析引數、檢查二進位檔是否存在、解析偏移量、呼叫 esptool |
| `find_factory_offset()` | 與 `flash_all.py` 相同的 CSV 解析邏輯；會探測 `PARTITION_CSV_PATTERNS` 萬用字元清單 |
| `find_esp32_port()` | 與 `flash_all.py` 完全相同的自動偵測方式 |

#### 與 `flash_all.py` 的比較

| 面向 | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| 燒錄範圍 | 多重二進位檔、多重模式 | 單一二進位檔（僅出廠映像檔） |
| 模式選擇 | 必須指定模式旗標 | 一律燒錄出廠分割區 |
| 覆寫偏移量 | 不支援 | 可使用 `--offset` 旗標 |
| 覆寫二進位檔路徑 | 不支援 | 可使用 `--bin` 旗標 |

#### CLI 參考

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

---

### 4.3 `generate_font.py` — 點陣字型產生器

**路徑：** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

將等寬 TrueType 字型以目標像素儲存格大小轉譯為兩個 C 原始程式檔。輸出內容會直接編譯進出廠韌體中，提供字元點陣圖供 [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) 中的 `gfx_draw_char()` 與 `gfx_draw_string()` 使用。

#### 字元涵蓋範圍

- ASCII 可列印範圍：`0x20`（空格）至 `0x7E`（波浪號）— 共 95 個字元
- 每像素 1 位元，**MSB = 最左側像素**
- 列優先順序（row-major）：`bytes_per_row = (width + 7) / 8`
- Flash 總用量：`95 × bytes_per_row × height` 位元組

#### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 解析 `WxH [output_dir] [--font path]` 命令列；驗證尺寸範圍（寬 4–32、高 6–64）；協調整體處理流程 |
| `find_monospace_font()` | 在 Linux、macOS 與 Windows 上探測已知的系統字型路徑 |
| `find_best_font_size(font_path, w, h)` | 由小而大迭代磅數，傳回能在不裁切的情況下符合目標儲存格的最大磅數 |
| `render_font(font_path, w, h)` | 將全部 95 個字形轉譯為 Pillow 影像；在整個字元集合中全域對齊基線；以 127 為門檻值處理像素；將位元以 MSB 優先打包進位元組陣列 |
| `generate_c_files(glyphs, w, h, output_dir)` | 寫入 `fontWxH.h`（常數 + `get_glyph` 宣告）與 `fontWxH.c`（靜態二維陣列 + 存取子實作） |

#### 產生的 API

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### 建議字型

若想呈現與出廠應用程式視覺風格相符的 CP437/DOS 美感,請使用 **Perfect DOS VGA 437**(免費、zero-width 授權):
- 下載:https://www.dafont.com/perfect-dos-vga-437.font
- 以 8 的倍數尺寸效果最佳:`8x16`、`16x32`、`24x48`

#### CLI 參考

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — 快照轉換器

**路徑：** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

將開發板出廠應用程式所產生的原始 RGB565 二進位快照檔案，轉換為標準 PNG 檔案，方便進行視覺化除錯。

#### 原始檔案格式

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

快照檔案由 [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) 中的 `gfx_snapshot_begin()`、`gfx_snapshot_is_capturing()` 與 `snap_write()` 寫入 SD 卡。檔案命名（`snap000.raw`、`snap001.raw`、……）則由 [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) 中的 `snap_find_next_number()` 管理。

#### RGB565 → RGB888 轉換

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 解析引數；使用 `-o` 時強制執行單一檔案限制；走訪檔案清單 |
| `convert_raw_to_png(raw_path, output_path)` | 讀取 8 位元標頭、配置 `PIL.Image`、逐一像素呼叫 `rgb565_to_rgb888`，並儲存為 PNG |
| `rgb565_to_rgb888(pixel)` | 以位元移位取出各色彩通道，並將 5/6 位元縮放為 8 位元 |

#### CLI 參考

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. 資料與流程

### 5.1 燒錄工作流程

```mermaid
flowchart TD
    START([開發者執行 flash_all.py]) --> MODE{模式？}

    MODE -->|--recovery| R1[檢查 installer/\nbootloader + 分割區 + 出廠區]
    MODE -->|--full| F1[檢查全部 4 個二進位檔]
    MODE -->|--fw FILE| FW1[只檢查韌體 FILE]

    R1 --> PORT[解析序列埠\n自動偵測或使用 --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{partitions*.csv\n是否找到？}
    CSV -->|是| PARSE[解析 CSV 以取得\n出廠分割區偏移量]
    CSV -->|否| FALLBACK[使用備用位址\n0x7A0000]

    PARSE --> BUILD_CMD[建立 esptool\nwrite_flash 命令]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[subprocess：esptool write_flash]
    FLASH -->|結束代碼 0| RESET[硬體重置開發板]
    FLASH -->|結束代碼非零| ERR([結束代碼非零])

    RESET --> END([開發板正在執行新韌體])
```

### 5.2 字型產生流程

```mermaid
flowchart LR
    DEV([開發者]) -->|python generate_font.py 8x16 ./main| PARSE[解析 WxH + 參數]

    PARSE --> FONT_Q{--font\n有提供？}
    FONT_Q -->|是| LOAD_TTF[載入指定的 TTF]
    FONT_Q -->|否| SCAN[find_monospace_font\n系統路徑掃描]

    LOAD_TTF --> SIZE[find_best_font_size\n遍歷 pt 大小直到儲存格溢出]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow：算繪 95 個字形\n全域基線對齊\n閾值設於 127\n位元打包 MSB 優先"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\n常數 + get_glyph 宣告]
    GEN_C --> C[font8x16.c\nstatic 2D uint8_t array\nget_glyph accessor]

    H --> BUILD[idf.py build 出廠韌體]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([Board: gfx_draw_char\ncalls fontWxH_get_glyph])
```

### 5.3 快照除錯工作流程

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as 出廠 App（於板上）
    participant SD as SD 卡
    participant PC as 主機 PC
    participant snap2png as snap2png.py

    Developer->>FactoryApp: 前往快照選單項目
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>每次呼叫 gfx_flush() 都會執行 snap_write()
    FactoryApp->>SD: 寫入 snap003.raw<br/>[4B 寬度][4B 高度][RGB565 像素]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: 取出 SD 卡／透過讀卡機掛載
    SD->>PC: 將 snap003.raw 複製到主機

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: 讀取 8 位元組標頭 → 寬度、高度
    snap2png->>snap2png: 讀取寬度 × 高度 × 2 位元組的像素資料
    snap2png->>snap2png: rgb565_to_rgb888() 每個像素
    snap2png->>PC: 儲存 snap003.png（標準 RGB888 PNG）
    PC->>Developer: 在任何影像檢視程式中檢視截圖
```

---

## 6. 先決條件與安裝

所有工具都需要 **Python 3.7+**。請安裝所需的套件：

```bash
pip install esptool pyserial Pillow
```

| 套件 | 最低版本 | 使用於 |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`、`flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`、`flash_factory.py`（埠號自動偵測） |
| `Pillow` | ≥ 9.x | `generate_font.py`、`snap2png.py` |

> **ESP-IDF 虛擬環境：** 兩個燒錄指令碼都以 `sys.executable -m esptool` 的方式呼叫 esptool，因此當 `idf.py` 已完成設定時，它們可在 ESP-IDF 的 Python venv 內直接運作，無需另外安裝。

---

## 7. 使用範例

### 開發板首次佈建

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### 完整量產燒錄

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### 開發迭代 — 僅韌體

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### 僅重刷出廠救援分割區

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### 為出廠應用程式顯示產生點陣字型

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> 產生的 `font8x16.c` 與 `font8x16.h` 必須在重新建置前加入 factory app 的 `CMakeLists.txt` 原始檔清單中。

### 將開發板截圖轉換為 PNG

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. 跨開發板模式

四腳本的工具列版面配置是本儲存庫中所有具備 factory 功能開發板皆採用的**標準化模式**。各開發板之間的腳本在功能上完全相同；只有分割表 CSV（決定自動偵測出的 factory 偏移量）與所連結的顯示驅動程式不同。

| 開發板 | 工具模組 |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**各開發板的差異僅限於：**
- factory app 所連結的顯示驅動程式（本板為 RM68120 i80，其他板則為 ST7796 SPI、ST7262 RGB 或 ILI9341 SPI）
- 分割表 CSV，其決定自動偵測出的 factory 分割區偏移量
- 韌體執行時所使用的 BSP 開發板支援層

---

*另請參見：*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) — 原始顯示算繪器與快照擷取（`snap2png.py` 在開發板端的對應項目）
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — factory app 主迴圈、選單系統、OTA 還原
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) — 按鍵、編碼器、觸控、蜂鳴器驅動程式
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — SD 卡掛載／卸載（快照儲存）
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — 開發板支援：RM68120 i80 驅動程式、LVGL 整合
