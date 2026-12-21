---
title: "Factory — SD 燒錄更新動作"
---

# Factory — SD 燒錄更新動作

## 簡介

`factory_update_actions_sd_flash` 是出廠還原應用程式的子模組，負責**將韌體與
UI 資源從 SD 卡燒錄至內部快閃記憶體**。它提供三項功能，構成以 SD 為基礎的更新
路徑核心：

| 功能 | 用途 |
|------|---|
| `probe_sd_files` | 非破壞性的 SD 掃描 — 偵測有哪些更新檔案存在 |
| `action_sd_update` | 將 SD 卡中的 `esp3dfw.bin` 燒錄至指定的 OTA 應用程式分割區 |
| `action_sd_update_res` | 將 SD 卡中的 `ui_resources.bin` 燒錄至 `ui_resources` 資料分割區 |

這些功能為跨開發板共用：相同的邏輯在每一塊開發板的 `Factory/main/main.c` 中
重複實作，各版本之間僅有顯示驅動程式的 include 與少數與開發板相關的版面配置
常數不同。

---

## 在出廠應用程式中的脈絡

出廠還原應用程式是一個獨立的 ESP-IDF 應用程式，存放於專屬的 `factory`
分割區。可從自訂 bootloader 進入（具有實體還原按鈕的開發板），或透過主韌體的
`[ESP444]FACTORY` 軟體觸發進入。完整的出廠應用程式進入點請參見
[factory_app_entry.md](factory_app_entry.md)，而在選單顯示之前執行的 OTA 資料
還原步驟請參見 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。

