---
title: "出廠 Bootloader 模組"
---

# 出廠 Bootloader 模組

## 簡介

`factory_bootloader` 模組實作了自訂的 ESP-IDF 第二階段 bootloader 鉤子，可在所有支援的開發板變體上啟用**由硬體觸發的出廠救援模式**。當開機期間按住指定的救援按鈕時，bootloader 會自動備份 OTA 分割區選擇的中繼資料（`otadata`），並將其抹除以強制下一次開機進入出廠應用程式，隨後執行軟體重置——所有動作都在使用者應用程式開始執行之前完成。

之後，[出廠應用程式](factory_app.md)會在自身啟動期間還原已備份的 `otadata`，確保從救援選單中關閉電源後，裝置在下一次正常開機時會回到正確的 OTA 韌體。

本模組是出廠救援系統的進入點，並與下列元件協同運作：
- **[factory_app](factory_app.md)** — 救援使用者介面（燒錄、分割區選擇、SD 更新）
- **[factory_tools](factory_tools.md)** — 部署完整出廠韌體套件的燒錄指令碼
- **[build_system](tools_build_scripts.md)** — 各開發板變體的建置流程

---

## 系統開機架構

```mermaid
graph TB
    subgraph "開機 / 重置"
        ROM[ROM 開機載入程式]
    end

    ROM --> BL["ESP-IDF 2nd-Stage Bootloader\n(custom hooks linked in)"]

    BL --> BEFORE["bootloader_before_init()\n- reserved, currently no-op"]
    BEFORE --> AFTER["bootloader_after_init()\n- recovery trigger detection"]

    AFTER -- "未按住按鈕" --> READ_OTA["Read otadata\nSelect OTA partition"]
    READ_OTA --> OTA_APP["Normal OTA Application\n(app0 / app1)"]

    AFTER -- "Button held\n→ backup + erase otadata\n→ software reset" --> BL2["Bootloader re-runs\notadata empty → selects factory"]
    BL2 --> FACTORY["Factory Application\n(factory partition)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- first call in app_main"]
    RESTORE --> MENU["救援選單\n（燒錄 / 啟動 / SD 更新）"]
    MENU -- "使用者選取 OTA 啟動" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **核心概念：** bootloader 與 factory 應用程式透過單一共用的 flash 磁區（備份磁區）協同運作。bootloader 寫入該磁區；factory 應用程式則讀取並清除它。整個過程不涉及 IPC 或共用 RAM——只有 flash。

---

## 模組結構

每塊開發板都在其 `Factory/` 目錄樹中的兩個平行位置提供 bootloader 鉤子（hooks）：

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

對特定開發板而言，這兩個檔案在功能上是相同的。`bootloader_components/` 路徑是標準的整合路徑：ESP-IDF 在編譯 bootloader 時，會自動偵測並連結放置於該路徑下的任何元件。

### 含有此模組的開發板

| 開發板 | 模組標籤 | 恢復按鈕 | 蜂鳴器回饋 |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader`（本模組） | GPIO0（BOOT 按鈕） | 否 |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | 是 |

> 專案中所有其他開發板（esp32_3248s035c、esp32s3_8048s043c 等）都共用相同的恢復機制，但僅在 [factory_app](factory_app.md) 中實作；它們沒有隨附自訂的 bootloader 元件。bootloader 模組是專屬於各開發板的，並與主韌體分開編譯。

---

## 元件架構

