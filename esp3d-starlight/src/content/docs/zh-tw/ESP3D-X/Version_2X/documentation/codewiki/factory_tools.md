---
title: "工廠工具"
---

# 工廠工具

**factory_tools** 模組是一組位於各開發板 `Factory/tools/` 目錄中的 Python 主機端指令碼。這些指令碼是製造與開發流程中的最後一個步驟：他們會將建置系統所產生的二進位產物，透過 USB-serial 並使用 **esptool** 寫入實體硬體。

本模組包含兩個所有開發板共用的標準指令碼，以及一個特定開發板專用的產生器：

| 指令碼 | 用途 |
|---|---|
| `flash_all.py` | 多重模式燒錄工具 — 還原、完整或僅韌體 |
| `flash_factory.py` | 僅針對燒錄 factory（還原）分割區 |
| `gen_ota_initial.py` | 產生有效的 `ota_data_initial.bin.bkp`（僅限 ESP32-S3-WROOM-CAM） |

---

## 模組生態系統

factory_tools 指令碼運作於三層式的工廠生態系統之中。在使用這些工具之前，理解此背景相當重要。

```mermaid
graph TD
    subgraph "主機 (PC)"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "Flash 記憶體佈局"
        BL["0x1000 - 開機載入程式<br/>(custom_bootloader)"]
        PT["0xC000 - 分割區表"]
        OD["0x10000 - OTA 資料<br/>(otadata)"]
        A0["0x20000 - App0<br/>(主韌體)"]
        FF["0x660000+ - Flash 檔案系統<br/>(LittleFS / FAT)"]
        FA["0x7A0000+ - 出廠 App<br/>(還原)"]
    end

    BS -->|產生二進位檔| FT
    GEN -->|產生 ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — 自訂 bootloader 二進位檔（`bootloader.bin`），由 `flash_all.py --recovery` 燒錄至 `0x1000`。內含 OTA 資料備份／還原邏輯，以及長按按鍵進行救援的機制。
- **factory_app** — 出廠應用程式二進位檔（`factory.bin`），燒錄至出廠分割區。提供裝置上的選單，用於 SD 卡更新、分割區選擇與硬體自我測試。
- **build_system** — 產出所有 `.bin` 產物，在呼叫 `flash_all.py` 之前會先放置到各開發板的 `Factory/installer/` 目錄。

---

## 開發板涵蓋範圍

每個支援的開發板都有各自的一份工具目錄。各開發板之間的腳本在功能上完全相同；開發板專屬的差異（快閃晶片、分割區配置）會透過分割區表 CSV 解析器以及傳遞給 esptool 的 `--chip` 旗標自動處理。

| 開發板目錄 | flash_all | flash_factory | gen_ota_initial |
|---|:---:|:---:|:---:|
| `boards/ESP32_S3_WROOM_CAM/Factory/tools/` | — | — | ✓ |
| `boards/esp32_2432s028r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_4827s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048_touch_lcd_7/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s050c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s070c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_bzm_tft35_gt911/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_hmi43v3/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/` | ✓ | ✓ | — |
| `boards/pibot_pendant_v1_0/Factory/tools/` | ✓ | ✓ | — |

> **注意：** `ESP32_S3_WROOM_CAM` 僅提供 `gen_ota_initial.py`；其燒錄操作由全域的 `tools/flash_scripts/flash_mgr.py` 處理。

---

## 燒錄位址配置

所有腳本都必須與分割區表一致。固定位址以常數形式定義在每個 `flash_all.py` 的開頭：

| 符號 | 位址 | 二進位檔 |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| OTA 資料 | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | 主韌體 |
| 出廠位址 | 自動偵測 | `factory.bin` — 由 CSV 解析，預設為 `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI 快閃記憶體 - 一般 8 MB 佈局"]
        b1["0x1000   開機載入程式（bootloader.bin）"]
        b2["0xC000   分割區表（partitions.bin）"]
        b3["0x10000  OTA 資料（ota_data_initial.bin）"]
        b4["0x20000  App0 / 主韌體"]
        b5["0x660000 快閃檔案系統（LittleFS / FAT）"]
        b6["0x7A0000 出廠應用程式（factory.bin）"]
    end
