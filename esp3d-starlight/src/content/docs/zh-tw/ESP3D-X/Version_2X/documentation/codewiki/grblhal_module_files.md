---
title: "grblHAL 檔案畫面模組"
---

# grblHAL 檔案畫面模組

**grblHAL Files Screen**（`grblhal_module_files`）是為與 [grblHAL](https://github.com/grblHAL) 控制器通訊的吊掛式（pendant）韌體目標所實作的 SD 卡檔案瀏覽器。它是 FluidNC 與 Grbl 模組中對應畫面的 grblHAL 專屬版本，但在檔案樹的取得與導覽方式上有根本上的差異：

- **grblHAL 以單一次 `$F` 請求，平面且遞迴地列出整張 SD 卡** — 不會產生任何 `[DIR:]` 項目。回應是一連串的 `[FILE:/absolute/path.ext|SIZE:n]` 行，並以合成的 `[FILE_LIST_END]` 哨兵值結尾。
- **所有目錄導覽都在吊掛式裝置本地進行**，僅在最初那一次掃描之後執行。不會向控制器發出逐目錄的重新查詢。
- **grblHAL SD 協定不支援重新命名**；因此 4 段切換開關的第四段會重複*執行*動作，而不是提供重新命名動作。

---

## 目錄

1. [模組在系統中的位置](#1-模組在系統中的位置)
2. [檔案結構](#2-檔案結構)
3. [架構總覽](#3-架構總覽)
4. [核心資料結構](#4-核心資料結構)
5. [狀態機](#5-狀態機)
6. [grblHAL SD 協定](#6-grblhal-sd-通訊協定)
7. [檔案清單流程](#7-檔案列表流程)
8. [本地目錄導覽](#8-本地目錄瀏覽)
9. [檔案動作模式](#9-檔案動作模式)
10. [元件互動](#10-元件互動)
11. [關鍵函式參考](#11-關鍵函式參考)
12. [記憶體安全策略](#12-記憶體安全策略)
13. [相依性](#13-相依性)

---

## 1. 模組在系統中的位置

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>（共用的 CNC 畫面）"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>（目前模組）"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

檔案畫面屬於 `UI_Framework_&_Screens` 內的 `grblhal_module` 子樹。它由畫面路由（[grblhal_module_screen_router.md](grblhal_module_screen_router.md)）建立，並透過 [cnc_shared.md](cnc_shared.md) 共用共同的 CNC 基礎設施（狀態畫面、巨集管理員、訊息方塊）。

---

## 2. 檔案結構

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← entire module (namespace filesScreen)
    ├── FileEntry           data structure for display rows
    ├── RawFile             flat-listing record from $F
    ├── FileListState       enum – async listing state machine
    ├── FileActionMode      enum – 4-position switch actions
    ├── build_current_view()  local tree navigation
    ├── process_listing_line() line parser for $F output
    └── compareFileEntries()  sort comparator
```

所有內容都位於 **`filesScreen` 命名空間**之中，並具有 static 的內部連結性。沒有公開的標頭檔——此畫面完全是透過由畫面路由器（screen router）派發的 `createScreen(ESP3DScreenType::files)` 來存取。

---

## 3. 架構總覽

```mermaid
graph LR
    subgraph "grblHAL 控制器"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "CNC 韌體整合"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL 目標)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["平面清單\nall_files_ (RawFile[])"]
        VIEW["目前檢視\nfile_entries_ (FileEntry[])"]
        NAV["本地導覽\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["看門狗計時器\n(10 秒停滯偵測)"]
    end

    subgraph "UI 層"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["載入轉圈動畫"]
        MSGBOX["messageBoxScreen\n（確認／取消）"]
        MACROS["macroManager\n（cnc_shared）"]
        STATUS["statusScreen\n（cnc_shared）"]
    end

    CTRL -->|"$F 輸出行數"| HANDLER
    HANDLER -->|"firmware_file_entry\n回呼"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"本機重建"| BUILD
    BUILD -->|"填入"| VIEW
    NAV -->|"路徑前綴篩選"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"偵測到失速"| VIEW
    LMS -->|"點擊項目"| MSGBOX
    MSGBOX -->|"確認啟動"| CTRL
    MSGBOX -->|"確認刪除"| CTRL
    LMS -->|"點擊項目"| MACROS
    MSGBOX -->|"已確認啟動"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### 關鍵架構決策

| 決策 | 理由 |
|---|---|
| 單次 `$F` 掃描、本地導航 | grblHAL 一次輸出整個樹狀結構——不存在逐目錄查詢的指令 |
| `RawFile` 主清單保留於記憶體中 | 可立即遍歷子目錄，無須與控制器往返通訊 |
| `[FILE_LIST_END]` 標記 | grblHAL 的 `"ok"` 行由 gcode 處理常式攔截，並由其合成此標記；畫面依賴該標記，而非解析 `"ok"` |
| 位置 3 不執行重新命名動作 | `$F` 協定沒有重新命名指令；切換的位置 3 重複執行 *Run* |
| 看門狗計時器（10 秒） | 防範控制器未能輸出清單結束標記的情形 |

---

## 4. 核心資料結構

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

**主檔案清單（master flat listing）**——`$F` 回報的每個檔案各一筆項目。每次掃描時填入一次。目錄導覽完全不再與控制器溝通；`build_current_view()` 會從這個向量推導出可見的樹狀結構。

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

目前目錄的**顯示清單**。每當使用者進入或離開某個目錄時，都會由 `build_current_view()` 重新建立。`Info` 與 `Error` 資料列會被 UI 管理員標記為不可選取。

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

直接對應 4 段式硬體開關的位置。在僅有觸控的硬體上，位置 0–2 為模擬（位置 3 會被抑制）。

---

## 5. 狀態機

### 5.1 檔案列表狀態機（`FileListState`）

```mermaid
stateDiagram-v2
    [*] --> Idle : 模組已載入

    Idle --> Collecting : start_sd_listing()\n已將 $F 傳送至控制器
    Collecting --> Done : 收到 [FILE_LIST_END]\nfinalize_listing()
    Collecting --> Error : 收到 [MSG:ERR:...]\n或韌體錯誤狀態
    Collecting --> Timeout : 看門狗觸發（停滯 10 秒）\n沒有新項目

    Done --> Collecting : 使用者按下 Refresh\n再次執行 start_sd_listing()
    Error --> Collecting : 使用者按下 Refresh
    Timeout --> Collecting : 使用者按下 Refresh

    Done --> [*] : 畫面已銷毀
    Error --> [*] : 畫面已銷毀
    Timeout --> [*] : 畫面已銷毀
```

| 狀態 | 含義 |
|---|---|
| `Idle` | 初始狀態，尚未開始掃描 |
| `Collecting` | 正在從 `$F` 接收 `[FILE:...]` 行；`listing_active = true` |
| `Done` | 已收到完整清單；`all_files_` 為權威資料來源 |
| `Error` | 收到 SD 卡掛載錯誤或韌體錯誤狀態 |
| `Timeout` | 看門狗觸發；連續 10 秒沒有進展 |

### 5.2 看門狗計時器邏輯

看門狗每 **1 秒**觸發一次（`WATCHDOG_INTERVAL_MS = 1000`）。它會將 `total_entries_processed` 與 `last_entry_count` 進行比較。若在 `MAX_STALL_COUNT = 10` 個連續週期（10 秒）內都沒有變化，則中止清單收集並進入 `Timeout` 狀態。

```mermaid
flowchart TD
    TICK["看門狗計時\n（每 1 秒）"]
    CHECK{"total_entries_processed\n== last_entry_count？"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10？"}
    ABORT["list_state = Timeout\nlisting_active = false\n顯示錯誤訊息\n顯示按鈕"]

    TICK --> CHECK
    CHECK -- 是 --> INC --> LIMIT
    CHECK -- 否 --> RESET
    LIMIT -- 是 --> ABORT
    LIMIT -- 否 --> TICK
```

---

## 6. grblHAL SD 通訊協定

### 6.1 指令

| 指令 | 用途 |
|---|---|
| `$F` | 以扁平格式、絕對路徑列出所有檔案（含子目錄） |
| `$F=<absolute-path>` | 執行（串流輸出）檔案 |
| `$FD=<absolute-path>` | 刪除檔案 |

> **注意：** 不支援重新命名。因此 4 段開關的第三段（index 3）會重複執行*執行*這個動作。

### 6.2 清單回應格式

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- 每一行都以 `[FILE:` 開頭，並包含**完整絕對路徑**（沒有獨立的 `[DIR:]` 項目）。
- `|SIZE:n` 區段為選填，但通常都會出現。
- `[FILE_LIST_END]` 標記是**由 gcode handler 合成的**（grblHAL 目標為 `esp3d_gcode_handler_service`），當它看到終止 `$F` 指令的 `"ok"` 時便會產生。熒幕本身絕不會解析原始的 `"ok"` 行。

### 6.3 錯誤偵測

```
[MSG:ERR: Failed to mount device]
```

由 `is_error_message()` 偵測到。會立即轉換到 `Error` 狀態，並清空 `all_files_` 與 `file_entries_`。

### 6.4 解析流程管線

```mermaid
flowchart LR
    LINE["firmware_file_entry 回呼\n傳入的原始行"]
    EM{"is_end_marker()?"}
    ERR{"is_error_message()?"}
    FILE{"is_file_entry()?"}
    IGNORE["忽略此行"]

    LINE --> EM
    EM -- 是 --> FINALIZE["finalize_listing()"]
    EM -- 否 --> ERR
    ERR -- 是 --> ERRHANDLER["錯誤狀態\n清空清單\n顯示錯誤 UI"]
    ERR -- 否 --> FILE
    FILE -- 是 --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"可用堆積記憶體\n>= 30 KB？"}
    MEMCHECK -- 是 --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- 否 --> FINALIZE
    FILE -- 否 --> IGNORE
```

---

## 7. 檔案列表流程

從畫面建立到檔案列表填充完成的完整時序：

```mermaid
sequenceDiagram
    participant UI as LVGL / UI 任務
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: 訂閱 firmware_file_entry
    Screen->>Screen: 訂閱 firmware_status
    Screen->>ListUI: 建立時使用「載入中...」佔位符
    Screen->>Screen: lv_timer（500 毫秒延遲）
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: 隱藏動作按鈕
    Screen->>ListUI: create_loading_spinner()

    loop 針對每一行 [FILE:...] 
        Handler->>Values: 設定 firmware_file_entry = line
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: 擷取路徑 + 大小
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: update_scan_status() 標籤
    end

    Handler->>Values: 設定 firmware_file_entry = "[FILE_LIST_END]"
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: 填入 file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: 顯示操作按鈕
```

### 主清單的保存

`all_files_` **不會在畫面銷毀或 messageBox 切換時被清空**。這表示：
- 從確認對話框返回時，會立即重新顯示既有清單，而不必重新掃描。
- `all_files_` 只會在 `start_sd_listing()`（重新掃描）或發生 SD 錯誤時被明確清空。

---

## 8. 本地目錄瀏覽

### 8.1 模型

```mermaid
graph TD
    ROOT["/（根目錄）\nall_files_ 篩選為直接子項"]
    D1["/subdir\n檔案 + 更多子目錄"]
    D2["/subdir/deep\n僅檔案"]

    ROOT -->|"使用者選取 'subdir' 目錄項目"| D1
    D1 -->|"使用者選取 'deep' 目錄項目"| D2
    D2 -->|"使用者選取 '..' 上層"| D1
    D1 -->|"使用者選取 '..' 上層"| ROOT
```

瀏覽目錄時**不會發出任何控制器請求**。每次目錄變更都會使用 `build_current_view()`，從 `all_files_` 重新建立 `file_entries_`。

### 8.2 `build_current_view()` 邏輯

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = e.g. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["for all_files_ 中的每個 RawFile"]
    MATCH{"rf.path starts\nwith prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"rel 是否包含 '/'？"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["For each dir in subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- 否 --> LOOP
    MATCH -- 是 --> REL --> SLASH
    SLASH -- 否 --> ADDFILE --> LOOP
    SLASH -- 是 --> ADDDIR --> LOOP
    LOOP -->|"完成"| PREPEND
```

### 8.3 路徑輔助函式

| 函式 | 輸入 | 輸出 |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/`（無操作） |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 排序順序（`compareFileEntries`）

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. 檔案動作模式

4 段式硬體開關（或 3 段式觸控模擬）會控制使用者選擇檔案時所要執行的動作：

```mermaid
stateDiagram-v2
    [*] --> Process_file : screen created\n(reads initial switch position)

    Process_file --> Set_as_macro : 開關 → 位置 1
    Set_as_macro --> Delete_file : 開關 → 位置 2
    Delete_file --> Process_file_2 : 開關 → 位置 3

    Process_file_2 --> Delete_file : 開關 → 位置 2
    Delete_file --> Set_as_macro : 開關 → 位置 1
    Set_as_macro --> Process_file : 開關 → 位置 0
    Process_file --> Process_file_2 : 開關 → 位置 3

    note right of Set_as_macro : isDirty()? saveToFile()\non mode exit
    note right of Process_file_2 : Identical to Process_file\n(no rename on grblHAL)
```

### 動作詳情

| 切換位置 | 圖示 | 選取檔案時的動作 |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | 顯示確認訊息 → `$F=<path>` → 轉換至 `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT`（若已停用巨集則為 `LV_SYMBOL_FILE`） | 顯示檔案資訊／透過 `macroManager` 切換巨集標籤 |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | 顯示確認訊息 → `$FD=<path>` → 更新本機 `all_files_` |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | 與位置 0 相同（grblHAL 沒有重新命名功能） |

#### 目錄選取（任何模式）

- **目錄項目**：進入該目錄（本機操作，不發出網路請求）。
- **上層 `..` 項目**：返回上層目錄（本機操作）。
- **錯誤／資訊列**：忽略（不可選取）。
- **刪除模式下的目錄**：以 `ESP3D_ERROR_BEEP` 拒絕——只有檔案可以被刪除。

#### 頁尾顯示

頁尾列一律顯示目前的動作模式圖示與已翻譯的標籤。在觸控硬體上，頁尾的左側區域同時兼具模式循環按鈕的功能（3 種狀態：Run → Macro → Delete）。

---

## 10. 元件互動

### 10.1 互動圖

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["檔案畫面\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["巨集管理員\n(macro_manager.cpp)"]
        SS["狀態畫面\n(status_screen.cpp)"]
        MS["主畫面\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["訊息方塊畫面\n(確認 / 資訊 / 錯誤)"]
    end

    subgraph "CNC 韌體整合"
        GCH["GCodeHandlerService\n(grblHAL 目標)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph 核心平台
        UIM["UIManager\n(畫面註冊)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"firmware_file_entry 更新"| XValues
    XValues -->|"onFileEntryUpdate 回呼"| FS
    XValues -->|"on_firmware_status_update 回呼"| FS
    FS -->|"建立 / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState（JobStatus）"| SS
    FS -->|"轉回至"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 畫面生命週期事件

| 事件 | 處理函式 | 效果 |
|---|---|---|
| 畫面建立 | `create()` → `onScreenCreated()` | 訂閱數值；決定要掃描還是沿用既有清單 |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | 從 UIManager 取消註冊；刪除 C++ 實體 |
| `prepareForDestruction()` | 在任何轉場之前呼叫 | 停止看門狗；取消訂閱；隱藏 spinner；若有變更則儲存巨集 |
| 設定 `redirect_target_` | `create()` 開始時 | 透過 `lv_timer` 延後重新導向；跳過完整畫面建置 |

### 10.3 轉場目標

| 使用者操作 | 目的畫面 |
|---|---|
| 確認啟動工作 | `statusScreen`（JobStatus / Control 模式） |
| 返回按鈕 | `mainScreen` |
| 確認／取消對話框關閉 | 返回 `filesScreen`（重新建立，沿用 `all_files_`） |

---

## 11. 關鍵函式參考

### 11.1 `process_listing_line(const char *line) → bool`

解析 grblHAL gcode 處理函式所輸出的一行內容。傳回 `true` 表示繼續，傳回 `false` 表示清單已完成或已中止。

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

記憶體防護：若可用的內部堆積記憶體低於 `MIN_FREE_HEAP_BYTES`（30 KB），就會立即呼叫 `finalize_listing()`，停止收集並顯示到目前為止已收集到的內容。

### 11.2 `build_current_view()`

根據 `all_files_` 為目前目錄（`current_path`）重建 `file_entries_`。直接的檔案子項會成為 `File` 項目；較深的路徑則最多只為其直接子目錄元件貢獻一個 `Dir` 項目。

呼叫者：`display_file_list()`，而它再由 `finalize_listing()` 以及每一次在地的導覽動作所呼叫。

### 11.3 `display_file_list()`

填入清單小工具的唯一權威進入點。順序如下：

1. 呼叫 `build_current_view()`。
2. 將清單標題更新為 `current_path`。
3. 若 `file_entries_` 為空 → 顯示 `no_files` 資訊訊息。
4. 使用 `compareFileEntries()` 排序。
5. 若 `current_path != "/"`，在最前面插入一個 `Parent` 項目。
6. 呼叫 `ListMenuScreen::updateItemList()`。
7. 若有設定 `pending_job_selection_index`，則將焦點還原至該處（從取消動作返回時）。

### 11.4 `compareFileEntries(a, b) → bool`

供 `std::sort` 使用的嚴格弱序（strict weak ordering）。優先順序：Parent → Error/Info → File（依字母）→ Dir（依字母）。透過 `strcasecmp` 做到不區分大小寫。

### 11.5 `RawFile`（struct）

內部儲存 `$F` 所傳回的每個檔案。欄位：`path`（完整絕對路徑）、`size`（以字串表示的位元組數）。儲存於 `all_files_`（靜態，跨畫面拜訪仍會保留）。

### 11.6 `finalize_listing()`

一般清單結束路徑與低記憶體／停滯中斷路徑共用的終止處理：

1. `stop_watchdog_timer()`
2. `list_state = Done`、`listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. 顯示動作按鈕

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

設定一次性重新導向。下次呼叫 `create()` 時（例如在 messageBox 關閉之後），會透過零延遲的 LVGL 計時器立即導覽至 `target`，而不是再次建立檔案畫面。用於工作成功啟動後跳至 `statusScreen`。

---

## 12. 記憶體安全策略

ESP32 的堆積記憶體受到嚴重限制（請參見 [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。本模組套用了幾種防禦性模式：

### 12.1 最小可用堆積記憶體防護

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

在 `process_listing_line()` 中，每次執行 `push_back` 之前都會檢查。若超過門檻值，就會立即呼叫 `finalize_listing()` — 使用者會取得已經收集到的檔案。

### 12.2 `std::bad_alloc` 防護

在 LVGL 回呼內容中發生的每一次 `std::vector` 變更，都包裹在 `try/catch(const std::exception&)` 之中。在 LVGL 內容中未被捕捉的 `std::bad_alloc` 會呼叫 `std::terminate` 並重新啟動開發板。捕捉到例外時，函式會記錄錯誤，並回傳已部分建置的結構，絕不向外傳遞例外。

### 12.3 對話框之間的 `file_entries_` 保留

`prepareForDestruction()` 刻意**不清空** `file_entries_` 或 `all_files_`。這可在使用者往返確認對話框（確認啟動、確認刪除、取消）時，保留其目錄檢視。這些串列只會在以下情況被清空：

- `start_sd_listing()` — 明確重新整理
- `on_firmware_status_update()` — SD 卡錯誤
- `process_listing_line()` — 掛載錯誤行

### 12.4 畫面執行個體使用 `new (std::nothrow)`

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

可防止拋出的 `std::bad_alloc` 逸出。Null 會立即被檢查；若失敗，函式會直接返回而不顯示畫面。

---

## 13. 相依性

### 13.1 編譯時期相依性

| 相依項目 | 模組 | 角色 |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | 可捲動檔案清單的基礎元件 |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | 確認與錯誤對話框 |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | 手持端巨集標記與持久化 |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | 任務啟動後的轉址目標 |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | 返回導覽目標 |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | 傳送 `$F`、`$F=`、`$FD=` 命令 |
| `ESP3DValues` | [values.md](values.md) | 提供 `firmware_file_entry` 與 `firmware_status` 回呼 |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | 讀取 `esp3d_macros_enabled` 設定 |
| `ESP3DTranslationService` | [translations.md](translations.md) | 在地的介面字串 |
| `UIManager` | [ui_core.md](ui_core.md) | 畫面註冊與元件查詢 |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | 動作按鈕與開關位置讀取 |
| `esp3d_resources` | [ui_core.md](ui_core.md) | 圖片描述項（`ok_b`、`refresh_b`、`back_b` 等） |

### 13.2 執行時期的數值訂閱

| `ESP3DValuesIndex` | 方向 | 用途 |
|---|---|---|
| `firmware_file_entry` | 訂閱 | 接收每一行已解析的 `[FILE:...]` 以及 `[FILE_LIST_END]` 哨兵標記 |
| `firmware_status` | 訂閱 | 偵測以 `"error:"` 為前綴的狀態，以便在 SD 失敗時中止清單載入 |

這兩項訂閱都在 `create()` 中建立，並在 `prepareForDestruction()` 中解除。`start_sd_listing()` 會防衛性地先解除再重新訂閱 `firmware_file_entry`，以避免在多次刷新循環之間發生重複訂閱。

### 13.3 同屬 grblHAL 的畫面

| 畫面 | 模組 | 關係 |
|---|---|---|
| 畫面路由器 | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | 派送 `createScreen(ESP3DScreenType::files)` |
| 連線狀態 | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | 獨立;顯示於主畫面與狀態畫面 |
| 換刀 | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | 當控制器回報換刀請求時啟動 |
| 探測 | [grblhal_module_probe.md](grblhal_module_probe.md) | 獨立的探測工作流程 |

若要檢視其他韌體目標中相對應的檔案畫面實作,請參見 [fluidnc_module_files.md](fluidnc_module_files.md)(事件驅動、逐目錄掃描)與 [grbl_module_files.md](grbl_module_files.md)(使用 `dirent` 的背景掃描工作)。

---

## a14 變更

- **修正排序比較子。** `std::sort` 要求嚴格的弱序(`compare(x, x)` 必須為 false)。先前對 Parent / Error / Info 項目提前 `return true` 的做法,在比較兩個此類項目時會破壞此要求(未定義行為,可能導致當機)。現在項目會先依層級排序:先 Parent,再 Error / Info,再檔案,最後是目錄;Parent / Error / Info 彼此之間視為同等。
- **列出項目期間發生錯誤。** 列出期間出現韌體錯誤狀態(前綴以不區分大小寫的方式測試:各處理常式會發布 `ERROR:<code>` 或 `Error:…`)時,會顯示已翻譯的 `no_sd_card` 訊息:此處的錯誤代表卡片缺失或無法讀取(例如 FluidNC 4.x 的 `sdmmc_card_init failed`、3.x 的 `Failed to mount device`)。此時不會讀取 `last_error_status`,因為處理常式在它之前就已發布 `firmware_status`,而 `last_error_status` 仍保有上一次的錯誤;原始的韌體文字會保留在記錄與訊息歷史中。
- 列出行是透過 `firmware_file_entry` 送達,這是一個從未被合併或跳過的串流值,由處理常式以 `set_value_wait()` 設定,因此以 115200 鮑率傳來的大量行不再被截斷(請參見 [values.md](values.md))。
