---
title: "FluidNC 模組 — 檔案畫面（`fluidnc_module_files`）"
---

# FluidNC 模組 — 檔案畫面（`fluidnc_module_files`）

## 簡介

**檔案畫面**是 FluidNC CNC 韌體目標的 SD 卡檔案瀏覽器。它讓操作者可以瀏覽 SD 卡的目錄樹、啟動 GCode 工作、將檔案標記為快速存取巨集、重新命名檔案以及刪除檔案——全部都不用離開 pendant UI。此畫面建構在共用的 [`ListMenuScreen`](UI_Framework_and_Screens.md) 基礎設施之上，並透過 FluidNC 原生的 `$SD/…` 指令，經由 [`GCode Host Service`](CNC_Firmware_Integration.md) 來驅動 FluidNC。

**原始碼檔案：** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**命名空間：** `filesScreen`

---

## 架構總覽

```mermaid
graph TD
    subgraph UI_Layer["UI 層（LVGL / Core 1）"]
        FS["filesScreen\n（files_screen.cpp）"]
        LMS["ListMenuScreen\n（基底類別）"]
        LMC["ListMenuComponent\n（可捲動清單）"]
        VBC["VirtualButtonsComponent\n（設定 / 重新整理 / 返回）"]
        MBX["messageBoxScreen\n（確認 / 資訊對話框）"]
        INP["inputScreen\n（重新命名文字輸入）"]
    end

    subgraph CNC_Layer["CNC 整合層"]
        GCH["ESP3DGCodeHandlerService\n（esp3dGcodeHandler）"]
        VAL["ESP3DValues\n（可觀察數值匯流排）"]
        SS["statusScreen\n（工作啟動後的目标畫面）"]
    end

    subgraph MacroLayer["巨集系統"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n(快閃記憶體上的巨集 INI 檔案)"]
    end

    subgraph FluidNC["FluidNC 韌體（CNC 控制器）"]
        SD["SD 卡"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"繼承／擁有"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"模式對話方塊"| MBX
    FS -->|"重新命名輸入"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"序列埠／藍牙／Socket"| FNCMD
    FNCMD --> SD
    VAL -->|"firmware_file_entry 回呼"| FS
    VAL -->|"firmware_status 回呼"| FS
    FS -->|"setInitialState() + 重新導向"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"讀取／寫入 INI"| GFS
```

---

## 模組結構

每個板級 BSP 與出廠應用程式都記錄在[板級支援套件](Board_Support_Packages.md)中。檔案畫面僅存在於 FluidNC UI 目標中，與 grbl 及 grblHAL 模組中相對應的畫面並列。

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## 核心資料結構

### `FileEntry`

代表 SD 卡清單中的單一項目。三個建構子分別對應不同的項目類別：

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

`Info` 與 `Error` 列會透過 `ui_manager.tagListNodeNonSelectable()` 標記為**不可選取**，讓編碼器與觸控導覽自動跳過它們。

---

### `FileListState` — 非同步列舉狀態機

SD 的列舉由 FluidNC 的 `$SD/List` 指令驅動，其輸出會透過 value-bus 回呼 `onFileEntryUpdate` 逐行送達。狀態機負責追蹤進度：

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : 在根目錄（/）執行 start_sd_listing()
    Idle --> Searching  : 在子目錄中執行 start_sd_listing()

    Searching --> Collecting : 在正確深度比對到目標 DIR 行
    Searching --> Error     : 收到 [MSG:ERR: Failed to mount device]
    Searching --> Timeout   : 10 秒無資料後看門狗觸發

    Collecting --> Done    : 收到結束標記 [/sd/…]
    Collecting --> Done    : 偵測到較淺深度的項目（隱含結束）
    Collecting --> Done    : 低記憶體保護觸發（≥30 KB 門檻）
    Collecting --> Error   : 收到 [MSG:ERR: Failed to mount device]
    Collecting --> Timeout : 10 秒無資料後看門狗觸發

    Done    --> Idle : 下一次呼叫 start_sd_listing()
    Error   --> Idle : 下一次呼叫 start_sd_listing()
    Timeout --> Idle : 下次呼叫 start_sd_listing()
