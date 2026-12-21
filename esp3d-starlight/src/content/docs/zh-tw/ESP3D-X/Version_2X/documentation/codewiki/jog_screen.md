---
title: "Jog 畫面"
---

# Jog 畫面

## 簡介

Jog 畫面（`main/display/cnc/screens/jog_screen.cpp`，namespace `jogScreen`）是主要的 CNC 手動運動控制介面。它提供即時軸位置顯示、段距式與連續式 jog、回原點（homing），以及工作座標清零 —— 全部由一個旋轉編碼器、一個 4 位置硬體開關（或觸控）與三個虛擬按鈕來驅動。

此畫面在所有支援的 CNC 韌體目標（FluidNC、grbl、grblHAL）之間共用。它位於 `cnc_shared` 模組群組中，可從主畫面進入。按下 Back 時會返回 `ESP3DScreenType::main`。

---

## 架構總覽

```mermaid
graph TD
    subgraph "UI 框架"
        UIManager["UIManager<br/>（畫面生命週期、主題、鎖定）"]
        GenericScreen["GenericScreen<br/>（LVGL 畫面＋容器）"]
        PanelComponent["PanelComponent<br/>（由編碼器驅動的項目清單）"]
        VirtualButtons["VirtualButtonsComponent<br/>（3 個底部按鈕）"]
        FirmwareStatus["FirmwareStatusComponent<br/>（右上角狀態列）"]
        ConnectionStatus["ConnectionStatusComponent<br/>（左上角傳輸圖示）"]
    end

    subgraph "jogScreen 命名空間"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["AxisValues map<br/>（各軸的步距／進給速率）"]
    end

    subgraph "核心服務"
        ESP3DValues["ESP3DValues<br/>（可觀察系統）"]
        ESP3DSettings["ESP3DSettings<br/>（NVS 設定）"]
        GCodeHost["ESP3DGCodeHostService<br/>（gcode 處理流程）"]
        GCodeHandler["esp3dGcodeHandler<br/>（傳送 gcode）"]
        Translation["ESP3DTranslationService"]
    end

    subgraph "輸入硬體"
        Switch["4 段開關<br/>（軸選擇／鎖定）"]
        Encoder["旋轉編碼器"]
        Touch["觸控／虛擬按鈕"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## 畫面佈局

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### UI 元素

| 元素 | LVGL 物件 | 說明 |
|---|---|---|
| 軸向標籤 | `btnAxe` + `axe_label` | 顯示目前的軸向字母（X/Y/Z/A/B/C）或鎖定圖示；可點擊以切換軸向（僅觸控）或切換延伸軸（硬體開關 + >4 軸） |
| 位置按鈕 | `position_btn` | 內含 WPos 大字標籤與 MPos 小字標籤；同時也是 `jog` 面板項目。a14：右上角為單位徽章（回報位置的 `mm` / `in`，旋轉軸為度），右下角為作用中的 WCS 徽章（`G54`…，未知時為 `---`）；按鈕會為這些徽章而加寬，並在顯示自訂編輯按鈕時滑動 |
| 步進按鈕 | `step_btn` | 循環切換預設步進值 + Custom 插槽；即 `step` 面板項目 |
| 進給按鈕 | `feedrate_btn` | 循環切換預設進給速率 + Custom 插槽；即 `feedrate` 面板項目 |
| 規劃器列 | `planner_progress_bar` | 以顏色區分的列，顯示規劃器緩衝區的剩餘空間（綠／黃／紅） |
| 腳位指示 | `pins_labels[0..5]` | X/Y/Z（線性列）與 A/B/C（旋轉列）的方形標籤；除非該腳位作用中，否則隱藏 |
| 單軸歸零按鈕 | `home_btn` | 對目前單一軸執行歸零（`$H{axis}`）；停用單軸歸零時隱藏 |
| 全部歸零按鈕 | `home_all_btn` | 對所有軸執行歸零（`$H`）；沒有任何軸具歸零循環時隱藏 |
| 清零按鈕 | `zero_btn` | 以 `G10 L20 P0 {axis}0`（a14，先前為 `G92`）將目前軸的 WPos 清零：歸零值設在作用中的 WCS 中，並由控制器儲存；`G92` 則是加到每個 WCS 上的暫時偏移，在 grbl 上斷電後即遺失。與探測器畫面、FluidDial 及 ESP3D-WebUI 相同 |
| WCS 按鈕（a14） | — | 每次按下會啟用下一個工作座標系（G54 → G59 → G54），與 Home / Zero 一樣一次送出。其文字為下一次按下將送出的 WCS；除非處於 idle、已連線、已解鎖且沒有工作正在執行（`gcStateScreen::canChangeModalState()`），否則為停用狀態；已送出但 `[GC:]` 尚未回報的 WCS，可讓快速按下第二次時由其繼續 |
| 停止點動按鈕（a14） | — | 當機器狀態為 Jog 或 Home 時，取代 Home / Home All / WCS / Zero（即使鎖定時也會顯示）。在 Jog：清除已排入佇列的 jog 行，然後送出單一即時命令 `0x85`。在 Home：軟重設（歸零會忽略 jog 取消與進給暫停），序列與狀態畫面的 STOP 相同；此時圖示為停止 |
| 編輯指示 | `edit_btn` | 小型編輯符號；在編輯模式下位於 Custom 插槽時，會出現在 Step 或 Feedrate 上方；點擊或按下 OK 會啟動數字輸入 |
| 虛擬按鈕 | `VirtualButtonsComponent` | 3 個按鈕，其意義會隨 `JogUIMode` 而改變 |

---

## 點動 UI 模式

中央虛擬按鈕（Button 1）每次放開時會循環切換三種模式。該模式決定左側（Button 0）與右側（Button 2）虛擬按鈕的功能。

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : 按鈕 1 放開\n或在 Jog 項目上按下 OK
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : 按鈕 1 放開
    JOG_CONTINUOUS --> NAVIGATION : 按鈕 1 放開

    NAVIGATION --> NAVIGATION : Back 放開 → 返回主畫面

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 按下 = Jog-\nBtn2 按下 = Jog+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 長按 = 連續 Jog-\nBtn2 長按 = 連續 Jog+\nBtn0/2 放開 = 停止 Jog
```

