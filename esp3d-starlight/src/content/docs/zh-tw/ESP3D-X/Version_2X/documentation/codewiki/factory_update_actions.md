---
title: "出廠更新操作"
---

# 出廠更新操作

## 總覽

`factory_update_actions` 模組實作了由出廠分割區應用程式執行的**還原與更新操作**。它是還原選單的運作核心：可從 SD 卡燒錄新的韌體或 UI 資源、在 OTA 應用程式分割區之間切換，並還原 OTA 資料磁區，讓在還原環境中進行的斷電重啟一律會回到正確的應用程式槽位。

此模組會在所有支援的開發板變體上執行。其邏輯在所有開發板上**完全相同**；只有顯示驅動程式的 include 與版面縮放常數（`FONT_WIDTH`、`BTN_CIRCLE_R`、`SCREEN_WIDTH`）在各實作之間有所不同。每個開發板都在 `boards/<board>/Factory/main/main.c` 內保存自己的副本。

### 在出廠應用程式中的位置

出廠應用程式是一個獨立的 ESP-IDF 應用程式，存放在專屬的 `factory` 快閃分割區中，與主韌體完全分離，且不依賴 LVGL。出廠應用程式內的模組階層如下：

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## 架構

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(啟動時 - 優先於所有其他動作)"]
    Probe["probe_sd_files\n(重新整理 SD 可用性旗標)"]
    Menu["factory_menu_system\n(使用者選擇)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(燒錄韌體)"]
    SDres["action_sd_update_res\n(燒錄資源)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["SD 卡\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n（僅限 ENABLE_SNAPSHOT）"]

    AppMain -->|"首次呼叫"| Restore
    AppMain -->|"選單已就緒"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"選填"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"選填"| Snapshot
    Restore --> FlashAPI
```

---

## 子模組

本模組分為三個功能區域，每個區域皆有各自獨立的完整文件說明。

### 1. [OTA 資料備份與還原](factory_update_actions_otadata.md)

實作 **`restore_otadata_from_backup`**。它只在啟動時呼叫一次 —— 在顯示、SD 或選單初始化之前 —— 會從分割區表之前的保留快閃位址（`0xB000`）讀取 ESP32 OTA 資料磁區的備份副本，以 32 位元魔術數字（`0xAA55AA55`）進行驗證，再寫回真正的 OTA 資料位置（`0x10000`/`0x11000`）。這確保在救援環境中重新開機時，能在不需使用者介入的情況下恢復到正確的主應用程式槽位。

重點摘要：
- 備份是由**主韌體**（於 `esp444.cpp` 中）在將開機分割區切換為 `factory` 之前寫入的。
- 需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為 `0xB000` 位於第一個分割區項目之前。
- 成功還原後，備份磁區會立即被抹除，以避免後續啟動時重複還原。
- 當沒有有效的備份時會回傳 `false`（不做任何事）—— 正常的冷啟動會靜默跳過。

### 2. [SD 卡快閃操作](factory_update_actions_sd_flash.md)

實作 **`probe_sd_files`**、**`action_sd_update`** 與 **`action_sd_update_res`**。

- **`probe_sd_files`** —— 掛載 SD 卡並檢查 `esp3dfw.bin` 與 `ui_resources.bin`。設定 `sd_has_fw` 與 `sd_has_res` 布林旗標，供選單用來顯示／隱藏 SD 可用性指示。於啟動時以及從任何失敗的更新返回後呼叫。

- **`action_sd_update(target_label)`** —— 完整的 OTA 韌體快閃：開啟 `esp3dfw.bin`，驗證檔案大小是否符合目標分割區，呼叫 `esp_ota_begin` → 以 1 KB 為單位迴圈執行 `esp_ota_write`（每次迴圈更新 `draw_progress`）→ 呼叫 `esp_ota_end`、設定開機分割區、將檔案重新命名為 `esp3dfw.ok`，然後重新啟動。任何失敗都會透過 `esp_ota_abort` 中止，並重新命名為 `esp3dfw.bad`。

- **`action_sd_update_res`** —— 資源分割區快閃：開啟 `ui_resources.bin`，讀取其 16 位元組的建置標頭（`"ESP3"` + 12 字元的變體字串）以記錄變體不符的情形，抹除整個 `ui_resources` 資料分割區，然後透過 `esp_partition_write` 以 1 KB 為單位寫入。成功時重新命名為 `ui_resources.ok` 並重新啟動；失敗時重新命名為 `ui_resources.bad`。

### 3. [開機分割區與動作分派](factory_update_actions_dispatch.md)

實作 **`boot_partition`**、**`action_boot_partition`** 與 **`execute_selected_action`**。

- **`boot_partition(label)`** —— 底層輔助函式：使用 `esp_partition_find_first` 依標籤尋找分割區，呼叫 `esp_ota_set_boot_partition`，然後執行 `esp_restart`。

- **`action_boot_partition(label)`** —— UI 包裝：顯示一行狀態（例如 "Booting app0…"），呼叫 `boot_partition`，若找不到分割區則透過 `show_status` 顯示錯誤。

- **`execute_selected_action`** —— 中央分派 switch：讀取所選選單項目的 `menu_action_t` 值，並路由到正確的動作函式。

---

## `menu_action_t` 列舉

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` 與 `MENU_ACTION_SD_UPDATE_APP1` 只有在執行階段由 `esp_partition_find_first` 偵測到 `app1` 分割區時，才會顯示出來。

---

## 關鍵常數

| 常數 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 實際的 OTA 資料磁區位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000`（4 KB） | Flash 抹除單位 |
| `OTADATA_ENTRY_SIZE` | `32` 位元組 | 一筆 OTA 資料項目的大小 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 分割區表之前的備份位址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 驗證是否存在真正的備份 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上的韌體二進位檔 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 成功時重新命名的目標 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 失敗時重新命名的目標 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上的資源二進位檔 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 成功時重新命名的目標 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 失敗時重新命名的目標 |

> ⚠️ `OTADATA_BACKUP_OFFSET` 必須與主韌體（`esp444.cpp`）中所使用的值完全一致。若不一致，還原功能會無聲地失效。

### 必要的 sdkconfig 項目

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

出廠應用程式會刻意寫入分割表以下的 flash 位址（`0xB000`）。此旗標是 OTA 資料還原功能得以正常運作的必要條件。

---

## 更新流程圖

### 韌體燒錄（`action_sd_update`）

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as SD 卡（sdcard_mount / fopen）
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: 選擇 "SD → app0" 或 "SD → app1"
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop 1 KB 區塊直到 EOF
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### 資源燒錄（`action_sd_update_res`）

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as SD 卡
    participant P as ui_resources 分割區
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - log "ESP3" + 變體標籤
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop 1 KB 區塊直到 EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### OTA 資料還原（`restore_otadata_from_backup`）

```mermaid
flowchart TD
    A[app_main 開始] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{magic ==\n0xAA55AA55？}
    C -->|否／讀取錯誤| Z[return false - 跳過還原]
    C -->|是| D["讀取 entry1 @ 0xB000\n讀取 entry2 @ 0xB020\n（各 32 位元組）"]
    D --> E{兩個項目\n是否全為 0xFF？}
    E -->|是 - OTA 為出廠預設值| F[跳過分割區寫入]
    E -->|否| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\n清除備份"]
    I --> J[return true]
```

---

## 開發板版本

所有支援的開發板共用相同的更新邏輯。差異僅限於顯示驅動程式的 include，以及一個用於 SD 卡晶片選取（chip-select）的 IO 擴充器初始化呼叫：

| 開發板 | LCD 驅動程式 | SD CS | 備註 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | 具備核心功能；`app1` 插槽項目隱藏（單插槽） |
| `esp32_3248s035c` | ST7796 | GPIO | 完整模組 |
| `esp32_3248s035r` | ST7796 | GPIO | 完整模組 |
| `esp32s3_4827s043c` | ILI9485 | GPIO | 完整模組 |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | 在任何 SD 存取之前，必須先初始化 CH422G I²C IO 擴充器 |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | 完整模組 |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | 完整模組 |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | 完整模組 |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | 完整模組 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | 完整模組 |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | 完整模組 + 自訂 bootloader 掛鉤 |

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | 子模組：OTA 資料備份與還原 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | 子模組：SD 卡韌體與資源燒錄操作 |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | 子模組：開機分割區管理與動作分派 |
