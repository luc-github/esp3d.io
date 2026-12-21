---
title: "巨集系統"
---

# 巨集系統

## 簡介

**巨集系統**讓手持控制器操作者能把常用的 GCode 檔案註冊為一鍵捷徑，稱為*巨集*。檔案一旦被標記為巨集，就會出現在專屬的「巨集」畫面中，可在該處執行、重新命名、重新排序或移除，不必每次都瀏覽整個檔案樹。

此模組分為兩個協同作業的層級：

| 層級 | 位置 | 職責 |
|---|---|---|
| `macroManager` 命名空間 | `main/display/cnc/screens/macro_manager.h/.cpp` | 記憶體中的清單管理＋INI 持久化 |
| `macrosScreen` 命名空間 | `main/display/cnc/screens/macros_screen.cpp` | 建基於 `ListMenuScreen` 的 LVGL 使用者介面 |

這兩個層級為三種支援的 CNC 韌體目標（FluidNC、grbl、grblHAL）所共用。

---

## 架構總覽

```mermaid
graph TD
    subgraph UI["UI 層（LVGL / Core 1）"]
        FS["filesScreen\n（全部 3 個韌體目標）"]
        MS["macrosScreen\n（macros_screen.cpp）"]
    end

    subgraph DataLayer["資料層"]
        MM["macroManager 命名空間\n（macro_manager.cpp）"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["儲存（LittleFS）"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["CNC 執行"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(路徑)" --> MM
    MS -- "CRUD 查詢" --> MM
    MM -- "擁有" --> VEC
    VEC -- "元素類型" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## 元件說明

### `MacroEntry`（資料結構）

定義於 `macro_manager.h`。

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` 是規範識別碼；`description` 是 UI 顯示的內容（為空時退回使用檔案名稱）。

---

### `macroManager` 命名空間

從呼叫端的角度來看是無狀態的：所有狀態都存放在 `macro_manager.cpp` 內的模組靜態變數中。

#### API 分類

**查詢函式**——唯讀，可在任何時候安全呼叫：

| 函式 | 傳回值 | 說明 |
|---|---|---|
| `isMacro(path)` | `bool` | 若該路徑存在於清單中則為 true |
| `getMacroCount()` | `size_t` | 已註冊巨集的數量 |
| `getMacroAt(index)` | `const MacroEntry*` | `index` 對應的項目，或 `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | 完整清單的參照 |

**修改函式**——只要變更清單就會設定 dirty 旗標：

| 函式 | 傳回值 | 說明 |
|---|---|---|
| `addMacro(path, desc)` | `bool` | 附加至清單；若已存在或清單已滿則傳回 false |
| `removeMacro(path)` | `bool` | 依路徑移除；若找不到則傳回 false |
| `updateDescription(path, desc)` | `bool` | 就地編輯說明文字 |
| `moveMacro(from, to)` | `bool` | 依索引重新排序 |
| `toggleMacro(path)` | `bool` | 不存在則新增、已存在則移除；傳回巨集的新狀態 |
| `clearAllMacros()` | `void` | 清空清單 |

**持久化函式：**

| 函式 | 傳回值 | 說明 |
|---|---|---|
| `loadFromFile()` | `bool` | 開機時解析 `/fs/macros.ini`；檔案不存在時傳回 true |
| `saveToFile()` | `bool` | 寫入 INI；非 dirty 時不執行任何動作 |
| `isDirty()` | `bool` | 記憶體中的清單與上次儲存結果不同時為 true |
| `markClean()` | `void` | 強制清除 dirty 旗標（用於外部刪除檔案之後） |

#### 容量上限

清單最多只能有 `ESP3D_MAX_MACROS` 個項目。超過此上限的新增嘗試會傳回 `false` 並記錄錯誤。`loadFromFile()` 在解析時也會套用相同的上限。

---

### `macrosScreen` 命名空間

以 `ListMenuScreen` 為基底實作巨集畫面——標題列＋可捲動的項目清單＋虛擬按鈕列。

一般的畫面類別階層請參見 [screen_base_infrastructure.md](screen_base_infrastructure.md)，完整的 UI 模組總覽請參見 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md)。

#### 畫面版面配置

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### 動作模式

切換控制（硬體旋轉開關，或僅具觸控功能主機板上的頁尾點擊區域）會讓畫面在四種動作模式之間循環。目前模式會顯示在頁尾。

| 狀態 | 圖示 | 模式 | 按下項目時的行為 |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **執行** | 確認後呼叫 `esp3dGcodeHandler.runMacroFile()` |
| 1 | `LV_SYMBOL_EDIT` | **編輯說明** | 開啟 `inputScreen` 文字編輯器 |
| 2 | `LV_SYMBOL_LOOP` | **重新排序** | 第一次按下會選取項目；旋轉編碼器可上下移動；第二次按下即確認 |
| 3 | `LV_SYMBOL_TRASH` | **移除** | 確認後呼叫 `macroManager::removeMacro()` |

> **注意：** **CLR** 按鈕（Button 1）只在**移除**模式下可見。它會觸發「清除所有巨集」的確認對話框。

#### 虛擬按鈕

| 按鈕 | 標籤 | 動作 |
|---|---|---|
| 0 | OK / Select | 在目前模式下啟用被標示的項目 |
| 1 | CLR | 清除所有巨集（只在移除模式下可見） |
| 2 | BACK | 儲存已修改的清單，然後返回主畫面 |

#### 內部顯示項目型別

畫面會將每個巨集包裝在 `MacroDisplayEntry` 中，其中帶有繪製所需的後設資料：

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

`Info` 與 `Error` 列（例如「No macros」佔位文字）會透過 `ui_manager.tagListNodeNonSelectable()` 標記為不可選取。

---

## 資料流程

### 1 — 從檔案瀏覽器註冊巨集

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: GCode 檔案的右鍵選單
    filesScreen->>filesScreen: 由 current_path + filename 建立 full_path
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro（bool）
    Note over macroManager: is_dirty_ 設為 true
    filesScreen->>filesScreen: 重新整理可見項目
```