### 模式對應

| 模式 | 按鈕 0 | 按鈕 1（中央） | 按鈕 2 |
|---|---|---|---|
| **NAVIGATION** | OK — 切換編碼器編輯模式；或當 jog 項目取得焦點時進入 jog 模式 | 模式循環 | 返回 |
| **JOG_SEQUENTIAL** | Jog −（按下時單步移動） | 模式循環 | Jog +（按下時單步移動） |
| **JOG_CONTINUOUS** | Jog −（長按時移動較大距離；放開時停止） | 模式循環 | Jog +（長按時移動較大距離；放開時停止） |

> **LVGL 限制**：按鈕的按下／放開回呼函式在 LVGL 任務中於 Core 1 上執行。`startContinuousJog()` 與 `stopContinuousJog()` 會透過 `esp3dGcodeHandler` 發送 GCode，絕不可阻塞 LVGL 執行緒。執行緒模型請參見 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 軸管理

### 軸數量與選擇

此畫面支援 3 到 6 個軸。4 段式硬體開關（位置 0–3）可選擇目前作用中的軸。位置 3 相當特殊：

- **`axis_count <= 3`**：位置 3 = **鎖定狀態** — 切換使用者鎖定；軸切換晶片會顯示鎖定圖示。
- **`axis_count = 4`**：位置 3 = 第 4 個實際軸（A，或當 grblHAL 的 `$376` 重新命名時為 U）。
- **`axis_count >= 5`**：位置 3 = 延伸軸槽，可透過點擊軸切換晶片在 A/B/C 之間循環。

```mermaid
graph LR
    SW0["開關位置 0"] --> X["軸 X（idx 0）"]
    SW1["開關位置 1"] --> Y["軸 Y（idx 1）"]
    SW2["開關位置 2"] --> Z["軸 Z（idx 2）"]
    SW3["開關位置 3"] -->|"axis_count ≤ 3"| LOCK["使用者鎖定切換"]
    SW3 -->|"axis_count = 4"| A4["軸 A（idx 3）"]
    SW3 -->|"axis_count ≥ 5"| EXT["外部插槽 - 透過晶片抽頭循環 A→B→C"]
```

> **僅供觸控操作的開發板**（`!ESP3D_HARDWARE_SWITCH_FEATURE`）：點擊軸向標籤會依序循環切換所有實際軸（X→Y→Z→A→B→C→X）。鎖定位置不納入觸控循環。