```mermaid
graph TD
    subgraph "工廠應用程式"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{使用者選擇動作}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph "factory_update_actions_sd_flash - 此模組"
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### 工廠階層中的模組位置

```mermaid
graph TD
    FA["Factory_Application_&_Bootloader"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ 此模組"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

相鄰模組：

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  在啟動時還原 OTA 資料備份，讓從救援模式斷電後能回到正確的
  應用程式分割區。
- [`factory_update_actions.md`](factory_update_actions.md) — 上層模組總覽，
  統一涵蓋三個更新動作子模組。

---

## 元件總覽

### `probe_sd_files`

掛載 SD 卡，嘗試開啟每個預期的更新檔案，並設定全域的
`sd_has_fw` / `sd_has_res` 旗標。這些旗標會由
`draw_sd_indicators()`（屬於 [factory_visual_feedback](factory_menu_system.md)
）讀取，以顯示或隱藏選單標題中的 "FW" 與 "RES" 標籤。

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- 失敗 --> Z([return - 旗標維持 false])
    B -- 成功 --> C{fopen esp3dfw.bin}
    C -- 找到 --> D[sd_has_fw = true\nfclose]
    C -- 找不到 --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- 找到 --> G[sd_has_res = true\nfclose]
    F -- 未找到 --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**呼叫點：**
- `app_main` — 在初始化期間呼叫一次，位於第一次
  `draw_menu` 之前。
- `action_sd_update`（失敗路徑）— 在燒錄嘗試失敗後呼叫，
  使重新繪製的選單能反映目前的 SD 狀態（`.bad` 重新命名已將原本的
  `.bin` 移除）。
- `action_sd_update_res`（失敗路徑）— 同樣的原因。

---

### `action_sd_update`

使用 ESP-IDF OTA API，將韌體二進位檔從 SD 卡刷入指定的 OTA 應用程式
分割區。目標分割區標籤由呼叫者傳入（`"app0"` 或 `"app1"`），因此同一個
函式可服務兩個選單項目。

#### 韌體燒錄 — 正常流程

```mermaid
sequenceDiagram
    participant M as 選單分派
    participant U as action_sd_update
    participant SD as SD 卡
    participant OTA as ESP-IDF OTA API
    participant DISP as 顯示（visual_feedback）
    participant SNAP as 快照（ENABLE_SNAPSHOT）

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - 取得 fw_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop 每個 1024 位元組的區塊，直到已寫入 == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len 位元組
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent) [當百分比變更時]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "成功！正在重新啟動...")
    U->>SNAP: snapshot_check()
    U->>SD: 重新命名 esp3dfw.bin → esp3dfw.ok
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### 韌體燒錄 — 失敗路徑

```mermaid
flowchart TD
    A([action_sd_update]) --> B{找到分割區嗎？}
    B -- 否 --> ERR1[show_status\n找不到分割區！]
    B -- 是 --> C{sdcard_mount 正常嗎？}
    C -- 否 --> ERR2[show_status\n沒有 SD 卡！]
    C -- 是 --> D{fopen esp3dfw.bin 正常嗎？}
    D -- 否 --> ERR3[show_status\nSD 上沒有 esp3dfw.bin！]
    D -- 是 --> E{0 < fw_size ≤ 分割區大小？}
    E -- 否 --> ERR4[show_status\n韌體大小無效！]
    E -- 是 --> F{esp_ota_begin 成功？}
    F -- 否 --> ERR5[show_status\nOTA 起始失敗！]
    F -- 是 --> G[區塊迴圈]
    G --> H{所有區塊都已寫入？}
    H -- 讀取錯誤 --> FAIL
    H -- 寫入錯誤 --> FAIL
    H -- 是 --> I{esp_ota_end 成功嗎？}
    I -- 否 --> FAIL
    I -- 是 --> J{set_boot_partition 成功嗎？}
    J -- 否 --> FAIL
    J -- 是 --> K["rename → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["rename → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

將 SD 卡中的 UI resources 二進位檔燒錄到 `ui_resources` DATA 分割區。
此路徑使用原始分割區 API(`esp_partition_erase_range` + `esp_partition_write`),因為 `ui_resources` 是 DATA 分割區,而非 OTA 應用程式分割區,且沒有 OTA 完整性後設資料。

#### 燒錄 Resources — 正常路徑

```mermaid
sequenceDiagram
    participant M as 選單分派
    participant U as action_sd_update_res
    participant SD as SD 卡
    participant PART as ESP-IDF Partition API
    participant DISP as 顯示（visual_feedback）
    participant SNAP as 快照（ENABLE_SNAPSHOT）

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - 讀取建置標頭
    Note over U: 驗證 'ESP3' 魔術數字 + 記錄變體字串<br/>（僅提出警告，不符時不會中止）
    U->>SD: fseek(0, SEEK_END) / ftell - 取得 res_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop 每個 1024 位元組的資料區塊，直到 written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len 位元組
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent) [當百分比變更時]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "完成！正在重新啟動...")
    U->>SNAP: snapshot_check()
    U->>SD: 重新命名 ui_resources.bin → ui_resources.ok
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## SD 檔案通訊協定

本模組定義了一套具確定性的重新命名協定，作為可持續保存的結果標記，
能在任何後續重新開機後仍然保留：

```mermaid
stateDiagram-v2
    [*] --> Present : 檔案已放置於 SD 卡上

    state "esp3dfw.bin 已存在" as Present
    state "燒錄進行中" as InProgress
    state "esp3dfw.ok - 成功" as OK
    state "esp3dfw.bad - 失敗" as BAD

    Present --> InProgress : 已呼叫 action_sd_update
    InProgress --> OK : 燒錄成功\n重新命名 .bin → .ok
    InProgress --> BAD : 燒錄失敗\n重新命名 .bin → .bad

    OK --> Present : 使用者將 .ok 重新命名為 .bin\n（手動重試）
    BAD --> Present : 使用者將 .bad 重新命名為 .bin\n（手動重試）
```

相同的状态机同样适用于 `ui_resources.bin / .ok / .bad`。

### 已定義的檔案名稱

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### 通訊協定設計理由

| 屬性 | 效益 |
|---|---|
| **重新進入的安全性** | 重新開機回到原廠應用程式後，`.bin` 檔案已不存在，因此不會自動再次燒錄 |
| **事後檢視能力** | 技術人員可以檢查 SD 卡，即使沒有 UART 記錄也能判斷上一次燒錄的結果 |
| **手動重試** | 在主機上將 `.bad` 重新命名為 `.bin`，即可排入重試，無需重新複製原始二進位檔 |

---

## 建置標頭驗證（僅限資源檔）

`action_sd_update_res` 在執行任何抹除動作之前，會先讀取 `ui_resources.bin` 的前 16 個位元組：

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

variant 字串（自標頭欄位引入後即由 `generate_resources.py` 寫入）編碼了韌體類型與傳輸方式的組合。若二進位檔的 variant 與目標開發板的設定不一致，系統會記錄一則警告，但不會**中止**燒錄——如此可保留與早於該標頭欄位的舊版二進位檔的相容性。

> 完整的二進位格式規格與 `generate_resources.py` 處理流程請見
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 關鍵設計決策

### 固定 1024 位元組的堆疊緩衝區——不使用堆積配置

```c
uint8_t buf[1024];
```

兩種燒錄功能都使用固定配置的 1024 位元組堆疊緩衝區。這是刻意設計的：

- 出廠救援程式在沒有 LVGL、WiFi 或 BT 堆疊的情況下執行——其堆疊空間雖比正式韌體大，但仍然受限，而且在掛載 SD 之後可能已經碎片化。
- 若在燒錄過程中 `malloc` 失敗，分割區會停留在只寫入一半的狀態，且沒有平和的復原途徑。
- 1024 位元組位於全專案安全堆疊緩衝區上限之內（請參閱
  [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。

### OTA API 與原始分割區寫入

| 目標分割區 | 使用的 API | 原因 |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | App 分割區需要 OTA 完整性後設資料，供 ESP-IDF 追蹤回滾 |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | DATA 分割區——沒有 OTA 後設資料，直接寫入才是正確且更簡單的做法 |

### 快照整合

以 `ENABLE_SNAPSHOT` 編譯時，兩種燒錄功能都會在三處呼叫
`snapshot_check()`：

1. 在 `draw_flashing_screen()` 之後立即呼叫——擷取初始畫面狀態。
2. 在區塊迴圈內，每當百分比變化一個單位時呼叫一次（`s_flash_last_percent`
   會快取最後一個值，因此在快照之後完整重繪時，能與快照當下的實際進度一致）。
3. 在 `draw_result()` 之後呼叫——擷取最終的成功或失敗畫面。

`s_snap_in_flash` 旗標會告訴快照子系統在擷取期間要重繪哪一種畫面版面
（`draw_flashing_screen` + `draw_progress` 或 `draw_menu`）。

> 完整的快照機制請參見 [factory_snapshot.md](factory_snapshot.md)。

---

## 相依性

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["factory_snapshot (ENABLE_SNAPSHOT)"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## 各開發板專屬注意事項

這三個功能在所有開發板上的**邏輯完全相同**。開發板之間的差異僅限於：

- 顯示驅動程式的 `#include`（`st7796.h`、`st7262.h`、`ili9341.h` 等）
- 版面配置常數（`MENU_START_Y`、`FONT_WIDTH`、`BTN_CIRCLE_R` 等），它們
  只控制視覺回饋的輔助函式，不影響燒錄邏輯。

在此模組之外存在一項開發板專屬的前置條件：在
**`esp32s3_8048_touch_lcd_7`** 上，必須先初始化 CH422G IO 擴充器，並將其 SD_CS 線（`EXIO3`）設為有效，**然後**才能呼叫 `sdcard_mount()`。這件事是在 `app_main` 中透過 `io_ch422g_configure()` 處理，該函式會在 `touch_init()` 建立共用 I2C 匯流排之後執行。本模組中的函式會直接呼叫 `sdcard_mount()`，並依賴該初始化已經完成。

### 支援的開發板

| 開發板 | 韌體燒錄 | 資源燒錄 |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## 燒錄安全限制

### 危險寫入權限

出廠應用的 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
`action_sd_update_res` 會呼叫 `esp_partition_erase_range`，其目標可能是 ESP-IDF 預設的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 原則會拒絕的快閃記憶體位址。這是刻意設計的——出廠應用是具特权的復原工具，擁有明確的快閃記憶體管理權限。

### `OTADATA_BACKUP_OFFSET` 與分割區邊界

OTA 資料備份磁區（由主韌體的 `esp444.cpp` 写入）位於分割區表下方的區域。韌體燒錄路徑不得與此區域重疊。`OTADATA_BACKUP_OFFSET`（0xB000）與 `OTADATA_OFFSET`（0x10000）的定义都遠低於第一個應用分割區，並且在此出廠應用與主韌體之間保持同步。移植到新開發板時，請確認這兩個數值對目標快閃記憶體版面配置仍然有效。

### 燒錄期間的記錄

出廠記錄使用 `factory_log.h` 中的 `FACTORY_LOGD` 巨集。SD 堆疊（FatFS/SDMMC）透過在 `app_main` 中呼叫 `factory_log_silence_sd_stack()` 來靜音，以減少燒錄進度顯示期間的 UART 雜訊。除錯用的堆疊數值會在進入燒錄時以及 SD 挂载後，透過 `esp_get_free_heap_size()` 記錄，供診斷用途使用。

> 一般記錄慣例請參見 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。`FACTORY_LOGD` 是主韌體中所用相同模式的純 C 語言改寫版本。

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | 出廠應用進入點（`app_main`）——硬體初始化與選單啟動 |
| [factory_update_actions.md](factory_update_actions.md) | 上層模組——所有更新動作彙整 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | 選單之前的 OTA 資料備份還原 |
| [factory_menu_system.md](factory_menu_system.md) | 選單繪製、導覽、SD 指示器 |
| [factory_sdcard.md](factory_sdcard.md) | SD 卡挂载／卸載實作 |
| [factory_snapshot.md](factory_snapshot.md) | 螢幕快照擷取至 SD（除錯功能） |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 二進位格式與建置流程 |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 主機端燒錄輔助工具（`flash_factory.py`、`flash_all.py`） |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆疊與碎片化限制 |
