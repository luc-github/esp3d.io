---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## 總覽

`factory_update_actions_otadata` 模組實作了工廠救援應用程式所使用的 **OTA 資料分割區備份／還原機制**。它唯一的進入點 `restore_otadata_from_backup()` 會作為 **最優先執行的第一個操作** 在 `app_main()` 中執行 —— 早於顯示器初始化、早於任何硬體驅動程式、早於任何其他救援邏輯 —— 以確保即使使用者在進入救援環境後立即切斷電源，ESP32 的開機分割區選擇仍能安全地被還原。

本模組是雙邊通訊協定的接收端，其發送端位於主韌體的 `esp444.cpp` 指令處理程式中。兩端必須使用 **完全相同的快閃記憶體位址與相同的魔術值（magic value）**；任何不一致都會無聲地跳過還原，使裝置停留在工廠分割區上而無從脫困。

> **相關文件**
> - 上層模組：[factory_update_actions.md](factory_update_actions.md) —— 在執行前需要先有有效 otadata 的 SD 燒錄與分割區開機動作
> - 同層模組：[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) —— SD 韌體／資源燒錄操作
> - 同層模組：[factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) —— 選單動作分派
> - 開機程式對應項目：[custom_bootloader.md](factory_app.md) —— pibot pendant 的開機程式勾子，在更早的階段執行同等備份
> - 工廠應用程式進入點：[factory_app_entry.md](factory_app_entry.md) —— 完整的 `app_main()` 生命週期與初始化順序
> - 工廠選單：[factory_menu_system.md](factory_menu_system.md) —— 在此還原之後執行的救援選單
> - 專案工廠文件：`docs/Factory/`

---

## 架構位置

```mermaid
graph TD
    FW["主韌體\nesp444.cpp - ESP444 FACTORY 指令"]
    BACKUP["備份 otadata → 0xB000\n抹除 otadata → 開機進入 factory"]
    FACTORY_BOOT["Factory App 啟動\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["救援選單\nfactory_menu_system"]
    SD["SD 燒錄動作\nfactory_update_actions_sd_flash"]
    BOOT_ACT["開機分割區動作\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

還原程式會在啟動時**同步且無條件地**執行。若找不到備份（magic 不符或全部為 0xFF 的項目），函式會回傳 `false`，救援應用程式便會正常繼續執行。若找到備份，則會在使用者進行任何互動之前，先還原原本的 OTA 開機目標。

---

## Flash 配置

要理解這個模組，必須先了解它所運作的 flash 位址空間：

```mermaid
block-beta
    columns 1
    A["0x0000 - 第二階段開機載入程式"]
    B["~0x8000 - 開機載入程式結束位址（典型值）"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  （備份磁區 - 4 KB）"]
    D["0xC000 - 分割表  （CONFIG_PARTITION_TABLE_OFFSET）"]
    E["0xD000 - NVS 分割區  （第一個使用者分割區）"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  （OTA 資料 - 2 × 4 KB 磁區）"]
    H["0x12000 - app0 / 主韌體 OTA 槽位"]
```

| 常數 | 數值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 標準 ESP-IDF OTA 資料分割區（兩個 4 KB 磁區） |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 一個 flash 磁區 = 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 一個 OTA 狀態項目的大小（位元組） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份磁區——位於 bootloader 結束處與分割區表之間 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 確認存在有效備份的標記值 |

### 配置限制

位於 `0xB000` 的備份磁區符合全部四項硬性要求：

1. **位於 bootloader 結束之後**——在所有支援的開發板上，第二階段 bootloader 都位於 `0x0000–0x8000` 範圍內。
2. **位於分割區表之前**——在所有出廠 sdkconfig 中皆為 `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`。
3. **與任何分割區都不重疊**——第一個分割區（NVS）從 `0xD000` 開始。
4. **4 KB 對齊**——`0xB000 % 0x1000 == 0` ✓

> ⚠️ **移植到新開發板時：**請針對目標 flash 布局重新計算 `OTADATA_BACKUP_OFFSET`。請以相同的數值更新 **both** `boards/<board>/Factory/main/main.c` 與主韌體 `esp444.cpp`。兩份複本必須完全相同。

---

## 必要的建置設定

備份磁區 `0xB000` 位於**第一個已註冊分割區之下**。ESP-IDF 的 flash 驅動程式預設會中止對此類位址的寫入（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。出廠 sdkconfig 必須明確允許此行為：

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

這是刻意設計的：出廠應用程式是一個**具特權的救援工具**，它直接在一般分割表限制之外管理 flash。任何量產的主韌體應用程式都不應該模仿這種做法。

---

## 核心功能

### `restore_otadata_from_backup()`

**函式簽名**（所有開發板皆相同）：
```c
static bool restore_otadata_from_backup(void);
```

**傳回值：** 若找到並成功還原有效的備份則為 `true`；若不存在備份或項目為空則為 `false`。

**呼叫來源：** `app_main()`——最前面的第一條敘述，早於顯示器、硬體驅動程式或任何其他初始化程序。

### 逐步資料流程

```mermaid
flowchart TD
    START([app_main 啟動]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read：magic word\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\n且讀取成功？}

    MAGIC_CHECK -- "否" --> NO_BACKUP["記錄：找不到備份\nreturn false"]
    MAGIC_CHECK -- "是" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read：entry1（0xB000 處 32 位元組）\nesp_flash_read：entry2（0xB020 處 32 位元組）"]
    READ_ENTRIES --> EMPTY_CHECK{兩個 entry\n都是 0xFF？}

    EMPTY_CHECK -- "是（空備份）" --> SKIP_WRITE["記錄：空備份\n跳過寫入\n前往 clear_backup"]
    EMPTY_CHECK -- "否（資料有效）" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region：sector 0 @ 0x10000\nesp_flash_erase_region：sector 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty：esp_flash_write entry1 → 0x10000\nif !entry2_empty：esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region：備份 sector @ 0xB000\n（冪等性保護 - 防止重複還原）"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main 繼續執行\n一般還原流程"])
    DONE --> CONTINUE