### 軸向名稱

`axisLetter(real_idx)` 會從數值系統讀取 `ESP3DValuesIndex::axis_names`。當 `$376` 重新命名軸向時（例如 `"XYZUVW"`），grblHAL 會填入此字串。FluidNC 與標準 grbl 則會退回使用 `"XYZABC"`。顯示用的軸向標籤與 jog GCode 命令字母都使用相同來源，因此字母一律與韌體保持一致。

---

## 步進與進給率管理

### AxisValues 結構體

每個實際軸（索引 0–5）在 `axis_values_map` 中都有一個 `AxisValues` 項目：

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### 設定來源

| 軸 | 步進預設值（字串） | 進給速率預設值（字串） | 已儲存的步進 idx（byte） | 已儲存的進給速率 idx（byte） |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

預設字串以分號分隔。自 a14 起，線性軸的清單每個工作單位各佔一節（`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`），畫面會直接採用目前 jog 單位所屬的那一節，不做任何轉換（請參見 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）；旋轉軸則使用以度為單位的純清單。當 jog 單位變更時會重新載入這些清單（索引會從其儲存的設定還原，然後再予以夾限）。所選的索引 byte 會在每一次編碼器步進時寫入 NVS 保存。索引在載入時會經過驗證，若超出範圍則重設為 0，如此可乾淨地處理韌體升級時預設清單的變更。除非 `axis_count` 改變，否則 `axis_values_map` 在畫面切換之間不會被清空，以便在使用者返回 jog 畫面時保留其選取的索引。

### 自訂插槽

cycler 在預設值之外還包含一個額外插槽（index == `step_values.size()`）。當其被選取時：

- 編輯指示器（`EDIT`）會出現在目前作用的 Step 或 Feedrate 按鈕上方。
- 按下 OK，或點擊該指示器，會開啟 [input_screen.md](physical_input.md) 以進行浮點數輸入。
- 輸入的值會存放在 `custom_step_value` / `custom_feedrate_value` — **僅限本次工作階段，永不寫入 NVS**。
- 若尚未輸入任何值，則以第一個預設值作為實際的 jog 值，使工具機永遠不會收到空白的命令字串。

**Jog 單位（a14）：** 對於線性軸，使用工作單位 G20/G21（`current_unit`），或當 `esp3d_jog_position_unit` 開啟時使用回報單位（`$13` / `report_inches`、`report_unit`）（每次建立畫面時讀取；設定畫面在返回時會重新建立 jog 畫面）。旋轉軸一律使用度／度每分鐘。變更工作單位（或在位置單位模式下變更回報單位）會重新載入清單與標籤，因此顯示的單位一律與韌體所套用的相符（否則會造成 25.4 倍的錯誤）。

---

## Jog 命令產生

### 單一步進 Jog（`executeJog`）

組建並傳送：
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]`（`jogUnitWord()`，在 `$J` 中為非模態）：旋轉軸 → 一律為 `G21`（角度永遠不會被縮放，而在將所有軸都視為線性軸的韌體上，模態的 G20 可能會將其縮放）；線性軸 → 經典模式下不附加（沿用模態的 G20/G21），在位置單位模式下則附加回報單位字。

發送之前，會先將規劃器緩衝區（`ESP3DValuesIndex::buffer_blocks`）與 `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5` 進行比較。若可用區塊數低於或等於此門檻，指令會被靜默丟棄，以避免韌體的運動規劃器溢位。

### 連續點動（`startContinuousJog` / `stopContinuousJog`）

發送單一一個 `$J=G91`，並給予極大的距離，讓機器持續點動，直到被明確取消為止：

```mermaid
sequenceDiagram
    participant User as 使用者（長按按鈕）
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as CNC 韌體
    participant Stop as stopContinuousJog()

    User->>CB: 按鈕按下
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL（即時，高優先權）
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: 連續移動

    User->>CB: 按鈕放開
    CB->>Stop: stopContinuousJog()
    alt 持續時間 >= 1000 ms
        Stop->>GCH: GRBL_RT_JOG_CANCEL（即時，高優先權）
        Stop->>Stop: purgeByRequestId()
    else 持續時間 < 1000 ms
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL（即時、一般）
    end
    GCH->>FW: 停止運動