```

---

## `flash_all.py` — 多重模式燒錄工具

### 總覽

`flash_all.py` 是主要的生產與開發燒錄工具。它支援三種互斥的模式，需透過必要的命令列參數來選取。

### 模式

| 模式 | 燒錄內容 | 典型用途 |
|---|---|---|
| `--recovery` | bootloader + 分割區 + 出廠設定 | 首次設定開發板；還原救援（recovery）基礎設施 |
| `--full --fw <bin>` | bootloader + 分割區 + 出廠設定 + 韌體 | 新機台的完整出廠燒錄 |
| `--fw <bin>` | 僅將韌體燒錄至 app0 | 開發用途：快速迭代，不更動 recovery |

```mermaid
flowchart LR
    CLI["flash_all.py 命令列工具"] --> MG{模式？}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### 命令列參考

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--recovery` | — | 燒錄 bootloader + 分割區 + factory |
| `--full` | — | 燒錄全部內容（需要 `--fw`） |
| `--fw FILE` / `--firmware FILE` | — | 僅將韌體燒錄至 app0 |
| `--fw-file FILE` | — | 供 `--full` 使用的替代韌體路徑 |
| `--port`、`-p` | 自動偵測 | 序列埠（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | esptool 的鮑率（baud rate） |

### 執行流程

```mermaid
flowchart TD
    Start([開始]) --> Parse[解析 CLI 參數]
    Parse --> ValidateMode{模式有效？}
    ValidateMode -->|否| Err1[列印錯誤訊息，以 exit 1 結束]
    ValidateMode -->|是| DetectPort{已指定連接埠？}

    DetectPort -->|否| AutoPort["透過 pyserial 自動偵測\n關鍵字：CP210x / CH340\nCH9102 / FTDI / USB Serial"]
    DetectPort -->|是| UsePort[使用指定的連接埠]
    AutoPort --> PortFound{是否找到？}
    PortFound -->|否| Err2[列印錯誤，exit 1]
    PortFound -->|是| UsePort

    UsePort --> BuildList[建立檔案清單]

    BuildList --> RecFull{還原版或完整版？}
    RecFull -->|是| FindOffset[find_factory_offset\n解析分割區 CSV]
    FindOffset --> CheckBins[check_file 檢查\nbootloader / partitions / factory]
    CheckBins --> CheckOK{全部都存在？}
    CheckOK -->|否| Err3[列印錯誤，exit 1]
    CheckOK -->|是| AppendBase[將基礎檔案附加到清單]
    RecFull -->|否| NeedFW

    AppendBase --> NeedFW{完整模式或 fw 模式？}
    NeedFW -->|是| CheckFW[check_file 韌體]
    CheckFW --> FWok{存在嗎？}
    FWok -->|否| Err4[輸出錯誤訊息，以 exit 1 結束]
    FWok -->|是| AppendFW[將韌體附加到清單]
    NeedFW -->|否| Flash

    AppendFW --> Flash[flash：呼叫 esptool 子程序]
    Flash --> FlashOK{成功？}
    FlashOK -->|是| Done([結束代碼 0])
    FlashOK -->|否| Err5[結束代碼 1]
