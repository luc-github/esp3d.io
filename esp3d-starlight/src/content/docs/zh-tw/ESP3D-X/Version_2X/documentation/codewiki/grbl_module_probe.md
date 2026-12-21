---
title: "grbl_module_probe"
---

# grbl_module_probe

## 簡介

`grbl_module_probe` 是專為 grbl 韌體打造的**刀長／工件原點量測畫面**。它提供全螢幕的 CNC 探測介面，可在任何可用軸上執行兩段式 G38.2 探測循環，讓使用者設定四項各軸參數（偏移量、最大行程、退刀距離、進給速率），即時顯示工件座標與機械座標位置，顯示極限開關與探測腳位的作用狀態，並透過 `G10 L20 P0` 將結果寫回工件座標系。

**原始碼檔案：**
- `main/display/cnc/grbl/screens/probe_screen.cpp` — 完整實作（namespace `probeScreen`）
- `main/display/cnc/grbl/screens/probe_screen.h` — 公開 API（`create`、`setReturnScreen`、`clearResult`、`getResult`、`ProbeResult`）

此畫面是一等的 grbl 模組：它直接訂閱 `ESP3DValues` 的 observable，透過 `esp3dGcodeHandler` 發送 G 程式碼，並與共用的 `UIManager` 鎖系統整合，以進行連線控管。

---

