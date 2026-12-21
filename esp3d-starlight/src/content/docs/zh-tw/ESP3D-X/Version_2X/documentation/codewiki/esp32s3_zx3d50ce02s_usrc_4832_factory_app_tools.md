---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — 出廠應用工具"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — 出廠應用工具

## 簡介

本模組提供隨 ESP32-S3 ZX3D50CE02S USRC 4832 開發板的 Factory 應用程式一同發布的**主機端 Python 工具**。所有腳本都在開發用 PC 上執行（而非在裝置上），涵蓋完整的生產與開發流程：燒錄韌體、產生內嵌點陣字型，以及將裝置上的顯示畫面快照轉換為可檢視的 PNG 圖片。

這四個工具位於：

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

它們補充了 [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 中所描述的出廠韌體，且在結構上與儲存庫中其他所有開發板隨附的工具完全相同（例如 `pibot_pendant_v1_0`、`esp32s3_8048s070c`、`esp32s3_hmi43v3`）。

---

## 架構總覽

```mermaid
graph TD
    subgraph "主機電腦"
        FA["flash_all.py\n（多重模式燒錄）"]
        FF["flash_factory.py\n（僅出廠分割區）"]
        GF["generate_font.py\n（點陣字型產生器）"]
        S2P["snap2png.py\n（RGB565 → PNG）"]
    end

    subgraph "相依套件"
        ESP["esptool\n（pip install esptool）"]
        PIL["Pillow / PIL\n（pip install Pillow）"]
        SER["pyserial\n（serial.tools.list_ports）"]
        CSV["partitions*.csv\n（分割區表）"]
    end

    subgraph "目標裝置（ESP32-S3）"
        BL["開機載入程式\n0x1000"]
        PT["分割區表\n0xC000"]
        APP0["app0 / 韌體\n0x20000"]
        FACT["出廠分割區\n（自動偵測的偏移量）"]
    end

    subgraph "輸出產物"
        CNH["fontWxH.c / .h\n（已內嵌於韌體中）"]
        PNG["snap000.png …\n（視覺檢查）"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## 元件詳細資訊

### 1. `flash_all.py` — 多模式燒錄協調器

主要的燒錄進入點。它涵蓋三種互斥的模式，支援從首次生產設定到日常韌體迭代的所有作業。

#### 模式

| 旗標 | 燒錄至裝置的內容 |
|------|-----------------|
| `--recovery` | bootloader + 分割表 + 出廠應用程式 |
| `--full --fw <bin>` | bootloader + 分割表 + 出廠應用程式 + 韌體 |
| `--fw <bin>` | 僅韌體 → 燒錄至 `app0` 於 `0x20000` |

#### 燒錄位址對應表

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

出廠分割區偏移位址**並非寫死在程式碼中**：`find_factory_offset()` 會相對於工作目錄掃描 `partitions*.csv` 檔案，並取出 `factory` 子類型資料列；若找不到任何 CSV 檔案，則退回使用 `0x7A0000`（8 MB 版面配置的預設值）。

#### 連接埠自動偵測

`find_esp32_port()` 會透過 `serial.tools.list_ports` 查詢所有可用的 COM／序列連接埠，並比對已知的 ESP32 USB-UART 晶片組關鍵字（`CP210x`、`CH340`、`CH910x`、`FTDI`）。系統會選取第一個符合的連接埠；若沒有任何符合項目，則以字典序最前面的可用連接埠作為最後手段。

#### 執行流程

```mermaid
flowchart TD
    A([開始]) --> B{解析參數}
    B -->|--recovery| C[收集：\nbootloader\npartitions\nfactory]
    B -->|--full + --fw| D[收集：\nbootloader\npartitions\nfactory\nfirmware]
    B -->|--fw FILE| E[收集：\n僅韌體]

    C --> F[find_factory_offset 取自 CSV]
    D --> F
    F --> G[find_esp32_port 自動偵測]
    E --> G

    G --> H{check_file\n逐一檢查二進位檔}
    H -->|缺少| X([結束 1])
    H -->|全部正常| I[透過 esptool 子程序燒錄]
    I -->|成功| Z([完成])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### 使用範例

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — 燒錄出廠分割區

一支專門的腳本，用於在已設定好的裝置上**只**更新出廠還原分割區。當生產韌體已更新、需要新的出廠映像檔，且不想影響 Flash 其餘部分時，相當實用。

它與 `flash_all.py` 共用相同的 `find_factory_offset()` 與 `find_esp32_port()` 邏輯，並透過 `subprocess` 直接呼叫 `esptool`。

#### 執行流程

```mermaid
flowchart TD
    A([開始]) --> B{檢查二進位檔\n是否存在}
    B -->|缺少| X([結束 1])
    B -->|找到| C{已提供偏移量\n或自動偵測？}
    C -->|已給定 --offset| D[使用手動偏移量]
    C -->|自動偵測| E[find_factory_offset\n掃描 CSV 檔案]
    E -->|找到| D
    E -->|未找到| X
    D --> F{已提供埠\n或自動偵測？}
    F -->|--port 已指定| G[使用指定的埠]
    F -->|自動偵測| H[find_esp32_port]
    H -->|已找到| G
    H -->|未找到| X
    G --> I[esptool write_flash\n偏移量 + 二進位檔]
    I -->|成功| Z([完成])
    I -->|錯誤| X
```

#### 使用範例

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — 點陣字型產生器

產生 **1 bit-per-pixel 點陣字型**，輸出為可直接編譯的 C 原始碼檔案（`.c` + `.h`），供嵌入出廠韌體使用。此字型由出廠應用的原始顯示層所使用（請參見 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)）。

