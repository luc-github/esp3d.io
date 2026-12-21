---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## 簡介

`grblhal_module_probe` 模組針對 **grblHAL** 韌體目標實作了**刀具長度／工件探測畫面**。它提供觸控／編碼器驅動的 UI，引導操作者完成兩段式探測循環（快速移動 → 退回 → 緩慢精確進給 → 套用偏移），透過 grblHAL 的即時狀態回報監控機器狀態，並將探測結果回傳給呼叫它的畫面。

本模組位於：
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

它是三種並行的探測針螢幕實作之一 —— 另外兩種分別針對 [grbl_module_probe](grbl_module_probe.md) 與 [fluidnc_module_probe](fluidnc_module_probe.md) —— 各自依其韌體的狀態回報通訊協定加以調整，但共用相同的視覺結構。

---

## 架構總覽

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["畫面路由<br/>（esp3d_screen_type.cpp）"]
        CONN["ConnectionStatusComponent<br/>（grblhal 變體）"]
        FW["FirmwareStatusComponent<br/>（共用 CNC）"]
        PROBE["probeScreen 命名空間<br/>（probe_screen.cpp）"]
        CHANGE["changeTool 畫面"]
        FILES["files 畫面"]
    end

    subgraph ui_framework["UI 框架"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>（4 個探測參數）"]
        VBTN["VirtualButtonsComponent<br/>（OK · 播放／停止 · 返回）"]
        INPUT_SCR["inputScreen（數值）"]
    end

    subgraph core_platform["核心平台"]
        VALUES["ESP3DValues<br/>（可觀察儲存區）"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>（grblHAL）"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"參數編輯"| INPUT_SCR
    PROBE -->|"subscribe/get"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"鎖定狀態"| UIMGR
    PROBE -->|"翻譯標籤"| TRANS
```

參照 [grblhal_module](grblhal_module.md) 可了解更完整的畫面集合。  
參照 [cnc_grblhal](cnc_grblhal.md) 可了解負責派送命令的 GCode 處理常式。  
參照 [gcode_host](gcode_host.md) 可了解串流與流量控制的運作方式。

---

## 元件清單

### 資料結構

#### `ProbeAxisValues`
各軸的測針參數集合。每個軸索引在 `std::map<uint32_t, ProbeAxisValues>` 中各保留一個執行個體，且**在軸切換之間持續保留**——操作者選取其他軸時，在某軸上所做的編輯不會遺失。

| 欄位 | 型別 | 預設值（Z） | 說明 |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | 接觸後透過 `G10 L20` 套用的工件座標偏移 |
| `max_travel` | `float` | `−50.0` mm | 測針最大行程；負值＝向下（Z），正值＝向上 |
| `retract` | `float` | `3.0` mm | 快速尋邊趟與進給探測趟之間的退刀距離（一律為正） |
| `feed_rate` | `float` | `200.0` mm/min | 快速尋邊進給速率；進給趟以 `feed_rate / 2` 執行 |

各軸系列的預設值：

| 軸 | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X、Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A、B、C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
當操作者為四項測針參數中的其中一項開啟數值編輯器時，傳遞給 [inputScreen](common_screens.md) 的暫時性內容。

#### `ProbeResult`（公開 API 列舉）
畫面結束後回傳給呼叫端的最終結果：
- `NONE`——尚未執行任何測針探測
- `SUCCESS`——已偵測到接觸並套用偏移
- `FAILED`——測針未觸發或發生 grblHAL 錯誤
- `CANCELLED`——操作者按下 Stop

#### `ProbeState`（內部狀態機列舉）
請參見下方的 [Probe State Machine](#探測狀態機)。

---

### UI 元件

```mermaid
graph TD
    SCR["GenericScreen (ESP3DScreenType::probe)"]
    SCR --> AXE["軸向標籤 (btnAxe)<br/>點擊以循環切換軸向"]
    SCR --> POS["位置區域<br/>WPos（大）／MPos（小）"]
    SCR --> PARAMS["4 個參數按鈕（2x2 網格）<br/>O：偏移 · T：最大行程<br/>R：抬刀 · F：進給速率"]
    SCR --> STATBAR["探測狀態列<br/>文字標籤 · 轉圈動畫 · 確定／關閉圖示"]
    SCR --> PINS_LIN["線性腳位指示燈（XYZ）"]
    SCR --> PINS_ROT["旋轉式腳位指示燈（ABC · P · O）"]
    SCR --> VBTN["VirtualButtons<br/>btn0：OK／EncoderMode<br/>btn1：播放－停止<br/>btn2：返回"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>（延遲載入，左上）"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>（延遲載入，右上）"]
    PARAMS -->|"編碼器導覽＋啟動"| PANEL["PanelComponent<br/>（4 個項目，編碼器聚焦環）"]
    PARAMS -->|"編輯數值"| INPUT["inputScreen（數值）"]
```

#### 探測參數按鈕（2 × 2 網格）

| ID | 簡短標籤 | 完整標籤 | 單位 | 限制條件 |
|---|---|---|---|---|
| 0 | `O:` | 偏移 | mm / in | `-9999.9 … +9999.9`，3 位小數 |
| 1 | `T:` | 最大行程 | mm / in | `-9999.9 … +9999.9`，3 位小數 |
| 2 | `R:` | 退刀距離 | mm / in | `0 … +9999.9`（僅為正值），3 位小數 |
| 3 | `F:` | 進給速率 | mm/min | `1 … +9999`，0 位小數（整數） |

取得焦點的項目會以較粗的 `border_focus` 顏色邊框標示；其他項目則以標準寬度顯示 `ESP3D_MENU_BORDER_COLOR`。[PanelComponent](ui_components.md) 負責驅動這四個項目之間以編碼器為基礎的導覽。

#### 虛擬按鈕

| 索引 | 閒置圖示 | 啟用（探測中）圖示 | 功能 |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | 切換編碼器模式（導覽與編輯） |
| 1 | `play_b` | `stop_b` | 啟動探測／停止探測。探測器中斷連接時（`Pn:O`）為停用狀態。 |
| 2 | `back_b` | `back_b` | 返回上一層（含轉場清理） |

#### 引腳指示燈
維護八個方形指示標籤 — 每個機器引腳字元一個：

| 索引 | 引腳字元 | 容器 | 顯示時機 |
|---|---|---|---|
| 0–2 | X、Y、Z | `pins_container_linear` | `axis_count` 涵蓋該軸且引腳為啟用狀態 |
| 3–5 | A / U、B / V、C / W | `pins_container_rotary` | `axis_count` 涵蓋該軸且引腳為啟用狀態 |
| 6 | P | `pins_container_rotary` | 探測接觸觸發（`Pn:P`） |
| 7 | O | `pins_container_rotary` | 探測器**中斷連接**（`Pn:O`） |

在 grblHAL 的回報中，`P` 與 `O` 為互斥，並共用同一個 flex 槽位，因此不會額外佔用水平空間。

---

## 軸管理

### 軸數模式

畫面會配合 grblHAL 所監聽的軸數（透過 `ESP3DValuesIndex::axis_count` 接收）進行調整：

```mermaid
graph LR
    subgraph three["3 軸或以內"]
        A0["開關位置 0-2 - X / Y / Z"]
        A3["開關位置 3 - LOCK"]
    end
    subgraph four["4 軸"]
        B0["開關位置 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 軸或以上"]
        C0["開關位置 0-2 - X / Y / Z"]
        C3["開關位置 3 - 擴充槽<br/>（輕觸軸向標籤可循環切換 A-B-C）"]
    end
```

鎖定位置（3 軸或以內的機床上為開關插槽 3）會設定 `UIManager::userSetLockState(true)`，使所有互動元素變為灰色，並停用 Play 按鈕。

### UVW 重新命名（grblHAL `$376`）
`getAxisLetter(uint32_t axis_index)` 會讀取 `axis_names` 可觀察值（`ESP3DValuesIndex::axis_names`）。當 grblHAL 回報 `"XYZUVW"` 時，軸 3/4/5 會被命名為 U/V/W，而非 A/B/C。所有 GCode 命令（`G38.2`、`G1`、`G10 L20`）與引腳指示器標籤都會自動遵循此命名。

---

## 探測狀態機

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : 已按下 Play（測針已連接）
    IDLE --> FAILED : 已按下 Play（測針未連接 Pn:O）

    PRE_CHECK --> SEEK : firmware_status IDLE - 機台就緒
    PRE_CHECK --> FAILED : firmware_status ALARM 或 ERROR

    SEEK --> RETRACT : PRB 接觸 1 - 偵測到接觸
    SEEK --> FAILED : PRB 接觸 0 - 無接觸或 ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - 縮回完成
    RETRACT --> FAILED : firmware_status ALARM 或 ERROR

    FEED --> APPLY_OFFSET : PRB 接觸 1 - 偵測到接觸
    FEED --> FAILED : PRB 接觸 0 - 無接觸或 ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 完成
    APPLY_OFFSET --> FAILED : firmware_status ALARM 或 ERROR

    SEEK --> CANCELLED : 已按下停止
    RETRACT --> CANCELLED : 已按下停止
    FEED --> CANCELLED : 已按下停止
    APPLY_OFFSET --> CANCELLED : 已按下停止

    PRE_CHECK --> FAILED : 逾時
    SEEK --> FAILED : 逾時
    RETRACT --> FAILED : 逾時
    FEED --> FAILED : 逾時
    APPLY_OFFSET --> FAILED : 逾時

    SUCCESS --> IDLE : 再次按下播放
    FAILED --> IDLE : 再次按下播放
    CANCELLED --> IDLE : 再次按下播放

    SUCCESS --> [*] : 返回已按下
    FAILED --> [*] : 返回已按下
    CANCELLED --> [*] : 返回已按下
    IDLE --> [*] : 返回已按下
```

每個終止狀態（`SUCCESS`、`FAILED`、`CANCELLED`）都會設定 `ProbeResult`，以供各畫面之間的通訊使用，並更新狀態列圖示（`ok_b` 綠色／`close_b` 紅色）。

---

## GCode 探測順序

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as grblHAL 韌體
    participant VAL as ESP3DValues

    Note over UI: 已按下 Play - startProbeSequence()
    UI->>GH: "?" 即時狀態，高優先權
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - 由 PRE_CHECK 轉為 SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - SEEK 快速通過

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - 接觸為 true - 由 SEEK 轉為 RETRACT
    UI->>GH: "G91 G1 Z3 F200" - 退刀（F = 使用者進給速率）

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - 由 RETRACT 轉為 FEED
    UI->>GH: "G91 G38.2 Z-50.0 F100" - FEED 速率除以 2

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - contact true - 由 FEED 轉為 APPLY_OFFSET
    UI->>GH: "G10 L20 P0 Z10.0" - APPLY_OFFSET

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - SUCCESS
    Note over UI: 顯示 ok_b 圖示，並儲存 ProbeResult SUCCESS
```

### 每個步驟的 GCode 指令

| 步驟 | GCode 範本 | 備註 |
|---|---|---|
| PRE_CHECK | `?`（即時） | 以高優先順序傳送；在探測前確認機器處於 Idle 狀態 |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | 快速探測行程；增量模式 |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | 方向與 `max_travel` 的符號相反；自 a14 起使用使用者的進給速率（先前為固定的 `F200`） |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | 以 seek 速度的一半進行緩慢且精確的行程 |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | 在探測接觸點設定工件座標偏移 |
| STOP | `!`（進給保持，即時） | 高優先順序；在使用者取消、軸向變更或逾時時傳送 |

---

## 安全與逾時

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["Calculate timeout:\n(seek + retract + feed times) x 60 x 1.5 + 5 s\nclamped to 10 s min, 300 s max"]
    TIMER["One-shot lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["Send Feed Hold (!)\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\nTimer deleted"]

    START --> CALC --> TIMER
    TIMER -->|"觸發"| TIMEOUT
    CANCEL -->|"使用者停止／軸向變更／畫面銷毀"| TIMER
```

此外，當 `probe_disconnected_` 為 `true` 時（由引腳狀態字串中的 `Pn:O` 所設定），螢幕會**拒絕啟動**探測序列。在此狀態下，Play 按鈕也會被主動停用。

---

## 資料流程與訂閱

```mermaid
graph TD
    subgraph Store["ESP3DValues 可觀察儲存區"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["probeScreen 訂閱項目"]
        FSU["on_firmware_status_update\n- 狀態機轉換"]
        PSU["on_probe_status_update\n- 由 PRB 訊息進行接觸偵測"]
        ESU["on_error_status_update\n- 韌體錯誤時強制標記為 FAILED"]
        ACU["on_axis_count_update\n- 重新初始化參數、重新繪製"]
        PIU["on_pins_state_update\n- 引腳指示燈與 probe_disconnected 旗標"]
        CSU["on_connection_status_update\n- 系統鎖定切換"]
        POSU["on_positions_update\n- 節流處理的 WPos 與 MPos 顯示"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"直接讀取"| GAL["getAxisLetter()"]
```

### 位置顯示節流

位置更新以 10 Hz 的速度到達（grblHAL 狀態輪詢）。畫面會針對每個群組套用 **250 ms 最小間隔**（WPos 與 MPos 各自獨立），並搭配一個在 300 ms 後觸發的清空計時器，用以套用任何因節流而暫緩的更新。WPos 與 MPos 各自擁有自己的 `last_*_display_update_ms` 時間戳記，因此其中一個群組通過門檻，不會讓另一個群組完全得不到更新 —— 兩個群組都是在同一個 LVGL tick 中，由單一次 grblHAL 狀態報告分派處理。

### 引腳狀態變化偵測

`on_pins_state_update` 會使用 `strcmp`，將傳入的字串與最後已知的值進行比較。若兩者相同，則會跳過所有 LVGL 的隱藏／顯示操作。這可避免機器處於閒置狀態時，每秒進行 8 次以上的物件更新。

---

## 畫面生命週期

```mermaid
sequenceDiagram
    participant ROUTER as 畫面路由器
    participant NS as probeScreen::create()
    participant LVGL as LVGL 核心
    participant TIMER as LVGL 計時器

    ROUTER->>NS: create()
    NS->>NS: 重設過渡狀態
    NS->>NS: 訂閱 ESP3DValues（韌體、探測、錯誤、軸、引腳、位置、伺服器）
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent（4 個探測參數項目）
    NS->>LVGL: 建立軸 chip、位置標籤、參數按鈕 2x2 格線
    NS->>LVGL: 建立探測狀態列（標籤＋載入動畫＋圖示）
    NS->>LVGL: 建立引腳指示器容器（線性 XYZ＋旋轉 ABC P O）
    NS->>LVGL: 註冊編碼器、開關與銷毀事件回呼
    NS->>TIMER: 延遲計時器 - 新的 FirmwareStatusComponent
    NS->>TIMER: 延遲計時器 - 新的 ConnectionStatusComponent
    NS->>TIMER: position_flush_timer（300 毫秒重複執行）
    NS->>NS: updateAxisDisplay() - 初始狀態

    Note over NS,TIMER: 螢幕作用中

    ROUTER->>NS: 返回按鈕或畫面切換
    NS->>NS: prepareForDestruction()
    NS->>NS: 取消訂閱所有 ESP3DValues
    NS->>NS: 若探測器作用中則執行 stopProbeSequence()
    NS->>TIMER: 刪除 probe_timeout_timer
    NS->>TIMER: 刪除 position_flush_timer
    NS->>LVGL: 對所有元件呼叫 prepareForDestruction()
    NS->>LVGL: 移除編碼器與開關的事件回呼
    LVGL->>NS: LV_EVENT_DELETE 觸發 - onScreenDestroy()
    NS->>NS: 刪除元件、取消註冊畫面、刪除 GenericScreen
```

所有清理作業都遵循 [UI Framework](ui_core.md) 各處一致採用的**先準備、後銷毀**（prepare-then-destroy）模式：`prepareForDestruction()` 會先解除訂閱並分離事件處理常式；之後 LVGL 的 `LV_EVENT_DELETE` 回呼才釋放記憶體。這樣可避免物件刪除後仍有殘留的回呼被觸發。

---

## 畫面之間的通訊（Public API）

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

典型的呼叫端寫法（例如來自 [changeTool 畫面](grblhal_module_change_tool.md)）：
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## 鎖定與停用行為

| 條件 | 效果 |
|---|---|
| `server_status != "C"`（未連線） | `systemSetLockState(true)` — 所有元素變灰，Play 停用 |
| 開關處於位置 3，且機器軸數為 3 或更少 | `userSetLockState(true)` — 相同的視覺鎖定效果 |
| `probe_disconnected_`（收到 `Pn:O`） | 主動停用 Play 按鈕；探測啟動被封鎖，並提供錯誤提示 |
| 上述任一條件解除 | 元素重新啟用，並呼叫 `panel_component->updateFocusVisuals()` |

鎖定時，四個探測參數按鈕會收到 `LV_STATE_DISABLED`，其標籤不透明度降至 30%。位置標籤同樣會變暗。Back 按鈕（`isLockable = false`）一律保持可用。

---

## 元件互動示意圖

```mermaid
graph LR
    subgraph State["probeScreen 靜態狀態"]
        PM["probe_axis_values_map\n每個軸索引的 std::map"]
        ST["current_probe_state\nProbeState 列舉"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - Pn:O 閘門"]
    end

    subgraph LVGLObj["LVGL 物件"]
        BTN_AXE["btnAxe - 軸晶片"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns 0 至 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels 0 到 7"]
    end

    subgraph ChildComp["子元件"]
        PANEL_C["PanelComponent\n編碼器聚焦，4 個項目"]
        VBTN_C["VirtualButtonsComponent\n3 個按鈕"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b or stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - 邊框高亮"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - 開啟 inputScreen"| PARAM_BTN
```

---

## 關鍵設計決策

1. **各軸參數對照表永久保存** — `probe_axis_values_map` 在切換軸向時永不清空。預設值只會為新的項目插入（由 `map::find` 把關），因此在單一畫面工作階段中，任何使用者修改都能在軸向變更後保留。

2. **兩段式探測（先搜尋再進給）** — 以全進給速率進行的快速搜尋可迅速找到大致接觸點；再以 `feed_rate / 2` 從退回位置進行緩慢進給，以達成精確的重複性。這是 grblHAL / Grbl 控制器標準的探測做法。

3. **grblHAL 專用的 `Pn:O` 安全閘門** — `O` 引腳字元表示探測輸入為開路（未連接）。畫面會在 `on_pins_state_update` 中偵測到此情況，同時停用 Play 按鈕並拒絕 `startProbeSequence()`，避免 grblHAL 擴充引腳回報所特有的誤接觸或失控情況。

4. **探測期間不做動態記憶體配置** — GCode 指令字串是在堆疊配置的 `char cmd[128]` 緩衝區中組建。`probe_axis_values_map` 是唯一的堆積配置，且在建立時即填入，而非在探測序列本身進行期間。

5. **延遲建立 overlay 元件** — `FirmwareStatusComponent` 與 `ConnectionStatusComponent` 是在主畫面版面配置完成後，透過一次性 LVGL 計時器（`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`）建立，避免初始繪製期間 LVGL 任務負載過重。

6. **各群組獨立的座標節流時間戳記** — WPos 與 MPos 各有獨立的 `last_*_display_update_ms` 時間戳記。若共用同一個時間戳記，會造成其中一個群組通過閘門時讓另一個群組挨餓，因為兩個群組都是在同一個 LVGL tick 中由同一份 grblHAL 狀態回報所派送。

7. **軸向變更會中止進行中的探測** — 若在探測序列執行期間，硬體開關或觸控軸向選擇器變更了軸向，會立即呼叫 `stopProbeSequence()`（Feed Hold `!`），並轉換到 `FAILED` 狀態並顯示「軸向已變更」訊息。這可避免在錯誤的軸向上進行探測。

---

## a14 變更（與 FluidNC 探測畫面相同）

詳細內容請見 [fluidnc_module_probe.md](fluidnc_module_probe.md)；摘要如下：

- **參數儲存於 NVS**（`esp3d_<axis>_probe_params`、`"offset;max_travel;retract;feed_rate"`，僅可由此畫面編輯）。線性軸依工作單位各存一節（`mm;…;in;…`）；旋轉軸則為一般清單。`probe_axis_values_map` 現在只是其所載入單位之值的快取，當探測單位變更時會重新載入；編輯內容會寫入目前作用單位所屬的節。預設值：X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`、Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`、A/B/C `0;360;10;100`。
- **探測單位：** G20/G21，或當 `esp3d_jog_position_unit` 開啟時使用回報單位（`$13`）；旋轉軸永不使用英吋。當探測單位不是工作單位時，每一行都是 G91 並帶有單位字；探測成功後會還原從 `[GC:]` 讀取的工作單位與距離模式。數值最多 4 位小數；進給速率在 in/min 下為 1 位小數。
- **以使用者的進給速率退回**（`F[feed_rate]`），而非固定的 `F200`（在 G20 下等於 200 in/min）。
- **逾時涵蓋整個序列**（搜尋＋退回＋半速進給），× 1.5 + 5 秒，並限制在 10–300 秒（原為 120 秒）。
- **當機器處於不會自行回到 Idle 的穩定狀態時拒絕啟動**（STOP 後的 Hold、Alarm、Door、grblHAL Tool、錯誤）；已處於 Idle 的機器會立即啟動（數值直接讀取，ESP3DValues 僅在變更時通知）。
- **STOP** 會發送進給保持並呼叫 `requestResetBeforeResume()`：下一個 `~` 會變成 host purge ＋ 軟體重設，因此被取消的移動永不恢復（[cnc_grbl.md](cnc_grbl.md)、[cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。
- 位置按鈕徽章：所回報位置的單位與作用中的 WCS（每次開啟時以 `$G` 重新整理，因為 grbl / grblHAL 僅在連線時回報解析器狀態）。

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [grblhal_module](grblhal_module.md) | 上層模組 — 畫面集合、畫面路由器 |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | 換刀工作流程中探測畫面的主要呼叫者 |
| [grblhal_module_files](grblhal_module_files.md) | grblHAL 畫面集合中的同級畫面 |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | 作為 overlay 使用的 `ConnectionStatusComponent` |
| [grbl_module_probe](grbl_module_probe.md) | grbl 韌體的對等探測畫面 |
| [fluidnc_module_probe](fluidnc_module_probe.md) | FluidNC 韌體的對等探測畫面 |
| [cnc_shared](cnc_shared.md) | 共用的 `FirmwareStatusComponent`、jog 畫面、狀態畫面 |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` — 派送所有探測 GCode 指令 |
| [gcode_host](gcode_host.md) | 串流、流量控制、`ESP3DCommandType` 優先等級 |
| [ui_components](ui_components.md) | `PanelComponent`、`VirtualButtonsComponent` |
| [common_screens](common_screens.md) | 用於探測參數數值編輯的 `inputScreen` |
| [ui_core](ui_core.md) | `GenericScreen`、`UIManager`、`ThemeStyles` |
| [values](values.md) | `ESP3DValues` 可觀察儲存區 — 所有已訂閱的索引 |


## 設計文件（儲存庫）

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