```

發送大距離指令前的 20 ms 延遲，可讓韌體有時間處理啟動前的取消動作並清空其內部緩衝區。

---

## 位置顯示

```mermaid
sequenceDiagram
    participant FW as CNC 韌體
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as 每組限流 250ms
    participant Label as LVGL 標籤
    participant Timer as position_flush_timer 300ms

    FW->>Val: 狀態回報 WPos 與 MPos
    Val->>CB: 回呼 WPos 群組或 MPos 群組
    CB->>Gate: 檢查此群組的已流逝時間
    alt 在 250 ms 視窗內
        Gate-->>CB: 丟棄並設定暫存旗標
        Timer->>Label: updatePositionDisplay 同步儲存值
    else 超出範圍
        Gate-->>CB: 通過並清除待處理旗標
        CB->>Label: lv_label_set_text
    end
```

**WPos**（工作座標位置）驅動大標籤。**MPos**（機械座標位置）驅動 `MPos:...` 小標籤。兩者擁有**各自獨立**的 250 ms 時間戳記與 pending 旗標，因為 `handle()` 會在同一個 LVGL tick 中，從單一次狀態回報派送所有位置回呼——若共用時間戳記，每當第一組通過時就會節流第二組的更新。

300 ms 的 flush 計時器持續執行，且只在其中一個 pending 旗標被設定時才呼叫 `updatePositionDisplay()`。這可確保即使運動已停止、不再有後續狀態回報送達，顯示值仍會收斂到正確的數值。

---

## Planner 緩衝區列

此列將可用的緩衝區塊對應為 0–100 %。顏色門檻由 `planner_buffer_max_size` 計算而來（建立時從 `ESP3DValuesIndex::planner_blocks` 讀取）：

| 可用區塊數 | 列顏色 | Design token |
|---|---|---|
| 0 – 5 | 紅色 | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | 黃色 | `ESP3D_ACCENT_ACTION_COLOR` |
| 高於黃色門檻 | 綠色 | `ESP3D_ACCENT_SELECT_COLOR` |

紅色門檻固定為 5，以符合 `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD`。黃色／綠色的分界線將剩餘範圍均分，因此無論韌體的 planner 大小為何，此列在視覺上都呈等比例。

---

## 鎖定系統

此畫面參與由 `UIManager` 管理的兩個獨立鎖定維度：

| 鎖定類型 | 觸發條件 | UIManager 呼叫 | 視覺效果 |
|---|---|---|---|
| **使用者鎖定** | 當 `axis_count <= 3` 時切換到位置 3 | `userSetLockState(true/false)` | 軸標籤上顯示鎖定圖示；鎖定嗶聲 |
| **系統鎖定** | `server_status != "C"` 或 `canSendData() == false` | `systemSetLockState(true/false)` | 所有 jog／home／zero 皆停用；標籤變暗 |

兩者會在 `ui_manager.getLockState()` 中合併。鎖定時：
- 所有互動式按鈕在視覺上停用（`LV_STATE_DISABLED`）。
- 位置標籤使用 `text_disabled` 不透明度 token 變暗。
- jog 指令路徑在送出前即中止。
- `updateAxisDisplay()` 在任何 LVGL 呼叫之前先套用變化偵測，以避免每次狀態回報都進行多餘的工作。

`on_connection_status_update` 會透過 `axis_refresh_timer` 排程一個延遲 1 秒的 `updateAxisDisplay()`，以彙整連續的快速狀態變化，並避免重連期間 LVGL 執行緒飽和。

---

## 歸零按鈕

能見度會在每次呼叫 `updateAxisDisplay()` 時，使用三個從 `ESP3DValues` 讀取的輔助函式來評估：

| 輔助函式 | 讀取的 Values index | 回傳 true 的時機 |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | 值為 `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | 值為 `"1"` |
| `anyAxisCanHome()` | 透過 `canHomeAxis` 走訪所有作用中的軸 | 至少有一個軸回傳 true |

按鈕版面會動態調整以符合可見的組合：

自 a14 起，底列放置 1 到 4 個按鈕，由左至右依序為 Home、Home All、WCS、Zero（Zero 保留其右側位置）：1 個＝置中，2 個＝左／右，3 個＝左／中／右，4 個＝將可用寬度均分為 5 個等距間隔（含邊緣：在 240 px 寬的區域中，槽位邊距無法容納 4 個按鈕）。按鈕尺寸依解析度定義，僅在預設值放不下 4 個按鈕時才調整（`res_320_240`：45 px）。`updateBottomButtons()` 有自己的變化偵測，因此會在每次可能改變它們的更新時呼叫：歸零能力（`$/axes/*/homing/*` 在連線後數秒才送達，可能晚於畫面建立）以及機械狀態。在 jog 或歸零期間只顯示 Stop Jog（置中）。