## 架構總覽

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        PS[probeScreen 命名空間\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["UI 元件"]
        GS[GenericScreen]
        PC[PanelComponent\n4 個探測參數項目]
        VBC[VirtualButtonsComponent\nOK · 播放/停止 · 返回]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\n數字編輯器]
    end

    subgraph values["核心 - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["CNC 韌體整合"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["呼叫畫面"]
        CTS[change_tool_screen\n或 main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"擁有"| GS
    GS -->|"託管"| VBC
    GS -->|"託管"| PC
    PS -->|"延遲建立"| FSC
    PS -->|"延遲建立"| CSC
    PS -->|訂閱| FW
    PS -->|訂閱| PRB
    PS -->|訂閱| ERR
    PS -->|訂閱| AC
    PS -->|訂閱| PIN
    PS -->|訂閱| WP
    PS -->|訂閱| MP
    PS -->|訂閱| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## UI 版面配置

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — 位於頂部中央的軸向晶片。在僅觸控版本上可點擊（循環切換所有軸），在具備硬體開關的版本上則僅能在延伸軸插槽上點擊。當開關處於位置 3 且機器為 ≤3 軸時，會變成 `lock_b` 圖示。
- **`position_big_label`** — 所選軸的目前工作座標（WPos），大字體（22 px）。
- **`position_small_label`** — 目前的機械座標（MPos），前面加上 `MPos:`，中字體（14 px）。
- **探測參數按鈕** — 2×2 網格，每個都可透過 `PanelComponent` 導覽，並可點擊以開啟數值編輯器。
- **狀態列** — 左側：捲動文字標籤；右側：LVGL spinner（作用中）或圖示（`ok_b` 綠色／`close_b` 紅色）。
- **引腳狀態指示器** — 最多 8 個小型方塊（X Y Z A B C P O），當該引腳未作用時即隱藏。
- **虛擬按鈕** — OK（切換編碼器模式）、Play/Stop（開始／中止探測）、Back（返回）。

---

## 資料型別

### `ProbeResult`（公開，`probe_screen.h`）

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

用於螢幕之間的通訊。呼叫端螢幕（例如 `change_tool_screen`）會在使用者從探測螢幕返回後，透過 `probeScreen::getResult()` 讀取此結果。

### `ProbeState`（私有，內部狀態機）

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues`（私有，各軸參數）

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

以實際軸索引（0=X、1=Y、2=Z、3=A/U、4=B/V、5=C/W）為鍵，存放於 `std::map<uint32_t, ProbeAxisValues>` 中。數值可在軸數量變更後保留：`initializeProbeAxisValues()` 只會插入缺少的項目，並保留工作階段期間使用者所做的任何修改。

### `ProbeInputContext`（私有，輸入編輯器狀態）

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

由 `openInputEditorForProbeParam()` 在啟動 `inputScreen::show_numeric_input()` 之前填入。由於輸入畫面是独立的 LVGL 畫面，會銷毀並重新建立探測畫面的 context，因此以靜態變數保存。

---

## 探測序列狀態機

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : 畫面已建立

    IDLE --> PRE_CHECK : 按鈕 1（播放）\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : 按鈕 1（停止）\nstopProbeSequence()
    RETRACT --> CANCELLED : 按鈕 1（停止）
    FEED --> CANCELLED : 按鈕 1（停止）
    APPLY_OFFSET --> CANCELLED : 按鈕 1（停止）

    PRE_CHECK --> FAILED : 逾時
    SEEK --> FAILED : 逾時
    RETRACT --> FAILED : 逾時
    FEED --> FAILED : 逾時
    APPLY_OFFSET --> FAILED : 逾時

    SUCCESS --> IDLE : 按鈕 1（播放）再次按下
    FAILED --> IDLE : 按鈕 1（播放）再次按下
    CANCELLED --> IDLE : 按鈕 1（播放）再次按下
```

**啟用狀態**（顯示 spinner，Play 按鈕變為 Stop）：`PRE_CHECK`、`SEEK`、`RETRACT`、`FEED`、`APPLY_OFFSET`。

**終止狀態**（顯示圖示，已設定 `ProbeResult`）：`SUCCESS` → 綠色 `ok_b`；`FAILED` / `CANCELLED` → 紅色 `close_b`。

狀態轉換由兩個獨立的訂閱回呼驅動：
- `on_firmware_status_update` — 回應 `firmware_status` observable 中的 `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"`。
- `on_probe_status_update` — 從 `probe_status` observable 解析 `[PRB:x,y,z:0|1]`。

---

## G-code 命令

| 階段 | 命令範本 | 範例（Z 軸） | 備註 |
|---|---|---|---|
| `PRE_CHECK` | `?`（即時） | `?` | 高優先權即時狀態查詢 |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | 相對移動，接觸工件或走完全程即停止 |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | 方向與 `max_travel` 的符號相反；自 a14 起使用使用者設定進給速率（先前為固定的 `F200`） |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | 以半速移動以確保精度 |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | 設定 WCS 原點，並加上探測板厚度偏移 |
| 停止 / 逾時 | `!`（即時） | `!` | 由 `stopProbeSequence()` 發送的高優先權進給保持 |

`[axis]` 透過 `getAxisLetter(real_index)` 解析，該函式會讀取 `axis_names` observable（`"XYZUVW"` / `"XYZABC"`），並遵循 grblHAL 的 `$376` UVW 重新命名設定。未設定時退回使用 `"XYZABC"`（標準 grbl 一律使用 `"XYZABC"`）。

---

## 探測參數系統

四個參數以 2×2 按鈕格顯示，且每個軸皆可獨立編輯：

| 按鈕索引 | 簡短標籤 | 完整標籤 | 單位 | 限制 | Z 軸預設值 | X/Y 軸預設值 |
|---|---|---|---|---|---|---|
| 0 | `O:` | 偏移量 | mm / in | −9999.9 … +9999.9，3 位小數 | 10.0 | 0.0 |
| 1 | `T:` | 最大行程 | mm / in | −9999.9 … +9999.9，3 位小數 | −50.0 | +30.0 |
| 2 | `R:` | 退刀距離 | mm / in | 0.0 … +9999.9，3 位小數 | 3.0 | 5.0 |
| 3 | `F:` | 進給速率 | mm 或 in/min | 1.0 … +9999.9，0 位小數（整數） | 200 | 300 |

預設值依軸的類型而異：
- **X、Y** — 偏移=0、行程=+30、退刀=5、進給=300
- **Z** — 偏移=10、行程=−50（負值＝朝向工件）、退刀=3、進給=200
- **A/B/C（旋轉軸）** — 偏移=0、行程=+360、退刀=10、進給=100

### 編輯流程

1. 使用者點擊某個參數按鈕（或以編碼器導覽後按下 OK）。
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`。
3. 啟動 `inputScreen::show_numeric_input()`，並帶入標題、目前值、單位、最小/最大值與小數位數。
4. 確認後，觸發 C 函式回呼 `probeParamInputCallback(value, user_data)`。
5. `onProbeParamValueChanged(item_id, new_value)` 會更新 `probe_axis_values_map[effective_index]`，並重新整理按鈕標籤。
6. 焦點回到被編輯的項目，並重新套用其邊框高亮。

項目 0–2 的單位字串由 `current_unit` observable 解析（`"1"`＝英吋／其他＝mm）。項目 3 則透過 `unit_per_min` 翻譯標籤附加 `/min`。

---

## 軸處理

### 選取模式

| 建置旗標 | 軸切換 | 鎖定行為 |
|---|---|---|
| 僅觸控（`!ESP3D_HARDWARE_SWITCH_FEATURE`） | 點擊 `btnAxe` 依序切換所有實際軸（X→Y→Z→A→…→X） | 無鎖定位置 |
| 硬體開關（`ESP3D_HARDWARE_SWITCH_FEATURE`） | 僅當 `axis_count > 4` 且 `axis_index == 3` 時 `btnAxe` 才可點擊 — 切換延伸軸（A/B/C） | 在 3 軸以下的機台上，開關位置 3 ＝ 使用者鎖定 |

### 實際軸索引

`getCurrentAxisEffectiveIndex()` 會將 UI 位置（`axis_index` 0–3）與 `extended_axis_index` 對應到實際軸索引（0–5）：

| `axis_count` | `axis_index` | `extended_axis_index` | 實際索引 |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2（X/Y/Z） |
| ≤ 3 | 3 | — | 鎖定狀態（無探測） |
| 4 | 0/1/2/3 | — | 0/1/2/3（X/Y/Z/A） |
| ≥ 5 | 0/1/2 | — | 0/1/2（X/Y/Z） |
| ≥ 5 | 3 | 0/1/2 | 3/4/5（A/B/C） |

### UVW 重新命名支援

顯示用的軸標籤（`getAxisName` → `getAxisLetter`）與所有 G-code 命令（`getAxisLetter`）都會從 `axis_names` 可觀察值解析軸字母。在設定 `$376=1` 的 grblHAL 機器上，第 4 軸會被探測為 `U`（而非 `A`）。當 `axis_names` 未設定時（標準 grbl，或軸數 ≤ 3 的 grblHAL），備用值為 `"XYZABC"`。

每個軸字母都儲存在依索引分開的靜態儲存空間（`static char letters[6][2]`），因此回傳的指標在呼叫之後仍然有效。

---

## 位置顯示

兩個 LVGL 標籤顯示目前的軸位置，透過 `ESP3DValues` 訂閱全部十二個位置可觀察值來更新：

- **`position_big_label`** — WPos（`position_wx` … `position_wc`），大字體（22 px）。
- **`position_small_label`** — MPos（`position_mx` … `position_mc`），加上 `MPos:` 前綴，中字體（14 px）。

### 節流（第 3 層）

位置回呼以 10 Hz 觸發（每個狀態回報欄位一次）。250 ms 的最小顯示間隔可防止 LVGL 被淹沒：

- WPos 與 MPos 群組維護**各自獨立的時間戳記**（`last_wpos_display_update_ms` / `last_mpos_display_update_ms`），因為來自同一份狀態回報的所有回呼都在同一個 LVGL tick 中抵達。若共用時間戳記，第二個群組會永遠得不到更新。
- 被節流時，會設定該群組的待處理旗標（`wpos_update_pending` / `mpos_update_pending`）。`position_flush_timer` 每 300 ms 觸發一次，以補捉任何遺漏的更新。
- 當顯示中的軸收到新值且通過節流門檻時，對應的待處理旗標會立即清除。

---

## 引腳狀態指示器

八個緊湊的方形標籤顯示極限與探測引腳的活動狀態：

| 索引 | 引腳 | 來源字元 | 可見性 |
|---|---|---|---|
| 0–5 | X Y Z A B C（或依 `$376` 為 U V W） | `getAxisLetter(i)` | 當索引 ≥ `axis_count` 時隱藏 |
| 6 | 探測觸發（P） | `'P'`（固定） | 永遠可見的槽位 |
| 7 | 探測中斷連接（O） | `'O'`（固定） | grblHAL 擴充功能；與 P 互斥 |

標籤位於兩個 `LV_FLEX_FLOW_ROW` 容器中：
- `pins_container_linear` — X、Y、Z（左上，絕對位置）。
- `pins_container_rotary` — A、B、C、P、O（右上，`LV_ALIGN_TOP_RIGHT`）。

隱藏的 flex 項目不佔用水平空間，因此 `O` 重用 `P` 的槽位不會增加排版成本。

### 變化偵測（第 2 層）

`on_pins_state_update()` 使用 `strcmp` 將傳入的 `|Pn:` 字串與 `last_known_pin_states[12]` 比較。當字串未改變時，會跳過所有 LVGL 的隱藏／顯示操作——在實際引腳事件之間，回呼仍以 10 Hz 觸發且數值相同。

### 探測中斷連接門檻（`|Pn:O`）

`probe_disconnected_` 由 `updatePinsStates()` 依據 `'O'` 字元設定。有兩項效果：

1. **主動停用 Play 按鈕** — 當不處於進行中的探測序列時，執行 `update_button(1, &play_b, false)`，讓 UI 在使用者點擊之前就傳達問題。
2. **`startProbeSequence()` 的防呆門檻** — 即使按鈕在中斷連接時不知何故被點擊，該函式仍會拒絕執行，顯示 `probe_error_disconnected` 翻譯字串，並播放錯誤嗶聲。

---

## 鎖定與連線門檻

此畫面參與 `UIManager` 的兩層鎖定系統：

| 鎖定層級 | 觸發條件 | 效果 |
|---|---|---|
| **系統鎖定** | `server_status ≠ "C"` 或 `canSendData() == false` | Play 按鈕停用；探測參數按鈕停用（`LV_STATE_DISABLED`）；位置標籤變暗（30% 不透明度） |
| **使用者鎖定** | 在軸數 ≤ 3 的機器上，開關位於位置 3 | 相同的視覺效果；軸標籤被 `lock_b` 圖示取代 |

兩個層級都在 `updateAxisDisplay()` 中透過 `ui_manager.getLockState()` 一併評估。`on_connection_status_update()` 在狀態改變時立即呼叫 `systemSetLockState()`；`on_axis_count_update()` 則透過 `pending_axis_display_update` 延後到連線確認（`"C"`）之後，以避免在韌體回應之前讀取到錯誤的軸數。

---

## LVGL 生命週期

```mermaid
sequenceDiagram
    participant SR as 畫面路由器
    participant PS as probeScreen::create()
    participant LVGL as LVGL (Core 1)
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 個按鈕
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 個引腳標籤
    PS->>EV: subscribe × 15 (firmware_status、probe_status、\nerror_status、axis_count、pin_states、\npositions×12、server_status)
    PS->>LVGL: lv_timer（延遲執行）→ FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - 初始狀態

    note over LVGL: 畫面使用中 - 回呼以 ≤10 Hz 觸發

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status 驅動狀態機
    PS->>LVGL: setProbeUIState() - 載入動畫 / 圖示 / 標籤 / 按鈕圖示

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\n  - 取消訂閱 × 15\n  - 若作用中則執行 stopProbeSequence\n  - 刪除 position_flush_timer\n  - 刪除 probe_timeout_timer
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\n  - 刪除 panel_component\n  - 刪除 firmware_status_component\n  - 刪除 connection_status_component\n  - ui_manager.unregisterScreen(probe)\n  - 刪除 probe_screen_obj_instance
```

- `prepareForDestruction()` 由 `ESP3D_PREPARE_DESTRUCTION_GUARD` 保護——具冪等性；可安全地多次呼叫。
- 螢幕的 C++ 物件是在 `onScreenDestroy` 中刪除（由 LVGL 的 `LV_EVENT_DELETE` 觸發），而不是在清理計時器內。
- `FirmwareStatusComponent` 與 `ConnectionStatusComponent` 是在延遲計時器（`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`）中建立，目的是讓 `create()` 保持快速，並避免在螢幕載入動畫期間發生 LVGL 物件競爭。
- 探測逾時計時器（`probe_timeout_timer`）是單次觸發的 `lv_timer_t`。在 `probeTimeoutCallback` 中，該指標會在呼叫 `stopProbeSequence()` **之前**先設為 NULL——這樣可避免重複刪除，因為 `stopProbeSequence()` 也會嘗試取消該計時器。

### 逾時計算

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

套用於 `startProbeSequence()`。1.5 倍的安全係數涵蓋了通訊延遲；+5 秒的餘額則涵蓋了交握延遲。300 秒的上限（在 a14 之前為 120 秒，一旦計入半速的 FEED 行程就顯得太短）可避免在參數設定錯誤時產生無限長的逾時。

---

## 訂閱項目參照

| `ESP3DValuesIndex` | Callback | 用途 |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | 在 Idle／Run／Alarm 狀態下驅動 PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS／FAILED 的轉換 |
| `probe_status` | `on_probe_status_update` | 解析 `[PRB:x,y,z:0\|1]` —— 用於 SEEK 與 FEED 階段的接觸偵測 |
| `last_error_status` | `on_error_status_update` | 探測進行期間出現任何韌體錯誤訊息 → 立即判定為 FAILED |
| `axis_count` | `on_axis_count_update` | 重新初始化軸數值對應表；更新軸標籤與探測參數的顯示 |
| `pin_states` | `on_pins_state_update` | 極限／探測腳位指示方塊；設定 `probe_disconnected_` 閘門 |
| `position_wx` … `position_wc` | `on_positions_update` | WPos DRO（大型標籤），節流為 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | MPos DRO（小型標籤），節流為 250 ms |
| `server_status` | `on_connection_status_update` | 系統鎖定控制；`"C"` 為已解鎖，其他任何值皆為已鎖定 |

---

## 公開 API 參照

**標頭檔：** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

建立完整的探測畫面，並將其設為 LVGL 的作用中畫面。僅由 grbl 畫面路由器（`esp3d_screen_type.cpp::createScreen`）呼叫。發生嚴重失敗時（訂閱失敗、UIManager 註冊失敗）會拋出 `std::runtime_error`。非關鍵元件失敗（`FirmwareStatusComponent`、`ConnectionStatusComponent`）則會記錄並靜默略過——畫面仍可在缺少這些覆蓋小工具的情況下正常運作。

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

覆寫返回按鈕以及完成後導覽的預設返回目標（`main` 畫面、`RETURN_SCREEN`）。若需要使用非預設的返回目標，必須在 `create()` **之前**呼叫。當畫面被銷毀時，此值會重設為 `RETURN_SCREEN`。

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

會將 `last_result` 重設為 `ProbeResult::NONE`。應由主畫面在推入探測畫面之前呼叫，如此一來返回時就不會誤讀上一次作業階段殘留的舊結果。

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

傳回最近一次探測序列的結果。請在使用者從探測畫面返回後立即輪詢此結果。

| `ProbeResult` | 含義 |
|---|---|
| `NONE` | 未執行探測,或已呼叫 `clearResult()` |
| `SUCCESS` | 兩段式循環完成,且已由閒置狀態確認 `G10 L20 P0` |
| `FAILED` | 未接觸、警報、韌體錯誤或逾時 |
| `CANCELLED` | 使用者按下了 Stop 按鈕 |

---

## 整合模式

標準的呼叫端為 `change_tool_screen`,它將探測結果檢查與換刀確認串接在一起:

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

---

## 編碼器導覽（PanelComponent）

`PanelComponent` 負責在四個探測參數按鈕之間管理焦點。編碼器會在 LVGL 畫面物件上產生 `LV_EVENT_KEY` 事件；`encoder_event_handler` 會將它們轉傳給 `panel_component->handleEncoderEvent(e)`。

在具備硬體編碼器的版本（`ESP3D_HARDWARE_ENCODER_FEATURE`）中，按鈕 0（OK）會在 `PanelComponent` 的 `PANEL_NAVIGATION_MODE`（編碼器捲動焦點）與 `PANEL_EDITING_MODE`（編碼器調整數值）之間切換。在僅觸控的版本中，項目直接以輕觸方式啟用，沒有模式之分。

**焦點強調：** 取得焦點的參數按鈕會使用 `border_focus` 主題 token 顏色，並套用較粗的邊框（`ESP3D_BORDER_WIDTH_THICK`）。未取得焦點的按鈕則使用 `ESP3D_BORDER_WIDTH_STANDARD` 與 `ESP3D_MENU_BORDER_COLOR`。每當焦點改變時，`onPanelEvent(ON_FOCUS, item_id)` 會將此樣式套用到全部四個按鈕。`onPanelEvent(ON_ACTIVE, item_id)` 會為取得焦點的參數開啟數值輸入編輯器。

---

## a14 的變更（與 FluidNC 探測畫面相同）

詳細內容請參見 [fluidnc_module_probe.md](fluidnc_module_probe.md)；摘要如下：

- **參數儲存於 NVS**（`esp3d_<axis>_probe_params`，`"offset;max_travel;retract;feed_rate"`，僅可由此畫面編輯）。線性軸每個工作單位各有一段（`mm;…;in;…`）；旋轉軸則為一般清單。`probe_axis_values_map` 現在只是其所載入單位之數值的快取，當探測單位改變時會重新載入；編輯內容會寫入目前作用單位的段落。預設值：X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`，Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`，A/B/C `0;360;10;100`。
- **探測單位：** G20/G21，或當 `esp3d_jog_position_unit` 啟用時使用回報單位（`$13`）；旋轉軸永不使用英吋。當探測單位與工作單位不同時，每一行都是 G91 並附單位詞；探測成功後，會還原從 `[GC:]` 讀取的工作單位與距離模式。數值最多 4 位小數；進給速率在 in/min 下為 1 位小數。
- **以使用者進給速率回縮**（`F[feed_rate]`），而非固定的 `F200`（在 G20 下等於 200 in/min）。
- **逾時涵蓋整個序列**（快速尋邊＋回縮＋半速進給），× 1.5 + 5 秒，並限制在 10–300 秒之間（原為 120 秒）。
- **拒絕啟動**的情況：機器處於不會自行變成 Idle 的穩定狀態（STOP 後的 Hold、Alarm、Door、grblHAL Tool、錯誤）；已處於 Idle 的機器會立即啟動（數值直接讀取，ESP3DValues 僅在改變時才通知）。
- **STOP** 會發送進給保持並呼叫 `requestResetBeforeResume()`：下一個 `~` 會變成主機清除（host purge）＋軟體重置，因此被取消的移動永不恢復（[cnc_grbl.md](cnc_grbl.md)、[cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。
- 位置按鈕的徽章：所回報位置的單位與作用中的 WCS（每次開啟時以 `$G` 重新整理，因為 grbl / grblHAL 僅在連線時回報解析器狀態）。

---

## 對應模組

探測畫面在三種韌體目標之間的結構完全相同。差異僅侷限於 `.cpp` 檔案：

| 模組 | 檔案 | 韌體 | 顯著差異 |
|---|---|---|---|
| `grbl_module_probe` *（本模組）* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | 標準 grbl 狀態字串；實務上沒有 `|Pn:O` 的 grblHAL 擴充 |
| `fluidnc_module_probe`（請參見 [fluidnc_module_probe](fluidnc_module_probe.md)） | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | 指令透過 WebSocket 傳遞；具檔案系統感知能力 |
| grblHAL 探測（位於 `grblhal_module` 內） | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | `$376` 的 UVW 重新命名；`|Pn:O` 探測器斷線閘門；`server_status == "R"`（PASSIVE）會封鎖探測啟動 |

`|Pn:O` 閘門與 UVW 重新命名的程式碼也存在於此 grbl 變體中（程式碼係以複製方式共用），但 `server_status == "R"`（PASSIVE 模式）是 grblHAL 專有的概念——grbl 只使用 `"C"` 與 `"?"`。

---

## 相依性

| 相依性 | 角色 |
|---|---|
| `lvgl` | UI 轉譯、事件系統、計時器 |
| [values](values.md) | `ESP3DValues` 可觀察系統——所有即時資料的傳遞 |
| [grbl_module_connection_status](grbl_module_connection_status.md) | 內嵌於本畫面的連線狀態指示器覆蓋層 |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent` 覆蓋層 |
| [ui_components](ui_components.md) | `PanelComponent`（編碼器導覽）、`VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()`——數值參數編輯器 |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()`——唯一會呼叫 `probeScreen::create()` 的進入點 |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()`——派送所有探測 G-code 與即時指令 |
| [ui_core](ui_core.md) | `UIManager`——鎖定狀態、主題 token、方向、畫面註冊 |
| `esp3dTranslationService` | 所有使用者可見的字串（idle、processing、探測步驟標籤、錯誤訊息） |

---

## 重要限制

- **僅限 LVGL 執行緒。** 所有方法——包含所有訂閱回呼——都在 Core 1（LVGL 任務）上執行。本模組內不需要额外的同步處理。
- **回呼中不得阻塞。** `on_firmware_status_update` 與 `on_probe_status_update` 只呼叫 `lv_obj_*` 與 `sendProbeCommand()`。`sendProbeCommand()` 透過 `esp3dGcodeHandler.sendGcode()` 以非阻塞方式將 G-code 排入佇列。
- **`prepareForDestruction()` 為必要呼叫**，必須在離開本畫面進行任何導覽之前執行。`cleanup_timer_cb` 中的 `ESP3D_CLEANUP_TIMER_BODY` 巨集與 Back 按鈕處理常式都會在啟動轉場計時器之前呼叫它。
- **鎖定期間不得探測。** `startProbeSequence()` 受到 `VirtualButtonsComponent` 中 Play 按鈕的 `isLockable = true` 旗標控管，當 `ui_manager.getLockState()` 為 true 時會自動停用該按鈕。
- **探測進行中變更軸向。** 若在探測序列執行期間，切換開關位置或軸向按鈕改變了所選軸向，則會立即呼叫 `stopProbeSequence()`，狀態會轉為 `FAILED` 並使用 `probe_error_axis` 翻譯字串——這是安全的中止，而非無聲的軸向錯置。
- **`std::map` 配置。** `probe_axis_values_map` 會動態配置記憶體，但只在畫面建立時填入一次，且在探測序列期間不會再成長。在三軸機床上它保有 3 個項目；在六軸機床上則為 6 個項目。
- **狀態機回呼中的 `std::string`。** `last_firmware_state` 以及 `on_firmware_status_update` 中的暫時性比較使用 `std::string`。這些操作以 ≤10 Hz 執行，且僅在數值改變時才配置記憶體——對非即時的 UI 路徑而言是可以接受的。關於 `std::string` 使用的專案全域規則，請參見 [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。
