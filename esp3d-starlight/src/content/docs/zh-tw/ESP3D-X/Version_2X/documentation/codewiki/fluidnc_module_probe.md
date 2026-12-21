---
title: "FluidNC 模組 — 探測畫面"
---

# FluidNC 模組 — 探測畫面

## 簡介

**探測畫面**是 FluidNC 專用的 UI 畫面，在吊掛控制器上提供互動式的 CNC 探測介面。它會協調完整的 G38.2 探測循環——快速尋邊、回退、精準進給，以及工作座標零點套用——並由一套具確定性的狀態機驅動，該狀態機會回應韌體的即時狀態以及來自 FluidNC 的 `[PRB:...]` 訊息。

此畫面實作於 `main/display/cnc/fluidnc/screens/probe_screen.cpp`，位於 `probeScreen` 命名空間之下，並對外提供一小組公開 API 以供畫面之間的溝通。

**grbl** 與 **grblHAL** 目標也有並行的探測畫面（結構相同、GCode 指令相同）。本文件僅涵蓋 FluidNC 版本。關於共用的 CNC 畫面基礎設施，請參見 [fluidnc_module.md](fluidnc_module.md) 與 [UI_Framework_Screens.md](UI_Framework_and_Screens.md)。

---

## 模組架構

```mermaid
graph TD
    subgraph "probeScreen 命名空間"
        CREATE["probeScreen::create()"]
        STATE["探測狀態機\n（ProbeState 列舉）"]
        SEQ["探測時序\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["公開 API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "LVGL UI 層"
        GS["GenericScreen\n（畫面容器 + 旋轉）"]
        VB["VirtualButtonsComponent\n（OK / Play-Stop / 返回）"]
        PC["PanelComponent\n（4 個探測參數項目）"]
        FSC["FirmwareStatusComponent\n（覆蓋層，延遲處理）"]
        CSC["ConnectionStatusComponent\n（覆蓋層，延遲處理）"]
        AXIS["軸按鍵\nbtnAxe + axe_label"]
        POS["Position Display\n(WPos big + MPos small)"]
        PARAMS["Probe Parameter Buttons 2x2\nOffset / MaxTravel / Retract / FeedRate"]
        SBAR["Probe Status Bar\n(label + spinner + icon)"]
        PINS["Pin State Indicators\n(7 squares: X Y Z A B C P)"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["?（即時）"]
        G2["G91 G38.2 軸移動 F 進給"]
        G3["G91 G1 軸退回 F 進給"]
        G4["G91 G38.2 軸移動 F feed_half"]
        G5["G10 L20 P0 軸偏移\n+ 還原工作單位／距離模式"]
        G6["! 進給保持（即時）\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## 元件關係

```mermaid
graph LR
    subgraph "FluidNC 模組"
        PROBE["probe_screen\n（此模組）"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC 共用"
        MAIN["main_screen"]
    end

    subgraph "通用 UI 基礎設施"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n（數值 InputEditor）"]
    end

    subgraph "核心平台"
        VALUES["ESP3DValues\n（可觀察系統）"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(lock state, theme, orientation)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|使用| GS & PC & IS
    PROBE -->|訂閱| VALUES
    PROBE -->|透過 傳送 GCode| GCODE
    PROBE -->|從 讀取鎖定狀態| UIMGR
    PROBE -->|透過 翻譯標籤| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|導覽至| PROBE

    PROBE -.->|返回| MAIN
    PROBE -.->|傳回至| CT
```

---

## 資料結構

### `ProbeAxisValues`

保存**每個軸**的四個使用者可設定探測參數。自 a14 起，這些參數**儲存於 NVS**（設定 `esp3d_<axis>_probe_params`，僅能由此畫面編輯），格式為 `"offset;max_travel;retract;feed_rate"`。線性軸會為每個工作單位各保留一個區段（`mm;…;in;…`，由 G20/G21 選擇，不做換算，請參見 [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)）；旋轉軸（度）則為一般清單。`probe_axis_values_map`（以實際軸索引 0=X … 5=C 為鍵）會快取其所載入單位的數值，並為每個軸記錄已載入的單位（-1 = 未載入、0 = mm、1 = inch）；當探測單位變更時會重新載入。編輯時會寫入目前作用單位的區段，另一個區段則保留不變。若儲存的清單格式錯誤，則退回設定預設值。

| 欄位 | X/Y 預設值（mm / in） | Z 預設值（mm / in） | A/B/C 預設值（°） | 說明 |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | 探測後透過 `G10 L20` 套用的工件座標偏移 |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | 最大探測行程；負值 = 朝機械原點方向探測 |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | 首次接觸後的回縮距離（一律為正） |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | 尋邊與回縮的進給速率；精確進給使用此值的一半 |

**探測單位（a14）：**線性軸的單位為工作單位 G20/G21，或當 `esp3d_jog_position_unit`（"Commands in position unit"）開啟時為報告單位（`$13` / `report_inches`），每次建立畫面時讀取；旋轉軸永遠不會使用英寸。數值顯示與傳送時最多保留 4 位小數（去除尾端零）：其中一位小數用於其四捨五入（15.05 mm 的板厚會變成 `Z15.1`，0.59 in 會變成 `Z0.6`）。進給速率在 mm/min 下為整數，在 in/min 下保留 1 位小數。

### `ProbeResult`（public）

用於畫面之間的通訊。宣告於 `probe_screen.h`。

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState`（內部）

控制要傳送哪些 GCode 指令、以及預期哪些韌體回覆的內部狀態機列舉。

| 狀態 | 說明 |
|---|---|
| `IDLE` | 已就緒，等待使用者操作 |
| `PRE_CHECK` | 機器已處於 Idle：立即開始（數值直接讀取，因為 ESP3DValues 只在變更時才發出通知）；否則會傳送 `?`，並由畫面等待進入 Idle。若某個非 Idle 狀態穩定存在且永遠不會自行回到 Idle（Hold、Alarm、Door、錯誤），則拒絕啟動並回報；暫時性狀態（Run、Jog、Home）則等待 |
| `SEEK` | 快速 G38.2 探測進行中，等待 `[PRB:...]` |
| `RETRACT` | 回縮 `G1` 進行中，等待 Idle |
| `FEED` | 緩慢精確 G38.2 進行中，等待 `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` 進行中，等待 Idle |
| `SUCCESS` | 序列完成，已套用偏移 |
| `FAILED` | 任何步驟產生錯誤、警報，或未接觸到工件 |
| `CANCELLED` | 使用者按下 STOP：已傳送進給保持（feed hold），並將下一次 resume 設定為軟重設 |

---

## 探測序列狀態機

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : 使用者按下 PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\n傳送 G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM 或錯誤\n或啟動時維持穩定的 Hold / Door
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\n等待中

    SEEK --> RETRACT : probe_status contact 1\n傳送 G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contact 0\n未偵測到接觸
    SEEK --> FAILED : firmware_status ALARM 或錯誤

    RETRACT --> FEED : firmware_status IDLE\n傳送 G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM 或錯誤

    FEED --> APPLY_OFFSET : probe_status contact 1\n傳送 G10 L20 P0
    FEED --> FAILED : probe_status contact 0
    FEED --> FAILED : firmware_status ALARM 或錯誤

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\n已套用偏移量,模式已還原
    APPLY_OFFSET --> FAILED : firmware_status ALARM 或錯誤

    SUCCESS --> IDLE : 使用者再次按下 PLAY
    FAILED --> IDLE : 使用者再次按下 PLAY
    CANCELLED --> IDLE : 使用者再次按下 PLAY

    SEEK --> CANCELLED : 使用者按下 STOP\n傳送 feed-hold
    RETRACT --> CANCELLED : 使用者按下 STOP\n傳送 feed-hold
    FEED --> CANCELLED : 使用者按下 STOP\n傳送 feed-hold
    APPLY_OFFSET --> CANCELLED : 使用者按下 STOP\n傳送 feed-hold
```

> **逾時安全**：一次性 LVGL 計時器在 `startProbeSequence()` 時啟動，涵蓋**整個**序列：SEEK = 以 `feed_rate` 移動 `|max_travel|`、RETRACT = 以 `feed_rate` 移動 `retract`、FEED = 以 `feed_rate / 2` 移動 `|max_travel|`。其時長為 `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds`（上限原為 120 秒，在長行程搭配半速進給時過短）。逾時時會送出進給暫停（`!`），狀態轉為 `FAILED`。

> **STOP（a14）：** 進給暫停之後會呼叫 `esp3dGcodeHandler.requestResetBeforeResume()`：若直接恢復會重新啟動已取消的探測移動，因此下一個 `~` 會變成主機清除＋軟體重置（請見 [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。此暫停會讓機器與 CANCELLED / FAILED 報告維持在原狀態，直到使用者採取動作。在 CANCELLED 狀態下再按 STOP 不會送出任何內容（不會送出第二個 `!`）。錯誤值以不區分大小寫的方式比對（`ERROR:<code>`、`ERROR:<msg>` 或原始的 `Error:` 行）。

---

## GCode 指令

| 探測步驟 | 送出的 GCode | 備註 |
|---|---|---|
| `PRE_CHECK` | `?`（realtime），僅在尚未處於 Idle 時送出 | 在開始前確認機器為 Idle |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | 快速探測移動；`max_travel` 可為負值（例如 Z 向下） |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | 沿 `max_travel` 符號的相反方向回縮，使用使用者的進給速率（固定的 `F200` 在 G20 下代表 200 in/min） |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | 緩慢且精確的探測 |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`，接著是還原行 | 在探測位置＋偏移處設定工作座標原點；然後還原起始時從 `[GC:]` 讀取的工作單位與距離模式 |
| STOP / Timeout | `!`（realtime Feed Hold） | 在使用者取消或安全逾時時送出 |

**模態單字（`prepareProbeModalState()`，a14）：** 當探測單位與工作單位不同時（以 `esp3d_jog_position_unit` 報告的單位，或 G20 下的旋轉軸），每一行探測指令都是 G91 並帶有單位單字（`G20` / `G21`）。兩者皆為模態，因此成功序列的最後一行會還原距離模式與從 `[GC:]` 讀取的工作單位。失敗（警報）或 STOP（先暫停，恢復時再重置）之後不會還原任何內容：重置會還原控制器的預設模式，而在警報狀態下排入的指令行會被拒絕。若解析器狀態未知（尚未取得 `[GC:]`），則不會還原任何內容。

軸向字母會由 `ESP3DValuesIndex::axis_names` 解析，以正確支援 grblHAL 的 `$376` UVW 命名（例如使用 `U`、`V`、`W` 而非 `A`、`B`、`C`）。FluidNC 在該欄位不存在時會退回使用 `XYZABC`。

---

## UI 版面配置

畫面使用 `GenericScreen` 容器，包含三個區域：

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **軸向按鈕**（`btnAxe`）：顯示目前作用中的軸向字母或鎖定圖示。在觸控模式下，輕觸可循環切換軸向；硬體開關模式則使用實體位置。
- **位置顯示**：兩個上下疊放的標籤 —— WPos（大字體，工作座標）與 MPos（中字體，機械座標），顯示所選軸向的位置。
- **參數按鈕（2×2 排列）**：`O:` 偏移、`T:` 最大行程、`R:` 退刀、`F:` 進給速率。這四個都是 `PanelComponent` 中的項目，可用編碼器瀏覽。
- **狀態列**：一個捲動的文字標籤，加上轉圈動畫（作用中狀態）或彩色圖示（`ok_b` 綠色 = SUCCESS、`close_b` 紅色 = FAILED/CANCELLED）。
- **引腳指示器**：7 個小方形標籤（X Y Z A B C P），依 `[PRB:...]` 與極限輸入的作用中引腳狀態顯示或隱藏；僅顯示到 `axis_count` 為止的引腳（P = 探測引腳一律可見）。
- **按鈕 1（中央）**：圖示會在 `play_b` 與 `stop_b` 之間動態切換，以反映目前的探測狀態。

---

## 數值訂閱資料流

```mermaid
flowchart LR
    FW["FluidNC 韌體\n（序列埠 / USB / TCP）"]
    GH["ESP3DGCodeHandlerService\n（解析 FluidNC 輸出）"]
    VAL["ESP3DValues\n（可觀察儲存區）"]

    FW -->|原始 GCode 與狀態| GH
    GH -->|解析後的欄位| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\n狀態機轉換"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\n觸碰偵測"]
    VAL -->|last_error_status| ESU["on_error_status_update\n若探測進行中則為 FAILED"]
    VAL -->|axis_count| ACU["on_axis_count_update\n重新初始化參數，重繪軸向 UI"]
    VAL -->|pin_states| PST["on_pins_state_update\n偵測到變化後更新 updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\n每組節流 250ms"]
    VAL -->|server_status| CSU["on_connection_status_update\n系統鎖定或解鎖"]
```

### 效能最佳化

| 層級 | 機制 | 詳細說明 |
|---|---|---|
| **Layer 2** — 引腳狀態 | 字串變化偵測 | 以 `strcmp` 比較 `last_known_pin_states[]`；當字串未變更時，略過全部 7 次 LVGL 隱藏／顯示呼叫（回呼以 10 Hz 觸發） |
| **Layer 3** — 位置顯示 | 各群組時間戳節流 | 分別使用 `last_wpos_display_update_ms` / `last_mpos_display_update_ms`；每個群組最小間隔 250 ms，使 WPos 與 MPos 回呼各自獨立節流 |
| **Layer 3** — 位置輸出 | `position_flush_timer` | 每 300 ms 觸發一次，套用任何待處理的節流更新，確保不會永久遺失任何更新 |
| **延遲圖層** | 啟動時建立 `lv_timer_create` | `FirmwareStatusComponent` 與 `ConnectionStatusComponent` 在 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` 之後建立，避免阻塞初始畫面繪製 |

---

## 多軸支援

畫面透過 `axis_count` 支援 3 到 6 個實體軸（由 `ESP3DValuesIndex::axis_count` 驅動）：

```mermaid
flowchart TD
    AC["axis_count 數值"] --> A3["3 軸\nSlot 0=X  1=Y  2=Z\nSlot 3 = LOCK 位置"]
    AC --> A4["4 軸\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 或 6 軸（擴充）\nSlot 0=X  1=Y  2=Z\nSlot 3 循環 A、B、C\n透過 extended_axis_index"]
```

**觸控模式**（`!ESP3D_HARDWARE_SWITCH_FEATURE`）：點擊軸標籤會依迴圈依序切換**所有**實際軸（X→Y→Z→A→…→X）。鎖定位置不属于觸控循環的一部分——鎖定由主畫面管理。

**硬體開關模式**（`ESP3D_HARDWARE_SWITCH_FEATURE`）：由實體四段開關控制軸選擇。軸標籤按鈕僅在 `axis_count > 4` 且開關位於第 3 段時才可點擊，用以循環切換延伸軸（A/B/C）。

探測參數值（offset、max_travel、retract、feed_rate）依實際軸索引分別儲存。`initializeProbeAxisValues()` 只会插入**缺少**的項目——既有的使用者編輯內容絕不會被覆寫。

---

## 畫面生命週期與清理

```mermaid
sequenceDiagram
    participant Caller as 呼叫端（例如 main_screen）
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: new GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: 訂閱 ESP3DValues（14 個索引）
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: 畫面已啟動，使用者進行互動

    PS->>PS: 使用者按下返回（onButton2Release）
    PS->>LVGL: cleanup_timer 觸發 prepareForDestruction
    PS->>PS: 若仍在進行則停止探測序列（傳送 feed-hold）
    PS->>PS: 取消 probe_timeout_timer
    PS->>PS: 取消 position_flush_timer
    PS->>PS: 取消訂閱全部 14 個 ESP3DValues 索引
    PS->>LVGL: transition_timer 呼叫 createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE 觸發 onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: 刪除 GenericScreen 執行個體
```

銷毀流程遵循所有螢幕共用的標準 `ESP3D_TRANSITION_*` 巨集模式。`prepareForDestruction()` 會由 `cleanup_executed_` 與 `is_prepared_for_destruction_` 旗標保護，避免重複執行。若銷毀觸發時探測序列仍在進行中，系統會先發送即時進給保持（`!`），再取消訂閱。

---

## 公開 API

宣告於 `main/display/cnc/fluidnc/screens/probe_screen.h`。

| 函式 | 簽名 | 說明 |
|---|---|---|
| `create` | `void create()` | 建立並載入探測螢幕。若發生關鍵的配置失敗（螢幕、PanelComponent），會拋出 `std::runtime_error`。 |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | 覆寫預設的返回目標（主螢幕）。若自訂呼叫端需要接收結果，**必須**在 `create()` 之前呼叫。每次轉場後會重設為預設值。 |
| `clearResult` | `void clearResult()` | 將 `last_result` 重設為 `ProbeResult::NONE`。應在導覽至探測螢幕之前呼叫。 |
| `getResult` | `ProbeResult getResult()` | 回傳最近一次已完成探測序列的結果。 |

### 典型的呼叫端流程（例如 `change_tool_screen`）

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: 使用者執行探測序列至完成

    PS->>CT: 導覽返回 change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult 為 SUCCESS 或 FAILED 或 CANCELLED
```

---

## 相依套件

| 相依套件 | 角色 | 參考資料 |
|---|---|---|
| `GenericScreen` | 主畫面容器、旋轉、`VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | 4 個探測參數項目的編碼器可導覽清單 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | 顯示 FluidNC 機器狀態的覆蓋層 | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | 顯示傳輸連線狀態的覆蓋層 | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | 用於編輯探測參數的數字 `InputEditor` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | 可觀察系統——訂閱驅動所有 UI 更新 | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | 發送 G38.2 / G1 / G10 與即時 `?` / `!` 命令 | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | 鎖定狀態（使用者＋系統）、主題 token、方向角度 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | 所有使用者可見字串（步驟標籤、錯誤訊息） | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | 用於位置節流時間戳的高解析度單調時鐘 | ESP-IDF 內建 |

---

## 關鍵實作備註

- **熱路徑格式化不使用 `std::string`**：探測參數的顯示值會以 `snprintf` 格式化到固定大小的 `char buffer[32]`，避免在高頻路徑中配置堆積記憶體。
- **探測值使用 `std::map`**：這樣是可以接受的，因為該 map 只在使用者互動時（軸選擇、參數編輯、序列啟動）被存取，絕不會在高頻訂閱回呼內被存取。
- **LVGL 計時器回呼不拋出例外**：延遲建立覆蓋層使用 `new (std::nothrow)` 並記錄錯誤而非拋出例外；LVGL 計時器回呼內未被捕捉的例外會呼叫 `std::terminate` 並重置開發板。
- **呼叫時解析軸字母**：`getAxisLetter()` 每次呼叫時都讀取 `ESP3DValuesIndex::axis_names`（不快取），以便在整個工作階段中正確反映 grblHAL 的 `$376` UVW 命名，而無需在設定變更時重新渲染。
- **Focus 在 InputEditor 往返後保持**：`saved_focus_item_id` 在導覽至 `input_screen` 之前儲存正在編輯的項目。畫面重新建立時（從 InputEditor 返回），`panel_component->setFocusedItem(saved_focus_item_id)` 會立即恢復視覺高亮。
- **雙回呼狀態機**：`firmware_status` 驅動階段轉換（在步驟之間偵測 Idle），而 `probe_status` 在 SEEK 與 FEED 階段中確認或否認實體接觸。兩個回呼都是必需的；單獨任一個都不足以正確推進序列。
- **軸變更時的位置（a14）**：ESP3DValues 只在變更時通知，因此靜止的機器永遠不會刷新這些值；畫面會讀取新軸的目前值，而不是保留前一個軸的值或 `0000.000`。
- **位置按鈕徽章（a14）**：右上角顯示所回報位置的單位（`mm` / `in`，`position_unit.h`），右下角顯示作用的 WCS（也就是 `G10 L20 P0` 會覆寫的那一個），並在每次開啟時刷新（在 grbl / grblHAL 上，解析器狀態只在連線時查詢；除非未連線，否則會重新發送 `$G`）。
- **從換刀畫面開啟（a14）**：探測會設定為 Z，且狀態列會告訴使用者該怎麼做，而不是顯示 `Idle`（在按下 Play 之前都不會移動）。
- **鎖定的視覺回饋**：當 `UIManager::getLockState()` 為 `true` 時，所有可互動元素（參數按鈕、位置標籤、面板項目）都會套用 `LV_OPA_30` 與 `LV_STATE_DISABLED`。`VirtualButtonsComponent` 會以感知鎖定狀態的樣式重新渲染。鎖定可由硬體開關位置 3（≤ 3 軸模式）或未連線的傳輸（`server_status != "C"`）觸發。


## 設計文件（儲存庫）

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