```

### 實作備註

| 屬性 | 詳細說明 |
|---|---|
| **冪等性防護** | 備份磁區在還原嘗試之後**一律會被抹除**，不論是否有寫入資料。這樣可防止在未先寫入新備份的情況下再次進入出廠程式時，又執行第二次還原。 |
| **部分還原** | 每個 OTA 項目只有在包含非 0xFF 資料時，才會單獨寫入。只有一個 OTA 槽位的開發板（只有 `app0`，沒有 `app1`）其 `entry2` 會為空 — 系統會跳過它且不報錯。 |
| **不配置堆積記憶體** | 所有緩衝區（`entry1[32]`、`entry2[32]`）都是在堆疊上配置，符合本專案針對 ESP32 嵌入式目標的記憶體限制規則。 |
| **原始 Flash API** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` 使用 `NULL` 作為晶片控制代碼（預設晶片），並依絕對位址操作。這是刻意繞过分區 API，因為 `0xB000` 位於所有已註冊分區之外。 |
| **寫入時不傳遞錯誤** | 通過 magic 檢查之後的抹除與寫入傳回值都不會被檢查。在該時間點尚未初始化任何顯示，因此錯誤無法顯示。在正常的 flash 上，這裡的寫入失敗機率極低，且會被隱含地偵測到（裝置將無法開機到預期的分區）。 |

---

## 備份協定 — 雙韌體順序

```mermaid
sequenceDiagram
    participant User
    participant MainFW as 主韌體 (esp444.cpp)
    participant Flash
    participant FactoryApp as 出廠應用程式 (restore_otadata_from_backup)

    User->>MainFW: [ESP444]已收到 FACTORY 指令
    MainFW->>Flash: 讀取 otadata entry1 @ 0x10000 (32 位元組)
    MainFW->>Flash: 讀取 otadata entry2 @ 0x11000 (32 位元組)
    MainFW->>Flash: 寫入 entry1 → 0xB000
    MainFW->>Flash: 寫入 entry2 → 0xB020
    MainFW->>Flash: 寫入 BACKUP_MAGIC (0xAA55AA55) → 0xB040
    MainFW->>Flash: 抹除 otadata 扇區 (0x10000, 0x11000)
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: 裝置重新開機並進入出廠分割區

    FactoryApp->>Flash: 讀取 magic @ 0xB040
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: 讀取 entry1 @ 0xB000，entry2 @ 0xB020
    FactoryApp->>Flash: 抹除原始 otadata（0x10000、0x11000）
    FactoryApp->>Flash: 寫入 entry1 → 0x10000
    FactoryApp->>Flash: 寫入 entry2 → 0x11000
    FactoryApp->>Flash: 抹除備份磁區 @ 0xB000
    Note over FactoryApp: otadata 已還原為出廠前狀態
    FactoryApp->>FactoryApp: 繼續 → 顯示器初始化 → 救援選單
```