```

| 狀態 | 意義 |
|---|---|
| `Idle` | 沒有進行中的列舉 |
| `Searching` | 掃描輸出以尋找目標子目錄表頭 |
| `Collecting` | 在 `target_depth` 累積子項目 |
| `Done` | 收集完成；清單已交給 LVGL |
| `Error` | SD 挂载失敗或韌體錯誤 |
| `Timeout` | 看門狗逾時——10 秒內沒有新項目 |

---

### `FileActionMode` — 多模式檔案互動

一個四段式虛擬開關（硬體旋轉開關或觸控模擬的頁尾切換）會選擇操作者點擊檔案時所觸發的動作：

```mermaid
flowchart LR
    S0["0 · Process\nLV_SYMBOL_DRIVE"]
    S1["1 · Macro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Rename\nLV_SYMBOL_EDIT"]
    S3["3 · Delete\nLV_SYMBOL_TRASH"]

    S0 -->|"切換 +"| S1 -->|"切換 +"| S2 -->|"切換 +"| S3
    S3 -->|"切換 -"| S2 -->|"切換 -"| S1 -->|"切換 -"| S0
```

| 模式 | 符號 | 檔案 | 目錄 | 上層 |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | 確認 → `$SD/Run=<path>` | 進入目錄 | 返回上層 |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | 顯示資訊 + 巨集切換 | 錯誤嗶聲 | 錯誤嗶聲 |
| `Rename_file` | `LV_SYMBOL_EDIT` | 開啟 `inputScreen` 文字輸入 | 錯誤嗶聲 | 錯誤嗶聲 |
| `Delete_file` | `LV_SYMBOL_TRASH` | 確認 → `$SD/Delete=<path>` | 錯誤嗶聲 | 錯誤嗶聲 |

> **注意：** 當設定中停用巨集時（`esp3d_macros_enabled = 0`），模式 1 會退化為單純的檔案資訊對話框，不含切換動作。

---

## 資料流程

### SD 卡清單序列

```mermaid
sequenceDiagram
    participant UI as filesScreen（LVGL / Core 1）
    participant GCH as GCodeHandlerService
    participant FNC as FluidNC 韌體
    participant VAL as ESP3DValues 匯流排

    UI->>UI: 已呼叫 create()
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer()［1 秒 tick］
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List（透過傳輸層）

    loop 針對每一輸出行
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt 位於目標深度的 DIR 或 FILE
            UI->>UI: file_entries_.emplace_back(...)
        else 結束標記 / 淺深度返回
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else 錯誤標記
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt 看門狗觸發（停滯 10 秒）
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### 檔案操作流程（Process 模式）

```mermaid
sequenceDiagram
    participant Op as 操作者
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: 點擊檔案（mode = Process_file）
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: 顯示對話框

    alt 已確認
        Op->>MBX: 請按下 OK
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: 重新導向（透過 create() 的延遲計時器）
    else 已取消
        Op->>MBX: 按下 Cancel
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: 返回檔案清單（不重新掃描）
    end
```

---

### 重新命名流程

```mermaid
sequenceDiagram
    participant Op as 操作者
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: 點擊檔案（模式 = Rename_file）
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: 顯示已預填名稱的鍵盤

    Op->>INP: 編輯名稱並確認
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: 就地更新 file_entries_（重新排序＋還原選取）
    UI->>UI: display_file_list()
```

---

## 主要子系統

### 看門狗計時器

用於防範 FluidNC 無回應的情況（SD 卡被移除、韌體當機）：

| 參數 | 數值 |
|---|---|
| 間隔 | 1 000 ms |
| 停滯門檻 | 連續 10 個無回應的 tick → `Timeout` |
| 逾時時 | Spinner 被銷毀、顯示錯誤訊息、重新顯示按鈕 |

只要 `total_entries_processed` 增加，停滯計數器就會重設，因此任何資料流——即使很慢——都能讓看門狗保持作用。

---

### 載入 Spinner

