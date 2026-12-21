---
title: "grblHAL 模組 — 換刀畫面"
---

# grblHAL 模組 — 換刀畫面

## 簡介

`grblhal_module_change_tool` 模組為 grblHAL 韌體目標實作了**換刀畫面**。它為兩種不同的刀具管理操作提供了完整的使用者介面：

- **CHANGE 模式**（`T<n> M6`）：驅動完整的 grblHAL 手動換刀協定——讀取換刀模式（`$341`）、發送運動命令、等待韌體進入「TOOL」暫停狀態（由 grblHAL 處理程式自動確認）、選擇性使用對刀儀探測新刀具長度（`$TPW`、`$341` 模式 1-2），然後以循環啟動（`~`）恢復加工。
- **SET 模式**（`M61Q<n>`）：立即更新韌體的目前刀具暫存器而不產生任何運動，之後再選擇性提示使用者到探測畫面探測新刀具。

此畫面作為 [`grblhal_module`](grblhal_module.md) 的子畫面整合，可從主畫面透過標準畫面路由器（[`grblhal_module_screen_router`](grblhal_module_screen_router.md)）存取。

---

## 架構總覽

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[ToolChangeState 狀態機]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\n模式切換 + 目標刀具]
        CT_POS[位置顯示\nMPos / WPos X·Y·Z]
        CT_STATUS[狀態列 + Spinner]
        CT_PROBE_PROMPT[探測提示按鈕]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - 數字編輯器]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - Observable Store]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## grblHAL 手動換刀通訊協定

CHANGE 模式的實作忠實遵循 [grblHAL 手動換刀通訊協定](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol)：

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

