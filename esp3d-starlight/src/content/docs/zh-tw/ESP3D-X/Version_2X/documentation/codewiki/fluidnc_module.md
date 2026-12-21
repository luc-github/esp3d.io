---
title: "FluidNC 模組"
---

# FluidNC 模組

## 總覽

`fluidnc_module` 為 Pibot CNC pendant 韌體提供 **FluidNC 專用的 UI 層**。它位於 `UI_Framework_&_Screens` 階層的最底層，並實作了三個專屬於 FluidNC 韌體通訊協定的操作畫面，以及一個共用的元件。

FluidNC 使用與 grbl 及 grblHAL 不同的 GCode 擴充指令與狀態格式（`$SD/List`、`M6T<n>`、`M61Q<n>`、`[PRB:...]`、`$SD/Run=`、`$SD/Delete=`、`$SD/Rename=`）。此模組將所有協定專用的邏輯封裝起來，讓共用的 CNC 畫面保持簡潔。

### 在架構中的位置

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

其他韌體目標的平行模組也遵循相同的模式：
- `grbl_module` — grbl 專屬畫面
- `grblhal_module` — grblHAL 專屬畫面

---

## 架構總覽

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["共用 UI 基礎設施"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["核心平台"]
        XV["ESP3DValues (可觀察)"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## 元件關係與資料流

```mermaid
sequenceDiagram
    participant FW as FluidNC 韌體
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as FluidNC 畫面
    participant LVGL as LVGL 介面（核心 1）

    FW->>GH: 狀態回應（位置、狀態、[PRB:...])
    GH->>XV: 更新可觀察數值
    XV->>Screen: 訂閱回呼（核心 1）
    Screen->>LVGL: 更新標籤／圖示（偵測到變更）
    LVGL->>Screen: 按鈕／編碼器事件
    Screen->>GH: sendGcode(command)
    GH->>FW: GCode／即時命令
```

---

## 子模組

### 1. 連線狀態元件（Connection Status Component）

**檔案：** `main/display/cnc/fluidnc/components/connection_status.h`  
**文件：** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

一個輕量且可重複使用的疊加層元件，會將目前的連線狀態轉譯為可點擊的圖示。它將五種連線狀態字元（`?`、`A`、`T`、`C`、`.`）對應到不同的視覺狀態，並在使用者點擊時開啟共用的 `connection_status_screen`。

此元件會置於每個 FluidNC 畫面（`change_tool`、`probe`）的角落，並對外提供靜態的位置輔助 API（`get_alignment()`、`get_x_position()`、`get_y_position()`），讓各個畫面無論顯示方向為何，都能正確地放置它。

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?"（預設值）
    Unknown --> Connecting : "T"（傳輸）
    Connecting --> Connected : "C"（已連線）
    Connected --> AuthFailed : "A"（驗證錯誤）
    Unknown --> RadioOff : "."（無線已關閉）
    Connected --> RadioOff : "."（無線已關閉）
    AuthFailed --> Connecting : 重試
```

---

### 2. 換刀畫面

**檔案：** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**文件：** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

實作完整的 FluidNC 換刀流程，支援兩種模式：

| 模式 | GCode | 行為 |
|------|-------|----------|
| **SET**（M61Q） | `M61Q<n>` | 僅設定目前刀具編號，不進行任何移動。速度快，一律允許。 |
| **CHANGE**（M6T） | `M6T<n>` | 完整的 ATC 手動流程：移動至換刀位置 → HOLD 暫停 → 使用者安裝刀具 → 繼續執行 → ETS 探測。 |

內部狀態機：

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : 已傳送 M6T（CHANGE 模式）
    IDLE --> SUCCESS : 已傳送 M61Q（SET 模式）
    MOVING_TO_CHANGE --> WAITING_USER : 偵測到韌體 HOLD
    WAITING_USER --> PROBING : 使用者恢復（循環啟動）
    PROBING --> SUCCESS : 韌體回到 IDLE
    MOVING_TO_CHANGE --> FAILED : 警報／取消／逾時
    WAITING_USER --> CANCELLED : 使用者按下取消
    PROBING --> FAILED : 探測期間發生警報
    SUCCESS --> [*]
    FAILED --> IDLE : 重新進入可編輯狀態
    CANCELLED --> IDLE : 韌體回到 IDLE
```

在 M61Q（SET）成功之後，畫面會選擇性導覽至 [`probe_screen`](fluidnc_module_probe.md)，以觸摸探測新的刀具長度。

**主要實作特色：**
- 位置顯示（X/Y/Z 的 MPos + WPos），並採用 250 ms 節流處理，保護 LVGL 免受 10 Hz 資料淹沒
- 60 秒安全逾時，逾時時會以平穩方式回復 `M61Q`
- 可透過旋編碼器導覽的刀具選擇器（模式切換 + 目標刀具編號），由 `PanelComponent` 實作

---

### 3. Files 畫面

**檔案：** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**文件：** [fluidnc_module_files.md](fluidnc_module_files.md)

以 `ListMenuScreen` 為基礎建構的 SD 卡檔案瀏覽器，使用 FluidNC 的 `$SD/List` 串流通訊協定。檔案會以非同步方式抵達，透過 `ESP3DValuesIndex::firmware_file_entry` 發布 `[DIR:name]` / `[FILE:name|SIZE:bytes]` 行。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : start_sd_listing() 用於子目錄
    Idle --> Collecting : start_sd_listing() 用於根目錄
    Searching --> Collecting : 找到目標目錄深度
    Collecting --> Done : 收到結束標記
    Collecting --> Error : 偵測到掛載失敗
    Collecting --> Timeout : 看門狗觸發（停滯 10 秒）
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**四種檔案操作模式**（由硬體開關或觸控頁尾切換控制）：

| 模式 | 選取檔案時的動作 |
|------|--------------------------|
| Process | 啟動 `$SD/Run=<path>` → 導覽至狀態畫面 |
| Macro | 透過 `macroManager` 將檔案切換為巨集 |
| Rename | 開啟文字輸入 → `$SD/Rename=<old>><new>` |
| Delete | 確認對話框 → `$SD/Delete=<path>` |

**記憶體安全：** 當可用堆積記憶體低於 30 KB 時，收集作業會停止。若 10 秒內沒有新項目送達，看門狗計時器就會觸發。

---

### 4. 探測畫面

**檔案：** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**文件：** [fluidnc_module_probe.md](fluidnc_module_probe.md)

使用標準 G-code（G38.2、G1、G10 L20 P0）實作 4 步驟觸控測頭序列。支援所有 FluidNC 軸（X/Y/Z/A/B/C），並提供各軸的參數設定（Offset、MaxTravel、Retract、FeedRate）。

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : 使用者按下 START
    PRE_CHECK --> SEEK : 韌體確認 IDLE
    SEEK --> RETRACT : [PRB:...:1] 偵測到接觸
    SEEK --> FAILED : [PRB:...:0] 無接觸 / 逾時
    RETRACT --> FEED : 韌體回報 IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] 精確接觸
    FEED --> FAILED : [PRB:...:0] 無接觸 / 逾時
    APPLY_OFFSET --> SUCCESS : 韌體回報 IDLE
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| 步驟 | 傳送的 GCode | 用途 |
|------|-----------|---------|
| PRE_CHECK | `?`（即時） | 確認機器處於 IDLE 狀態 |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | 快速探測行程 |
| RETRACT | `G91 G1 <axis><retract> F200` | 離開工件表面 |
| FEED | `G1 G38.2 <axis><travel> F<rate/2>` | 緩慢且精確的探測 |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | 設定工作座標零點 |

**逾時安全機制：**以 `(|max_travel| / feed_rate) × 60 × 1.5 + 5s` 動態計算，並限制在 10 秒至 120 秒之間。

畫面會透過靜態的跨畫面 API 回傳 `ProbeResult`（`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`），讓 `change_tool_screen` 能在換刀後接續執行探測。

---

## 關鍵共用模式

### 數值訂閱

所有 FluidNC 畫面都會訂閱 `ESP3DValues` 的可觀察值（observable），並在 LVGL 任務（Core 1）中回應其變化。訂閱／取消訂閱的生命週期與畫面建立以及 `prepareForDestruction()` 綁定在一起。

| 數值索引 | 使用畫面 |
|-------------|---------|
| `server_status` | ConnectionStatusComponent（所有畫面） |
| `firmware_status` | change_tool、probe、files |
| `parser_state` | change_tool（擷取目前刀具 `T<n>`） |
| `firmware_file_entry` | files（SD 清單資料串流） |
| `probe_status` | probe（`[PRB:x,y,z:ok]`） |
| `position_wx/wy/wz` | change_tool、probe |
| `position_mx/my/mz` | change_tool、probe |
| `axis_count` | probe |
| `axis_names` | probe（grblHAL 的 UVW 支援） |
| `pin_states` | probe（極限開關指示） |

### 畫面切換模式

所有畫面都採用相同的安全雙計時器切換模式，以避免在事件回呼中銷毀 LVGL 物件：

```mermaid
sequenceDiagram
    participant User as 使用者事件
    participant Screen as 螢幕
    participant CT as cleanup_timer (1-shot)
    participant TT as transition_timer (delay)
    participant NS as 下一個螢幕

    User->>Screen: 放開按鈕
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

巨集 `ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY` 與 `ESP3D_TRANSITION_TIMER_BODY` 一致地將這個模式實作出來。

### 位置顯示節流

所有顯示機械／工件位置的畫面都實作了每群組 250 ms 的節流，並搭配一個 flush 計時器來補捉被略過的值：

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

這對 LVGL 的回應靈敏度至關重要——未節流的更新會造成每秒 60 次重繪。

---

## 依附元件

| 依附元件 | 角色 |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen、ListMenuScreen、FirmwareStatusComponent、PanelComponent、VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues、ESP3DSettings、ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler、ESP3DGCodeHandlerService（FluidNC 目標） |
| LVGL（ESP-IDF 元件） | UI 轉譯、計時器、事件 |

---

## 相關文件

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — ConnectionStatusComponent 詳細說明
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — 刀具更換畫面詳細說明
- [fluidnc_module_files.md](fluidnc_module_files.md) — 檔案畫面詳細說明
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — 探測畫面詳細說明


## 設計文件（儲存庫）

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