在列舉作業進行期間，會在串列容器上疊放一個暫時的 `lv_spinner` 小工具，並附上一個狀態標籤（`"Processing: N"`）。它由 `create_loading_spinner()` 建立，並在 Done／Error／Timeout 的狀態轉換時由 `destroy_loading_spinner()` 銷毀。這兩個小工具都使用主題權杖（`ESP3D_SPINNER_*`、`ESP3D_ACCENT_ACTIVE_COLOR`）以維持視覺上的一致性。請參閱 [UI 樣式指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。

---

### 副檔名篩選

只有副檔名（不分大小寫）有出現在 `extensions` 這個以分號分隔的字串中的檔案，才會被加入 `file_entries_`。此值在畫面建立時從 NVS 設定 `esp3d_files_extensions` 讀取（預設值：`"gcode;gco;nc;tap;txt"`）。將其設為 `"*"` 即可完全停用篩選。

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### 巨集整合

巨集系統由 [`macroManager`](cnc_shared.md) 管理（在各 CNC 韌體目標之間共用）。檔案畫面與它的整合方式如下：

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini 於快閃記憶體上"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() 於模式變更或返回時"| MM
    MM -->|"loadFromFile() 於首次使用時"| GFS
    MM -->|"saveToFile() 寫入 INI"| GFS
```

- **Display**：被標記為巨集的檔案，在清單中會顯示 `ESP3D_SYMBOL_ROBOT`，而不是 `LV_SYMBOL_FILE`。
- **Persistence**：巨集清單採延遲儲存——只有在離開巨集模式（切換為非模式 1）或在有未儲存變更時按下 Back（`isDirty() == true`），才會呼叫 `saveToFile()`。

`macroManager::saveToFile()` 所寫出的 Macro INI 檔案格式：
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### 重新導向目標機制

工作成功啟動後，畫面無法在 LVGL 回呼函式內部自行銷毀。因此它會先儲存目標畫面的類型，並延後執行畫面切換：

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

下一次呼叫 `create()` 時（由螢幕旋轉機制觸發），它會偵測到非 `none` 的重新導向目標，並啟動一個延遲為零的一次性 LVGL 計時器，該計時器會呼叫 `createScreen(deferred_target)`，然後立即返回——藉此避免檔案畫面在目標之上被重新建立。

---

### 在模態對話框之間的狀態保留

`prepareForDestruction()` 刻意**不會**清空 `file_entries_`。該清單會保留在記憶體中，因此當從確認對話框（Confirm／Cancel）返回時，會呼叫 `display_file_list()` 並立即重建檢視畫面，而無需重新掃描 SD 卡。只有在以下情況時，清單才會被捨棄：

1. `start_sd_listing()` 開始新的掃描（Refresh 按鈕或目錄導覽）。
2. 在 `on_firmware_status_update()` 或 `process_listing_line()` 中偵測到 SD 錯誤。

---

## 記憶體安全

檔案畫面執行在資源極度受限的 ESP32 上。此處套用了多項保護機制：

| 保護機制 | 位置 | 失敗時的動作 |
|---|---|---|
| 30 KB 可用堆積記憶體下限（`MIN_FREE_HEAP_BYTES`） | `process_listing_line()`（Collecting 狀態） | 停止收集，顯示部分清單 |
| `std::bad_alloc` 捕捉區塊 | 所有 `emplace_back`／`insert` 呼叫 | 記錄錯誤，停止收集或保持清單不變 |
| `std::nothrow` new | `create()` 中的 `ListMenuScreen` 建構 | 直接返回而不建立畫面，保留先前的畫面 |
| `file_entries_modification_in_progress` 旗標 | 併發修改偵測 | 宣告為 `volatile`，防止非同步更新交錯發生 |

關於更完整的記憶體配置策略，請參閱 [ESP32 Memory Constraints Guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 畫面生命週期

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen（LVGL 物件）
    participant LVGL as LVGL 執行期

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET（清除計時器／旗標）
    FS->>FS: 從 NVS 讀取 esp3d_files_extensions
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: 實體
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated()－決定要掃描或沿用
    FS->>FS: start_sd_listing() [延遲 500 ms]

    note over FS,LVGL: 畫面已上線

    SYS->>FS: 返回按鈕 → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: 刪除 files_screen_obj_instance
```

### 計時器配對模式

與所有 CNC 畫面一樣，檔案畫面使用標準的雙計時器模式，以避免在事件回呼（event callback）中修改 LVGL 物件：

| 計時器 | 用途 |
|---|---|
| `cleanup_timer` | 呼叫 `prepareForDestruction()`，然後排程 `transition_timer` |
| `transition_timer` | 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之後呼叫 `createScreen(next_screen_target)` |

完整模式的規格請參見 [Screen Transitions Flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 虛擬按鈕

| 索引 | 圖示 | 按下 | 放開（短按） | 放開（長按） |
|---|---|---|---|---|
| 0 | `ok_b` | — | 確認選取（與項目點擊相同） | — |
| 1 | `refresh_b` | 選取嗶聲 | 清空清單 + `start_sd_listing()` | — |
| 2 | `back_b` | 返回嗶聲 | 若有變更則儲存巨集 → 轉換至 `main` 畫面 | — |

在 SD 清單作用中時，這三個按鈕都會**隱藏**，並在建置完成（完成、錯誤或逾時）後再次**顯示**。

---

## FluidNC 指令參考

| 操作 | 傳送指令 | 解析的回應 |
|---|---|---|
| 列出 SD 卡 | `$SD/List` | `[DIR:name]`、`[FILE:name\|SIZE:n]`、`[/sd/…]`、`[MSG:ERR:…]` |
| 啟動工作 | `$SD/Run=<full_path>` | 透過 `firmware_status` 值回報的韌體狀態更新 |
| 刪除檔案 | `$SD/Delete=<full_path>` | 未出現錯誤即隱含確認 |
| 重新命名檔案 | `$SD/Rename=<old_path>><new_path>` | 未出現錯誤即隱含確認 |

### 清單輸出格式與深度解析

FluidNC 的 `$SD/List` 輸出使用 `:` 之後的空格數量來編碼階層深度。解析規則為：

- **DIR 項目**：深度 = `:` 之後的空格數
- **FILE 項目**：深度 =（`:` 之後的空格數）− 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

解析器會將 `target_depth` 設定為目標目錄下子項的深度。當某一行出現在比 `target_depth` 更淺的深度時，即視為收集完成。

---

## 元件互動總覽

```mermaid
graph LR
    subgraph files_screen_internals["files_screen.cpp 內部實作"]
        FE["FileEntry\n（結構體）"]
        FLS["FileListState\n（狀態機）"]
        FAM["FileActionMode\n（切換位置）"]
        WD["Watchdog\n（lv_timer 1 秒）"]
        SPIN["載入指示器\n（lv_spinner + label）"]
        EXT["副檔名篩選\n（分號清單）"]
        REDIR["重新導向目標\n（延後導覽）"]
    end

    subgraph External_Modules["外部模組"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues 匯流排"]
        SS2["statusScreen"]
    end

    FLS -->|"顯示／隱藏"| SPIN
    FLS -->|"啟動／停止"| WD
    FLS -->|"on Done → updateItemList()"| LMS2
    FAM -->|"處理 → 確認"| MBX2
    FAM -->|"重新命名 → 文字輸入"| INP2
    FAM -->|"巨集 → 切換"| MM2
    FAM -->|"刪除 → 確認"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|"on_firmware_status_update"| FLS
    GCH2 -->|"工作已啟動"| REDIR
    REDIR -->|"create() 重新導向"| SS2
    EXT -->|"將項目篩選至"| FE
    FE -->|"顯示於"| LMS2
```

---

## a14 變更

- **修正排序比較子。** `std::sort` 需要嚴格的弱順序（`compare(x, x)` 必須為 false）。先前對 Parent / Error / Info 項目提前 `return true` 的做法，在比較兩個此類項目時會破壞此要求（未定義行為，可能導致當機）。現在項目會先依層級排序：先 Parent，再 Error / Info，接著是檔案，最後是目錄；Parent / Error / Info 彼此之間視為同等。
- **列舉過程中的錯誤。** 列舉時若出現韌體錯誤狀態（前綴以不區分大小寫的方式比對：處理序會發布 `ERROR:<code>` 或 `Error:…`），會顯示已翻譯的 `no_sd_card` 訊息：此處的錯誤代表記憶卡缺失或無法讀取（例如 FluidNC 4.x 的 `sdmmc_card_init failed`、3.x 的 `Failed to mount device`）。此時不會讀取 `last_error_status`，因為處理序會在其之前發布 `firmware_status`，而該變數仍保有先前的錯誤。FluidNC 的「無 SD 卡」訊息（`sdmmc_card_init failed`、`Failed to mount device`、`SD Card is inaccessible`）會被處理序忽略（不視為韌體錯誤、不寫入歷史紀錄，請見 [cnc_fluidnc.md](cnc_fluidnc.md)）；但列舉本身仍會辨識 `[MSG:ERR: Failed to mount device]`（`is_error_message()`）。
- 列舉行是透過 `firmware_file_entry` 傳入，這是一個從不被合併或跳過的串流值，由處理序以 `set_value_wait()` 設定，因此在 115200 鮑率下的連續大量行不再會被截斷（請見 [values.md](values.md)）。
- FluidNC 的列舉結束標記可以是 `[/sd/ …]`（較舊版本）或 `[/sd …]`（較新版本）。

---

## 相關文件

| 主題 | 文件 |
|---|---|
| UI 基礎架構與畫面生命週期 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager（共用的 CNC 畫面） | [cnc_shared.md](cnc_shared.md) |
| Change Tool 畫面（FluidNC） | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| Probe 畫面（FluidNC） | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| 連線狀態元件 | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| GCode Host 與串流架構 | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| 畫面切換計時器模式 | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 主題 token 與 LVGL 樣式指南 | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| ESP32 記憶體限制 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## 設計文件（儲存庫）

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
