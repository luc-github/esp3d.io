---
title: "grbl_module_files"
---

# grbl_module_files

## 總覽

`grbl_module_files` 模組實作了 GRBL CNC 韌體目標的**檔案畫面（Files screen）**。它提供由觸控與編碼器驅動的介面，可瀏覽**吊掛盒本機 SD 卡**、啟動 G-code 工作、管理巨集、重新命名檔案以及刪除檔案。

> **GRBL 的差異**：與 FluidNC（請參見 [fluidnc_module_files.md](fluidnc_module_files.md)）不同，GRBL 並未提供韌體端的 SD 卡或檔案清單協定。因此所有檔案操作都針對吊掛盒自身的 SD 卡，工作是由 G-code 主機逐行串流輸出，而非遠端觸發。

**來源檔案**：`main/display/cnc/grbl/screens/files_screen.cpp`  
**命名空間**：`filesScreen`  
**上層模組**：[grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## 目錄

1. [用途與範圍](#用途與範圍)
2. [架構總覽](#架構總覽)
3. [主要資料結構](#關鍵資料結構)
4. [元件互動圖](#元件互動圖)
5. [非同步檔案掃描子系統](#非同步檔案掃描子系統)
6. [檔案動作模式](#檔案動作模式)
7. [畫面生命週期](#畫面生命週期)
8. [導覽與轉場流程](#導覽與轉場流程)
9. [資料流](#資料流)
10. [狀態機](#狀態機)
11. [記憶體安全模式](#記憶體安全模式)
12. [相依性](#相依性)
13. [相關模組](#相關模組)

---

## 用途與範圍

`grbl_module_files` 負責：

| 職責 | 詳細說明 |
|---|---|
| **SD 瀏覽** | 透過 `globalFs` 列出吊掛盒本機 SD 卡上的檔案與目錄 |
| **工作啟動** | 透過 `gcodeHostService.addStream()` 將 G-code 檔案逐行串流至 GRBL |
| **副檔名篩選** | 只接受符合已設定副檔名清單的檔案（`esp3d_files_extensions` NVS 設定） |
| **目錄導覽** | 可進入子目錄並返回上層目錄，並即時追蹤目前路徑 |
| **檔案操作** | 重新命名與刪除檔案（目錄僅供導覽） |
| **巨集管理** | 透過 `macroManager` 將檔案標記為巨集／取消標記；在離開模式或離開畫面時儲存 |
| **動作模式切換** | 透過硬體開關或觸控底部區域，在四種操作模式之間切換 |
| **非同步掃描** | 在獨立的 FreeRTOS 任務中執行 SD `readdir` 迴圈，讓 LVGL 的 spinner 動畫維持順暢 |

---

## 架構總覽

```mermaid
graph TD
    subgraph "LVGL Task (核心 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n(250 ms 輪詢)"]
        DISPLAY["display_file_list()"]
        BUTTONS["按鈕／開關回呼"]
        HANDLERS["檔案動作處理函式"]
    end

    subgraph "Scan Task (任何核心)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n(opendir / readdir / stat)"]
    end

    subgraph "Shared State (volatile 旗標)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n(由掃描任務寫入)"]
        ENTRIES["file_entries_\n(由 LVGL 任務擁有)"]
    end

    subgraph "UI 層"
        LMS["ListMenuScreen"]
        SPINNER["載入旋轉圖示\n＋ 狀態標籤"]
        FOOTER["頁尾\n（動作模式指示器）"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

本設計強制採用嚴格的**執行緒分離**：

- **掃描任務**只寫入 `staging_entries_` 與暫存旗標變數。
- **LVGL 任務**僅在 `scan_completed` 被設定之後（依序交接）才讀取 `staging_entries_`，接著以原子方式將其交換至 `file_entries_`。
- **絕不**從掃描任務呼叫 LVGL 小工具函式。

---

## 關鍵資料結構

### `FileEntry`

代表檔案清單中的單一項目。

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

`Info` 與 `Error` 項目會透過 `ui_manager.tagListNodeNonSelectable()` 標記為不可選取，因此使用者不會誤對其執行操作。

### `FileListState`

追蹤非同步掃描的生命週期，僅供 LVGL 任務存取：

| 狀態 | 含義 |
|---|---|
| `Idle` | 沒有掃描進行中，或清單已被明確清空 |
| `Done` | 掃描成功完成；`file_entries_` 已填入資料 |
| `Error` | 掃描失敗（沒有 SD 卡，或開啟目錄時發生錯誤） |

### `FileActionMode`

控制當檔案項目被選取或按下 OK 按鈕時會執行的動作：

| 數值 | 開關位置 | 符號 | 動作 |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | 透過 gcode host 啟動工作 |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | 顯示檔案資訊／切換巨集標記 |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | 開啟重新命名的輸入畫面 |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | 確認並刪除檔案 |

目前啟用的模式一律會呈現在頁尾文字中（符號＋已翻譯的標籤）。

### 非同步掃描狀態變數

| 變數 | 寫入者 | 讀取者 | 用途 |
|---|---|---|---|
| `staging_entries_` | 掃描任務 | LVGL 任務（交接後） | 中間掃描緩衝區 |
| `file_entries_` | 僅 LVGL 任務 | 僅 LVGL 任務 | 即時顯示的清單 |
| `scan_completed` *(volatile)* | 掃描任務 | LVGL 任務 | 完成信號 |
| `scan_result_valid` *(volatile)* | 掃描任務 | LVGL 任務 | 掃描是否成功 |
| `scan_cancel_requested` *(volatile)* | LVGL 任務 | 掃描任務 | 協同停止信號 |
| `scan_error` *(volatile)* | 掃描任務 | LVGL 任務 | 失敗時的錯誤類型 |
| `scan_entries_count` *(volatile)* | 掃描任務 | LVGL 任務 | spinner 標籤的即時計數 |
| `pending_rescan` | LVGL 任務 | LVGL 任務（計時器） | 協同取消後需要重新掃描 |

---

## 元件互動圖

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "基礎 UI 層"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "CNC 共用畫面"
        SS["statusScreen\n(轉換目標)"]
        MS["mainScreen\n(返回目標)"]
        MM["macroManager"]
    end

    subgraph "平台服務"
        GFS["globalFs\n(本機 SD 存取)"]
        GHS["gcodeHostService\n（工作串流）"]
        XS["esp3dXsettings\n（擴充功能、巨集旗標）"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "擁有" --> LMS
    FS -- "擁有" --> VB
    FS -- "顯示模態視窗" --> MBS
    FS -- "顯示模態視窗" --> IS
    FS -- "轉換至" --> SS
    FS -- "轉換至" --> MS
    FS -- "載入 / 儲存 / 切換" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## 非同步檔案掃描子系統

掃描子系統沿用 `languages_screen` 所建立的模式，但加入了**協同式取消**機制，以便在快速切換目錄時仍能妥善處理，而不必強制終止可能持有檔案系統鎖定的任務。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務
    participant TIMER as scan_check_timer（250 毫秒）
    participant TASK as file_scan_task（FreeRTOS）
    participant FS as globalFs（SD）

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: 隱藏按鈕、顯示載入動畫
    LVGL->>LVGL: 建立 scan_check_timer
    LVGL->>TASK: launch_scan_task()

    loop readdir 迴圈
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: 檢查 scan_cancel_requested
        TASK->>TASK: 將項目推入 staging_entries_
        TASK->>TASK: 更新 scan_entries_count（volatile）
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop 每 250 毫秒
        TIMER->>TIMER: 檢查 scan_completed 旗標
        alt 掃描仍在執行
            TIMER->>LVGL: 以 scan_entries_count 更新 spinner 標籤
        else 掃描完成
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: 顯示按鈕
            alt 結果有效
                TIMER->>LVGL: 將 staging_entries_ 換成 file_entries_
                TIMER->>LVGL: display_file_list()
            else 錯誤
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### 協同式取消流程

當使用者在掃描仍在進行時導覽進入子目錄：

```mermaid
flowchart TD
    A[使用者瀏覽目錄] --> B{scan_task_handle != nullptr？}
    B -- 是 --> C["scan_cancel_requested = true\npending_rescan = true"]
    C --> D["掃描任務在下次迭代檢查時\n離開 readdir 迴圈"]
    D --> E["scan_completed = true\n（任務自行刪除）"]
    E --> F["scan_check_timer 觸發：scan_completed"]
    F --> G{pending_rescan？}
    G -- 是 --> H["pending_rescan = false\n針對新路徑啟動 launch_scan_task()"]
    H --> I["恢復 250 ms 輪詢"]
    G -- 否 --> J["正常顯示路徑"]
    B -- 否 --> K["立即啟動 launch_scan_task()"]
```

> **為什麼採協作式而非強制中斷？** 若在任務執行 `accessFS` 期間對其呼叫 `vTaskDelete`，可能會讓檔案系統的 mutex 一直處於被持有狀態，導致後續的 SD 存取死結。任務會自行檢查 `scan_cancel_requested`，乾淨地關閉目錄，然後自行結束。

---

## 檔案動作模式

模式選擇由硬體開關事件（`LV_EVENT_SWITCH_PRESSED`）驅動；若未定義 `ESP3D_HARDWARE_SWITCH_FEATURE`，則由具備觸控功能的頁尾區域驅動，可在四種狀態之間輪換。

```mermaid
stateDiagram-v2
    [*] --> Process_file : 初始（切換位置 0）
    Process_file --> Set_as_macro : 切換 → 1
    Set_as_macro --> Rename_file : 切換 → 2
    Rename_file --> Delete_file : 切換 → 3
    Delete_file --> Process_file : 切換繞回 → 0

    Set_as_macro --> Process_file : 切換 → 0\n（先儲存已修改的巨集）
    Rename_file --> Process_file : 切換 → 0
    Delete_file --> Process_file : 切換 → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        若 isDirty() 為真，任何離開時都會呼叫
    end note
```

### 點擊檔案時各模式的行為

```mermaid
flowchart TD
    CLICK["File entry clicked\nor OK button pressed"] --> TYPE{項目類型？}
    TYPE -- 上層 --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- 目錄 --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- 檔案 --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{macros_enabled 設定？}
    INFO_CHECK -- 已啟用 --> INFO_ACTION["InformationWithAction dialog\n(toggle macro button + OK)"]
    INFO_CHECK -- 已停用 --> INFO_SIMPLE["Simple information dialog\n(path + size, OK only)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- 成功 --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ 轉換至 status_screen"]
    CONFIRM_LAUNCH -- 失敗 --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- 成功 --> UPDATE_LIST["從 file_entries_ 中移除\n原地重建顯示\n還原焦點索引"]
    CONFIRM_DEL -- 失敗 --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- 成功 --> RESORT["更新項目名稱\n重新排序 file_entries_\n尋找新位置\n還原焦點"]
```

### 目錄與檔案操作對照表

| 操作 | 檔案 | 目錄 | 上層目錄（`..`） |
|---|---|---|---|
| 處理（執行工作） | ✅ 確認 → 串流輸出 | ❌ 錯誤嗶聲 | ❌ |
| 設為巨集 | ✅ 資訊對話框＋切換 | ❌ 錯誤嗶聲 | ❌ |
| 重新命名 | ✅ 文字輸入畫面 | ❌ 錯誤嗶聲 | ❌ |
| 刪除 | ✅ 確認 → 刪除 | ❌ 錯誤嗶聲 | ❌ |
| 點擊（任何模式） | 依上方模式而定 | ✅ 進入該目錄 | ✅ 返回上層 |

---

## 畫面生命週期

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{已設定 redirect_target_？}

    B -- 是 --> REDIRECT["createScreen(redirect_target_)\n透過 lv_timer 延遲 0 ms\n重設 redirect_target_"]
    B -- 否 --> C["重設過渡狀態\n讀取 esp3d_files_extensions\n讀取開關位置"]

    C --> D["建立 initial_entries：Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{硬體開關\n可用？}
    TOUCH_CHECK -- 否 --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n（觸控循環切換 4 種模式）"]
    TOUCH_CHECK -- 是 --> FORCE_FOOTER["forceFooterDisplay(true)\n（硬體開關模式）"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["註冊 onScreenDestroy（LV_EVENT_DELETE）\n註冊 switch_event_cb（LV_EVENT_SWITCH_PRESSED）"]
    H --> I["onScreenCreated()\n依初始模式更新頁尾"]

    I --> J{file_entries_ 是空的嗎？}
    J -- 是 --> K["lv_timer（延遲 500 ms）\n→ start_sd_listing()"]
    J -- 否 --> L["display_file_list()\n（沿用保留的清單）"]

    K --> M["非同步掃描 → scan_check_timer_cb → display_file_list()"]

    DESTROY["返回／工作已啟動／外部"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\n刪除 scan_check_timer\n銷毀 spinner\n移除事件回呼\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### 關鍵生命週期不變式

`file_entries_` 在 `prepareForDestruction()` 中**絕不會被清空**。此串列會跨越模態畫面的切換而保留（確認對話框 → 取消 → 返回檔案畫面），因此使用者的捲動位置與檔案內容都能保留，無須耗時地重新掃描。只有在以下情況才會清空此串列：

| 觸發時機 | 函式 |
|---|---|
| 使用者點擊 **Refresh** 按鈕 | `onRefreshButtonRelease()` |
| 開始新的掃描（包含目錄導覽之後） | `start_sd_listing()` |

---

## 導覽與轉場流程

```mermaid
flowchart LR
    MAIN["main_screen"] -- "檔案功能表項目" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "返回按鈕" --> MAIN
    FILES -- "工作已成功啟動" --> STATUS["status_screen\n(JobStatus / Control mode)"]
    FILES -- "重新命名檔案" --> INPUT["input_screen\n(text, 255-char max)"]
    INPUT -- "確定 / 取消" --> FILES
    FILES -- "Launch / Delete confirm\nFile info / Error" --> MSGBOX["message_box_screen"]
    MSGBOX -- "確定 / 取消 / 動作" --> FILES
    FILES -- "redirect_target_ set" --> TARGET["any target screen\n(deferred 0 ms timer)"]
```

`redirect_target_` 機制可讓其他畫面請求在檔案處理後進行跳轉：`setRedirectTarget(target)` 會儲存目標；`create()` 偵測到目標後會重設旗標，並透過零延遲的 `lv_timer` 排程 `createScreen(target)`。這樣可避免巢狀的建立呼叫。

---

## 資料流

```mermaid
flowchart TD
    SD[("Local SD Card\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n(scan task)"]
    STAGING -->|於 scan_completed 後交換| ENTRIES["file_entries_\n(LVGL task)"]
    ENTRIES -->|排序 + 選用的 Parent 項目| DISPLAY_LIST["display_entries（區域靜態）"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → LVGL 清單元件"]
    LMS -->|displayFileItem 回呼| ROWS["Rendered rows\n(icon + label)"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|顯示巨集圖示？| ROWS
    MACROS["macroManager\n（以 SD 為後端的 JSON）"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|檔案點擊 / OK 按鈕| HANDLER["動作處理常式"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ 透過序列埠 / BT / USB 的 GRBL"]
    HANDLER -->|"rename() / remove()"| SD
```

### 附檔名篩選

`esp3d_files_extensions` 包含以分號分隔的清單（例如 `gcode;gco;nc;tap;txt`）。掃描任務會針對每個 `DT_REG` 項目呼叫 `hasValidExtension()`，採用**精確權杖比對**並搭配作為哨兵的分號，以避免部分比對（例如 `g` 不會比對到 `gco`）。比對時不區分大小寫。特殊值 `*` 會略過篩選並接受所有檔案。

### 項目排序順序

掃描完成後，`file_entries_` 會依 `compareFileEntries()` 排序：

1. `Parent` 一律排在最前面
2. `Error` / `Info` 排第二（保留插入順序）
3. `File` 排在 `Dir` 之前（檔案是主要內容）
4. 在同一類型內：不區分大小寫的字母順序（`strcasecmp`）

---

## 狀態機

### 全螢幕狀態

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer（成功）
    Scanning --> ShowingError : scan_check_timer（SD 失敗）
    Scanning --> CancelPending : 掃描期間的快速目錄導覽
    CancelPending --> Scanning : pending_rescan → 針對新路徑重新啟動
    Displaying --> Modal : 檔案操作（確認／重新命名／資訊）
    Modal --> Displaying : 關閉彈出視窗（檔案清單保留）
    ShowingError --> Scanning : 重新整理按鈕
    Displaying --> Scanning : 重新整理按鈕或目錄導覽
    Displaying --> [*] : 返回按鈕或已啟動工作
    ShowingError --> [*] : 返回按鈕
```

### 就地刪除更新

模組在刪除成功後不會重新掃描，而是進行樂觀的本地更新，以避免完整 SD 重新掃描所帶來的延遲：

```mermaid
flowchart LR
    DEL_OK["SD 刪除成功"] --> REMOVE["從 file_entries_ 清除條目"]
    REMOVE --> REBUILD["Rebuild display_entries\n(with Parent if not at root)"]
    REBUILD --> CLAMP["Clamp pending_job_selection_index\nto new list size"]
    CLAMP --> UPDATE["updateItemList() → LVGL 清單"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

重新命名（rename）也採用相同的方式：在 `file_entries_` 中更新該項目、重新排序清單、找出重新命名後檔案的新位置，並據此更新 `pending_job_selection_index`。

---

## 記憶體安全模式

此模組針對 DRAM 嚴重受限的 ESP32 設計，因此套用了多項保護措施：

### 掃描任務中的堆積記憶體防護（Heap Guard）

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

如果在 `readdir` 迴圈期間，可用的內部堆積記憶體低於此門檻，掃描會提前停止，並保留到目前為止已收集的項目。spinner 標籤會反映這個部分計數；UI 的行為與正常掃描完成時完全相同。

### `std::bad_alloc` 的攔截位置

在 LVGL 任務上執行的每個 `std::vector::emplace_back()` 或 `insert()` 都包裹在 `try/catch(const std::exception &e)` 之中。配置失敗時會保留現有的部分清單，或讓空清單路徑顯示已翻譯的「No files」列，而不是向外傳遞到 `std::terminate`（那會重置開發板）。

### 螢幕物件使用 `new (std::nothrow)` 並進行空值檢查

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### 重複配置所需的靜態緩衝區

`display_entries`、`initial_entries` 與 `message_entries` 在其函式內部宣告為 `static`，以避免每次重新整理清單時重複進行堆積配置，並遵循專案編碼規則中所定義的 ESP32 嵌入式記憶體使用規範。

---

## 相依性

### 執行期相依性

| 元件 | 用途 |
|---|---|
| `ListMenuScreen` | 承載可捲動清單、虛擬按鈕與頁尾的基礎畫面類別 |
| `VirtualButtonsComponent` | 三個按鈕：OK/Set、Refresh、Back；`getSwitchPosition()` 用於取得初始模式 |
| `messageBoxScreen` | `show_confirmation`、`show_information`、`show_error`、`InformationWithAction` 對話框 |
| `inputScreen` | `show_text_input()` 用於檔案重新命名（最多 255 個字元） |
| `statusScreen` | 工作啟動後的轉場目標；轉場前會呼叫 `setInitialState(JobStatus, Control)` |
| `mainScreen` | 返回導覽目標 |
| `macroManager` | `isMacro()`、`toggleMacro()`、`isDirty()`、`saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)`——將 G-code 檔案串流至 GRBL |
| `globalFs` | `accessFS`、`opendir`、`readdir`、`closedir`、`releaseFS`、`stat`、`rename`、`remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`、`readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | 所有使用者可見的字串 |
| `UIManager` | `registerScreen`、`unregisterScreen`、`getComponent`、`tagListNodeNonSelectable`、`getOrientationAngle` |
| `esp3d_task_create_unpinned` | 建立掃描用的 FreeRTOS 任務（堆疊 4096 bytes、idle+1 優先權） |
| LVGL timers | 以 `lv_timer_create` 建立掃描輪詢（250 ms）、轉場、清理、延遲啟動（500 ms）計時器 |

### 建置期功能防護

| 巨集 | **未**定義時的效果 | **已**定義時的效果 |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 頁尾動作區啟用；觸控可循環切換 4 種模式 | 硬體開關僅用於切換模式；頁尾僅供顯示 |

---

## a14 變更

- **修正排序比較子。** `std::sort` 要求嚴格的弱序（strict weak ordering）（`compare(x, x)` 必須為 false）。先前對 Parent / Error / Info 項目提前 `return true` 的做法，在比較兩個此類項目時會破壞此要求（未定義行為，可能導致當機）。現在項目會先依層級排序：先 Parent，再 Error / Info，接著檔案，最後目錄；Parent / Error / Info 彼此之間視為相等。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [grbl_module.md](grbl_module.md) | 父模組，彙整所有 GRBL 專屬畫面與元件 |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` 會路由至 `filesScreen::create()` |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | 同層元件；共用 GRBL 傳輸連線內容 |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | GRBL 模組中的同層畫面，可從相同選單導覽進入 |
| [fluidnc_module_files.md](fluidnc_module_files.md) | FluidNC 的對應實作：使用韌體端的檔案事件（`onFileEntryUpdate`），而非本機 SD 掃描任務 |
| [common_screens.md](common_screens.md) | 提供 `ListMenuScreen`、`inputScreen`、`messageBoxScreen`——本模組皆會使用 |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`、`ListMenuComponent`、`PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | 共用的 CNC 畫面：`statusScreen`、`macrosScreen`、`mainScreen`、`macroManager` |


## 設計文件（儲存庫）

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
