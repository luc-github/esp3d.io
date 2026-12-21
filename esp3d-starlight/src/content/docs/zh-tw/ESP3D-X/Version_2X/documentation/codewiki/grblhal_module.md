---
title: "grblHAL 模組"
---

# grblHAL 模組

## 總覽

`grblhal_module` 是專為 **grblHAL CNC 韌體** 設定的 UI 整合層。它位於 `main/display/cnc/grblhal/` 之下，提供所有專屬於 grblHAL 的畫面邏輯、元件與通訊協定處理——有別於 `cnc_shared` 中共用的 CNC 基礎設施，或 `common_screens` 中與韌體無關的畫面。

grblHAL 是一套進階的即時 CNC 運動控制器，其功能需要特殊的 UI 處理：
- 根據 grblHAL 專屬的即時位元組（`0xA3`）與韌體狀態（`TOOL`）所定義的**手動換刀協定**
- 透過 `$F` 取得的**平面式 SD 卡檔案清單**（遞迴、完整路徑、無目錄標記）
- **PASSIVE 連線模式**（`R` 狀態），當另一個用戶端持有控制權杖（control token）時，遠端連線僅具唯讀存取權
- 可透過 `$376` 設定的**軸線名稱延伸**（UVW 重新命名方案）
- 透過狀態回報中的 `|Pn:O` 進行**探測頭斷線偵測**

本模組的結構對應 `grbl_module` 與 `fluidnc_module`，兩者在共用的 `cnc_shared` 基礎設施與共用 UI 框架之上，各自實作專屬韌體的畫面變體。

---

## 架構總覽

```mermaid
graph TD
    subgraph grblhal_module["grblHAL 模組（main/display/cnc/grblhal/）"]
        Router["Screen Router\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["Connection Status Component\ncomponents/connection_status.h"]
        ChangeTool["Change Tool Screen\nscreens/change_tool_screen.cpp"]
        Files["Files Screen\nscreens/files_screen.cpp"]
        Probe["Probe Screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared["共用 CNC（cnc_shared）"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["information_screen"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["常見畫面"]
        InputScr["input_screen"]
        MsgBox["message_box_screen"]
        SplashScr["splash_screen"]
    end

    subgraph platform["核心平台"]
        Values["ESP3DValues\n（事件匯流排）"]
        GCodeHandler["esp3d_gcode_handler_service\n（grblHAL 目標）"]
        UIManager["UIManager"]
    end

    Router -->|派發至| ChangeTool
    Router -->|派發至| Files
    Router -->|派送至| Probe
    Router -->|派送至| MainScr
    Router -->|派送至| JogScr
    Router -->|派送至| StatusScr
    Router -->|派送至| MacrosScr
    Router -->|派送至| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|訂閱| Values
    Files -->|訂閱| Values
    Probe -->|訂閱| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|讀取| Values
    UIManager -->|呼叫| Router
```

---

## 模組元件

本模組由五個明確區分的子元件所組成：