```mermaid
graph LR
    subgraph "hooks.c - 自訂開機載入程式"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - 僅限開機載入程式環境"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "僅限 PiBot Pendant v1.0 變體"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Bootloader 環境限制:**自訂 hook 執行於 ESP-IDF 第二階段 bootloader 內。沒有 FreeRTOS、沒有堆積記憶體分配器、沒有週邊驅動程式——只能使用 ROM 函式與 HAL 暫存器層級的 GPIO / SPI-flash API。

---

## 救援觸發流程

```mermaid
flowchart TD
    START([bootloader_after_init 被呼叫]) --> INIT_GPIO["設定救援按鈕 GPIO：\n 引腳選擇 · 輸入啟用 · 上拉啟用\n→ 100 ms 穩定延遲"]

    INIT_GPIO --> INIT_BUZ{PiBot 版本？}
    INIT_BUZ -- 是 --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- 否 --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()？\n5 次取樣 × 5 ms\n5 次中有 ≥ 3 次 LOW = 已按下"}
    CHECK -- "未按下" --> NORMAL([返回，正常啟動繼續進行])
    CHECK -- "已按下" --> BEEP1{PiBot？}
    BEEP1 -- 是 --> SH["beep_short()\n短確認音"]
    BEEP1 -- 否 --> WAIT
    SH --> WAIT

    WAIT["輪詢按鈕放開\n間隔 10 ms，最長 5 秒"]
    WAIT --> TO{"逾時？"}
    TO -- "≥ 5 秒仍按住" --> ABORT([中止 - 返回正常啟動])
    TO -- "5 秒內放開" --> DELAY1["100 ms 延遲"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{成功？}
    SUCCESS -- "任何步驟發生錯誤" --> ERR_BEEP{PiBot？}
    ERR_BEEP -- 是 --> BEEP_ERR["beep_error()\n錯誤音"]
    ERR_BEEP -- 否 --> RETURN_ERR([返回 - 正常啟動])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- OK --> BEEP2{PiBot？}
    BEEP2 -- 是 --> CF["beep_confirm()\n2700 Hz → 3200 Hz 雙音調"]
    BEEP2 -- 否 --> DELAY2
    CF --> DELAY2["200 ms 延遲"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([重新啟動 - bootloader 選擇出廠模式])
```

### 按鈕去抖動演算法

`is_button_pressed()` 會每隔 5 ms 取樣五次 GPIO，只有在其中至少三次讀為 LOW 時才回傳 `true`。這個 25 ms 的視窗可濾除輸入線上的電氣雜訊，而無須額外的硬體去抖動電路。

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

---

## 快閃記憶體配置與備份策略

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>Bootloader - ROM + 第二階段<br/><i>自訂勾子連結於此</i>"]
    B["<b>0x8000</b><br/>分割區表"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - 主應用程式 NVS"]
    D["<b>0xD000 - 0xEFFF</b><br/>NVS 備份區域 - 磁區 A 與 B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← 備份磁區</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF 其餘]<br/><i>由 bootloader 寫入,由 factory 應用程式清除</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>由 bootloader 抹除 → 強制選取 factory 分割區"]
    G["<b>factory 分割區</b><br/>復原應用程式"]
    H["<b>ota_0  (app0)</b><br/>一般韌體"]
    I["<b>ota_1  (app1)</b><br/>替代韌體 - 若存在的話"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### 備份磁區佈局（位於 `0xF000`）

| 偏移量 | 大小 | 內容 |
|--------|------|---------|
| `0x000` | 32 B | `otadata` 項目 1 — 磁區 1 的複本 |
| `0x020` | 32 B | `otadata` 項目 2 — 磁區 2 的複本 |
| `0x040` | 4 B  | 魔術數字 `0xAA55AA55` — 有效備份標記 |
| `0x044` | 其餘 | `0xFF` — 已抹除、未使用 |

魔術數字是出廠應用程式在啟動時檢查的哨兵值。若其不存在或不正確，就不會嘗試還原，出廠應用程式會正常執行（例如，使用者是透過分割區開機命令啟動它，而非透過復原觸發機制）。

---

## OTA 資料備份與還原週期

```mermaid
sequenceDiagram
    participant User as 使用者
    participant BL as 自訂 Bootloader
    participant Flash as SPI Flash
    participant FA as 出廠應用程式
    participant OTA as OTA 應用程式

    Note over User,OTA: 階段 1 - 觸發救援（開機時按住按鈕）

    User->>BL: 開機時按住救援按鈕
    BL->>Flash: 讀取 otadata[0x10000] → entry1（32 B）
    BL->>Flash: 讀取 otadata[0x11000] → entry2（32 B）
    BL->>Flash: 抹除備份扇區 [0xF000]
    BL->>Flash: 在 0xF000 寫入 [entry1 | entry2 | 0xAA55AA55]
    BL->>Flash: 抹除 otadata 扇區 1 [0x10000]
    BL->>Flash: 抹除 otadata 磁區 2 [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: 開機程式重新執行 - otadata 為空 → 選擇 factory 分割區

    BL->>FA: 開機 Factory 應用程式

    Note over User,OTA: 階段 2 - Factory 應用程式啟動（在任何 UI 之前先還原）

    FA->>Flash: 讀取 0xF040 的 magic
    Flash-->>FA: 0xAA55AA55 → 確認有效備份
    FA->>Flash: 從 0xF000 讀取 entry1（32 B）
    FA->>Flash: 從 0xF020 讀取 entry2（32 B）
    FA->>Flash: 抹除 otadata 磁區 1 [0x10000]
    FA->>Flash: 抹除 otadata 磁區 2 [0x11000]
    FA->>Flash: 寫入 entry1 → 0x10000
    FA->>Flash: 寫入 entry2 → 0x11000
    FA->>Flash: 抹除備份扇區 [0xF000]  ← 清除標記

    Note over User,OTA: 階段 3 - 救援選單互動

    FA->>User: 顯示救援選單
    alt 使用者透過 SD 卡燒錄新韌體
        User->>FA: 選取 "SD → app0" / "SD → app1"
        FA->>Flash: 將新韌體寫入 OTA 分割區
    else 使用者選取要啟動的分割區
        User->>FA: 選取 "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → 開機程式讀取已還原的 otadata → 啟動正確的 OTA 應用程式

    Note over Flash: 備份扇區已清除 - 下次開機時不會進行錯誤的還原
```

---

## 函式參考

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

空函式，其唯一目的是防止連結器捨棄自訂的 bootloader 元件。ESP-IDF 的 bootloader 連結步驟會無聲地捨棄沒有任何被參照符號的目標檔。此函式在 ESP-IDF 的 bootloader hook 標頭檔中以 `extern` 宣告；以名稱參照它會將整個編譯單元拉進連結。

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

由 ESP-IDF 的第二階段 bootloader 在任何硬體週邊初始化**之前**呼叫。目前為空操作（no-op），保留供未來使用，例如早期時脈設定或電源軌時序控制。

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

由 bootloader 在所有標準硬體初始化完成**之後**呼叫。這是主要的救援觸發進入點。步驟如下：

1. 將救援按鈕 GPIO 設定為輸入，並啟用內部 pull-up。
2. 選擇性啟用蜂鳴器 GPIO 輸出（僅限 PiBot 版本）。
3. 等待 100 ms，讓 pull-up 電壓穩定。
4. 使用 `is_button_pressed()` 取樣按鈕狀態。
5. 若未按下 → 立即返回（正常啟動路徑繼續執行）。
6. 若已按下 → 等待放開（最長 5 秒），然後呼叫 `backup_and_erase_otadata()` 並發出 `esp_rom_software_reset_system()`。

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

若給定的 GPIO 引腳在間隔 5 ms 取樣的 5 次取樣中，至少有 3 次讀為 LOW，則回傳 `true`。此為低電位有效（Active-LOW）按鍵邏輯；在呼叫之前，必須先將該 GPIO 設定為具上拉電阻的輸入模式。

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

使用 ROM SPI-flash API（在 bootloader 環境中可用）的核心 flash 操作例程。依序執行的操作如下：

| 步驟 | ROM API | Flash 位址 |
|------|---------|---------------|
| 讀取 `otadata` 項目 1 | `esp_rom_spiflash_read` | `0x10000`（32 B） |
| 讀取 `otadata` 項目 2 | `esp_rom_spiflash_read` | `0x11000`（32 B） |
| 抹除備份扇區 | `esp_rom_spiflash_erase_sector` | 扇區 `0xF` → `0xF000` |
| 寫入備份 + magic | `esp_rom_spiflash_write` | `0xF000`（4096 B） |
| 抹除 `otadata` 扇區 1 | `esp_rom_spiflash_erase_sector` | 扇區 `0x10` → `0x10000` |
| 抹除 `otadata` 扇區 2 | `esp_rom_spiflash_erase_sector` | 扇區 `0x11` → `0x11000` |

每個步驟都會獨立檢查。任何一個步驟失敗時，函式會記錄錯誤，並（在 PiBot 上）發出 `beep_error()`，然後提前返回——如此可保持 `otadata` 完整，並讓正常的開機程序順利進行。

---

### PiBot Pendant v1.0 — 蜂鳴器輔助函式

這些函式只存在於 `pibot_pendant_v1_0_bootloader` 變體中。它們使用直接的 GPIO 位元翻轉（bit-banging）——不使用硬體計時器、也不使用 PWM 週邊——因此與 bootloader 的執行環境相容。

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

在要求的持續時間內，以要求的頻率翻轉 `BUZZER_PIN` 上的 GPIO，產生方波。半週期 = `1 000 000 / (2 × frequency)` µs。計時透過 `esp_rom_delay_us()` 完成。

#### `beep_short()`

當恢復按鈕的 presses 首次被確認時，播放一聲短音。讓使用者立即聽到聲音回應，確認該操作已被識別。

#### `beep_confirm()`

兩音上升序列 — 2700 Hz 後接 3200 Hz，中間間隔 100 ms — 在 `otadata` 成功備份並抹除後播放。表示恢復出廠設定序列已確定執行。

#### `beep_error()`

在 `backup_and_erase_otadata()` 內任何快閃讀寫失敗時播放的錯誤音。表示恢復序列無法完成，系統將退回正常啟動流程。

---

## 開發板變體比較

| 屬性 | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| 模組標籤 | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| 恢復按鈕 | GPIO0（BOOT，低電位有效） | BTN3（GPIO，低電位有效） |
| 蜂鳴器 | 無 | 有 — GPIO 位元翻轉模擬 |
| 按鈕按下時的嗶聲 | — | `beep_short()` |
| 備份成功時的嗶聲 | — | `beep_confirm()` |
| 快閃錯誤時的嗶聲 | — | `beep_error()` |
| 恢復過程中的顯示 | 無（無顯示器開發板） | ILI9341（透過 factory app） |
| 分割區 CSV | `partitions_16mb.csv` | 各開發板專屬 CSV |

---

## 設定常數

定義於各開發板的 `hooks.c` 中。**必須**與該開發板的分割區表格 CSV 保持同步。

| 常數 | 值 | 說明 |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 快閃抹除單位 — 4096 B |
| `BOOT_BUTTON_PIN` | `0`（WROOM-CAM） | 恢復觸發用的 GPIO 引腳 |
| `OTADATA_OFFSET` | `0x10000` | `otadata` 分割區起始位址 |
| `OTADATA_SECTOR_1` | `0x10` | 快閃磁區索引 — `otadata` 項目 1 |
| `OTADATA_SECTOR_2` | `0x11` | 快閃磁區索引 — `otadata` 項目 2 |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | 備份磁區起始位址 |
| `OTADATA_BACKUP_SECTOR` | `0xF` | 快閃磁區索引 — 備份 |
| `OTADATA_ENTRY_SIZE` | `32` | 單一 `otadata` 項目的位元組大小 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 有效備份的標記值 |
| `RELEASE_TIMEOUT_US` | `5 000 000` | 按鈕放開的最大等待時間（5 s） |
| `POLL_INTERVAL_US` | `10 000` | 按鈕輪詢週期（10 ms） |

---

## 整合 — 新增開發板

若要為新開發板加入出廠開機程式恢復功能：

1. **建立元件目錄：**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **從最接近的現有變體複製 `hooks.c`** 並進行更新：
   - 將救援按鈕的 GPIO 常數調整為與該開發板硬體相符。
   - 將 `OTADATA_OFFSET` 與 `OTADATA_BACKUP_OFFSET` 調整為與新開發板的分割區 CSV 相符。
   - 若開發板配有蜂鳴器，請新增 `buzzer_tone()` / `beep_*()` 辅助函式。

3. **在 `custom_bootloader/` 中新增 `CMakeLists.txt`**：
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **驗證分割區 CSV** — 備份磁區位址不得與任何應用程式所定義的分割區重疊。

5. **更新出廠應用程式**（`main.c`），使用相同的 `OTADATA_BACKUP_OFFSET` 與 `BACKUP_MAGIC` 值，讓 `restore_otadata_from_backup()` 能夠找到由開機載入程式寫入的備份。

6. **部署** 使用開發板的出廠工具腳本 — 關於 `flash_all.py` 與 `flash_factory.py` 輔助程式，請參閱 [factory_tools](factory_tools.md)。

---

## 安全性屬性

| 屬性 | 如何確保 |
|---|---|
| 按鈕按住過久不會遺失資料 | 放開逾時（5 秒）：若未放開，就不會呼叫 `backup_and_erase_otadata()` |
| 快閃記憶體錯誤不會遺失資料 | 每次快閃操作都會獨立檢查；函式會在 `otadata` 被抹除之前提前返回 |
| 具冪等性的出廠開機 | 成功還原後，備份磁區會由出廠應用程式清除；未按下按鈕而再次進入出廠模式時，找不到有效的 magic，便會跳過還原 |
| 不依賴 FreeRTOS / 堆積記憶體 | 僅使用 ROM 的 SPI 快閃與 ROM 延遲函式 — 在開機載入程式環境中皆有效 |
| 分割區對齊 | `hooks.c` 中的常數必須與 CSV 一致；不一致之處會在開發板啟動驗證階段被發現 |

---

## 相關文件

- [factory_app.md](factory_app.md) — 救援選單、`restore_otadata_from_backup()`、SD 燒錄工作流程
- [factory_tools.md](factory_tools.md) — `flash_all.py` 與 `flash_factory.py` 部署腳本
- [build_system.md](tools_build_scripts.md) — 各開發板的建置變體流程
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — 支援蜂鳴器的 PiBot Pendant v1.0 開機載入程式變體


## 設計文件（儲存庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