```

### 連接埠自動偵測

腳本使用 `serial.tools.list_ports`（pyserial），並將 USB-序列轉接器的描述字串與已知的 ESP32 晶片識別字串進行比對：

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

若找不到符合的關鍵字的 COM 連接埠，則會以第一個可用的 COM 連接埠作為備援。若完全沒有任何連接埠，指令碼會結束，並提示使用者明確傳入 `--port`。

### 出廠偏移自動偵測

`find_factory_offset()` 會使用以下 glob 模式搜尋 `partitions*.csv` 檔案：

```
partitions*.csv
boards/*/partitions*.csv
```

它會逐行讀取每個 CSV，尋找第三欄（subtype）等於 `factory`（不區分大小寫）的列，然後傳回第四欄（offset 字串）。如果任何 CSV 中都找不到符合的列，就會傳回寫死在程式碼中的預設值 `0x7A0000`——這是 8 MB flash 配置的標準 factory 偏移量。

### 安裝程式目錄結構

指令碼預期的目錄結構如下（相對於開發板的 `Factory/` 目錄）：

```
boards/<board>/Factory/
├── installer/
│   ├── bootloader.bin       ← Custom bootloader binary
│   ├── partitions.bin       ← Compiled partition table
│   └── factory.bin          ← Factory recovery app binary
└── tools/
    ├── flash_all.py
    └── flash_factory.py
```

---

## `flash_factory.py` — 出廠分割區燒錄工具

### 總覽

`flash_factory.py` 是一個用途專一的工具，僅燒錄出廠（還原）分割區。適用於以下情況：

- 需要在不干擾 bootloader 或主韌體插槽的情況下，更新出廠應用程式。
- 在製造過程的 QA 階段，必須單獨替換有缺陷的還原映像檔。

### 命令列參考

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| 引數 | 預設值 | 說明 |
|---|---|---|
| `--port`、`-p` | 自動偵測 | 序列埠 |
| `--bin`、`-b` | `installer/factory.bin` | 出廠二進位檔案的路徑 |
| `--baud` | `460800` | 鮑率 |
| `--offset`、`-o` | 自動偵測 | 手動指定出廠分割區偏移量；會覆寫 CSV 查詢結果 |

### 執行流程

```mermaid
flowchart TD
    Start([開始]) --> CheckBin{factory.bin 存在嗎？}
    CheckBin -->|否| Err1[結束 1]
    CheckBin -->|是| CheckOffset{有指定 --offset 嗎？}

    CheckOffset -->|是| UseOffset[使用手動偏移]
    CheckOffset -->|否| FindCSV["find_factory_offset\n樣式：\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{找到？}
    OffsetFound -->|否| Err2["顯示錯誤訊息，建議使用 --offset\n結束 1"]
    OffsetFound -->|是| UseOffset

    UseOffset --> DetectPort{有指定連接埠嗎？}
    DetectPort -->|否| AutoPort[透過 pyserial 自動偵測]
    DetectPort -->|是| UsePort[使用指定的連接埠]
    AutoPort --> UsePort

    UsePort --> Print[列印燒錄摘要\n二進位檔 / 偏移 / 連接埠 / 鮑率]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{成功嗎？}
    OK -->|是| Done([結束 0])
    OK -->|否| Err3[以 esptool 的傳回碼結束]
```

> `flash_factory.py` 使用比 `flash_all.py` 更廣泛的 CSV 搜尋模式——它多了一個第三層深度（`boards/*/*/partitions*.csv`），以支援將分割表放在子目錄下的開發板。

---

## `gen_ota_initial.py` — OTA 資料產生器

> **特定開發板：**此指令碼僅存在於 `boards/ESP32_S3_WROOM_CAM/`。所有其他開發板都依賴 [factory_bootloader](factory_bootloader.md) 在開機時管理 OTA 資料（備份、抹除與還原）。

### 用途

ESP-IDF 的 OTA 系統使用一個特殊的 `otadata` 分割區（8 KB＝位於 `0x10000` 的兩個 4 KB 磁區）來追蹤應該開機哪個應用程式槽（`ota_0` / `ota_1`）。剛被抹除的分割區全是 `0xFF`，ESP-IDF 會將其解讀為「沒有有效的 OTA 項目——回退至 factory」。為了讓裝置在初次燒錄後開機至 `ota_0`（主韌體槽），必須預先寫入一個有效的項目。

`gen_ota_initial.py` 會產生 `ota_data_initial.bin.bkp`，其中只含一個指向 `ota_0` 的有效 OTA 項目。`postbuild.cmake` 指令碼會將此檔案複製進安裝包，命名為 `ota_data_initial_16MB.bin`，並在 `0x10000` 處燒錄。

### OTA 項目二進位格式（`esp_ota_select_entry_t`，32 位元組）

| 位元組 | 欄位 | 值 | 含義 |
|---|---|---|---|
| 0–3 | `ota_seq` | `1`（uint32 小端） | 奇數序號 → slot 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | 未使用 |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | 計算而得 | 位元組 0–27 的 CRC32（Ethernet 多項式 `0xEDB88320`） |

> **版面配置注意事項:** ESP-IDF 5.x 將 `ota_state` 放在偏移量 24 的位置,與舊版 SDK 文件中標示為 `unused[4]` 的欄位重疊。指令碼的註解已明確指出此差異。

### OTA 槽位選擇規則

| `ota_seq` 值 | 選取的槽位 |
|---|---|
| `1`(奇數) | `ota_0` — app0 位於 `0x20000` |
| `2`(偶數) | `ota_1` |
| `0xFFFFFFFF`(已抹除) | 轉至 factory 分割區 |

### 輸出檔案結構

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### 產生流程

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["解析路徑：\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into：\n  ota_seq=1 位於偏移 0\n  ota_state=0xFFFFFFFF 位於偏移 24\n  CRC32(bytes[0:28]) 位於偏移 28"]
    Pack --> Sectors["建立磁區：\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["寫入 8192 位元組至\nota_data_initial.bin.bkp"]
    Write --> Print["列印路徑、大小、槽位與 CRC"]
    Print --> Done([結束])
```

