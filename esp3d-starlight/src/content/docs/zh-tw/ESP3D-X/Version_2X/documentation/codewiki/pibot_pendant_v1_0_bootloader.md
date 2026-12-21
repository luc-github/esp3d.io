---
title: "PiBot Pendant v1.0 — 自訂 Bootloader"
---

# PiBot Pendant v1.0 — 自訂 Bootloader

## 總覽

`pibot_pendant_v1_0_bootloader` 模組為 PiBot CNC Pendant v1.0 硬體實作了**自訂 ESP-IDF bootloader 鉤子（hooks）**。它唯一的职责，就是在不需要任何主機電腦或序列連線的情況下，實作**由硬體觸動的出廠還原**。

當裝置在**按住 BTN3（GPIO17）**的狀態下開機時，bootloader 會攔截開機流程，將目前的 OTA 路由資料備份到保留的 flash 磁區，再抹除使用中的 OTA 資料，讓 ESP-IDF bootloader 在下次開機時選擇 factory 分割區，然後執行軟體重置。放開按鈕之後，裝置會直接開機進入[出廠應用程式](pibot_pendant_v1_0_factory_app.md)，由它從備份還原 OTA 路由資料——因此之後再次斷電重啟時，就會回到還原之前所執行的一個 OTA 分割區。

本模組在 **FreeRTOS 啟動之前**運作，因此只使用 ROM 層級的基本原語（`esp_rom_*`、`gpio_ll_*`）。不使用 IDF driver、不使用 LVGL、不使用 heap。

---

## 模組原始碼配置

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

兩個檔案實作了完全相同的邏輯。**`bootloader_components/`** 路徑是目前 ESP-IDF 5.x 建議的整合方式（以元件形式與主專案並列）。**`custom_bootloader/`** 路徑則是較舊的方式。兩者皆保留，以支援不同的建置設定。

---

## 架構

### 在開機順序中的位置

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### 元件關係

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## 快閃記憶體佈局

開機程式（bootloader）及其備份磁區必須謹慎放置，以避免與分割表或任何資料分割區重疊。相關限制已以行內註解的形式記錄於 `hooks.c` 中，並摘要如下。

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### 備份磁區限制