`toggleMacro()` 在三個 CNC 韌體目標的檔案畫面中都是以相同方式呼叫——請參見 [fluidnc_module_files.md](fluidnc_module_files.md)、[grbl_module_files.md](grbl_module_files.md) 與 [grblhal_module_files.md](grblhal_module_files.md)。該清單會在下次觸發 `saveToFile()` 時寫入磁碟——也就是離開 Macros 畫面時,或是在該畫面內發生結構性變更之後。

---

### 2 — 執行巨集

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: 按下 OK（模式 = Run）
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: 是
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt 成功
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: 下一次 create() 呼叫會重新導向至 statusScreen
    else 失敗
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

重新導向機制（`setRedirectTarget`）之所以被採用，是因為畫面切換必須一律由計時器回呼（timer callback）觸發，絕不能在事件處理常式（event handler）內部進行。當使用者關閉 `messageBoxScreen` 後，該畫面會呼叫 `macrosScreen::create()`，此函式會偵測到重新導向，並排定一次性的計時器，改為建立 `statusScreen`。完整的 modal 模式請參見 [modal_dialog_screens.md](modal_dialog_screens.md)。

---

### 3 — 保存生命週期

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: 檢查 /fs/macros.ini 是否存在
    LittleFS-->>macroManager: 存在
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: 區段／鍵／值三元組
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite 區段
    Note over macroManager: is_dirty_ = false
```

---

### 4 — 重新排序流程

```mermaid
stateDiagram-v2
    [*] --> Idle : 畫面已建立
    Idle --> Selecting : 切換 → 重新排序模式
    Selecting --> Moving : 在目標項目上按 OK\n(reorder_mode_active = true)
    Moving --> Moving : 旋轉編碼器\nmoveMacro(cur, cur±1)
    Moving --> Selecting : 再按一次 OK\n(確認最終位置)
    Moving --> Idle : 切換會變更模式\n(自動離開 + 若有變更則儲存)
    Selecting --> Idle : 切換會變更模式
    Idle --> [*] : 已按下 BACK(若有變更則儲存)