### CRC32 實作

腳本以內嵌方式實作標準的 Ethernet CRC32（多項式 `0xEDB88320`），除了 Python 標準函式庫之外，不依賴任何外部套件：

```python
def crc32(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xEDB88320
            else:
                crc >>= 1
    return crc ^ 0xFFFFFFFF
```

### 使用方式

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> 此檔案必須在執行 `idf.py build` **之前**存在。若缺少此檔案，`postbuild.cmake` hook 就會失敗。

---

## 相依套件

| 套件 | 用途 |
|---|---|
| `esptool` | 透過 `subprocess` 以 `python -m esptool` 呼叫。必須安裝在目前的 Python 環境中。 |
| `pyserial` | 使用 `serial.tools.list_ports` 自動偵測 COM 連接埠。 |
| `argparse` | 標準函式庫 — CLI 參數解析。 |
| `struct` | 標準函式庫 — 二進位封裝（僅 `gen_ota_initial.py` 使用）。 |
| `glob`, `csv`, `os`, `sys`, `subprocess` | 標準函式庫 — 檔案探索、程序呼叫。 |

### 安裝

```bash
pip install esptool pyserial
```

---

## 典型工作流程

### 1. 首次燒錄開發板（量產）

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. 僅還原基礎設施

當主韌體插槽將另行燒錄時使用（例如：在現場透過 OTA 燒錄）：

```bash
python tools/flash_all.py --recovery
```

### 3. 開發韌體迭代

只更新應用程式槽位；保持救援基礎設施不受影響：

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. 僅重新燒錄出廠應用程式

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. 手動偏移覆寫

當使用非標準的分割區配置時：

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. 產生 OTA 資料（僅限 ESP32-S3-WROOM-CAM）

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## 錯誤處理參考

| 情況 | 腳本行為 |
|---|---|
| 找不到二進位檔案 | 列印 `Error: <name> not found at <path>` 並以 1 結束 |
| 偵測不到序列埠 | 列印偵測錯誤，並指引使用者使用 `--port`；以 1 結束 |
| 出廠偏移量不存在於任何 CSV 中 | `flash_factory.py` 以 1 結束並提示 `--offset`；`flash_all.py` 則退回使用預設值 `0x7A0000` |
| 有 `--full` 但沒有 `--fw` | 引數解析器會立即偵測到並以 2 結束 |
| 未安裝 `esptool` | 捕捉到 `FileNotFoundError`；列印 `pip install esptool` 提示；以 1 結束 |
| esptool 寫入失敗 | 捕捉到 `CalledProcessError`；以 esptool 的回傳碼結束 |

---

## 與其他出廠模組的關係

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"產生 installer/*.bin"| FT

    subgraph FT["factory_tools（本模組）"]
        FA2["flash_all.py\n還原 / 完整 / 韌體"]
        FF["flash_factory.py\n僅工廠分割區"]
        GEN["gen_ota_initial.py\nOTA 資料產生器"]
    end

    FT -->|"bootloader @ 0x1000\n分割區 @ 0xC000\nfactory @ 0x7A0000+\n韌體 @ 0x20000"| HW["ESP32 硬體\nSPI Flash"]

    GEN -->|"ota_data_initial.bin.bkp\n透過 postbuild.cmake"| FT

    subgraph DEVICE["裝置端工廠生態系統"]
        FB["factory_bootloader\nOTA 備份 / 還原\n長按按鈕救援"]
        APP["factory_app\nSD 更新選單\n硬體自我測試\n快照"]
    end

    HW --> DEVICE
```

| 相關模組 | 文件 |
|---|---|
| 自訂開機載入程式（OTA 備援、長按按鍵救援） | [factory_bootloader.md](factory_bootloader.md) |
| 出廠應用程式（裝置上選單、GFX、SD 更新） | factory_app.md |


## 設計文件（儲存庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
