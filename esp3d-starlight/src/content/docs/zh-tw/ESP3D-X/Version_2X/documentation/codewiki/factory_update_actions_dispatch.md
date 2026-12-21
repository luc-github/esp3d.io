---
title: "工廠更新動作分派"
---

# 工廠更新動作分派

## 簡介

`factory_update_actions_dispatch` 模組是工廠救援應用程式中的
**中央動作路由器**。它位於選單／輸入系統與實際更新操作之間的
交界處，負責將使用者的選單選擇轉譯為具體動作——切換使用中的 OTA
開機分割區，或委派給 SD 卡燒錄流程。

它負責三項明確的職責：

| 職責 | 函式 |
|---|---|
| 底層 OTA 分割區切換 | `boot_partition()` |
| 具使用者回饋的 UI 感知開機動作 | `action_boot_partition()` |
| 選單動作分派切換 | `execute_selected_action()` |

此模組在所有開發板變體中皆完全相同地存在：
`esp32_2432s028r`、`esp32_3248s035c/r`、`esp32s3_4827s043c`、
`esp32s3_8048_touch_lcd_7`、`esp32s3_8048s043c/050c/070c`、
`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`，
以及 `pibot_pendant_v1_0`。

---

## 架構總覽

### 在工廠應用程式中的位置

```mermaid
graph TD
    subgraph Factory_Application["工廠應用程式"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / 觸控 OK"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### 與同級模組的關係

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"在 dispatch 之前執行<br/>（啟動時）"| dispatch
    dispatch -->|"SD 動作"| sd_flash
    dispatch -->|"狀態訊息"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## 元件

### `boot_partition(label)` — 底層 OTA 分割區切換

**函式簽名：** `static void boot_partition(const char *label)`

這個基本操作會設定下次的開機目標並立即重新啟動。它是一道
**單向門**：成功時會呼叫 `esp_restart()` 且永不返回。若失敗（找不到分割區、OTA API 錯誤），
則會記錄錯誤並返回呼叫端，讓 UI 能顯示失敗訊息。

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**前置條件：** 在呼叫此函式之前，otadata 磁區必須已由
`restore_otadata_from_backup()` 還原（請參見 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)）。
若沒有有效的 otadata，`esp_ota_set_boot_partition()` 可能會在無聲無息的情況下
標記錯誤的槽位，或破壞開機鏈。

**所使用的分割區標籤：**

| 標籤 | 槽位 | 可用性 |
|---|---|---|
| `"app0"` | 主要 OTA 槽位 | 一律存在 |
| `"app1"` | 次要 OTA 槽位 | 僅限 8 MB 電路板 |

---

### `action_boot_partition(label)` — 具備 UI 感知能力的開機包裝函式

**簽名：** `static void action_boot_partition(const char *label)`

此函式將 `boot_partition()` 包裝起來，並提供使用者可見的意見回饋：顯示一則青色（cyan）
狀態訊息，等待 500 ms 讓使用者有时间閱讀，然後再委派給
`boot_partition()`。若該呼叫返回（失敗路徑），則會重新繪製選單
並顯示一則紅色錯誤訊息。

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

這是唯一對外暴露給 `execute_selected_action()` 的開機動作；底層的 `boot_partition()` 原語永遠不會由派發層直接呼叫。

---

### `execute_selected_action()` — 中央派發切換

**簽名：** `static void execute_selected_action(void)`

它會讀取 `menu_items[menu_selected].action`（一個由 `app_main` 在啟動時建立好的 `menu_action_t` 列舉值），並路由到正確的處理常式。

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` 與 `action_sd_update_res()` 定義於
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md)。

#### `menu_action_t` 列舉

每塊開發板的 `main.c` 中都有完全相同的定義：

| 值 | 意義 | 處理方式 |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | 重新開機進入 `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | 重新開機進入 `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | 將 `esp3dfw.bin` 刷入 `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | 將 `esp3dfw.bin` 刷入 `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | 將 `ui_resources.bin` 刷入 `ui_resources` 分割區 | `action_sd_update_res()` |

`app1` 的選單項目與對應的 SD 更新項目，只有在開機時透過 `esp_partition_find_first()`
偵測到 `app1` 分割區時，才會加入 `menu_items[]`。
在 4 MB 的開發板上，switch 永遠不會執行到這兩種情況。

---

## 資料流

### 開機動作流程

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as ESP-IDF OTA API
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt 找到分割區
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: 系統重新啟動 — 不會返回
    else 找不到分割區或 OTA 錯誤
        Prim-->>Action: return（失敗）
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### SD 更新動作流程

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>或 action_sd_update_res()
    Note over SdFlash: 完整 SD 燒錄流程<br/>請參見 factory_update_actions_sd_flash.md
```

---

## 處理流程 — 完整救援選單生命週期

```mermaid
flowchart TD
    A([app_main 啟動]) --> B[restore_otadata_from_backup]
    B --> C[初始化硬體 / LCD / 觸控]
    C --> D[偵測分割區 / 建立 menu_items]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{事件迴圈}

    G -->|編碼器 / 按鈕 / 觸控事件| H{dispatch_button}
    H -->|BTN_1 上| I[menu_move -1]
    H -->|BTN_2 下| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|成功| R([esp_restart])
    M -->|失敗| G
    N -->|成功| R
    N -->|失敗| G
    O -->|成功| R
    O -->|失敗| G
    P -->|成功| R
    P -->|失敗| G
    Q -->|成功| R
    Q -->|失敗| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## 開發板變體