---

## 手輪 Jog（a14）

在 jog 項目作用中時旋轉硬體編碼器（[handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）：

- LVGL 的編碼器事件只是**許可閘門**（`handwheelOnGateEvent`）：畫面為 wakes 狀態、jog 項目作用中、模式允許。實際移動的段數（detent）是從編碼器驅動程式讀取的（每 10 ms 取樣絕對位置，不會遺漏，請見 [physical_input.md](physical_input.md)）。
- **靈敏度 0**（傳統模式，`esp3d_jog_wheel_sensitivity`，於進入畫面時讀取）：每批送出一個 `$J`，距離＝段數 × step，以所選的進給速率執行。即使機械跟不上，每個段數都會保留，且停止轉動手輪不會取消任何動作：1 段數＝1 個完整 step。
- **靈敏度 1–100：** 進給速率跟隨手輪（手輪速度 × step，上限為所選的進給速率）；超過某個速度門檻（在靈敏度 1 與 100 之間以對數內插，並具遲滯與確認機制；2026-10-19 校準：慢速 10–20、正常 20–80、快速 290–700 段數／秒）時，一個段數值等於軸清單中的下一個 step；距離會上限至機械能跟隨的範圍（estimated backlog），超出部分的段數則被捨棄。不會有任何動作留在佇列中，因此停止轉動手輪即可停止軸，無需取消 jog。
- **反向**（任何靈敏度）：送出 jog 取消 `0x85` 並清空已佇列的 jog 行，然後相反方向的批次在後續 tick 送出（控制器需要約 20 ms 來處理取消動作，`deferredJogSendCb`）。反向被視為緊急反射行為（2026-10-14 的實場回報）。
- 當下無法送出的段數（planner 緩衝區已滿、剛送出取消指令）會被保留，並在閘門仍作用時於下一個 tick 重試。

## 其他 a14 變更

- **Planner 列：** 分母（`planner_blocks`）會在每次更新時重新同步，因為它可能在畫面建立之後才送達；未知最大值會顯示中性的 select 顏色而非紅色。
- 在 `unsubscribe()` 之後送達的更新會被忽略（與 `on_axis_count_update` 相同的防護）。
- 初始焦點會以 `setFocusedItem(id, true)` 還原（建立時不發嗶聲）。
- WCS 徽章在每次開啟時重新整理（grbl／grblHAL 只在連線時回報解析器狀態；連線後會重新送出 `$G`）。

---

## 面板元件整合

`PanelComponent` 管理三個可由編碼器瀏覽的項目。完整的 `PanelComponent` 契約請見 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

| 項目 | LVGL 物件 | 面板模式互動 | 編碼器動作 |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING（OK） | 循環切換 step 預設值（±1 槽，循環至 Custom） |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING（OK） | 循環切換進給速率預設值（±1 槽，循環至 Custom） |
| `jog_item_id` | `position_btn` | 取得焦點時一律為 EDITING | 沿編碼器方向執行單次 jog |

`onPanelEvent()` 統一回呼會處理所有面板事件，並套用自動模式切換：

- 在 **NAVIGATION** 中聚焦 `jog_item_id` → 自動切換為 **JOG_SEQUENTIAL**。
- 在 **JOG_SEQUENTIAL** 中聚焦 `step_item_id` 或 `feedrate_item_id` → 自動切換回 **NAVIGATION**。
- `suppress_focus_event_` 可防止程式化轉換期間的再進入。

> **僅觸控的板子**（`!ESP3D_HARDWARE_ENCODER_FEATURE`）：當面板項目作用時會模擬編碼器。`setEncoderEmulation(true)` 會將按鈕 1 對應為 CW step、按鈕 2 對應為 CCW step，並相應地交換圖示。完整的模擬架構請見 [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md)。

---

## 事件訂閱

```mermaid
graph LR
    subgraph "ESP3DValues 訂閱在畫面存活期間保持作用中"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar 數值＋顏色"]
    V4 --> A4["UIManager system lock\naxis_refresh_timer"]
    V5 --> A5["position_big_label (WPos)"]
    V6 --> A6["position_small_label (MPos)"]
```

所有訂閱都會在 `prepareForDestruction()` 中清除。每個回呼函式在進入時都會以 `jog_screen_obj_instance->isValid()` 進行防護，避免取消訂閱後的資料遞送（`unsubscribe()` 返回後，仍可能送達已排入佇列的值快照）。

---

## 螢幕生命週期

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as jogScreen 建立
    participant Phase1 as LVGL 計時器階段 1
    participant Phase2 as LVGL 計時器階段 2
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton、createPositionButton、createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy CB
    JogCreate->>Phase1: lv_timer_create 延遲執行

    Phase1-->>Screen: FirmwareStatusComponent、ConnectionStatusComponent、步進／進給速率按鈕、規劃器列
    Phase1->>Phase2: lv_timer_create 延遲執行

    Phase2-->>Screen: 歸零／編輯按鈕、setupPanelItems、setupEventCallbacks、setupSubscriptions、updateAxisDisplay

    Note over Screen: 畫面完全可互動

    Caller->>JogCreate: 返回按鈕已釋放
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: 取消所有訂閱、刪除元件、移除回呼
    Screen-->>Screen: LVGL 的 LV_EVENT_DELETE 觸發 onScreenDestroy
    Screen-->>Screen: 刪除 jog_screen_obj_instance、從 UIManager 取消註冊
```

建立過程被拆分成兩個延遲的 LVGL 計時器階段（每個階段之間間隔 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`），以符合時間預算，並避免在初始化尖峰期間餓死其他 LVGL 任務。

焦點與編輯狀態（`last_focused_item_id`、`last_focused_was_editing`）可以在畫面切換後保留。從自訂數值輸入畫面返回時，會完整還原先前作用中的面板項目及其編輯模式，與切換前的狀態完全相同。

---

## 資料流程摘要

```mermaid
flowchart TD
    FW["CNC Firmware\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues 可觀察物件"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|已解析的狀態回報| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "jog_screen 回呼"
        CB1["on_connection_status_update - 系統鎖定"]
        CB2["on_axis_count_update - 重新初始化軸值"]
        CB3["on_positions_update - WPos/MPos 標籤節流更新"]
        CB4["on_planner_buffer_update - 進度條"]
        CB5["on_pins_state_update - 引腳指示燈"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|由 canHomeAxis 按需讀取| HBTNupdate["原點按鈕可見性"]

    subgraph "使用者輸入"
        SW["硬體開關 - switch_event_cb"]
        ENC["編碼器 - encoder_event_handler"]
        BTN["虛擬按鈕 - onButton0/1/2 按下/放開"]
        TOUCH["觸控軸按鈕 - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|ON_CHANGE 步驟| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE 進給速率| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE 點動| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL Btn0/2 按下| executeJog
    MODE -->|JOG_CONTINUOUS Btn0/2 按下－放開| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## 關鍵常數與閾值

| 常數 | 數值 | 用途 |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | 發送 jog 命令前，planner 中必須保留的最小空閒區塊數 |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | 連續線性（X/Y/Z）jog 所發送的距離 |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | 連續旋轉（A/B/C）jog 所發送的距離 |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | 更新 WPos/MPos 標籤時，每組的節流間隔 |
| `position_flush_timer` 週期 | 300 ms | 運動停止後，在節流更新之後同步標籤的計時器 |
| 連續 jog 停止策略閾值 | 1 000 ms | 超過此長度時，優先採用即時取消而非清空佇列 |

---

## 相關文件

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 整體的畫面式 UI 架構、`GenericScreen`、`UIManager` 與 LVGL 執行緒模型
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — `cleanup_timer_cb` 與 `transition_timer_cb` 所使用的計時器安全轉場模式
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — 硬體編碼器、4 段開關與虛擬按鈕子系統
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) — 僅供觸控面板的編碼器模擬（Button 1/2 重新對應為 CW/CCW 步進）
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — GCode 管線、`purgeByRequestId`，以及 jog 與取消命令所使用的優先權系統
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — 進度列所引用的 planner 緩衝區流量控制
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — 本畫面各處使用的 `ThemeStyles`、`applyButtonDefaultStyle` 與色彩 token 常數


## 設計文件（儲存庫）

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