**設計理由：** 提早還原 otadata 意味著，如果使用者在工廠燒錄階段的任何時候切斷電源（在任何 SD 燒錄操作或明確的開機分割區選取之前），裝置將會重新開機並進入先前作用中的 OTA 分割區。若沒有這個還原動作，裝置在任何電源中斷後都會無限迴圈地進入 factory 應用程式。

---

## 與自訂 Bootloader 的關係

在 **pibot_pendant_v1_0** 主機板上，還存在額外的一層。當實體 BOOT 按鈕在開機時被按住，自訂 bootloader 會執行同等程度的備份，甚至早於任何應用程式有機會執行之前：

```mermaid
graph LR
    BL["自訂開機載入程式\nhooks.c - backup_and_erase_otadata\n若上電時按住 BOOT 按鈕則執行"]
    FA["出廠應用程式\nrestore_otadata_from_backup\n於 app_main 啟動時無條件執行"]

    BL -- "將備份寫入 0xB000\n（相同常數、相同通訊協定）" --> FA
    FA -- "從備份還原\n清除備份磁區" --> DONE["otadata 已還原"]
```

- 自訂 bootloader 路徑處理的是**主韌體無法啟動**的情況（例如 OTA 燒錄失敗之後）：備份會在 bootloader 階段寫入，此時任何 app 都還未執行。
- 出廠 app 還原仍然會被呼叫，並找到 bootloader 所寫入的備份——無論哪種情況，通訊協定都完全相同。
- 在所有其他開發板（沒有實體按鈕／沒有自訂 bootloader）上，唯一的進入途徑是 `[ESP444]FACTORY` 軟體命令，並由主韌體寫入備份。

完整細節請參見 [custom_bootloader.md](factory_app.md)，其中說明 bootloader 的掛載點。

---

## 與 `app_main()` 的整合

`app_main()` 中的呼叫順序是依設計固定的。`restore_otadata_from_backup()` 必須維持為**第一個被呼叫的函式**：

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

如果還原動作被延後到顯示器或 SD 卡初始化之後，在這些階段發生斷電就會讓 otadata 處於已抹除的狀態（之後每次開機都會啟動至 factory 分区）。

---

## 開發板涵蓋範圍

相同的 `restore_otadata_from_backup()` 實作（各開發板之間的原始碼完全相同）會被編譯進每個受支援開發板的 factory 分区中。目前 Flash 配置常數為所有開發板共用：

| 開發板 | 晶片 | 出廠顯示面板 | 自訂 Bootloader |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | 否 |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | 否 |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | 否 |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | 否 |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s070c` | ESP32-S3 | RGB 面板 | 否 |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | 否 |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | 否 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | 否 |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **是** |

---

## 錯誤處理總覽

| 情況 | 行為 |
|---|---|
| `esp_flash_read` 讀取 magic 失敗 | 記錄警告、回傳 `false`、正常繼續執行應用程式 |
| Magic 字樣不符（無備份） | 記錄除錯訊息、回傳 `false`、正常繼續執行應用程式 |
| 兩個項目全為 0xFF（備份為空） | 記錄警告、跳過寫入階段、仍會抹除備份磁區、`goto clear_backup` |
| 一個項目全為 0xFF、另一個有效 | 只寫入非空白的項目；跳過另一個 |
| `esp_flash_erase_region` / `esp_flash_write` 失敗 | 未檢查回傳值（此時顯示器尚不可用，無法顯示錯誤） |

---

## 移植檢查清單

當新增開發板或變更 flash 配置時：

- [ ] 重新計算 `OTADATA_BACKUP_OFFSET` — 確認四項配置限制（位於 bootloader 之後、分割表之前、不與分割區重疊、4 KB 對齊）。
- [ ] 以新的偏移量更新 `boards/<board>/Factory/main/main.c`。
- [ ] 在主韌體中以**相同**的偏移量更新 `main/core/commands/esp444.cpp`。
- [ ] 在該開發板的 factory `sdkconfig` 中確認 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
- [ ] 若該開發板使用自訂 bootloader，請以相同的偏移量更新 `boards/<board>/Factory/custom_bootloader/hooks.c`。
- [ ] 測試完整的往返流程：主韌體 → `[ESP444]FACTORY` → 作業中途重新斷電 → 裝置重新開機後回到原本啟用的 OTA 分割區（而非 factory 分割區）。