| 限制 | 數值／原因 |
|---|---|
| **最小位址** | `≥ 0x6000` — 必須位於 bootloader 二進位檔結尾之後（約 0x5980） |
| **最大位址** | `≤ 0xB000` — 必須位於 0xC000 的分割區表之前（備份 + 4 KB ≤ 0xC000） |
| **對齊** | 必須為 4 KB 對齊（flash 磁區邊界） |
| **位於分割區之外** | ESP-IDF 的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`（預設值）會中止對已知分割區位址的寫入。0xB000 位於 0xD000 的 NVS 之前，因此是安全的。 |
| **選定的偏移量** | **0xB000**（符合 8 MB pibot_pendant_v1_0 版面配置的所有限制） |

> ⚠️ **移植警告**：調整為不同開發板時，請依據實際的 bootloader 二進位檔大小與 `CONFIG_PARTITION_TABLE_OFFSET` 重新計算 `OTADATA_BACKUP_OFFSET`。**相同的數值必須在 `hooks.c`（bootloader）與 `main.c`（factory app）中以完全相同的方式定義**。

> ⚠️ **SDK 設定需求**：factory app 的 sdkconfig **必須**設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，`esp_flash_erase_region()` 才能清除備份磁區（該磁區位於第一個分割區之下）。請參見 `sdkconfig.8mb` 與 `docs/Factory/factory_app_technical_doc.md`。

---

## 救援程序（詳細流程）

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

---

## API 參考

所有函式皆為 `static`（模組私有），三個 ESP-IDF hook 進入點除外。未發布任何標頭檔；這些 hook 由 IDF bootloader 框架依名稱慣例呼叫。

### Bootloader Hook 進入點

#### `void bootloader_hooks_include(void)`

**用途**：ESP-IDF 自訂 bootloader hook 機制所需、對連結器可見的符號。呼叫此函式可強制連結器納入 hooks 目標檔案。不含任何邏輯。

---

#### `void bootloader_before_init(void)`

**用途**：由 IDF bootloader 框架在任何硬體初始化**之前**呼叫。目前保留供未來使用（空函式主體）。

**時機**：在時鐘、Flash 或 GPIO 初始化之前。

---

#### `void bootloader_after_init(void)`

**用途**：主要的 hook 進入點。在 IDF bootloader 完成其自身的硬體初始化**之後**呼叫。實作完整的救援觸發邏輯。

**順序**：
1. 將 GPIO26 設為輸出（蜂鳴器）。
2. 將 GPIO17 設為輸入並啟用 pull-up（BTN3）。
3. 等待 100 ms 讓 pull-up 穩定。
4. 取樣 GPIO17；若未按下 → 立即返回（正常開機）。
5. 若已按下 → `beep_short()`，等待放開（最長 5 秒）。
6. 若按住超過 5 秒 → `HOOK_LOGW`，中止 → 返回（正常開機）。
7. `backup_and_erase_otadata()` → `beep_confirm()` → 軟體重置。

**限制**：不得使用任何 IDF driver API、FreeRTOS、堆積配置或 LVGL。僅使用 `esp_rom_*` 與 `gpio_ll_*` 基本原語。

---

### 內部函式

#### `static bool is_button_pressed(gpio_num_t pin)`

**用途**：具去彈跳功能的按鈕讀取。在 25 ms 內取樣 GPIO 5 次，若有 ≥ 3 次取樣讀為 LOW 則回傳 `true`（低電位有效按鈕，已啟用 pull-up）。

| 參數 | 說明 |
|---|---|
| `pin` | 要取樣的 GPIO 編號 |

**回傳值**：按鈕被視為已按下（多數決）時為 `true`。

**為何在 ROM 層做去彈跳**：在 bootloader 階段沒有中斷或硬體濾波可用。25 ms 內的 5 次取樣多數決可消除接觸彈跳與短暫雜訊，而無需計時週邊。

---

#### `static void backup_and_erase_otadata(void)`

**用途**：從 Flash 讀取兩個 otadata 磁區，將它們連同一個 magic 標記寫入位於 `OTADATA_BACKUP_OFFSET` 的備份磁區，然後抹除使用中的 otadata 磁區。此函式返回後，IDF bootloader（在下次重置時）會發現 otadata 為空，並退回至 factory 分割區。

**Flash 操作**（全部透過 `esp_rom_spiflash_*`）：

| 步驟 | 操作 | 位址 |
|---|---|---|
| 1 | 讀取 otadata entry 1（32 B） | `0x10000` |
| 2 | 讀取 otadata entry 2（32 B） | `0x11000` |
| 3 | 抹除備份磁區（4 KB） | `0xB000` |
| 4 | 寫入備份磁區（entry1 + entry2 + magic） | `0xB000` |
| 5 | 抹除 otadata 磁區 1（4 KB） | `0x10000` |
| 6 | 抹除 otadata 磁區 2（4 KB） | `0x11000` |

**錯誤處理**：任何 ROM SPI 失敗都會觸發 `beep_error()`（400 Hz、500 ms）並提前返回。此函式**不會**重置；呼叫端的救援順序被中止，並繼續進行正常開機。

**備份磁區配置**（位於 0xB000 的單一 4 KB 磁區內）：

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

---

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**用途**：以位元翻轉（bit-bang）方式實作的方波蜂鳴器驅動程式。使用 `esp_rom_delay_us` 忙碌迴圈，在要求的持續時間內以要求的頻率翻轉 GPIO26。

| 參數 | 說明 |
|---|---|
| `frequency` | 音調頻率（Hz） |
| `duration_ms` | 音調持續時間（毫秒） |

**為何採用位元翻轉**：在開機載入程式階段，LEDC 與 RMT 週邊尚未完成初始化。`esp_rom_delay_us` 是唯一可用的計時原語。

---

#### `static void beep_short(void)`

播放簡短的確認音調：**2700 Hz，持續 100 ms**。當偵測到 BTN3 被按下時立即觸發，以聲音回饋表示已進入救援模式。

---

#### `static void beep_confirm(void)`

播放兩聲確認音：**2700 Hz 持續 150 ms**、靜默 100 ms、**3200 Hz 持續 150 ms**。在 `backup_and_erase_otadata()` 成功之後、軟體重定之前播放。

---

#### `static void beep_error(void)` *（內部）*

播放低頻錯誤音：**400 Hz 持續 500 ms**。在 `backup_and_erase_otadata()` 內任何 flash 讀取／寫入失敗時播放。

---

## 硬體引腳配置

| 訊號 | GPIO | 方向 | 備註 |
|---|---|---|---|
| 蜂鳴器 | GPIO26 | 輸出 | 以軟體翻轉（bit-bang）產生方波 |
| BTN3 | GPIO17 | 輸入 | 低電平有效，已啟用內部 pull-up |
| BTN1 | GPIO4 | — | **開機時不使用** — GPIO4 是 ESP32 的 strapping 引腳；在 bootloader 階段使用它有可能改變開機模式 |
| BTN2 | GPIO16 | — | bootloader 不使用 |

---

## 日誌

bootloader 執行時，標準的 ESP-IDF 日誌系統尚未可用。`ESP_LOG*` 巨集會被 `CONFIG_BOOTLOADER_LOG_LEVEL_NONE` 移除。本模組自行定義了包裝 `esp_rom_printf` 的輕量函式：

| 巨集 | 一律輸出 | 由 `FACTORY_LOG_LEVEL` 控制 |
|---|---|---|
| `HOOK_LOGE` | ✅ 錯誤 | — |
| `HOOK_LOGW` | ✅ 警告 | — |
| `HOOK_LOGI` | — | ✅ 透過 CMakeLists.txt 中的 `ENABLE_FACTORY_DEBUG_LOG` 設定 |

`FACTORY_LOG_LEVEL` 預設為 `0`（資訊日誌被抑制）。在開發板的 `CMakeLists.txt` 中設定 `ENABLE_FACTORY_DEBUG_LOG=1` 即可啟用除錯輸出。

---

## 重要常數

| 常數 | 值 | 說明 |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — 在區域端定義；在 bootloader 環境中無法使用 |
| `BUZZER_PIN` | `GPIO_NUM_26` | 蜂鳴器輸出 |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | 救援觸發按鈕 |
| `OTADATA_OFFSET` | `0x10000` | otadata 在 flash 中的起始位置 — 必須與分割表一致 |
| `OTADATA_SECTOR_1` | `0x10`（16） | otadata 項目 1 的磁區索引 |
| `OTADATA_SECTOR_2` | `0x11`（17） | otadata 項目 2 的磁區索引 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 保留的備份磁區 — **必須與 factory app 的 `main.c` 一致** |
| `OTADATA_BACKUP_SECTOR` | `0x0B`（11） | 備份的磁區索引 |
| `OTADATA_ENTRY_SIZE` | `32` | 一個 otadata 項目的大小（位元組） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic 標記的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | magic 值 — 向 factory app 表示備份有效 |
| `RELEASE_TIMEOUT_US` | `5,000,000` | 等待按鈕放開的最長時間 5 秒 |
| `POLL_INTERVAL_US` | `10,000` | 等待期間的輪詢間隔 10 ms |

---

## 與 factory app 的關係

bootloader 與 factory app 構成**兩階段救援交握**。bootloader 寫入備份並觸發 factory 開機；factory app 讀取備份並還原 OTA 路由，之後才顯示任何 UI。

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

See [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) for the `restore_otadata_from_backup` implementation in `main.c`.

---

## 整合路徑

This module provides two directory layouts, corresponding to two ESP-IDF integration methods:

### `bootloader_components/custom_bootloader/` (current, ESP-IDF 5.x)

Placed as a **component** alongside the factory app project. ESP-IDF automatically discovers it and links the hooks into the bootloader binary at build time. Recommended for ESP-IDF 5.x projects.

### `custom_bootloader/` (legacy)

The older ESP-IDF approach: a `custom_bootloader` directory at project root level. Used by ESP-IDF 4.x. Kept for compatibility.

Both paths compile and link identically; choose based on the ESP-IDF version in use.

---

## 與其他開發板 Bootloader 的比較

The `ESP32_S3_WROOM_CAM` board uses a structurally identical bootloader hook pattern (`backup_and_erase_otadata`, `is_button_pressed`, `bootloader_after_init`) but without the buzzer feedback functions. The pibot_pendant_v1_0 bootloader extends this baseline with audio feedback suited to the pendant's physical buzzer.

| Feature | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅（無動作） | ✅（無動作） |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅（GPIO26） |
| Recovery button GPIO | board-specific | GPIO17 (BTN3) |

---

## 編譯注意事項

- **Target**: ESP32 (Xtensa LX6 dual-core), 8 MB SPI flash
- **ESP-IDF version**: 5.x
- **Bootloader binary size**: ~18 816 bytes (~0x4980) — determines minimum backup sector address
- **Partition table offset**: `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** must be set in the **factory app** sdkconfig (not the bootloader sdkconfig). See `sdkconfig.8mb`.
- Debug logging: set `ENABLE_FACTORY_DEBUG_LOG=1` in `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt`

---

## 同層模組

| Module | Role |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | Factory application: restores otadata backup, provides SD update and partition management UI |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Board Support Package: LVGL, touch, encoder, button, potentiometer, switch drivers for the main firmware |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | Python build automation scripts for variant builds |

For the hardware pin map and schematics, see `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`.  
For the factory app technical constraints (dangerous-write, sdkconfig), see `docs/Factory/factory_app_technical_doc.md`.


## 設計文件（儲存庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