派發邏輯與 `menu_action_t` 列舉在所有支援的開發板上都是**完全相同**的。差異皆為各開發板專屬，並導引至其他地方處理：

| 面向 | 差異內容 | 歸屬 |
|---|---|---|
| LCD 驅動 | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| 觸控命中測試的欄位計算 | 寬畫布開發板使用圖示中心的中點，而非螢幕三等分 | [factory_input_dispatch](factory_input_dispatch.md) |
| 救援觸發方式 | 開機程式碼勾點（pibot）與軟體 `[ESP444]FACTORY` 指令（其他全部） | [custom_bootloader](factory_app.md) |
| `app1` 可用性 | 功能表項目於啟動時依分割區探測結果有條件地加入 | `factory_app_entry`（`app_main`） |

所有開發板都套用相同的 `OTADATA_BACKUP_OFFSET = 0xB000` 與
`BACKUP_MAGIC = 0xAA55AA55`。這些數值**必須**與主韌體的
`esp444.cpp` 完全一致。

---

## 相依性

### 內部（同一個 Factory Application）

| 模組 | 角色 |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | 在任何開機動作執行前還原 otadata |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | 實作 `action_sd_update()` 與 `action_sd_update_res()`——完整的 SD 燒錄流程 |
| [factory_input_dispatch](factory_input_dispatch.md) | 當 BTN_3／觸控 OK 觸發時呼叫 `execute_selected_action()` |
| [factory_menu_system](factory_menu_system.md) | 提供 `menu_items[]`、`menu_selected`、`draw_menu()`、`show_status()`、`clear_status()` |
| [factory_visual_feedback](factory_visual_feedback.md) | SD 燒錄動作所使用的 `draw_flashing_screen()`、`draw_progress()`、`draw_result()` |

### 外部（ESP-IDF）

| API | 用途 |
|---|---|
| `esp_partition_find_first()` | 依標籤尋找 OTA 分割區 |
| `esp_ota_set_boot_partition()` | 將下次開機目標寫入 otadata |
| `esp_restart()` | 立即觸發系統重啟 |
| `esp_ota_get_boot_partition()` | 查詢目前作用中的 OTA 槽（由 `get_active_ota_label()` 用於功能表標題） |

---

## 關鍵設計決策

**`boot_partition()` 在設計上是一道單向門。**
成功時它會立即重啟。具 UI 感知能力的包裝函式 `action_boot_partition()`
負責處理失敗路徑，讓 `boot_partition()` 保持精簡、不摻入任何 UI 相關考量。任何需要
降級處理行為的呼叫端都必須檢查 `boot_partition()` 是否有返回。

**`execute_selected_action()` 不持有任何狀態。**
它只讀取 `menu_items[menu_selected].action` 並進行派發。所有 SD 快閃相關狀態（檔案控制代碼、
OTA 控制代碼、位元組計數器、進度）都存放在 `factory_update_actions_sd_flash` 內部。所有選單游標狀態
都存放在 `factory_menu_system` 內部。這讓派發層保持輕薄且易於驗證。

**`app1` 項目是在執行期被省略，而非在編譯期。**
`has_app1` 旗標是在啟動時透過探測分割區表來設定。單一韌體二進位檔即可正確運作於
4 MB（僅 app0）與 8 MB（app0 + app1）兩種快閃變體，不需要 Separate builds 或
在派發 switch 中加入 `#ifdef` 防護。

**Otadata 必須在本模組執行前完成還原。**
`restore_otadata_from_backup()` 是 `app_main` 中最先執行的敘述，位於硬體初始化之前。
若跳過此步驟，`esp_ota_set_boot_partition()` 會寫入已過期或已被抹除的 otadata 磁區，
導致裝置在救援完成後無法正確啟動。

**factory sdkconfig 中必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。**
位於 `0xB000` 的 otadata 備份處在第一分割區之下。ESP-IDF 預設會中止
對該範圍的快閃寫入（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。
此處是刻意啟用危險寫入——factory 應用程式是具有直接快閃存取權限的
特權救援工具，而非一般使用者空間應用程式。

---

## 相關文件

- [factory_update_actions.md](factory_update_actions.md) — 上層模組：所有更新動作子模組的總覽
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) — otadata 備份／還原機制
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — SD 卡 OTA 燒錄流程
- [factory_input_dispatch.md](factory_input_dispatch.md) — 呼叫 `execute_selected_action()` 的按鍵／編碼器／觸控事件路由
- [factory_menu_system.md](factory_menu_system.md) — 選單轉譯、導覽，以及 `menu_items[]` 陣列
- [factory_visual_feedback.md](factory_visual_feedback.md) — 進度條、結果顯示，以及燒錄畫面覆蓋層
- [factory_app_entry.md](factory_app_entry.md) — `app_main`：硬體初始化、分割區偵測與選單建構