此流程與 WebUI 共用（兩邊為同一份流程）：[`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md)。

### 自動 ack（grblHAL handler）

ack 屬於基礎設施，而非畫面操作。`ESP3DGCodeHandlerService::processStatus()` 每當在狀態回報中進入 Tool 狀態時就會傳送 `0xA3`，不論是哪裡發出的 M6（此畫面、主控台、巨集、工作、WebUI），即使換刀畫面未開啟也一樣。每次停留在 Tool 只傳一次 ack（`_tool_ack_sent`，任何其他狀態或重新連線時會清除）。只有在手持盒可以傳送時才會送出（`canSendNormalCommand()`：MPG ACTIVE，或 MPG 已停用）；PASSIVE 的手持盒不會傳送任何內容。這裡沒有歸屬權的概念：當機器處於 Tool 時開啟此畫面，無論換刀是由誰發起，流程都會在 `WAITING_USER` 繼續進行。

### 換刀模式（`$341`）

| `$341` | grblHAL 行為 | 畫面 |
|---|---|---|
| 0 | 一般手動換刀，不進行對刀 | 無 `$TPW` 按鈕 |
| 1 | `$TPW` 在目前位置進行探測 | `$TPW` 按鈕，提示 *手動移動到對刀儀上方* |
| 2 | `$TPW` 自行移動到 G59.3 | `$TPW` 按鈕 |
| 3 | 在程式循環啟動時於 G59.3 自動對刀 | 無 `$TPW` 按鈕，`COMPLETING` 期間由韌體探測 |
| 4 | 忽略 M6 | 拒絕 CHANGE（*請使用 M61Q*） |
| unknown | 3 秒內無回應，或發生錯誤 | 同 2 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` 會將 `fw_tool_change_mode` 設為 `"s"`，並傳送 `$341`；`$341=<n>` 的回應會設為 `"0"`..`"4"`，若在等待期間收到 `error:` 則設為 `"?"`。

> **重要**：grblHAL 使用標準的 `T<n> M6` 語法。此處**不會**使用僅供 FluidNC 的 `M6T<n>` 形式。FluidNC 的對應模組請見 [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md)。

---

## 換刀模式

```mermaid
graph LR
    subgraph 面板項目 0 - 模式切換
        SET["M61Q (SET mode)\nM61Q&lt;n&gt; - no motion\nUpdates firmware tool register only"]
        CHANGE["T&lt;n&gt; &gt; (CHANGE mode)\nT&lt;n&gt; M6 - full protocol\nPhysical tool swap required"]
    end
    SET <-->|編碼器按壓或 OK 按鈕| CHANGE
```

| 模式 | 已傳送的 GCode | 動作 | 通訊協定步驟 | 探測選項 |
|---|---|---|---|---|
| **SET**（`M61Q`） | `M61Q<n>` | 無 | 立即更新暫存器 | 是——透過探測提示導向至 [`probeScreen`](grblhal_module_probe.md) |
| **CHANGE**（`T<n> M6`） | `$341`，接著 `T<n> M6` | 是 | 完整通訊協定，自動回覆確認 | WAITING_USER 狀態期間使用內建的 `$TPW`（`$341` 1/2） |

---

## 狀態機

此畫面擁有一個單執行緒狀態機（`ToolChangeState`），完全由在 LVGL 執行緒（Core 1）上運作的韌體狀態回呼所驅動。

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : 按鈕1（CHANGE 模式）\nrequestModeThenStart() - 已傳送 $341
    IDLE --> SUCCESS : 按鈕1（SET 模式）\nexecuteSetCurrentTool() - 已傳送 M61Q

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3／未知／3 秒\nstartToolChange() - 已傳送 T&lt;n&gt; M6
    CHECKING_MODE --> FAILED : $341 = 4（忽略 M6）
    CHECKING_MODE --> CANCELLED : 按鈕1 取消（未傳送任何內容）

    MOVING_TO_CHANGE --> WAITING_USER : FW 狀態包含 "TOOL"\n（處理序已回應 0xA3）逾時取消
    MOVING_TO_CHANGE --> CANCELLED : 按鈕1 取消\nabortToolChange() - 軟體重置

    WAITING_USER --> PROBING : 按鈕0 探測（$341 1/2）\nsendToolProbe() - 已傳送 $TPW
    WAITING_USER --> COMPLETING : 按鈕1 完成\n已傳送 cycle start ~

    PROBING --> WAITING_USER : FW 回到 "TOOL"\n在觀察到動作之後
    PROBING --> CANCELLED : 按鈕1 取消

    COMPLETING --> SUCCESS : FW 狀態包含 "IDLE"\ncurrent_tool 已更新

    SUCCESS --> IDLE : Button1 再次 START
    FAILED --> IDLE : Button1 再次 START
    CANCELLED --> IDLE : Button1 再次 START

    MOVING_TO_CHANGE --> FAILED : ALARM 或 60 秒逾時
    WAITING_USER --> FAILED : ALARM
    PROBING --> FAILED : ALARM 或 60 秒逾時
    COMPLETING --> FAILED : ALARM 或 60 秒逾時
```

### 狀態說明

| 狀態 | 說明 |
|---|---|
| `IDLE` | 已就緒。面板與目標刀具選擇器皆可編輯。兩種模式均可使用。 |
| `CHECKING_MODE` | 已傳送 `$341`。等待回應（3 秒）後才送出 `T<n> M6`。可取消（尚未傳送任何內容給機器）。 |
| `MOVING_TO_CHANGE` | 已傳送 `T<n> M6`。等待韌體進入「TOOL」暫停狀態。60 秒逾時已啟用。可取消。 |
| `WAITING_USER` | 韌體處於「TOOL」狀態，並已由處理程序確認。使用者必須實際安裝新刀具。可使用 `$TPW`（測針，`$341` 為 1/2 或未定義時）與 `~`（完成）。提示文字依 `$341` 而定。無逾時——由使用者主導。 |
| `PROBING` | 已傳送 `$TPW`。等待刀具設定器的測針週期完成。偵測方式為韌體離開「TOOL」狀態後再次進入該狀態。60 秒逾時已啟用。 |
| `COMPLETING` | 已傳送週期起始字元 `~`。等待韌體回到「IDLE」。 |
| `SUCCESS` | 操作完成。`current_tool` 已更新為 `target_tool`。面板重新啟用。 |
| `FAILED` | 操作失敗（警報、逾時或相同刀具錯誤）。面板重新啟用以便重試。 |
| `CANCELLED` | 使用者中止。已發出軟重設，接著進行復原（請參閱*警報與錯誤復原*）：僅在處於 Idle 且刀具編號已變更時，才執行一次 `M61Q<previous_tool>`。 |

---

## 元件組成

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[lv_screen 根節點]
        CONTAINER[可旋轉容器]
        VBTN["VirtualButtonsComponent\n3 個硬體對應按鈕"]
    end

    subgraph 容器子元件
        HEADER["工具選擇列\nmode_btn + target_btn\n由 PanelComponent 管理"]
        POS["位置顯示\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 個即時標籤"]
        STATUS_BAR["狀態列\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n（覆疊層）"]
        CONN_OVL["ConnectionStatusComponent\n（覆疊層）"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### 面板項目

`PanelComponent` 在 Tool Selector Header 中管理兩個互動項目：

| 常數 | 面板角色 | 預設標籤 | 互動 |
|---|---|---|---|
| `ITEM_ID_MODE`（`panel_id_mode`） | 模式切換按鈕 | `M61Q` 或 `T<n> >` | 編碼器按下 → 立即切換 CHANGE ↔ SET |
| `ITEM_ID_TARGET`（`panel_id_target`） | 目標刀具按鈕 | `T<n>` | 編碼器滾動 → 遞增／遞減 · 按下 → 開啟數字 [`inputScreen`](common_screens.md)（範圍 0–255） |

編碼器導覽會在這兩個項目之間循環切換焦點。在 SET 模式下，模式按鈕標籤顯示為 `M61Q`；在 CHANGE 模式下則顯示為 `T<n> >`，其中 `<n>` 為 `current_tool`。

---

## 數值訂閱

此畫面在建立時訂閱下列 [`ESP3DValues`](values.md) 可觀察值，並在 `prepareForDestruction()` 中取消訂閱：

| 數值索引 | 回呼 | 用途 |
|---|---|---|
| `parser_state` | `on_parser_state_update` | 讀取 `T` 欄位以追蹤 `current_tool` 編號 |
| `firmware_status` | `on_firmware_status_update` | 主要狀態機驅動（TOOL / IDLE / ALARM / HOLD 轉換） |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | 更新 WPos 顯示（依群組節流） |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | 更新 MPos 顯示（依群組節流） |
| `server_status` | `on_connection_status_update` | 連線監控（記錄；覆疊層由 `ConnectionStatusComponent` 處理） |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | `CHECKING_MODE` 中的 `$341` 回覆（`"s"` 待處理、`"0"`..`"4"`、`"?"`） |

---

## 位置顯示節流

位置更新會以高頻率從韌體狀態輪詢傳來。兩層節流可防止過度的 LVGL 重繪，同時保證最終一致性。

```mermaid
flowchart TD
    CB["on_positions_update callback\n(one of 6 axis indices)"] --> WHICH{"WPos or MPos\ngroup?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|是| WP["wpos_update_pending = true\nreturn early"]
    WT -->|否| WU["Update all 3 WPos labels\nfrom values store\nlast_wpos_ms = now"]

    MT -->|是| MP["mpos_update_pending = true\nreturn early"]
    MT -->|否| MU["從 values store 更新全部 3 個 MPos 標籤\nlast_mpos_ms = now"]

    subgraph 清除計時器 - 300 ms 週期
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending 或\nmpos_pending？"}
        CHECK -->|是| SYNC["updatePositionDisplay\n從 store 更新全部 6 個標籤"]
        CHECK -->|否| NOOP["無操作"]
    end
```

**設計理由**：WPos 與 MPos 各自維護独立的時間戳記與各自的 pending 旗標，因為全部六個位置回呼都會在同一個 LVGL tick 中觸發（來自單一次韌體狀態回報）。若共用時間戳記，會讓後觸發的那一組永遠餵不到資料；若共用旗標，則會在其中一組通過 gate 而另一組仍在 pending 時就被清除。

---

## 虛擬按鈕對應

按鈕標籤與啟用狀態會根據 `current_state` 與韌體狀態動態變化。所有更新都透過 `updateVirtualButtons()` 進行。

| 狀態 | 按鈕 0（左） | 按鈕 1（中） | 按鈕 2（右） |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b`（僅在 fw=IDLE 且操作有效時啟用） | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` 取消 | — |
| `WAITING_USER` | `zero_b` $TPW 探測（僅限 `$341` 為 1/2 或未知時） | `play_b` 完成（~） | — |
| *等待探測決定* | 停用 | 停用 | 停用 |

在 CHANGE 模式下，當中間按鈕遇到 `current_tool == target_tool`（會變成沒有動作的換刀）時，以及在有取消／失敗復原尚待處理時，會額外被停用。

---

## 發出的 GCode 指令

所有指令都透過 `esp3dGcodeHandler` 路由（請參見 [`cnc_grblhal`](cnc_grblhal.md)）：

| 操作 | 指令 | `ESP3DCommandType` | 優先權 |
|---|---|---|---|
| 讀取換刀模式 | `$341`（`requestToolChangeModeRead()`） | `normal` | 預設 |
| 開始換刀 | `T<n> M6` | `normal` | 預設 |
| 確認暫停（grblHAL 處理程序，自動） | `0xA3`（`GRBLHAL_RT_TOOL_ACK`） | `realtime` | 高 |
| 對刀儀探測 | `$TPW` | `normal` | 預設 |
| 恢復加工 | `~`（`GRBL_RT_CYCLE_START`） | `realtime` | 高 |
| 中止／取消 | `0x18`（`GRBL_RT_SOFT_RESET`） | `realtime` | 高 |
| 設定刀具暫存器 | `M61Q<n>` | `normal` | 預設 |
| 復原：進入 Idle 後重新讀取刀具一次 | `$G` | `normal` | 預設 |
| 取消／逾時／警報後還原（僅在刀具已變更時） | `M61Q<previous_tool>` | `normal` | 預設 |

---

## 子畫面導覽

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: 點擊 target_btn
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool 已更新

    User->>CT: SET 模式 → Button1 START
    CT->>CT: executeSetCurrentTool() - 已傳送 M61Q
    CT->>CT: showProbePrompt(true)

    User->>CT: 提示中的 "Probe Tool" 按鈕
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() 對應至\nSUCCESS / FAILED / SUCCESS(cancelled)
```

當使用者在探測提示中點選「忽略」時，操作會維持為 `SUCCESS`（M61Q 已成功），且不會跳離畫面。

---

## 逾時處理

以下情況會建立 60 秒的 LVGL 計時器（`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`）：
- 送出 `T<n> M6` 時（`MOVING_TO_CHANGE` 狀態）
- 送出 `$TPW` 時（`PROBING` 狀態）
- 送出循環起始字元 `~` 時（`COMPLETING` 狀態）

在 `WAITING_USER` 狀態下不會執行逾時。另有獨立的 3 秒計時器（`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`）限制 `CHECKING_MODE`：逾時後模式視為未知，換刀程序仍會繼續進行。

60 秒計時器逾時時：`abortToolChange(FAILED, "Timeout", reset)` — 軟重設 `0x18`，立即顯示 `FAILED`，然後進行下節的復原程序。

以下情況會取消逾時計時器：
- 韌體到達「TOOL」狀態（`MOVING_TO_CHANGE` → `WAITING_USER` — 之後由使用者操作）。
- 韌體回到 `IDLE`（`COMPLETING` → `SUCCESS`）。
- `$TPW` 探測完成（`PROBING` → `WAITING_USER`）。
- 使用者取消，或收到 ALARM（`abortToolChange()`）。

---

## 警報與錯誤復原

取消、逾時與警報共用同一套復原規則（共識 §2）：`abortToolChange()` 會送出軟重設（警報時不送出：機台已經停止）並設定 `recovery_pending`。當機台處於 ALARM 時，畫面會顯示 *Alarm: unlock required ($X)*，且**不會**送出 `M61Q`（G-code 已鎖定 → 錯誤 9）。回到 Idle 後，`startRecoveryRead()` 會送出 `$G`，而 `recovery_timer_cb` 會在 1 秒後讀取解析器狀態（`TOOL_CHANGE_RECOVERY_READ_MS`；數值僅在變化時通知）：只有當韌體刀號不同時，才會送出 `M61Q<previous_tool>`。若換刀程序不是在此畫面啟動的（`previous_tool_valid` 為 false：從 Tool 狀態恢復），則不會進行回復。若復原程序因離開畫面而中斷，則在該畫面再次開啟且機台處於 Idle 時會繼續執行。

```mermaid
flowchart TD
    ALARM["FW 狀態包含 'ALARM'"] --> ACTIVE{"Current state is\nan active operation?"}
    ACTIVE -->|是| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\nno M61Q while in Alarm"]
    ACTIVE -->|否，已可編輯| IGNORE["狀態無變化"]
    UNLOCK --> IDLE_R["韌體回到 IDLE ($X)"]
    IDLE_R --> GQ["已送出 $G，1 秒後讀取解析器狀態"]
    GQ --> CHG{"Tool number !=\nprevious_tool?"}
    CHG -->|是| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|否| NOP["無指令"]

    HOLD_TO_IDLE["先前狀態：HOLD / TOOL / error\n新狀態：IDLE"] --> CANCELLED_FAILED{"狀態為 CANCELLED\n或 FAILED？"}
    CANCELLED_FAILED -->|是| SAME{"CHANGE 模式且\n目前值 == 目標值？"}
    SAME -->|是| FAIL2["FAILED - 相同刀具錯誤"]
    SAME -->|否| IDLE_STATE["IDLE - 準備就緒"]
    CANCELLED_FAILED -->|否| IDLE_STATE
```

---

## 螢幕生命週期

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["若已存在執行個體則加以清理"]
    C --> D["重設過渡狀態＋清理狀態旗標"]
    D --> E["從 parser_state 讀取 current_tool"]
    E --> F["若為重新進入則還原 saved_target_tool"]
    F --> G["GenericScreen construction\n3 virtual button configs"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 items"]
    H --> I["createPositionDisplay()\n6 axis labels"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent（std::nothrow）"]
    K --> L["ConnectionStatusComponent（std::nothrow）"]
    L --> M["啟動 position_flush_timer"]
    M --> N["訂閱 9 個數值索引"]
    N --> O["以數值儲存區的資料初始化位置顯示"]
    O --> P["setToolChangeState() - 判斷初始狀態"]
    P --> Q["handleProbeScreenReturn() 若為返回時"]
    Q --> R["螢幕運行中 - 事件迴圈"]

    R --> S{"使用者或韌體事件"}
    S --> R

    R --> T["觸發返回或轉換"]
    T --> U["prepareForDestruction()\n取消所有訂閱 · 刪除計時器 · 重設指標"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\n刪除元件 · 刪除 screen_instance"]
```

### 初始狀態判定

在 `create()` 時，初始的 `ToolChangeState` 依以下方式判定：

| 韌體狀態 | 條件 | 初始狀態 | 訊息 |
|---|---|---|---|
| 包含 `"TOOL"` | 任何 | `WAITING_USER` | 待處理的 grblHAL 換刀（已由 handler 確認），無論由誰啟動都會續做；`$341` = 最後讀取值 |
| 非 `"IDLE"` 或無法取得 | 任何 | `FAILED` | 韌體忙碌或已中斷連線 |
| `"IDLE"` | CHANGE 模式且 `current_tool == target_tool` | `FAILED` | 相同刀具錯誤 |
| `"IDLE"` | 其他情況 | `IDLE` | 就緒 |

### 生命週期防護

| 防護 | 目的 |
|---|---|
| `is_prepared_for_destruction` | 防止 `prepareForDestruction()` 被重複呼叫 |
| `cleanup_executed` | 防止清理計時器重複執行 |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` 巨集 | 在函式進入時以原子方式設定兩個旗標 |
| 所有 `new` 都使用 `std::nothrow` | 配置失敗時平順降級 — LVGL 環境中不會出現未捕捉的例外 |
| 空值與 `lv_obj_is_valid()` 檢查 | 在部分建構後或 `prepareForDestruction()` 之後仍安全 |

---

## 重新進入時的狀態保存

此畫面使用 static-local 變數，在導覽至子畫面（輸入編輯器或探測畫面）並返回時保存情境：

| 變數 | 是否保存 | 何時清除 |
|---|---|---|
| `saved_target_tool` | 是 — 於 `prepareForDestruction()` 中設定 | 成功完成，或一般 IDLE 還原 |
| `current_tool` | 是 — static | 由 `on_parser_state_update` 即時更新 |
| `previous_tool` | 是 — static | 每次呼叫 `startToolChange()` 時覆寫（`previous_tool_valid` = true，直到成功／恢復結束） |
| `recovery_pending` | 是 — static | 由 `abortToolChange()` 設定，進入 Idle 後消耗一次（`startRecoveryRead()`） |
| `returning_from_probe` | 是 — static | 於 `handleProbeScreenReturn()` 中清除 |
| `current_mode` | 是 — static | 從不清除；跨工作階段持續保存 |
| `last_firmware_state` | 是 — static | 每次呼叫 `on_firmware_status_update` 時更新 |
| `first_init`（local static） | 僅一次 | 從不 — 控制首次的目标預設值 |

---

## 相依性摘要

| 模組／元件 | 角色 | 參考 |
|---|---|---|
| `GenericScreen` | 基礎畫面、容器、虛擬按鈕基礎設施 | [ui_core](ui_core.md) |
| `PanelComponent` | 模式切換與目標刀具選擇器，含編碼器導覽 | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | 容器上方的韌體狀態覆層 | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | 連線狀態覆層 | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | SET 模式後選擇性的刀長探測 | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | 目標刀號的數字編輯器（0–255） | [common_screens](common_screens.md) |
| `ESP3DValues` | 可觀察的儲存區：`firmware_status`、`parser_state`、位置 | [values](values.md) |
| `esp3dGcodeHandler` | 將所有 GCode 與即時命令傳送至韌體 | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | 所有使用者可見的字串 | [translations](translations.md) |
| `esp3d_screen_type.cpp` | 建立此畫面的 `createScreen()` 路由器 | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## 檔案參考

| 檔案 | 說明 |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | 完整實作 — `changeToolScreen` 名稱空間 |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | 公開 API：`changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | 畫面路由器：將 `ESP3DScreenType::change_tool` 對應到 `changeToolScreen::create()` |

---

## 平行實作

換刀畫面存在於全部三種 CNC 韌體目標中。grblHAL 版本的差異在於 grblHAL 專屬的 `0xA3` 即時確認命令（由 handler 傳送）、`$341` 模式讀取，以及 `$TPW` 對刀儀探測整合：

| 目標 | 模組 | 主要差異 |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *（本文）* | `$341` + `T<n> M6` + 自動 0xA3 確認 + 選擇性 `$TPW` + `~` 續做 |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | 結構相同；即時常數不同 |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | `M6T<n>` 語法；狀態偵測邏輯不同 |


## a14 變更

- **流程與 WebUI 對齊（2026-11-14，修正）。** 在 grblHAL handler 中自動送出 `0xA3` 確認（移除手動 Ack 步驟與 `WAITING_ACK`）、每次 Start 時讀取 `$341`（`CHECKING_MODE`：模式 4 拒絕、模式 0/3 隱藏 `$TPW`、依模式給出提示）、取消／逾時／警報恢復（軟重設、回報 Alarm、重新讀取 `$G`、條件式 `M61Q`）、無歸屬概念（Tool 中的換刀無論由誰啟動都會續做）。未經硬體測試：`tests/grblhal_test_plan.md` §4。
- **使用者操作期間不計時。** 當畫面等待使用者更換刀具（`WAITING_USER`）時不會執行逾時；當流程繼續時會重新起算 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）。
- **錯誤顯示。** 錯誤會在訊息下方顯示警告圖示（錯誤色彩）；訊息具有固定寬度並會捲動，而非撐到邊緣。錯誤值以不區分大小寫的方式比對（`ERROR:<code>` / `Error:…`）。
- **從換刀進行探測。**「使用者停止探測」與「未探測就退出」的回報方式與「Ignore」相同：M61Q 已成功，沒有取消任何動作。由此開啟的探測畫面會量測 Z 並顯示提示，而非 `Idle`。
- **靜音防護。** `SoundMuteGuard`（RAII）會在 `create()` 的每條離開路徑（正常返回、提前返回、例外）還原儲存的靜音狀態，因此蜂鳴器不會一直靜音到重新開機。
- 在 MPos / WPos 標題後方加上小的 `mm` / `in` 單位（所回報位置的單位）。

UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)。

---

## 設計文件（儲存庫）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
