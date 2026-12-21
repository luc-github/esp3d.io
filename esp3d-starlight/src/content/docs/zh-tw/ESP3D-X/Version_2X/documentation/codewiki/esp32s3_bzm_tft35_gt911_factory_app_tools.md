---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

供 **ESP32-S3 BZM TFT 3.5″ GT911** 出廠應用程式使用的主機端（Host-side）Python 工具。這四支腳本涵蓋了完整的出廠工作流程：將韌體燒錄至裝置、為出廠顯示畫面產生點陣字型（bitmap font），以及將裝置上的螢幕快照在 PC 上轉回標準圖片。

所有腳本皆在開發者工作站（Linux、macOS 或 Windows）上執行，並需要 **Python 3** 以及各節下方所列的套件。

---

## 總覽

| 腳本 | 用途 | 主要相依套件 |
|---|---|---|
| `flash_all.py` | 多種模式燒錄控制器（recovery / full / firmware-only） | `esptool`、`pyserial` |
| `flash_factory.py` | 僅燒錄出廠分割區 | `esptool`、`pyserial` |
| `generate_font/generate_font.py` | 由 TTF 檔案產生點陣字型 C 原始碼 | `Pillow` |
| `raw2png/snap2png.py` | 將裝置上的 RGB565 快照檔案轉為 PNG | `Pillow` |

這些腳本是本儲存庫中所有開發板共用的出廠工具模式的、針對該開發板所做的調整版本。關於其他開發板上的對應工具，請參見 [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) 與 [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md)。

---

## 模組位置

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## 架構

### 在出廠生態系中的位置

```mermaid
graph TD
    subgraph "Host (開發者工作站)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "ESP32-S3 flash (8 MB)"
        BL[bootloader\n0x1000]
        PT[分割表\n0xC000]
        OTA[otadata\n0x10000]
        APP0[app0 韌體\n0x20000]
        FAPP[工廠分割區\n0x7A0000]
        FS[Flash 檔案系統\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "產生 C 原始碼\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "將 snap*.raw 儲存\n至 SD 卡" --> STORE
    STORE -- "snap*.raw 檔案\n複製到 PC" --> S2P
    S2P -- "輸出 PNG" --> HOST_PNG[(PNG 圖片)]
```

### 元件之間的關係

```mermaid
graph LR
    subgraph "Tools module (此模組)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "同層模組"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "為…產生原始碼" --> DISP
    S2P -- "解碼…的輸出" --> DISP
    S2P -- "從…讀取檔案" --> STORE
```

---

## Flash 映射表參考

所有 Flash 偏移量都是固定的，必須與隨開發板附上的分割表 CSV 相符。指令碼會自動解析該 CSV，以判斷出廠分割區的偏移量。

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> 出廠偏移值**并未寫死**在指令稿中。`find_factory_offset()` 會走訪可從工作目錄存取的任何 `partitions*.csv` 檔案，並從 `factory` 列擷取偏移值。常數 `0x7A0000` 僅供 8 MB 版面配置作為備用值。

---

## 指令稿

### `flash_all.py` — 多重模式燒錄控制器

封裝 `esptool`，從單一進入點支援三種互相排斥的燒錄模式。

