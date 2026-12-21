---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

**ESP32S3-ZX3D50CE02S-USRC-4832** 開發板（480×320，ST7796 透過 Intel 8080 介面）的工廠還原應用程式進入點與流程調度邏輯。本模組實作了完整的還原選單：硬體初始化、OTA 備份還原、觸控導覽選單、SD 卡韌體燒錄、UI 資源燒錄，以及選擇性的螢幕截圖擷取。

---

## 目錄

1. [模組角色與範圍](#1-模組角色與範圍)
2. [開發板背景](#2-開發板背景)
3. [架構總覽](#3-架構總覽)
4. [模組分解](#4-模組分解)
5. [硬體初始化時序](#5-硬體初始化順序)
6. [OTA 備份還原機制](#6-ota-備份還原機制)
7. [選單系統](#7-選單系統)
8. [Flash 操作](#8-燒錄操作)
9. [顯示版面配置](#9-顯示版面配置)
10. [虛擬按鈕與觸控系統](#10-虛擬按鈕與觸控系統)
11. [截圖系統](#11-快照系統)
12. [日誌系統](#12-記錄系統)
13. [關鍵常數與設定](#13-關鍵常數與設定)
14. [資料流](#14-資料流)
15. [相關模組](#15-相關模組)

---

## 1. 模組角色與範圍

本模組是 ZX3D50CE02S-USRC-4832 開發板工廠還原應用程式的**最頂層調度器**。它從 ESP32-S3 的 `factory` OTA 分割區執行，且只能透過主手控制器韌體發出的軟體 `[ESP444]FACTORY` 指令進入——**不是**透過開機時按住實體按鈕（此開發板沒有任何實體按鈕）。

**本模組負責的部分：**

| 職責 | 函式 |
|---|---|
| 應用程式進入點 | `app_main()` |
| 硬體初始化調度 | 依序初始化 顯示器 → 背光 → gfx → 按鈕 → 編碼器 → 觸控 → 蜂鳴器 |
| OTA 備份還原 | `restore_otadata_from_backup()` |
| 選單繪製與導覽 | `draw_menu()`、`menu_move()`、`menu_select()` |
| 分割區開機切換 | `boot_partition()`、`action_boot_partition()` |
| 從 SD 卡燒錄韌體 OTA | `action_sd_update()` |
| 從 SD 卡燒錄 UI 資源 | `action_sd_update_res()` |
| 輸入分派（觸控＋實體） | `dispatch_button()`、`touch_hint_hit_test()` |
| 進度與結果繪製 | `draw_progress()`、`draw_result()` |
| 螢幕截圖（選擇性） | `snapshot_take()`、`snapshot_check()` |

**本模組不負責的部分**（委派給同層模組）：

- 底層顯示器驅動與像素繪製原語 → 請見 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- 按鈕、編碼器、觸控、蜂鳴器驅動 → 請見 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- SD 卡挂载／卸載 → 請見 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- Flash 與工廠部署工具 → 請見 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. 開發板背景

| 屬性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| 開發板 ID | ESP32S3-ZX3D50CE02S-USRC-4832 |
| 顯示器 | 480×320，ST7796 控制器，透過 Intel 8080（I80）並列匯流排 |
| 顯示器驅動 | `st7796_i80`（請見 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)） |
| 觸控控制器 | 電容式（與顯示器共用 RESET GPIO） |
| 實體按鈕 | **無** —— 全部為 `GPIO_NUM_NC` |
| 實體編碼器 | **無** —— `GPIO_NUM_NC` |
| 蜂鳴器 | **無** —— `GPIO_NUM_NC` |
| IO 擴展器 | **無**（不同於使用 TCA9554 的 esp32s3\_hmi43v3） |
| 背光 | 一般高電位致動 GPIO（`TFT_LED`） |
| 自訂 bootloader | **無** —— 不存在實體觸發機制 |
| 進入工廠模式途徑 | 僅軟體：主韌體的 `[ESP444]FACTORY` 指令 |

缺少實體輸入是本開發板與 `pibot_pendant_v1_0` 或 `esp32s3_hmi43v3` 等開發板之間最主要的設計差異。所有使用者互動都透過繪製在觸控螢幕底部的**虛擬按鈕提示**來完成。

---

## 3. 架構總覽

```mermaid
graph TB
    subgraph "Main Firmware (手持盒應用程式)"
        ESP444["[ESP444]FACTORY 指令"]
    end

    subgraph "出廠還原分割區"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "硬體上電初始化"
        DisplayInit["st7796_i80_init()\n（也會重設觸控）"]
        BacklightGPIO["gpio_config / gpio_set_level\n（TFT_LED，高電位有效）"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "Recovery Logic (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["建立 menu_items[]"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["主事件迴圈"]
    end

    subgraph "使用者輸入來源"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "Actions"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nOTA API 燒錄"]
        ResFlash["action_sd_update_res()\n分割區直接寫入"]
    end

    subgraph "同級模組"
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\n按鈕/編碼器/觸控/蜂鳴器"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|"將開機分割區設為 factory\n備份 otadata"| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"gfx_*() 呼叫"| DisplayMod
    AppMain -.->|"buttons_*, touch_*, encoder_*"| InputMod
    AppMain -.->|"sdcard_mount/unmount"| StorageMod
```

---

## 4. 模組分解

`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` 模組僅由兩個原始碼檔案組成：

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\n所有恢復邏輯\nUI 繪製、OTA、SD 燒錄"]
        FactoryLog["factory_log.h\n條件式除錯記錄\nSD 堆疊靜音"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — 功能分組

```mermaid
graph TB
    subgraph "main.c 功能分組"
        G1["OTA 備份／還原\nrestore_otadata_from_backup()"]
        G2["分割區輔助函式\nboot_partition()\nget_active_ota_label()"]
        G3["SD 探查\nprobe_sd_files()"]
        G4["選單系統\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["UI 繪製\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["按鈕提示圖示\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["觸控導覽\ntouch_hint_hit_test()"]
        G8["動作\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["輸入派發\ndispatch_button()\nexecute_selected_action()"]
        G10["快照（選填）\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["進入點\napp_main()"]
        G12["狀態列\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — 編譯期日誌閘門

| 符號 | 行為 |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | 若 `FACTORY_LOG_LEVEL != 0` 則展開為 `ESP_LOGI`，否則展開為 `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 設定；預設為 `0`（靜默） |
| `factory_log_silence_sd_stack()` | 對 8 個 SD/FAT 驅動程式標籤呼叫 `esp_log_level_set()`，以抑制執行階段的雜訊輸出 |

無論 `FACTORY_LOG_LEVEL` 為何，`ESP_LOGW` 與 `ESP_LOGE` 一律保持啟用。

---

## 5. 硬體初始化順序

`app_main()` 中的初始化順序受到共用硬體線路的**嚴格限制**：

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as 背光 GPIO
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: 重要：顯示器 RESET GPIO 在實體上<br/>與觸控控制器 RESET 共用。<br/>st7796_i80_init() 會送出面板重設<br/>脈衝，同時也使觸控脫離重設狀態。
    Display-->>App: ESP_OK 或 abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: 高電平有效，無 IO 擴充器，<br/>此電路板上無 PWM

    App->>GFX: gfx_init()
    Note over GFX: 幀緩衝區與字型設定

    App->>Btn: buttons_init()
    Note over Btn: 無動作 - BUTTON_n_PIN 全部未連接

    App->>Enc: encoder_init()
    Note over Enc: 無動作 - ENCODER_n_PIN 全部未連接

    App->>Touch: touch_init()
    Note over Touch: 必須在 st7796_i80_init() 之後執行。<br/>touch.c 的 rst_pin 未連接。

    App->>Buzz: buzzer_init()
    Note over Buzz: 無動作 - BUZZER_PIN 未連接
```

> **重要限制：** 在此開發板上，`touch_init()` 一律必須在 `st7796_i80_init()` 之後呼叫。顯示器與觸控控制器共用同一個 `TFT_RST_PIN` GPIO。若 `touch_init()` 在顯示器初始化之前嘗試獨立切換重置訊號，可能會破壞面板的狀態。這與帶有 IO 擴充器的開發板（例如使用 TCA9554 的 `esp32s3_hmi43v3`）不同，後者可獨立控制這些線路。

---

## 6. OTA 備份還原機制

### 目的

主吊掛（pendant）韌體會在切換開機分割區至 `factory` **之前**，先將 ESP32 的 OTA 後設資料備份（`otadata` 分割區）寫入一個保留的 flash 磁區。這樣可確保若裝置在復原過程中斷電，後續開機時仍會指向正確的主韌體分割區（`app0`），而不是一直循環回到 factory。

### Flash 佈局

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### 還原流程

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55?}
    LogNoBackup["FACTORY_LOGD：找不到備份\nreturn false"]
    ReadEntries["讀取 entry1[32] 與 entry2[32]\n來源為 OTADATA_BACKUP_OFFSET"]
    CheckEmpty{兩個項目\n是否全為 0xFF？}
    LogEmpty["ESP_LOGW：備份為空\n跳至 clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{entry1 不為空？}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{entry2 不為空？}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n（防止下次開機時再次還原）"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|否| LogNoBackup
    CheckMagic -->|是| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|是| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|否| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|是| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|否| WriteEntry2
    WriteEntry2 -->|是| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|否| ClearBackup
    ClearBackup --> ReturnTrue
```

### 重要限制

| 限制 | 詳細說明 |
|---|---|
| `OTADATA_BACKUP_OFFSET` 對齊 | 必須為 4 KB 對齊 |
| `OTADATA_BACKUP_OFFSET` 範圍 | 位於 bootloader 結束之後、`0xC000` 的分割區表格之前 |
| 分割區不得重疊 | 第一個分割區（NVS）從 `0xD000` 開始 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | factory `sdkconfig` 中必須啟用——第一個分割區以下的位址會被直接寫入。factory app 是具特權的救援工具，這是刻意設計的。 |
| 必須與主韌體一致 | `OTADATA_BACKUP_OFFSET` 與 `BACKUP_MAGIC` 的值在 `main.c` 與主韌體的 `esp444.cpp` 中**必須完全相同**。 |

---

## 7. 選單系統

### 選單項目

選單項目會在啟動時，依據偵測到的分割區與靜態的 `menu_item_t` 結構體動態建立：

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| 條件 | 新增項目 |
|---|---|
| 一律 | `"Boot app0"`（MENU_ACTION_BOOT_APP0） |
| `has_app1 == true` | `"Boot app1"`（MENU_ACTION_BOOT_APP1） |
| 一律 | `"SD -> app0"`（MENU_ACTION_SD_UPDATE_APP0） |
| `has_app1 == true` | `"SD -> app1"`（MENU_ACTION_SD_UPDATE_APP1） |
| 一律 | `"SD -> resources"`（MENU_ACTION_SD_UPDATE_RES） |

`has_app1` 是在啟動時以 `esp_partition_find_first(APP, ANY, "app1")` 偵測。在此開發板版本上，預設僅燒錄了 `app0`。

### 選單狀態

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### 導覽邏輯

```mermaid
flowchart LR
    subgraph "Navigation (menu_move)"
        MoveUp["menu_move(-1)\ndirection = -1"]
        MoveDown["menu_move(+1)\ndirection = +1"]
        CalcTarget["target = selected + direction"]
        WrapTop{target < 0?}
        WrapBot{target >= count?}
        SetBottom["target = count - 1"]
        SetTop["target = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|是| SetBottom
    WrapTop -->|否| WrapBot
    WrapBot -->|是| SetTop
    WrapBot -->|否| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

`menu_select()` 還會在有狀態訊息顯示時呼叫 `clear_status()`，然後只重新繪製受影響的兩個選單項目（舊的選取與新的選取），而非整個畫面。

---

## 8. 燒錄操作

### 8.1 韌體燒錄（`action_sd_update`）

使用 ESP-IDF 的 OTA API，將 SD 卡中的 `esp3dfw.bin` 燒錄到目標 OTA 分割區。

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: 依標籤尋找目標分割區
    Part-->>Main: update_part 或 NULL → show_status 錯誤

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK 或 → show_status 錯誤

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file 或 NULL → show_status 錯誤

    Main->>Main: 驗證 fw_size（>0、≤分割區大小）

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop 以 1 KB 區塊持續寫入直到 fw_size 完成
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len 位元組
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: 數值變更時呼叫 draw_progress(percent)
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: 將 esp3dfw.bin 重新命名為 esp3dfw.ok（或 .bad）
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) 之後執行 esp_restart() 或 draw_menu()
```

**錯誤處理：**若任何一個步驟失敗，會呼叫 `esp_ota_abort()`，將檔案重新命名為 `.bad`，並重新繪製救援選單。在掛載 SD 卡之前與之後都會記錄堆積（heap）大小，以便在資源受限的版本上診斷記憶體配置失敗的問題。

### 8.2 資源燒錄（`action_sd_update_res`）

將 SD 卡上的 `ui_resources.bin` 燒錄到 `ui_resources` 分割區，採用直接寫入分割區的方式（不使用 OTA API，因為它是資料分割區）。

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + 寫入
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: 尋找 "ui_resources" 資料分割區
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: 讀取前 16 位元組以檢查建置標頭：<br/>'ESP3' 魔術值 + 12 字元的變體字串。<br/>記錄變體以供不相符偵測。

    Main->>Main: 驗證 res_size（>0、≤分割區大小）
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop 以 1 KB 為區塊持續寫入，直到 res_size 寫入完成
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: 有變更時更新 draw_progress(percent)
    end

    Main->>Main: 重新命名 ui_resources.bin → .ok 或 .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: 成功時執行 esp_restart()，失敗時執行 draw_menu()
```

**建置標頭檢查：** `ui_resources.bin` 的前 16 個位元組包含 `"ESP3"` 加上一個 12 字元的變體字串（由 `generate_resources.py` 產生）。此資訊會被記錄下來，以便及早偵測開發板／傳輸方式的錯配——不相符時並不會阻擋燒錄，只會記錄一則警告。

### 檔案命名慣例

| 階段 | 韌體檔名 | 資源檔名 |
|---|---|---|
| 燒錄前 | `esp3dfw.bin` | `ui_resources.bin` |
| 成功後 | `esp3dfw.ok` | `ui_resources.ok` |
| 失敗後 | `esp3dfw.bad` | `ui_resources.bad` |

若在重新開機之前改名成功，這可避免後續進入時又再次燒錄已損壞的二進位檔。

---

## 9. 顯示版面配置

救援 UI 使用 **font8×16**（而非 font12×24），因為 480 px 的畫布比使用較寬字體的開發板（例如 800 px 的 `esp32s3_hmi43v3`）來得窄。320 px 的高度則提供比某些其他開發板（例如 272 px 的 `esp32s3_4827s043c`）更多的垂直空間，在使用相同的版面配置常數下仍留有額外的邊距。

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### 版面配置常數

| 常數 | 值 | 說明 |
|---|---|---|
| `MENU_START_Y` | 94 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 34 | 每個選單項目的高度（含間距） |
| `MENU_PAD_X` | 20 | 選單項目的左右內距 |
| `FONT_WIDTH` | 8 | 單一字元的像素寬度 |
| `FONT_HEIGHT` | 16 | 單一字元的像素高度 |
| `BTN_CIRCLE_R` | 22 | 虛擬按鈕圓形的半徑 |
| `BTN_HINT_H` | 53 | 按鈕提示列的總高度（2×22+9） |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 狀態／頁腳行的 Y 座標 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 提示列頂部分隔線的 Y 座標 |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | 所有提示圓形的中心 Y |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | 中心 X：向上按鈕 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | 中心 X：向下按鈕 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | 中心 X：OK 按鈕 |

### 色彩配置

| 常數 | RGB 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | 選取框的填滿色彩 |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | 已選取項目的文字色彩 |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | 向上／向下按鈕圖示 |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | OK／選取按鈕圖示 |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | 觸控按壓回饋的閃現色彩 |

---

## 10. 虛擬按鈕與觸控系統

由於此開發板沒有實體按鈕，唯一實際的輸入來源就是電容式觸控螢幕。還原應用程式會在螢幕底部繪製三個**虛擬按鈕提示**，並將觸控座標對應到這些按鈕。

### 虛擬按鈕對應

| 虛擬按鈕 | 圖示 | 動作 | 圓心 X |
|---|---|---|---|
| `BTN_1` | ↑ 向上箭頭 | `menu_move(-1)` | 140（`SCREEN_WIDTH/2 - 100`） |
| `BTN_2` | ↓ 向下箭頭 | `menu_move(+1)` | 240（`SCREEN_WIDTH/2`） |
| `BTN_3` | ✓ 核取記號 | `execute_selected_action()` | 340（`SCREEN_WIDTH/2 + 100`） |

### 觸控點擊測試

點擊測試使用的是**按鈕中心之間的行中點**，而非將螢幕三等分，因為圖示集中在螢幕中央附近。若採用三等分的方式，會將 BTN_1 與 BTN_3 對應到錯誤的區域。

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1（上）"]
    RetBtn2["return BTN_2（下）"]
    RetBtn3["return BTN_3（OK）"]

    Touch --> CheckY
    CheckY -->|是| ReturnNone
    CheckY -->|否| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|是| RetBtn1
    CheckX1 -->|否| CheckX2
    CheckX2 -->|是| RetBtn2
    CheckX2 -->|否| RetBtn3
```

### 觸控事件處理（主迴圈）

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|是| HitTest
    WasPressed -->|否| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|是| PressFeedback
    ValidBtn -->|否| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

`touch_was_pressed` 的緣側偵測（`pressed && !was_pressed`）可避免手指持續按壓時重複觸發。紫色閃爍（`BTN_PRESSED_COLOR`）與 80 ms 延遲可在動作執行前提供等同於觸覺回饋的視覺回饋。

### 圖示繪製基本元素

所有圖示基本元素都僅由 `gfx_hline()` 區段構成（不需要斜線支援）：

| 函式 | 圖示 | 幾何 |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | 圓形外框 | 中點演算法，8 向對稱 |
| `draw_up_arrow(cx,cy,color)` | ↑ 箭頭 | 7 列箭頭 + 10 列箭柄；可容納於 r=22 內 |
| `draw_down_arrow(cx,cy,color)` | ↓ 箭頭 | 10 列箭柄 + 7 列箭頭；可容納於 r=22 內 |
| `draw_check_mark(cx,cy,color)` | ✓ 核取記號 | 4 px 粗，兩支臂帶交接列 |

每個按鈕圓形都會繪製兩次（半徑 `r` 與 `r-1`），以便在不填滿的情況下呈現更粗的外框。

---

## 11. 快照系統

快照系統是透過 `#ifdef ENABLE_SNAPSHOT` **有條件編譯**的。啟用後，按下 GPIO0（devkit 腳位上的 ESP32-S3 BOOT 按鈕）會將目前畫面狀態擷取成 SD 卡上的一個 `.raw` 檔案。這主要是用於開發與文件建立的輔助功能。

```mermaid
flowchart TD
    Check["snapshot_check()\n每次主迴圈迭代時呼叫\n並在按鍵閃爍的重要節點呼叫"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{仍被壓住？}
    Take["snapshot_take()"]
    WaitRelease["等待 GPIO0 釋放\n+ 50ms 去抖動"]
    Return["return，不拍攝快照"]

    Check --> GPIO0
    GPIO0 -->|否| Return
    GPIO0 -->|是| Debounce
    Debounce --> Recheck
    Recheck -->|否| Return
    Recheck -->|是| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### 快照擷取時序

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as 全螢幕重繪

    Snap->>SD: sdcard_mount()
    Snap->>Snap: snap_find_next_number() 於首次呼叫時\n(掃描 /sdcard/snap000.raw .. snap999.raw)
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: 所有後續的 gfx_* 呼叫<br/>會將像素同時寫入螢幕與檔案
    Snap->>Draw: draw_menu() - 或 - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### 快照狀態變數

| 變數 | 用途 |
|---|---|
| `s_snap_in_flash` | 於 OTA／資源燒錄期間為 `true`；快照會重繪燒錄進度畫面而非功能表 |
| `s_flash_last_percent` | 最後的進度百分比；在燒錄快照期間重繪時會傳遞給 `draw_progress()` |
| `s_snapshot_count` | 每次擷取後單調遞增；首次建立快照時透過掃描既有檔案來初始化 |

`snapshot_check()` 也會在下列關鍵的燒錄檢查點被呼叫：`draw_flashing_screen()` 之後、每次進度百分比更新時，以及 `draw_result()` 之後。

---

## 12. 記錄系統

### `factory_log.h` 設計

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n（Factory/CMakeLists.txt 選項）"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n（編譯期巨集定義：\n0＝靜默，1＝啟用）"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ level≠0 時為 ESP_LOGI\n→ level=0 時為 do {} while(0)"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ esp_log_level_set() × 8 個標籤\n→ 執行時期為 ESP_LOG_NONE"]

    ENABLE_FLAG -->|ON → =1| LOG_LEVEL
    ENABLE_FLAG -->|OFF → =0| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### 執行階段的 SD Stack 標籤靜音

`factory_log_silence_sd_stack()`（在 `app_main` 中首次呼叫）會將這些標籤設為 `ESP_LOG_NONE`：

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

這些訊息會被靜默處理，原因如下：
- **正式版本建置（level 0）：** `sdkconfig.prod_log` 已經會抑制這些訊息，但在執行階段進行靜默處理可確保即使 sdkconfig 基準日後被變更，結果仍然正確。
- **除錯版本建置（level 1）：** `sdkconfig` 的上限會針對所有項目提升到 `INFO`，這會使 SD 堆疊的輸出變得非常冗長，並掩蓋 factory app 本身的邏輯。

在 `app_main()` 之前發出的 ESP-IDF 內部啟動記錄，是透過 `sdkconfig.prod_log` 另行處理，而非使用此執行階段的機制。

---

## 13. 關鍵常數與設定

### Flash 版面配置常數

| 常數 | 值 | 備註 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 標準 ESP32-S3 otadata 位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 每個 OTA 項目的位元組數 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **必須與主韌體中的 `esp444.cpp` 一致** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的位元組偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 哨兵值；**必須與主韌體一致** |

### SD 檔案路徑

| 常數 | 路徑 | 說明 |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 主韌體二進位檔 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 成功時重新命名的目標 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 失敗時重新命名的目標 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | UI 資源二進位檔 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 成功時重新命名的目標 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 失敗時重新命名的目標 |

### Flash 緩衝區

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

1 KB 的靜態緩衝區可避免修復過程中的堆積區碎片化。`action_sd_update()` 與 `action_sd_update_res()` 皆以各自獨立的區域宣告重複使用此模式。

### 功能表上限

| 常數 | 數值 | 說明 |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | 功能表項目總數上限（陣列大小） |
| 典型數量（無 app1） | 3 | 開機 app0、SD→app0、SD→resources |
| 典型數量（有 app1） | 5 | + 開機 app1、SD→app1 |

---

## 14. 資料流

### 主事件迴圈

```mermaid
flowchart TD
    Start["app_main() - init complete\nmenu drawn"]
    Loop["主迴圈（無限）"]

    Snap["snapshot_check()\nif ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nCW = up"]
    MoveDown["menu_move(+1)\nCCW = down"]

    Btn["button_wait_press(100ms timeout)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|是| MoveUp
    EncUp -->|否| EncDown
    EncDown -->|是| MoveDown
    EncDown -->|否| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|否| UpdateWas
    EdgeDetect -->|是| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|是，沒有| UpdateWas
    ValidBtn -->|否，找到| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### 動作執行路徑

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1？}
    BTN2{BTN_2？}
    BTN3{BTN_3？}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ OTA API 寫入\n→ 成功時執行 esp_restart()"]
    SDApp1["action_sd_update('app1')\n→ OTA API 寫入\n→ 成功時執行 esp_restart()"]
    SDRes["action_sd_update_res()\n→ 直接寫入分割區\n→ 成功時執行 esp_restart()"]

    Dispatch --> BTN1
    BTN1 -->|是| MenuUp
    BTN1 -->|否| BTN2
    BTN2 -->|是| MenuDown
    BTN2 -->|否| BTN3
    BTN3 -->|是| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. 相關模組

本模組透過呼叫 `esp32s3_zx3d50ce02s_usrc_4832_factory_app` 的所有兄弟模組來統籌還原應用程式。各子系統的說明文件如下：

| 模組 | 說明文件 | 職責 |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | GFX 抽象層（`gfx_*`）與 ST7796 I80 驅動程式（`st7796_i80_init`、`st7796_i80_flush_ready_cb`） |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | 實體輸入驅動程式：按鍵、编码器、觸控（`touch_read`、`touch_point_t`）、蜂鳴器——在此開發板上皆為空操作 |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | SD 卡掛載／卸載（`sdcard_mount`、`sdcard_unmount`） |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | 主機端工具：`flash_all.py`、`flash_factory.py`、字型產生器、raw 轉 PNG 轉換器 |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 主手持器韌體的開發板支援套件（LVGL 整合、`board_init`、I80 vsync 回呼）——與 factory app 分開 |

其他開發板上的類似 factory app：

- **PiBot Pendant v1.0**（具有實體按鍵、编码器、蜂鳴器、ILI9341 SPI 螢幕）：[pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3**（與本開發板相同使用 I80 螢幕，但採用 TCA9554 IO 扩展器來獨立重設螢幕／觸控，並使用 RM68120 控制器）：[esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

專案層級的參考文件：

- `docs/Factory/` — factory app 與 bootloader 說明文件
- `docs/guides/esp32_memory_constraints.md` — 堆積與碎片參考
- `docs/guides/board_build_guidelines.md` — 各開發板的建置設定
- `docs/ui_resources/development.md` — `ui_resources` 分割區的二進位格式與更新機制