#### 字型格式

- **涵蓋範圍**：ASCII 可列印範圍 `0x20`（空格）至 `0x7E`（波浪號）— 共 95 個字元
- **編碼**：每像素 1 bit，MSB 為最左側像素，每一列打包為 `(width + 7) / 8` 位元組
- **儲存空間**：flash 中共計 `bytes_per_row × height × 95` 位元組

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### 渲染管線

```mermaid
flowchart LR
    A[TTF 字型\n或系統字型] --> B[Pillow\nImageFont.truetype]
    B --> C[找出最合適的\n字型大小\n可放入 WxH 範圍內]
    C --> D[量測所有\n字形度量值]
    D --> E[計算全域\ny_offset\n以維持一致基線]
    E --> F[將每個\nASCII 字元\n算繪為灰階影像]
    F --> G[以 127 進行閾值化\n→ 1-bit 點陣圖]
    G --> H[封裝位元\nMSB 優先\n每列位元組]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### 垂直對齊演算法

生成器不會各自獨立對齊每個字形（這樣會造成視覺上的不一致），而是：
1. 掃描所有字元，找出全域的 `max_top`（最高的上伸部）與 `max_bottom`（最低的下伸部）。
2. 計算出單一的 `y_offset`，將整個字形集合在目標字元格高度內垂直置中。
3. 對全部 95 個字元使用相同的偏移量，確保算繪出的字型基線一致。

#### 字型搜尋優先順序

1. `--font path/to/font.ttf`（明確指定）
2. 依序搜尋系統等寬字型：
   - Linux：DejaVu Sans Mono、Liberation Mono
   - macOS：Menlo、Monaco、Courier New
   - Windows：Consolas、Courier New、Lucida Console

#### 產生的 API

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### 使用範例

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### Flash 用量參考

| 尺寸 | 位元組/字形 | 總計（95 個字元） |
|------|-------------|------------------|
| 6×12 | 12 | 1,140 位元組 |
| 8×16 | 16 | 1,520 位元組 |
| 10×20 | 30 | 2,850 位元組 |
| 12×24 | 36 | 3,420 位元組 |

---

### 4. `raw2png/snap2png.py` — RGB565 快照轉換器

將工廠應用程式擷取的原始顯示快照（參見 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) 中的 `gfx_snapshot_begin` / `gfx_snapshot_end`）轉換為標準 PNG 圖片，供目視檢查與除錯使用。

#### 原始檔案格式

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### RGB565 → RGB888 轉換

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

位元展開會將最高有效位元複製到空出的低位元，從而在全 8 位元範圍內提供精確的亮度縮放。

#### 轉換流程

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[讀取 8 位元標頭\n寬 × 高]
    B --> C[讀取 W×H×2 位元組\n像素資料]
    C --> D[每個像素：\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\n逐一設定像素]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### 使用範例

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## 模組相依性

```mermaid
graph LR
    subgraph "本模組 - 工廠工具"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Python 套件（pip）"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "檔案輸入"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["*.raw 快照\n（來自裝置）"]
        TTF["*.ttf 字型檔\n（選填）"]
    end

    subgraph "同級模組"
        DISP["[顯示模組]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[儲存體模組]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[主模組]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\n會產生 .raw 檔案"| S2P
    DISP -.->|"使用由…產生的\n字型資料"| GF
    STOR -.->|"SD 卡儲存 .raw\n快照"| S2P
    MAIN -.->|"出廠二進位檔\n由…燒錄"| FA
```

---

## 工作流程整合

### 生產／首次燒錄

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as ESP32-S3 開發板

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → 掃描 CSV
    Script->>Script: find_esp32_port() → 掃描 USB 埠
    Script->>Script: check_file() × 3（bootloader、partitions、factory）
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: 抹除＋燒錄快閃磁區
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: 燒錄成功！
```

### 韌體開發週期

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as ESP32-S3 開發板

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: 完成
    Script-->>Dev: 燒錄成功！
```

### 快照除錯工作流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant Board as ESP32-S3 開發板
    participant SD as SD 卡
    participant Script as snap2png.py

    note over Board: Factory 應用程式執行中\n由選單觸發快照
    Board->>SD: 寫入 snap000.raw\n(4B 寬度 + 4B 高度 + RGB565 像素)
    Dev->>SD: 將 snap*.raw 複製到 PC
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: 解析標頭 → W×H
    Script->>Script: RGB565 → RGB888 逐像素轉換
    Script-->>Dev: snap000.png …(可檢視的圖片)
```

### 字型產生工作流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant Script as generate_font.py
    participant Firmware as 出廠韌體（gfx.c）

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: 尋找系統等寬字型
    Script->>Script: find_best_font_size() → 字級大小
    Script->>Script: 計算全域 y_offset（基線對齊）
    Script->>Script: 將 95 個 ASCII 字形轉譯\n為 1-bit 點陣圖
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: 在 gfx.c 中引入 font8x16.h\n呼叫 font8x16_get_glyph(c)
    Firmware->>Firmware: 使用點陣圖資料轉譯文字
```

---

## 跨開發板適用性

此工具模組在實務上是**與開發板無關**的。相同的腳本（相同的函式、相同的邏輯）存在於每一塊開發板的 Factory tools 目錄中：

| 開發板 | 工具模組 |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **此模組** |

唯一與開發板專屬的元素是**factory 分割區偏移量**，它一律在執行階段由開發板的 `partitions*.csv` 推导而來——不需要任何硬編碼。

---

## 先決條件

在執行任何工具之前，請先安裝所有必要的 Python 套件：

```bash
pip install esptool pillow pyserial
```

| 套件 | 使用對象 | 用途 |
|---------|---------|---------|
| `esptool` | `flash_all.py`、`flash_factory.py` | ESP32 快閃記憶體燒錄 |
| `Pillow` | `generate_font.py`、`snap2png.py` | 影像／字型轉譯 |
| `pyserial` | `flash_all.py`、`flash_factory.py` | 序列埠列舉 |

---

## 相關文件

- [Factory App（上層模組）](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — 出廠應用程式的整體結構
- [Display Subsystem](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — `gfx.c` 的快照擷取與字型轉譯（取用 `generate_font.py` 的輸出，並產生 `.raw` 檔案）
- [Storage Subsystem](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — 用於取得 `.raw` 快照的 SD 卡掛載／卸載
- [Main Application](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — 選單、SD 更新操作與快照協調
- [Build & Development Tools](Build_and_Development_Tools.md) — 主韌體的主端（host-side）資源產生工具（`generate_resources.py`、`png_to_lvgl_c.py` 等）
