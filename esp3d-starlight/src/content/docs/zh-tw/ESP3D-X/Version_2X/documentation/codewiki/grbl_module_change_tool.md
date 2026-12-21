---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## 簡介

`grbl_module_change_tool` 模組為 grbl CNC 韌體目標實作了**換刀畫面（Tool Change screen）**。它提供了完整的使用者工作流程，用於管理 grbl 控制之 CNC 機台上的換刀作業，並支援兩種不同的操作模式：實體 **CHANGE**（M6T）會暫停韌體，讓操作者實際更換切削刀具；以及邏輯 **SET**（M61Q）僅在韌體狀態中更新目前使用中的刀號，而不移動機台。

此畫面由 LVGL 驅動，執行於 Core 1，並遵循吊掛式（pendant）UI 其他部分所使用的相同、以計時器為基礎的安全狀態轉換與生命週期模式。它會訂閱 `ESP3DValues` 可觀察系統，以取得韌體狀態、解析器狀態與即時機台位置；所有更新在更動 LVGL 物件之前，都會先驗證是否真的發生了變化。

**來源檔案：** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**畫面類型列舉值：** `ESP3DScreenType::change_tool`

---

## 架構

### 模組在系統中的位置

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|導覽至| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / result| B
    B -->|返回| D[main_screen]
    B -.->|可選覆層| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|可選覆層| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|GCode 命令| G[CNC_Firmware_Integration<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|訂閱| B
```

此畫面會與所有其他 grbl 目標畫面一起，註冊在 grbl 畫面路由器（[grbl_module_screen_router](grbl_module_screen_router.md)）中。當路由器收到 `ESP3DScreenType::change_tool` 時，會委派給 `changeToolScreen::create()`。

---

## 元件結構

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[changeToolScreen 命名空間]
        ST[ToolChangeState 列舉]
        TM[ToolChangeMode 列舉]
        PC[PanelComponent<br/>刀具選擇器標題]
        PD[位置顯示<br/>WPos / MPos]
        SB[狀態列]
        FS[FirmwareStatusComponent 重疊層]
        CS[ConnectionStatusComponent 重疊層]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| 元件 | 角色 |
|-----------|------|
| `ToolChangeState` | 內部狀態機 — 驅動 UI 標籤、按鈕標籤以及可執行的動作 |
| `ToolChangeMode` | 選擇要發送的 GCode — CHANGE（`M6 T<n>`）或 SET（`M61 Q<n>`） |
| `PanelComponent` | 互動式標題列，顯示 **Mode** 與 **Target tool** 欄位；可用旋鈕編碼器瀏覽／編輯 |
| 位置顯示 | 兩行即時顯示，依軸顯示工作坐标（WPos）與機械坐标（MPos） |
| 狀態列 | 單行文字區域，反映目前的狀態訊息 |
| `FirmwareStatusComponent` | 選用的覆蓋層 — 顯示韌體警報／忙碌狀態；各 CNC 畫面共用 |
| `ConnectionStatusComponent` | 選用的覆蓋層 — 顯示傳輸連線健康狀態；可點擊以開啟連線狀態畫面 |

---

## 狀態機

換刀生命週期被建模為一個明確的狀態機。目前的狀態會決定中央按鈕提供哪些動作（Start／Resume／Cancel），以及面板與返回按鈕是否可用。

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - 韌體 IDLE

    IDLE --> MOVING_TO_CHANGE : Button1 切換模式\n已傳送 M6 T 目標
    IDLE --> SUCCESS : Button1 設定模式\n已傳送 M61 Q 目標

    MOVING_TO_CHANGE --> WAITING_USER : 韌體狀態 HOLD\n換刀暫停
    MOVING_TO_CHANGE --> FAILED : ALARM 或逾時

    WAITING_USER --> PROBING : Button1 繼續\n已傳送 GRBL_RT_CYCLE_START
    WAITING_USER --> CANCELLED : Button1 取消\n進給保持 + 重置

    PROBING --> SUCCESS : 韌體狀態 IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALARM 或逾時

    CANCELLED --> IDLE : 韌體恢復為 IDLE
    FAILED --> IDLE : 韌體恢復為 IDLE\nHOLD 轉為 IDLE 或錯誤轉為 IDLE
    SUCCESS --> IDLE : 使用者編輯下一個目標\n或重新進入畫面
```

### 狀態參考

| 狀態 | 意義 | 中央按鈕標籤 |
|-------|---------|---------------------|
| `IDLE` | 已準備好可開始 | **開始** |
| `MOVING_TO_CHANGE` | 已發送 M6 指令；韌體正移動至換刀位置 | **取消** |
| `WAITING_USER` | 韌體已暫停（HOLD）；操作者手動更換刀具 | **繼續** |
| `PROBING` | 恢復後韌體正在探測刀具長度 | **取消** |
| `SUCCESS` | 換刀已確認；`current_tool` 已更新 | **開始**（下一次換刀） |
| `FAILED` | 錯誤、警報、逾時，或偵測到相同刀具 | **開始**（重試） |
| `CANCELLED` | 使用者已取消；韌體正在重置 | *（已停用）* |

---

## 換刀模式

```mermaid
flowchart LR
    subgraph CHANGE_mode["更換模式（M6）"]
        C1[選擇目標 T n] --> C2[按下開始]
        C2 --> C3[傳送 M6 T n]
        C3 --> C4[韌體移動至\n換刀位置]
        C4 --> C5[韌體 HOLD\n實體更換刀具]
        C5 --> C6[按下繼續]
        C6 --> C7[韌體量測\n刀具長度]
        C7 --> C8[成功 - T n 已啟用]
    end

    subgraph SET_mode["設定模式（M61）"]
        S1[選擇目標 T n] --> S2[按下開始]
        S2 --> S3[傳送 M61 Q n]
        S3 --> S4[Firmware updates\ncurrent tool - no move]
        S4 --> S5[可選：探測提示]
    end
```

當 **Mode** 面板項目取得焦點時，按下 **OK（按鈕 0）** 即可切換使用中的模式。

---

## 按鈕配置

螢幕使用三個對應至 `GenericScreen` 的硬體／虛擬按鈕：

| 按鈕 | 實體 ID | 一般標籤 | 依情境而定的行為 |
|--------|-------------|-------------|-----------------------------|
| **OK** | Button 0 | OK 圖示 | 切換 Mode 欄位，或切換 Target 欄位的編碼器編輯 |
| **Change / Action** | Button 1 | Change 圖示 | 依 `current_state` 而定執行開始／繼續／取消 |
| **Back** | Button 2 | Back 圖示 | 導覽至返回畫面（在進行中的操作與探測決策期間被封鎖） |

### 按鈕 1 依狀態而定的行為

| `current_state` | 按鈕 1 動作 | 送出的 GCode／命令 |
|-----------------|-----------------|----------------------|
| `IDLE` + CHANGE 模式 | **開始**換刀 | `M6 T<target>` |
| `IDLE` + SET 模式 | **設定**目前刀具 | `M61 Q<target>` |
| `WAITING_USER` | **繼續**（週期啟動） | `GRBL_RT_CYCLE_START`（即時，高優先順序） |
| `MOVING_TO_CHANGE` 或 `PROBING` | **取消** | 進給暫停 + 重設序列 |

---

## 資料流

### 數值訂閱

```mermaid
graph LR
    V[ESP3DValues\n可觀察] -->|parser_state| PSU[on_parser_state_update\n擷取目前刀具 T 編號]
    V -->|firmware_status| FSU[on_firmware_status_update\n驅動狀態轉換 + 警報／恢復]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\n透過 position_flush_timer 緩衝]
    V -->|server_status| CSU[on_connection_status_update\n記錄並委派給 overlay]

    PSU --> CT[changeToolScreen\n內部狀態]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### 位置更新節流

位置數值會以高頻率從韌體傳來。專屬的 LVGL 計時器（`position_flush_timer`）會將更新合併，並以最長每 `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms` 一次的頻率寫入顯示器。待處理旗標（`wpos_update_pending`、`mpos_update_pending`）則在各次 tick 之間追蹤髒狀態。

```mermaid
sequenceDiagram
    participant FW as 韌體
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as 位置顯示

    FW->>EV: 位置更新
    EV->>CB: 回呼
    CB->>CB: 儲存數值，設定待處理旗標
    TM->>UI: 每 interval 毫秒執行一次 - 若有待處理則寫出
```

### `on_firmware_status_update` 狀態轉換邏輯

這是狀態機的主要驅動來源。它處理以下幾類事件：

1. **`MOVING_TO_CHANGE` → 偵測到 HOLD** → 轉換為 `WAITING_USER`（操作者必須更換刀具）
2. **`WAITING_USER` → 偵測到 RUN** → 轉換為 `PROBING`（韌體現在正在進行探測）
3. **`PROBING` → 偵測到 IDLE** → 轉換為 `SUCCESS`；`current_tool` 設為 `target_tool`
4. **偵測到 ALARM（任何非可編輯狀態）** → 在韌體中還原刀具；轉換為 `FAILED`
5. **HOLD→IDLE 或 error→IDLE 恢復** → 轉換回 `IDLE` 或 `FAILED`（同刀具保護）

---

## 螢幕生命週期

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as ESP3DValues 訂閱
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: 停用音效,重設過渡狀態
    NS->>GS: new GenericScreen (3 個按鈕)
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: new FirmwareStatusComponent (std::nothrow)
    NS->>NS: new ConnectionStatusComponent (std::nothrow)
    NS->>Sub: 訂閱 parser_state、firmware_status、6 個位置、server_status
    NS->>NS: setToolChangeState(IDLE or FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: 還原音效

    Note over NS,GS: 畫面現在已在 Core 1 上運行

    GS-->>NS: onScreenDestroy (LV_EVENT_DELETE)
    NS->>NS: prepareForDestruction()
    NS->>Sub: 取消所有訂閱
    NS->>NS: 刪除面板、覆蓋層
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: 刪除 screen_instance
```

### 銷毀防護

模組使用專案標準的 `ESP3D_TRANSITION_*` 巨集來防止重複釋放（double-free）與過早銷毀：

- `is_prepared_for_destruction` — 在任何導覽開始前設定；會抑制訂閱的回呼函式。
- `cleanup_timer` + `transition_timer` — 兩階段 LVGL 計時器序列：`cleanup_timer_cb` 完成拆除作業，接著由 `transition_timer_cb` 為下一個畫面呼叫 `createScreen()`。
- 當 `current_state` 為 `MOVING_TO_CHANGE`、`WAITING_USER` 或 `PROBING` 時，以及 `awaiting_probe_decision` 為 true 時，返回導覽會被封鎖。

---

## 探測畫面整合

當 `SET`（M61Q）操作成功，且需要執行選擇性的探測步驟時，畫面會顯示一個畫面內提示，提供兩個選項：

- **探測** — 導覽至 `grbl_module_probe`，並將變更刀具畫面設為返回目標。
- **忽略** — 關閉提示並停留在 SUCCESS 狀態。

```mermaid
sequenceDiagram
    participant CTS as changeToolScreen
    participant MSG as 探測提示覆蓋層
    participant PRB as probeScreen

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: SUCCESS 狀態 - "目前刀具已設定為 TX"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: 返回 change_tool 畫面
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: 讀取 probeScreen::getResult()
```

---

## 面板元件 — 刀具選擇器

頁首區域是一個互動式的 `PanelComponent`,包含兩個項目:

| 面板項目 | ID | 內容 | 編碼器互動 |
|-----------|-----|---------|---------------------|
| **Mode** | `ITEM_ID_MODE` | `CHANGE` 或 `SET` 文字 | 無法用編碼器編輯;以 OK 按鈕切換 |
| **Target** | `ITEM_ID_TARGET` | `T<n>` 目標刀具編號 | 在編輯模式下,編碼器可遞增／遞減數值 |

編碼器透過 `panel_component->enableEncoderFor()` 在**導覽模式**(焦點在項目之間移動)與**編輯模式**(編碼器變更聚焦項目的數值)之間切換。目標刀具數值會儲存於 `saved_target_tool`,在畫面重新建立後仍然保留(例如從探測畫面返回時)。

---

## 逾時處理

當 `MOVING_TO_CHANGE` 開始時,會啟動看門狗計時器 `timeout_timer`。若韌體未在設定的逾時時間內到達 `HOLD`:

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as 韌體

    TM->>CTS: timeoutCallback()
    CTS->>GCH: 傳送進給暫停 + 重設
    GCH->>FW: 即時命令
    alt 韌體已處於 IDLE 狀態
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else 韌體仍忙碌
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

`pending_timeout_revert` 標記是一種延遲失敗機制：若逾時觸發時韌體尚未處於 IDLE 狀態，則 FAILED 狀態會改為在下一次進入 IDLE 時才套用，藉此避免計時器與韌體狀態回呼之間的競態問題。

---

## 解析器狀態 — 目前刀具擷取

`on_parser_state_update` 會解析 grbl 的 `$G`/`$I` 風格解析器狀態字串，以擷取作用中的刀具編號（`T<n>`），讓 `current_tool` 與韌體回報的內容保持同步。只有當 `current_state` 為可編輯狀態（IDLE、SUCCESS、FAILED、CANCELLED）時才會套用更新，以避免覆寫正在進行中的操作。

---

## 相依項目

| 相依項目 | 模組參照 | 用途 |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | 畫面容器＋三顆按鍵的虛擬按鍵列 |
| `PanelComponent` | [ui_components](ui_components.md) | 支援編碼器的互動式模式／目標選擇器 |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | 選用的韌體警報覆蓋層 |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | 選用的傳輸健康狀態覆蓋層 |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | 選用的 SET 後探測工作流程 |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | 韌體狀態、位置、連線的可觀察系統 |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | 傳送 M6、M61、即時循環啟動、進給暫停等命令 |
| `ESP3DTranslationService` | [translations](translations.md) | 所有使用者可見的狀態訊息 |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | 畫面註冊、方向角度 |
| `createScreen()` router | [grbl_module_screen_router](grbl_module_screen_router.md) | 與 change_tool 之間的畫面切換 |

---

## 與平行實作的關係

grbl 的換刀畫面是共用相同 UX 設計的三個平行實作之一：

```mermaid
graph TD
    CTS[change_tool_screen UX 模式]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - grbl 方言]
    CTS --> GH[grblHAL 版本\ngrblHAL 方言]
    CTS --> FN[fluidnc_module_change_tool\nFluidNC 方言]
```

三者都實作了相同的狀態機與使用者操作流程。grbl 版本使用 grbl 專屬的 GCode 指令（`M6 T<n>`、`M61 Q<n>`、`GRBL_RT_CYCLE_START`），並解析 grbl 的狀態回應格式。FluidNC 的對應版本請參見 [fluidnc_module_change_tool](fluidnc_module_change_tool.md)。

---

## LVGL 限制

- 所有 UI 操作（物件建立、事件回呼、計時器回呼）都在 **Core 1** 的 LVGL 任務內容中執行 — 絕不從通訊或 GCode 主機任務中執行。
- `position_flush_timer` 會合併高頻率的位置更新，避免 LVGL 任務因每次韌體狀態輪詢都直接呼叫 `lv_label_set_text` 而過載。
- 畫面的銷毀會透過 `cleanup_timer` / `transition_timer` 延後處理，以避免在事件回呼中刪除 LVGL 物件。
- 所有疊加元件的堆積記憶體配置都使用 `std::nothrow`；配置失敗時會將疊加元件降級為不存在，而不是讓韌體當機。

---

## 記憶體備註

- `screen_instance`（`GenericScreen*`）、`panel_component`、`firmware_status_component` 與 `connection_status_component` 都是使用 `new (std::nothrow)` 在堆積上配置。
- `last_firmware_state` 是一個 `std::string`，僅用於非關鍵的更新路徑；不在高效路徑上。
- 靜態狀態變數（`current_tool`、`target_tool`、`saved_target_tool`、`returning_from_probe` 等）是模組範圍的靜態變數。它們在同一個韌體工作階段的畫面重建之間會持續存在，因此導覽到其他畫面（例如探測畫面）再回來時，不會遺失使用者的刀具選擇或操作內容。

## a14 變更

- **移動中取消。** 在 `MOVING_TO_CHANGE` / `PROBING` 期間取消會送出進給保持並呼叫 `requestResetBeforeResume()`：下一次恢復會變成軟重置，因此已取消的序列永遠不會重新啟動（與探測 STOP 相同）。
- **使用者操作時不會逾時。** 當畫面等待使用者更換刀具（`WAITING_USER`）時不會執行逾時；序列繼續時會重新起算新的 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）。待處理的逾時只在 IDLE 時結束：任何其他變化（例如延遲 Resume 之後的 HOLD → RUN）都不是序列的結束；ALARM 則透過警報處理結束它。
- **錯誤顯示。** 錯誤會在訊息下方顯示警告圖示（錯誤顏色）；訊息有固定寬度並會捲動，而不是撐到邊緣。錯誤值的比對不區分大小寫（`ERROR:<code>` / `Error:…`）。
- **從換刀流程進入探測。** 「使用者停止探測」與「未探測就退出」的報告方式與「Ignore」相同：M61Q 已經成功，沒有任何東西被取消。從這裡開啟的探測畫面會量測 Z 並顯示提示，而不是 `Idle`。
- **靜音保護。** `SoundMuteGuard`（RAII）會在 `create()` 的每個結束路徑（正常返回、提前返回、例外）還原儲存的靜音狀態，因此蜂鳴器絕不會一直靜音到重新開機。
- 在 MPos / WPos 標題後方加上小型的 `mm` / `in` 單位（所報告位置的單位）。

---

## 設計文件（儲存庫）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