| 子模組 | 檔案 | 職責 |
|---|---|---|
| [螢幕路由](#螢幕路由器) | `screens/esp3d_screen_type.cpp` | 所有螢幕類型的中央 `createScreen()` 分派器 |
| [連線狀態](#連線狀態元件) | `components/connection_status.h` | 可點擊的連線指示器，支援 grblHAL 的 PASSIVE 狀態 |
| [換刀螢幕](#換刀畫面) | `screens/change_tool_screen.cpp` | M6 / M61Q 換刀，具備完整的 grblHAL 通訊協定狀態機 |
| [檔案螢幕](#檔案畫面) | `screens/files_screen.cpp` | 使用 grblHAL 平面式 `$F` 清單的 SD 卡瀏覽器 |
| [探測螢幕](#探測畫面) | `screens/probe_screen.cpp` | 多步驟的 G38.2 探測序列，並套用偏移量 |

---

## 螢幕導覽流程

```mermaid
flowchart LR
    Main["主畫面"] --> Jog["點動畫面"]
    Main --> Status["狀態畫面"]
    Main --> Settings["設定畫面"]
    Main --> Files["檔案畫面 ★"]
    Main --> Macros["巨集畫面"]

    Settings --> SettingsList["設定清單畫面"]
    Settings --> Info["資訊畫面"]

    Status --> ChangeTool["換刀畫面 ★"]
    Jog --> ChangeTool

    ChangeTool -->|探測提示| Probe["探測畫面 ★"]
    Probe -->|已傳回結果| ChangeTool

    Files -->|執行檔案| Status
    Files -->|確認／刪除| MsgBox["message_box_screen"]
    MsgBox -->|返回| Files

    ChangeTool -->|數字輸入| Input["input_screen"]
    Input -->|返回| ChangeTool

    Probe -->|數字輸入| Input
    Input -->|返回| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = grblHAL 專屬畫面。所有其他畫面均透過 `cnc_shared` 或 `common_screens` 共用。

---

## 螢幕路由器

**檔案：** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**詳細文件：** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

模組中單一的 `createScreen(ESP3DScreenType)` 函式，是 grblHAL 韌體目標中所有畫面切換的**唯一進入點**。系統中所有以計時器為基礎的切換回呼都會呼叫它。

**關鍵行為：**
- 分派至 `mainScreen::create()`、`filesScreen::create()`、`probeScreen::create()`、`changeToolScreen::create()`，以及所有共用畫面
- 根據建置旗標，有條件地編譯傳輸方式專屬的畫面（`scan_bt`、`wifi_scan`、`server_scan`、`output_selection`）
- 遇到未知的畫面類型時，回退至 `mainScreen::create()`
- 處理 `connection_status` 畫面，其預先設定傳回目標為 `ESP3DScreenType::settings`

---

## 連線狀態元件

**檔案：** `main/display/cnc/grblhal/components/connection_status.h`  
**詳細文件：** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

`ConnectionStatusComponent` 是一個可點擊的覆蓋小工具，會顯示在所有 grblHAL CNC 畫面上。它會繪製一個連線圖示，反映目前的傳輸方式與伺服器狀態，並在點擊時導覽至 `connection_status_screen`。

**grblHAL 專屬的連線狀態：**

| 狀態字元 | 意義 |
|---|---|
| `?` | 未連線／未連接 |
| `A` | 驗證失敗 |
| `T` | 連線中（傳輸或伺服器交握進行中） |
| `C` | 已連線 — 完整控制 |
| `R` | 已連線 — **唯讀**（grblHAL PASSIVE：控制權杖由另一個用戶端持有） |
| `.` | 無線電關閉 |

`R`（PASSIVE）狀態為 grblHAL 特有：它表示另一個用戶端目前持有控制權杖，使 pendant 成為唯讀。此狀態不存在於 grbl 與 fluidnc 變體中。

```mermaid
stateDiagram-v2
    [*] --> Disconnected : 初始
    Disconnected --> Connecting : 傳輸啟動
    Connecting --> Connected : 伺服器確認
    Connecting --> AuthFailed : 憑證錯誤
    Connected --> ReadOnly : grblHAL PASSIVE\n（權杖由其他用戶端持有）
    ReadOnly --> Connected : 權杖已釋放
    Connected --> Disconnected : 連線遺失
    AuthFailed --> Disconnected : 重試
```

---

## 換刀畫面

**檔案：** `main/display/cnc/grblhal/screens/change_tool_screen.cpp`  
**詳細文件：** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

換刀畫面實作了 grblHAL 的**手動換刀協定**（`T<n> M6`）與立即**設定目前刀具**指令（`M61Q<n>`）。它提供一個兩項面板（模式切換 + 目標刀具選擇器），以及一個會依目前協定狀態動態調整的虛擬三按鈕列。

### 換刀模式

| 模式 | 指令 | 說明 |
|---|---|---|
| **SET**（預設） | `M61Q<n>` | 不移動即設定目前刀具編號（立即） |
| **CHANGE** | `$341` 然後 `T<n> M6` | 完整的 grblHAL 手動換刀：讀取 `$341` 模式、機器移動到換刀位置、Tool 狀態由處理常式自動確認、使用者安裝刀具（`$341` 模式 1-2 時加上 `$TPW`），然後繼續執行 |

### grblHAL 換刀協定狀態機

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 sent\n(CHANGE mode)
    IDLE --> SUCCESS : M61Q&#60;n&#62; sent\n(SET mode)
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / unknown\nT&#60;n&#62; M6 sent
    CHECKING_MODE --> FAILED : $341 = 4（忽略 M6）
    MOVING_TO_CHANGE --> WAITING_USER : firmware enters "TOOL" state\n(handler acks 0xA3)
    WAITING_USER --> PROBING : user requests $TPW\n(tool setter probe, $341 1/2)
    WAITING_USER --> COMPLETING : 使用者傳送 ~（循環啟動）
    PROBING --> WAITING_USER : $TPW probe done\n(TOOL state re-entered)
    COMPLETING --> SUCCESS : 韌體返回 IDLE

    MOVING_TO_CHANGE --> FAILED : 逾時／ALARM
    MOVING_TO_CHANGE --> CANCELLED : 使用者取消
    PROBING --> FAILED : ALARM／逾時
    COMPLETING --> FAILED : 逾時／警報
    SUCCESS --> IDLE : 新週期
    FAILED --> IDLE : 重置
    CANCELLED --> IDLE : 重置
```

### 依狀態劃分的虛擬按鈕版面配置

| 狀態 | 按鈕 0（左） | 按鈕 1（中） | 按鈕 2（右） |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK（編碼器導覽） | START（若有效） | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW（探測，`$341` 1/2 或未知） | FINISH（~） | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

取消／逾時／警報：軟式重設（警報之後不執行）、警報在未送出 `M61Q` 的情況下回報，之後於 Idle 狀態重新讀取 `$G`，且只有在刀具編號變更時才送出 `M61Q<previous>`。請參閱 [grblhal_module_change_tool](grblhal_module_change_tool.md)。

成功執行 `M61Q` 之後，會出現**探測提示**，詢問使用者是要開啟探測畫面（在機器處於 Idle 時進行 `G38.2` 工作 Z 對刀——而非 `$TPW`，後者僅在 Tool 狀態下有效）還是跳過。導覽至探測畫面時會設定 `probeScreen::setReturnScreen(change_tool)`，並在重新進入時透過 `handleProbeScreenReturn()` 取用其結果。

---

## 檔案畫面

**檔案：** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**詳細文件：** [grblhal_module_files.md](grblhal_module_files.md)

檔案畫面提供一個專為 grblHAL 平面式檔案清單通訊協定所打造的 SD 卡瀏覽器。與其他韌體所使用的逐目錄查詢方式不同，grblHAL 會在**單一次 `$F` 回應中遞迴傳回所有檔案**，並附上完整的絕對路徑。

### grblHAL SD 卡通訊協定

| 指令 | 用途 |
|---|---|
| `$F` | 遞迴列出所有 CNC 檔案（平面式，無 `[DIR:]` 項目） |
| `$F=<path>` | 執行／開啟檔案 |
| `$FD=<path>` | 刪除檔案 |

grblHAL **沒有重新命名的指令**。4 位置硬體開關的對應為：執行／巨集／刪除／執行（位置 3 重複執行而非重新命名）。

### 檔案清單架構

```mermaid
flowchart TD
    A["$F 指令已傳送"] --> B["grblHAL 串流平面清單\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["onFileEntryUpdate() 回呼\n每接收一行"]
    C --> D["process_listing_line()\n填入 all_files_ 主清單"]
    D --> E{"是否為結束標記？\n[FILE_LIST_END]"}
    E -->|否| C
    E -->|是| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\n繪製 ListMenuScreen"]

    H["使用者瀏覽目錄"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["看門狗計時器（1 秒間隔）"] -->|"10 秒堵轉"| K["逾時：顯示錯誤"]
```

**主要設計決策：**
- 扁平的 `all_files_` 主清單每次掃描時建立一次，並可在畫面切換之間持續存在（可存活於訊息方塊對話框之後）
- 目錄導覽是**純本機**的——不需要針對每個目錄重新掃描
- `[FILE_LIST_END]` 旗標值是由 grblHAL 的 gcode 處理常式在最後的 `ok` 回應時合成產生
- 記憶體防護：若可用堆積（heap）低於 30 KB，則停止收集

### 檔案動作模式（開關控制）

| 開關位置 | 動作 | 圖示 |
|---|---|---|
| 0 | 執行檔案（`$F=<path>`） | Drive |
| 1 | 切換巨集標籤（手輪端） | Robot |
| 2 | 刪除檔案（`$FD=<path>`） | Trash |
| 3 | 再次執行檔案（grblHAL 中不改名） | Drive |

---

## 探測畫面

**檔案：** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**詳細文件：** [grblhal_module_probe.md](grblhal_module_probe.md)

探測畫面會使用 grblHAL 支援的標準 G 程式碼指令，執行 **4 步驟的 CNC 探測程序**。它最多支援 6 個軸（X/Y/Z/A/B/C），軸的名稱可透過 grblHAL 的 `$376` 參數設定（UVW 重新命名）。

### 探測程序狀態機

```mermaid
stateDiagram-v2
    [*] --> IDLE : 畫面開啟
    IDLE --> PRE_CHECK : 使用者按下 START
    PRE_CHECK --> SEEK : 韌體確認 IDLE\n（? 查詢回應）
    SEEK --> RETRACT : [PRB:...:1] 偵測到接觸
    SEEK --> FAILED : [PRB:...:0] 無接觸／逾時
    RETRACT --> FEED : 韌體回到 IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] 精確接觸
    FEED --> FAILED : [PRB:...:0] 無接觸／逾時
    APPLY_OFFSET --> SUCCESS : 韌體回到 IDLE

    SEEK --> CANCELLED : 使用者按下 STOP
    RETRACT --> CANCELLED : 使用者按下 STOP
    FEED --> CANCELLED : 使用者按下 STOP
    APPLY_OFFSET --> CANCELLED : 使用者按下 STOP

    PRE_CHECK --> FAILED : 警報／錯誤狀態
    SEEK --> FAILED : 警報
    RETRACT --> FAILED : 警報
    FEED --> FAILED : 警報
    APPLY_OFFSET --> FAILED : 警報

    SUCCESS --> IDLE : 新的探測
    FAILED --> IDLE : 重試
    CANCELLED --> IDLE : 重試
```

### 每個步驟的 G-code 指令

| 步驟 | 傳送的 G-code | 說明 |
|---|---|---|
| PRE_CHECK | `?`（即時位元組） | 查詢機器狀態——必須為 IDLE 才能繼續 |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | 第一次快速探測 |
| RETRACT | `G91 G1 <axis><retract> F200` | 從接觸點退開 |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | 第二次緩慢且精確的探測 |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | 設定工作座標原點 |

### 探測參數（各軸）

每個軸都維護各自可調整的探測參數，可透過 PanelComponent 編輯：

| 參數 | 標籤 | 預設值（Z） | 說明 |
|---|---|---|---|
| Offset | `O:` | 10.0 mm | 接觸後套用的刀具長度／表面偏移 |
| Max Travel | `T:` | −50.0 mm | 最大探測行程（負值＝Z 軸向下） |
| Retract | `R:` | 3.0 mm | 進行第二次探測前退開的距離 |
| Feed Rate | `F:` | 200 mm/min | 第一次探測速度（第二次＝F/2） |

### 多軸與開關行為

```mermaid
graph LR
    Switch["硬體開關\n（4 個位置）"] -->|位置 0| X["軸 X"]
    Switch -->|位置 1| Y["軸 Y"]
    Switch -->|位置 2| Z["軸 Z"]
    Switch -->|"位置 3（≤3 軸）"| Lock["使用者鎖定（切換）"]
    Switch -->|"位置 3（≥4 軸）"| ExtAxis["延伸軸\nA / B / C"]
    ExtAxis -->|btnAxe 輕觸| NextAxis["循環 A → B → C → A"]
```

探測畫面也可以從[換刀畫面](#換刀畫面)呼叫，作為 `M61Q` 換刀後探測流程的一環。結果會透過 `probeScreen::getResult()` / `setReturnScreen()` 回傳。

---

## 主要相依性

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(主畫面、點動、狀態、巨集、\n設定畫面)"]
    grblhal_module --> common_screens["common_screens\n(input_screen、message_box、\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager、ThemeStyles、\nResources)"]
    grblhal_module --> values["ESP3DValues\n(可觀察事件匯流排)"]
    grblhal_module --> gcode_target["CNC 韌體整合\n(cnc_grblhal 目標：\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent、\nGenericScreen、ListMenuScreen、\nVirtualButtonsComponent)"]
```

| Dependency | Purpose |
|---|---|
| `cnc_shared` | 共用 CNC 畫面（主畫面、點動、狀態、巨集、設定） |
| `common_screens` | 模態對話框（輸入、訊息方塊）、網路掃描畫面 |
| `ui_core` | UIManager、主題 token、資源載入 |
| `ui_components` | PanelComponent、GenericScreen、ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | grblHAL gcode 處理程式、PositionData、FirmwareMessage |
| `ESP3DValues` | 可觀察的系統狀態：firmware_status、parser_state、positions、probe_status、pin_states |
| `translations` | 所有 UI 文字的在地化字串 |

---

## 與 grbl 及 FluidNC 模組的比較

| 功能 | grblHAL | grbl | FluidNC |
|---|---|---|---|
| 換刀通訊協定 | `$341` + `T<n> M6` + 自動 `0xA3` 回覆 + `$TPW` | — | `M6T<n>`（單一指令） |
| 設定目前刀具 | `M61Q<n>` | — | — |
| 檔案清單 | `$F` 平面式（所有檔案、完整路徑） | `$F` 逐目錄 | 透過韌體項目逐目錄 |
| 刪除檔案 | `$FD=<path>` | `$FD=<path>` | 韌體指令 |
| 重新命名檔案 | ❌ 不支援 | ❌ 不支援 | ✅ 支援 |
| SD 結尾標記 | `[FILE_LIST_END]`（合成） | 由韌體驅動 | 由韌體驅動 |
| PASSIVE／唯讀模式 | ✅ `R` 狀態 | ❌ | ❌ |
| 探測頭未連接偵測 | ✅ `\|Pn:O` 旗標 | ❌ | ❌ |
| 軸 UVW 重新命名（`$376`） | ✅ | ❌ | ❌ |

---

## 子模組文件

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — 集中式畫面建立派遣器
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — 具 PASSIVE 模式的連線狀態元件
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — M6/M61Q 換刀通訊協定與狀態機
- [grblhal_module_files.md](grblhal_module_files.md) — 具平面式 `$F` 清單的 SD 卡檔案瀏覽器
- [grblhal_module_probe.md](grblhal_module_probe.md) — G38.2 多步驟探測序列


## 設計文件（儲存庫）

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