```

在重新排序模式下，編碼器攔截回呼（`encoderInterceptCallback`）的優先權高於清單導覽。所選項目的圖示會從機器人符號變為 `LV_SYMBOL_LOOP`，讓操作者獲得視覺回饋，知道該項目正在被移動。

---

## INI 檔案格式

持久化檔案儲存於 LittleFS 分割區（掛載於 `/fs`）上的 `/fs/macros.ini`。

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

各區段名稱為 `macro_<index>`。`desc` 鍵可以留空。解析工作由 `ESP3DConfigFile` 處理（請參見 [config_file.md](config_file.md)），透過 `processMacroEntry` 靜態回呼函式，依區段彙整 `path` 與 `desc` 欄位，並每當遇到新的區段邊界時，就將一筆 `MacroEntry` 附加至記憶體中的 vector。

---

## 記憶體安全注意事項

在 ESP32 受限的堆積（heap）上執行，需要在整個模組中明確採用防禦性的程式撰寫方式。

| 風險 | 緩解方式 |
|---|---|
| `std::vector::emplace_back` 拋出 `std::bad_alloc` | 所有 `emplace_back` 呼叫都包裹在 `try/catch` 中；保留部分清單，而非讓程式崩潰 |
| `new ListMenuScreen` 配置失敗 | 使用 `std::nothrow` 配置；以有效性檢查保護所有後續的使用 |
| 清單無限增長 | 以 `ESP3D_MAX_MACROS` 設定硬性上限；在 `addMacro()` 與 `loadFromFile()` 中皆強制實施 |
| 在事件回呼中刪除 LVGL 物件 | 畫面遵循以計時器為基礎的銷毀模式——物件僅透過 `cleanup_timer_cb` / `transition_timer_cb` 刪除，絕不在事件處理常式內直接刪除 |
| `saveToFile()` 中的 `std::string` | 區段標題使用 `snprintf` 寫入固定的 `char[32]` 緩衝區；path/desc 行雖為 `std::string`，但寫入迴圈在 `fwrite` 失敗時會立即中斷 |

關於套用到本模組的一般堆積管理指引，請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 整合點

> a14：`macros_screen` 透過 `ui_manager.registerScreen(macros, screen, prepareForDestruction)` 註冊，因此全域覆蓋層（嚴重警示）可以將其拆除；請參見 [ui_core.md](ui_core.md)。

| 模組 | 連線方式 |
|---|---|
| **filesScreen**（FluidNC / grbl / grblHAL） | 從檔案內容選單呼叫 `macroManager::toggleMacro()`，以新增/移除巨集書籤；請參見 [fluidnc_module_files.md](fluidnc_module_files.md)、[grbl_module_files.md](grbl_module_files.md)、[grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / 畫面基礎設施** | `macrosScreen` 是在 `ListMenuScreen` 之上組合而成；請參見 [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | 由 `macrosScreen` 在編輯模式下編輯說明時啟動；請參見 [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | 用於執行 / 移除 / 全部清除的確認對話框以及錯誤回報；請參見 [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | `macrosScreen` 在成功啟動巨集後重新導向至此；請參見 [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | 透過 `processMacroEntry` 回呼函式驅動 `loadFromFile()` 中的 INI 解析；請參見 [config_file.md](config_file.md) |
| **globalFs** | `saveToFile()` 使用原始的 `fopen` / `fwrite` / `close`；全部清除路徑使用 `exists()` / `remove()`；請參見 [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | 目標專屬的處理常式，負責將巨集檔案導向 CNC 韌體；請參見 [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | 所有使用者可見的字串（模式標籤、確認訊息、錯誤訊息）皆透過 `esp3dTranslationService.translate()` 取得；請參見 [translations.md](translations.md) |

---

## LVGL 執行緒注意事項

巨集系統完全在 LVGL 任務中的**核心 1（Core 1）**上執行。所有對 `macroManager` 函式的呼叫都源自 UI 事件處理常式，因此是單執行緒的；`macro_list_` 向量不需要任何互斥鎖（mutex）。

`loadFromFile()` 只在系統啟動期間、LVGL 任務接管之前被呼叫一次，因此在該時間點呼叫是安全的。

`saveToFile()` 一律由 LVGL 回呼函式（按鈕放開、模式切換）內部觸發——一律在核心 1 上執行。

關於更完整的 LVGL 執行緒模型以及核心 0／核心 1 的分工，請參見 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md)。


## 設計文件（儲存庫）

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