#### 燒錄模式

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[解析參數]
    PARSE --> PORT{連接埠\n已指定？}
    PORT -- 否 --> DETECT[find_esp32_port\n透過 pyserial 自動偵測]
    PORT -- 是 --> OFFSET
    DETECT --> OFFSET[find_factory_offset\n解析 partitions*.csv]
    OFFSET --> MODE{模式？}

    MODE -- "--recovery" --> REC["檔案：\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV 偏移量"]
    MODE -- "--full" --> FULL["檔案：\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV 偏移量\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["檔案：\n 韌體 @ 0x20000"]

    REC --> CHECK[check_file：驗證所有\n二進位檔案是否存在]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- 成功 --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- 失敗 --> EXIT1([sys.exit 1])
    FLASH -- 成功 --> EXIT0([sys.exit 0])
    FLASH -- 失敗 --> EXIT2([sys.exit 1])
```

#### 主要函式

| 函式 | 簽章 | 說明 |
|---|---|---|
| `main` | `() → None` | 參數解析與最上層流程協調 |
| `find_esp32_port` | `() → str\|None` | 走訪 `serial.tools.list_ports`；比對 CP210x、CH340、FTDI 等關鍵字樣式 |
| `find_factory_offset` | `() → str` | 解析 `partitions*.csv` 尋找 `factory` 子型別；傳回十六進位偏移字串或 `"0x7A0000"` |
| `check_file` | `(path, name) → bool` | 驗證二進位檔案是否存在，並列印其大小 |
| `flash` | `(port, baud, files) → bool` | 組裝並執行 `esptool` 子程序 |

#### 使用方式

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### 參數

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port / -p` | 自動偵測 | 序列埠 |
| `--baud` | `460800` | 燒錄鮑率 |
| `--recovery` | — | 模式：bootloader + 分割區 + 出廠分割區 |
| `--full` | — | 模式：全部內容（需要 `--fw-file`） |
| `--fw FILE` | — | 模式：僅韌體，寫入至 `APP0_OFFSET` |
| `--fw-file FILE` | — | 韌體二進位檔路徑（與 `--full` 併用） |

---

### `flash_factory.py` — 出廠分割區燒錄

專注於單一用途的指令碼：將一個二進位檔燒錄到出廠分割區。在反覆迭代出廠應用程式、又不想影響主韌體或 bootloader 時相當好用。

#### 資料流

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{--port\n已指定？}
    PORT -- 否 --> DETECT[find_esp32_port]
    PORT -- 是 --> OFFSET
    DETECT --> OFFSET{--offset\n已指定？}
    OFFSET -- 否 --> CSV[find_factory_offset\n解析 partitions*.csv]
    OFFSET -- 是 --> FLASH
    CSV -- 找到 --> FLASH["subprocess: esptool\nwrite_flash offset binary"]
    CSV -- 找不到 --> ERR([sys.exit 1\n提示：使用 --offset])
    FLASH -- 成功 --> DONE([完成])
    FLASH -- 失敗 --> SYSEXIT([sys.exit returncode])
```

#### 主要功能

| 功能 | 簽章 | 說明 |
|---|---|---|
| `main` | `() → None` | 整個腳本的進入點 |
| `find_factory_offset` | `() → str\|None` | 在 `PARTITION_CSV_PATTERNS` 中搜尋 `factory` 列；失敗時回傳 `None`（不同於 `flash_all.py` 會回傳預設值） |
| `find_esp32_port` | `() → str\|None` | 與 `flash_all.py` 相同的 USB-UART 關鍵字偵測 |

#### 用法

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### 參數

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port / -p` | 自動偵測 | 序列埠 |
| `--bin / -b` | `installer/factory.bin` | 出廠二進位檔路徑 |
| `--baud` | `460800` | 燒錄鮑率 |
| `--offset / -o` | 由 CSV 推導 | 燒錄位址覆寫值 |

---

### `generate_font/generate_font.py` — 點陣字型產生器

將 TrueType 字型轉換為一對 C 原始碼檔案（`fontWxH.c` + `fontWxH.h`），可直接編譯進出廠韌體中。出廠顯示子系統（請參閱 [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)）會透過 `gfx_draw_char` / `gfx_draw_string` 使用這些 C 陣列。

#### 字元集

| 參數 | 值 |
|---|---|
| 第一個字元 | `0x20`（空格） |
| 最後一個字元 | `0x7E`（`~`） |
| 字元總數 | 95 個可列印的 ASCII 字元 |
| 像素格式 | 每像素 1 位元，MSB = 最左側 |

#### 轉譯管線

```mermaid
flowchart TD
    INPUT["Input: WxH target cell size\nOptional: path to TTF font"] --> FINDFT

    FINDFT{Font\nspecified?} -- 否 --> SEARCH[find_monospace_font\nsystem font search]
    FINDFT -- 是 --> VALIDATE[驗證字型路徑]
    SEARCH -- 找到 --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nbinary search pt size\nto fit WxH cell]

    SIZE --> METRICS[Compute global\nascent/descent range\nacross all 95 chars]

    METRICS --> RENDER["render_font loop\nFor each char 0x20-0x7E:\n  - New L-mode image WxH\n  - Center horizontally\n  - Align vertically by baseline\n  - Threshold pixel > 127\n  - Pack to bytes MSB-first"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- get_glyph(char) 宣告"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- get_glyph(char) 實作"]
```

#### 輸出檔案結構

**標頭（`fontWxH.h`）**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**來源（`fontWxH.c`）**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### 主要函式

| 函式 | 簽章 | 說明 |
|---|---|---|
| `main` | `() → None` | CLI 解析、驗證與流程協調 |
| `find_monospace_font` | `() → str\|None` | 搜尋已知的系統字型路徑（Linux / macOS / Windows） |
| `find_best_font_size` | `(font_path, w, h) → int` | 迭代 6–(h+10) 的字級大小，傳回能在目標儲存格內完整容納 `M` 字形的最大字級 |
| `render_font` | `(font_path, w, h) → list[list[int]]` | 轉譯全部 95 個字元；傳回位元組陣列的串列 |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | 將 `.h` 與 `.c` 檔案寫入 `output_dir` |

#### 使用方式

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### 儲存格尺寸限制

| 尺寸 | 最小值 | 最大值 |
|---|---|---|
| 寬度 | 4 px | 32 px |
| 高度 | 6 px | 64 px |

#### 快閃記憶體估算

以常見的 `8x16` 儲存格為例：
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 bytes
- 95 個字元的總計 = **1 520 bytes**（約 1.5 KB）

---

### `raw2png/snap2png.py` — RGB565 快照轉換器

解碼由出廠應用程式的 `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` 子系統所儲存的快照檔案（請參見 [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)），並在主机端將其轉換為標準 PNG 圖片。

#### 檔案格式

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### RGB565 → RGB888 轉換

每個 16 位元 word 的拆分方式如下：

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### 轉換流程

```mermaid
flowchart TD
    RAW["snap*.raw\n（在 SD 卡上／已複製到 PC）"] --> OPEN[開啟檔案]
    OPEN --> HDR["讀取標頭：\nwidth  = uint32 LE\nheight = uint32 LE"]
    HDR --> DATA["讀取 width x height x 2 位元組\n原始 RGB565 像素資料"]
    DATA --> WARN{實際大小\n== 預期值？}
    WARN -- 否 --> WARNMSG[列印警告\ncontinue]
    WARN -- 是 --> CONV
    WARNMSG --> CONV

    CONV["像素迴圈 x,y：\noffset = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Pillow Image RGB\nW x H]
    IMG --> SAVE["img.save output_path\n.png 格式"]
    SAVE --> DONE([完成])
```

#### 主要功能

| 功能 | 簽章 | 說明 |
|---|---|---|
| `main` | `() → None` | 解析 CLI 參數；逐一處理輸入檔案 |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | 讀取標頭、解碼像素並儲存 PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | 將一個 16 位元 RGB565 值轉換為 8 位元 R/G/B 元組 |

#### 使用方式

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## 相依性矩陣

| 指令碼 | Python 標準函式庫 | 第三方套件 |
|---|---|---|
| `flash_all.py` | `argparse`、`glob`、`os`、`sys`、`subprocess` | `pyserial`（`serial.tools.list_ports`）、`esptool`（subprocess） |
| `flash_factory.py` | `argparse`、`csv`、`glob`、`os`、`sys`、`subprocess` | `pyserial`、`esptool` |
| `generate_font.py` | `sys`、`os`、`pathlib` | `Pillow`（`PIL.Image`、`PIL.ImageDraw`、`PIL.ImageFont`） |
| `snap2png.py` | `argparse`、`struct`、`sys`、`pathlib` | `Pillow`（`PIL.Image`） |

一次安裝全部：

```bash
pip install esptool pyserial Pillow
```

---

## 典型的出廠工作流程

```mermaid
sequenceDiagram
    participant DEV as 開發者（主機）
    participant TOOL as tools/
    participant BOARD as ESP32-S3 開發板

    Note over DEV, BOARD: 步驟 1 - 首次開發板設定
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool：bootloader + 分割區 + factory.bin
    BOARD-->>DEV: 燒錄成功

    Note over DEV, BOARD: 步驟 2 - 建置並燒錄主韌體
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool：韌體 @ 0x20000
    BOARD-->>DEV: 燒錄成功

    Note over DEV, BOARD: 步驟 3 - 僅迭代 factory 應用程式
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool：factory.bin @ CSV 偏移量
    BOARD-->>DEV: 燒錄成功

    Note over DEV, BOARD: 步驟 4 - 擷取並檢查顯示畫面快照
    BOARD->>BOARD: gfx_snapshot_begin / snap_write 會將 snap000.raw 儲存到 SD 卡
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png（PNG 圖片）

    Note over DEV, BOARD: 步驟 5 - 重新產生顯示字型
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: 重新建置韌體
```

---

## 連接埠自動偵測邏輯

兩個燒錄腳本都使用相同的偵測啟發式法則：

```mermaid
flowchart TD
    LIST[列出所有序列埠\nserial.tools.list_ports.comports] --> ITER
    ITER[逐一檢查埠] --> KW{描述或製造商\n包含 CP210x / CH340 / CH910 /\nFTDI / USB Serial？}
    KW -- 是 --> RETURN[傳回此埠]
    KW -- 否 --> NEXT{還有其他埠嗎？}
    NEXT -- 是 --> ITER
    NEXT -- 否 --> FALLBACK[若有，傳回清單中的\n第一個埠]
    FALLBACK --> NONE{有任何埠嗎？}
    NONE -- 否 --> NULL[傳回 None\n錯誤：請使用 --port]
```

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | 上層工廠應用程式 |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 取用字型 C 原始碼；產生 `.raw` 快照檔案 |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | 快照擷取所使用的 SD 卡掛載／卸載 |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | 正式韌體所用的 BSP 電路板支援套件 |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | 建置變體腳本（與燒錄工具分開） |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | PiBot Pendant v1.0 電路板的對應工具 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | 800×480 7″ 電路板的對應工具 |
