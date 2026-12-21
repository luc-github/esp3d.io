---
title: "韌體模擬器（`tools/fw_simulator`）"
---

# 韌體模擬器（`tools/fw_simulator`）

韌體模擬器是一套**PC 端開發工具**，會透過實體或虛擬序列埠冒充 CNC 與 3D 印表機韌體。它讓開發者可以在沒有連接實際 CNC 硬體的情況下，對操作器（pendant）韌體進行端對端驗證——包括 GCode 派送、位置更新、溫度回授與狀態輪詢。

它屬於更廣泛的 [Build & Development Tools](tools_build_scripts.md) 工具家族，並可與可在同一部工作站上使用的 [Communication Clients](tools_communication_clients.md)（BT、serial、telnet、WebSocket）自然搭配。

---

## 目錄

1. [目的與範圍](#1-目的與範圍)
2. [模組架構](#2-模組架構)
3. [檔案總覽](#3-檔案總覽)
4. [進入點 – `fw_simulator.py`](#4-進入點--fw_simulatorpy)
5. [共用工具 – `esp3d_common.py`](#5-共用工具--esp3d_commonpy)
6. [韌體模組](#6-韌體模組)
   - 6.1 [FluidNC（`fluidnc.py`）](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin（`marlin.py`）](#62-marlinmarlinpy)
   - 6.3 [Repetier（`repetier.py`）](#63-repetierrepetierpy)
   - 6.4 [Smoothieware（`smoothieware.py`）](#64-smoothiewaresmoothiewarepy)
7. [GCode 指令涵蓋範圍](#7-gcode-指令涵蓋範圍)
8. [資料流](#8-資料流)
9. [狀態管理](#9-狀態管理)
10. [溫度模擬模型](#10-溫度模擬模型)
11. [FluidNC 狀態回報輪替](#11-fluidnc-狀態報告輪替)
12. [新增韌體模組](#12-新增韌體模組)
13. [使用方式](#13-使用方式)
14. [與其他模組的關係](#14-與其他模組的關係)

---

## 1. 目的與範圍

執行在 ESP32 上的操作器韌體，會透過數種傳輸方式之一（serial、USB-serial、Bluetooth、socket）與 CNC／3D 印表機控制器溝通。在開發階段，要在每一部工作站上都連接實際的 CNC 硬體並不切實可行。韌體模擬器填補了這個缺口：

- 接收與實際韌體相同的 GCode 與專屬指令集。
- 追蹤機器狀態（位置、運動模式、溫度），並產生符合協定的真實回應。
- 將操作器的 log 行同步顯示到主控台，讓開發者可以同時監看雙方的對話。
- 同時支援操作器的行式序列協定，以及 Grbl 系列韌體所使用的即時單一位元組指令模型。

**範圍：** 僅供開發／測試使用。模擬器執行在工作站上（Python 3），並透過實體或虛擬的序列埠對（例如 Linux 上的 `socat`）與 ESP32 操作器溝通。

---

## 2. 模組架構

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n（進入點／分派器）"]
        CMN["esp3d_common.py\n（共用工具）"]
        FLU["fluidnc.py\n（FluidNC CNC）"]
        MAR["marlin.py\n（Marlin 3D）"]
        REP["repetier.py\n（Repetier 3D）"]
        SMO["smoothieware.py\n（Smoothieware 3D）"]
    end

    FWS -->|匯入| CMN
    FWS -->|選取並呼叫 processLine| FLU
    FWS -->|選取並呼叫 processLine| MAR
    FWS -->|選取並呼叫 processLine| REP
    FWS -->|選取並呼叫 processLine| SMO

    FLU -->|匯入| CMN
    MAR -->|匯入| CMN
    REP -->|匯入| CMN
    SMO -->|匯入| CMN

    SERIAL["序列埠\n（115200 鮑率）"] <-->|讀取／寫入| FWS
    ESP32["ESP32 Pendant\n（serial_client / usb_serial_client）"] <-->|UART| SERIAL
```

每個**韌體模組**都是一個獨立自主的外掛程式。調度器（`fw_simulator.py`）擁有序列埠與讀取迴圈；韌體模組只負責實作命令處理與狀態邏輯。

---

## 3. 檔案總覽

| 檔案 | 角色 |
|---|---|
| `fw_simulator.py` | CLI 進入點。掃描序列埠、開啟連線、選擇韌体外掛程式，並執行主讀取迴圈。 |
| `esp3d_common.py` | 共用的 ANSI 色彩輔助函式、毫秒計時器，以及所有韌體模組都會使用的 `send_echo()` / `wait()` 工具。 |
| `fluidnc.py` | 模擬 **FluidNC**（CNC、6 軸）。實作 `processLine()` 以及完整的 Grbl 相容狀態報告格式。 |
| `marlin.py` | 模擬 **Marlin**（3D 列印）。實作 `processLine()`，以及擠出機與熱床的溫度物理模型。 |
| `repetier.py` | 模擬 **Repetier**（3D 列印）。結構與 `marlin.py` 完全相同；GCode 介面也相同。 |
| `smoothieware.py` | 模擬 **Smoothieware**（3D 列印）。結構與 `marlin.py` 完全相同；GCode 介面也相同。 |

---

## 4. 進入點 – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

其中 `<firmware>` 為以下其中之一：`marlin`、`repetier`、`smoothieware`、`grbl`、`fluidnc`。

**啟動順序：**

```mermaid
flowchart TD
    A([開始]) --> B{argc >= 2？}
    B -- 否 --> USAGE[輸出使用說明並結束]
    B -- 是 --> C[將 fw_name 正規化為小寫]
    C --> D{是否為已知韌體？}
    D -- 否 --> ERR[輸出錯誤訊息並結束]
    D -- 是 --> E[載入韌體模組]
    E --> F[列舉序列埠]
    F --> G{描述中有 SERIAL\n連接埠？}
    G -- 否 --> NOPORT[列印錯誤並結束]
    G -- 是 --> H[以 115200 鮑率開啟連接埠]
    H --> I{fw 是否有 run 方法？}
    I -- 是 --> J[呼叫 fw.run - 位元組層級迴圈]
    I -- 否 --> K[基於 readline 的主迴圈]
    K --> L{ser.in_waiting？}
    L -- 否 --> L
    L -- 是 --> M[readline + 解碼 UTF-8]
    M --> N{以括號開頭？}
    N -- 是 --> L
    N -- 否 --> O[fw.processLine line ser]
    O --> P{回應不為空？}
    P -- 是 --> Q[common.send_echo ser response]
    Q --> L
    P -- 否 --> L
    J --> END([KeyboardInterrupt - 結束])
    K --> END
```

### 序列埠偵測

派送器（dispatcher）會走訪 `serial.tools.list_ports.comports()`，並選取第一個**描述（description）**含有字串 `"SERIAL"`（区分大小寫）的序列埠。在 Linux 上，這通常是 USB-序列轉接器；在 Windows 上，則比對操作盒 USB 橋接器所轉出的 COM 埠。該序列埠以固定鮑率 **115 200** 開啟。

### 記錄行篩選

以 `[` 開頭的行會被靜默忽略。包括：
- ESP3D 記錄行：`[esp...]`
- ANSI 跳脫序列：`[0;...`、`[1;...`

這樣可避免操作盒本身的除錯輸出被回灌到 GCode 處理程式中。

### 選擇性的 `run()` 通訊協定

若所選的韌體模組有匯出 `run(ser)` 函式，派送器會將整個事件迴圈委派給它。這可支援需要位元組層級（而非行層級）讀取的韌體（例如 Grbl 即時指令）。

---

## 5. 共用工具 – `esp3d_common.py`

### `bcolors`

所有模組在主控台輸出時所使用的 ANSI 終端機顏色常數：

| 常數 | 顏色 | 用途 |
|---|---|---|
| `COL_BLUE` | 藍 | 從操作盒收到的行 |
| `COL_GREEN` | 綠 | 來自模擬器的狀態／資訊訊息 |
| `COL_RED` | 紅 | 錯誤訊息 |
| `COL_PURPLE` | 紫 | `wait()` 延遲期間收到的行 |
| `COL_ORANGE` | 橘 | （可使用，目前未指派） |
| `COL_CYAN` | 青 | （可使用，目前未指派） |
| `BOLD` / `UNDERLINE` | — | 文字裝飾 |
| `END_COL` | 重設 | 終止顏色序列 |

### `current_milli_time()`

回傳 `round(time.time() * 1000)`——具有毫秒精度的時間戳記，供 `wait()` 迴圈以及 Marlin 系列的溫度模擬使用。

### `wait(durationms, ser)`

迴圈等待 `durationms` 毫秒，同時清空所有傳入的序列資料，並以紫色印出每一行收到的內容。韌體模組以此模擬指令執行延遲，而不會阻塞序列 RX 路徑。

### `send_echo(ser, msg)`

將 `msg + "\n"` 寫入序列埠（UTF-8 編碼）、執行 flush，並將該訊息印至 stdout，不含顏色標記。

---

## 6. 韌體模組

### 6.1 FluidNC (`fluidnc.py`)

模擬 **FluidNC v3.x**——與操作盒搭配使用的 Grbl 系列 CNC 韌體。與 3D 印表機模組不同，FluidNC：
- 追蹤**六個軸**：X、Y、Z、A、B、C。
- 以 Grbl 即時格式回報狀態（`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`）。
- 回應以 `$` 開頭的指令（`$H`、`$J=`、`$I`）。
- 使用輪流的**報表計數器**，在連續的 `?` 查詢之間輪換選擇性的狀態欄位。

#### 支援的指令

| 指令前置字元 | 處理函式 | 說明 |
|---|---|---|
| `G0` | `G0_G1_response()` | 快速移動（六軸） |
| `G1` | `G0_G1_response()` | 線性移動（六軸） |
| `G90` | `G90_response()` | 絕對定位模式 |
| `G91` | `G91_response()` | 相對定位模式 |
| `$H` | `Home_response()` | 回全部或指定軸的原點 |
| `$J=` | `Jog_response()` | 手動進給移動（移除 G90/G91/G21 前置字元） |
| `$I` | `info_response()` | 回傳韌體版本字串 |
| `?` | `status_response()` | 即時狀態報告 |
| 任何 `M`、`G`、`N`、`$` | — | 一般性的 `ok (cmd)` 回應確認 |

#### 狀態報告格式

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

可選欄位會以 10 次回報為週期輪替顯示（請參閱 [§11](#11-fluidnc-狀態報告輪替)）。

#### `ok()` 輔助函式

若存在的話，會去除 `N<num>` 行號前置字樣與 `*<checksum>` 檢查碼後綴，然後回傳 `ok <N>` 或 `ok (cmd)`。

---

### 6.2 Marlin（`marlin.py`）

模擬 **Marlin**——佔有率最高的 3D 印表機韌體。追蹤三軸位置（X、Y、Z）與兩個溫度通道（E0 擠出機、B 熱床），並具備基於物理模型的加熱／冷卻模擬。

#### 支援的指令

| 指令前置字樣 | 處理函式 | 說明 |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | 移動（三軸，絕對或相對座標） |
| `G28` | `G28_response()` | 歸零（含 3 秒的忙碌模擬） |
| `G29 V4` | `G29_V4_response()` | 自動調平（4×4 網格，總計約 48 秒） |
| `G90` | `G90_response()` | 絕對座標模式 |
| `G91` | `G91_response()` | 相對座標模式 |
| `M104` | `M104_response()` | 設定擠出機溫度（非阻塞） |
| `M105` | `M105_response()` | 查詢溫度 |
| `M106` | `M106_response()` | 開啟風扇 |
| `M107` | `M107_response()` | 關閉風扇 |
| `M109` | `M109_response()` | 設定擠出機溫度並**等待** |
| `M114` | `M114_response()` | 查詢目前位置 |
| `M140` | `M140_response()` | 設定熱床溫度（非阻塞） |
| `M190` | `M190_response()` | 設定熱床溫度並**等待** |
| `M220` | `M220_response()` | 設定進給速率百分比 |
| `M108` | （迴圈內偵測） | 取消加熱等待（於 M109／M190 期間） |

#### 溫度回應格式

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

### 6.3 Repetier（`repetier.py`）

模擬 **Repetier** 韌體。其實作在**結構上與 `marlin.py` 完全相同**——相同的 GCode 涵蓋範圍、相同的溫度模擬、相同的指令分派表。這個區分之所以重要，是因為手控制器（pendant）韌體可能會套用 Repetier 專用的回應解析。擁有獨立模組，可以在不更動 Marlin 模組的前提下，保留未來出現 Repetier 專屬差異時的彈性。

---

### 6.4 Smoothieware（`smoothieware.py`）

模擬 **Smoothieware**。同樣在結構上與 `marlin.py` 完全相同。Smoothieware 是過去相當流行的 3D 印表機／CNC 混合韌體；此模擬提供與 Marlin 相容的相同 GCode 介面，因此可以測試相同的手控制器 UI 流程。

---

## 7. GCode 指令涵蓋範圍

| 指令 | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1（移動） | ✓（6 軸） | ✓（3 軸） | ✓（3 軸） | ✓（3 軸） |
| G28（歸零） | `$H` 變體 | ✓ | ✓ | ✓ |
| G29 V4（熱床調平） | — | ✓ | ✓ | ✓ |
| G90（絕對模式） | ✓ | ✓ | ✓ | ✓ |
| G91（相對模式） | ✓ | ✓ | ✓ | ✓ |
| M104（設定擠出機溫度） | — | ✓ | ✓ | ✓ |
| M105（查詢溫度） | — | ✓ | ✓ | ✓ |
| M106 / M107（風扇） | — | ✓ | ✓ | ✓ |
| M108（取消等待） | — | ✓ | ✓ | ✓ |
| M109（等待擠出機溫度） | — | ✓ | ✓ | ✓ |
| M114（查詢位置） | — | ✓ | ✓ | ✓ |
| M140（設定熱床溫度） | — | ✓ | ✓ | ✓ |
| M190（等待熱床溫度） | — | ✓ | ✓ | ✓ |
| M220（進給速率 %） | — | ✓ | ✓ | ✓ |
| ?（狀態報告） | ✓ | — | — | — |
| $H（歸零） | ✓ | — | — | — |
| $J=（點動） | ✓ | — | — | — |
| $I（韌體資訊） | ✓ | — | — | — |
| 其他任何 M / G / N / $ | 通用支援 | 通用支援 | 通用支援 | 通用支援 |

---

## 8. 資料流

```mermaid
sequenceDiagram
    participant P as ESP32 手持控制器
    participant S as 序列埠
    participant FWS as fw_simulator.py
    participant FW as 韌體模組
    participant CMN as esp3d_common

    P->>S: GCode 行,例如 G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: 解碼 UTF-8 並去除空白字元
    alt 行以括號開頭
        FWS->>FWS: 忽略 - 手持控制器記錄行
    else 一般 GCode
        FWS->>FW: processLine(line, ser)
        FW->>FW: 去除 N 前置字元與檢查碼後綴
        FW->>FW: 與方法清單比對
        alt 命令相符
            FW->>FW: 更新內部狀態
            FW-->>FWS: 傳回回應字串
        else 未知的命令
            FW-->>FWS: echo:Unknown command ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: 寫入回應 + 換行
        S->>P: 韌體回應
    end
```

### 忙碌／阻塞命令

某些命令（歸零、平台調平、等待溫度）會阻塞直到條件滿足為止。在等待迴圈期間，模組會：
1. 呼叫 `send_busy(ser, n)`，週期性地傳送 `echo:busy: processing` 訊息。
2. 清空傳入的序列位元組，以免遺失 pendant 的心跳訊號。
3. 針對 M109/M190：檢查在等待期間收到的 `M108` 取消命令。

```mermaid
sequenceDiagram
    participant P as ESP32 手持操作器
    participant FW as 韌體模組

    P->>FW: M109 S215
    loop 直到 T 與目標值相差 2 度以內
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt 等待期間收到 M108
            P->>FW: M108
            FW->>FW: stop_heating = True - 中斷迴圈
        end
    end
    FW->>P: ok（M109 S215）
```

---

## 9. 狀態管理

每個韌體模組都維護模組層級的全域狀態，此狀態在同一工作階段的多次命令呼叫之間持續存在：

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() 更新位置
        +Home_response() 將所選軸歸零
        +Jog_response() 委派給 G0_G1
        +status_response() 讀取位置與 report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() 更新位置
        +G28_response() 將所選軸歸零
        +M104_response() 更新 E0 目標
        +M109_response() 阻塞直到 E0 接近目標
        +M140_response() 更新 B 目標
        +M190_response() 阻塞直到 B 接近目標
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0 擠出機 + B 熱床
```

> **注意：** 狀態是以 Python 程序為單位的全域狀態。重新啟動模擬器會將所有位置重設為 0，並將溫度重設為室溫。

---

## 10. 溫度模擬模型

三個 3D 印表機模組（Marlin、Repetier、Smoothieware）共用相同的溫度物理模型，實作於 `updateTemperatures(entry, timestp)` 中：

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["目前值"] --> D1{目前值 + 5 < 目標值？}
        D1 -- 是的，快速加熱 --> INC["目前值 += 加熱速度 x delta_t / 1000"]
        D1 -- 否 --> D2{目前值 - 5 > 目標值？}
        D2 -- 是的，快速冷卻 --> DEC["目前值 -= 冷卻速度 x delta_t / 1000"]
        D2 -- 否 --> D3{目前值與目標值相差在 2 以內？}
        D3 -- 是的，到達設定點 --> RAND["目前值 = 目標值 + 變動量 x 隨機值（-0.5 至 0.5）"]
        D3 -- 否 --> D4{目前值 < 目標值？}
        D4 -- 是 緩慢加熱 --> INC2["目前值 += 加熱速度/3 x delta_t / 1000"]
        D4 -- 否 緩慢冷卻 --> DEC2["目前值 -= 冷卻速度/3 x delta_t / 1000"]
    end
```

### 預設通道參數

| 通道 | heatspeed | coolspeed | variation |
|---|---|---|---|
| E0（擠出機） | 0.6 °C/s | 0.8 °C/s | ± 0.25 °C |
| B（熱床） | 0.2 °C/s | 0.8 °C/s | ± 0.25 °C |

- 熱床的升溫速度比擠出機慢（熱容量較大）。
- 當接近目標溫度 ± 2 °C 範圍內時，會套用一個隨機變化項，以模擬真實的感測器雜訊。
- 當目標值 = 0 時，通道會朝室溫（20 °C）降溫。

---

## 11. FluidNC 狀態報告輪替

FluidNC 的 `?` 指令回應在連續查詢之間會有所變化，以測試不同的吊掛介面（pendant UI）路徑。`report_counter` 變數會循環 1 → 10，並決定每個回應要附加哪些選擇性的狀態欄位：

```mermaid
stateDiagram-v2
    [*] --> Count1 : 第一個問號查詢
    Count1 --> Count2 : 下一個查詢
    Count2 --> Count3 : 下一個查詢
    Count3 --> Count4to10 : 下一個查詢
    Count4to10 --> Count4to10 : 重複到 10
    Count4to10 --> Count1 : 計數器到達 11 時重設為 1

    Count1 : report_counter = 1\n附加 WCO 欄位\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\n附加 Ov 與 Pn 欄位\nOv 100 100 100 與 Pn XYZ
    Count3 : report_counter = 3\n附加 A 與 Pn 欄位\nA S 與 Pn P
    Count4to10 : report_counter = 4 至 10\n附加 A 與 Pn 欄位\nA S 與 Pn P
```

**完整狀態回應解析：**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. 新增韌體模組

若要新增對新韌體（例如 `grblhal`）的支援：

**1.** 建立 `tools/fw_simulator/grblhal.py` 並匯入共用模組：

```python
import esp3d_common as common
```

**2.** 定義模組層級的狀態：

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** 以標準簽章實作處理函式：

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** 定義 `methods` 分派串列：

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** 依標準模式實作 `processLine(line, ser)`：

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** 在 `fw_simulator.py` 中註冊名稱：

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> 若韌體需要位元組層級（非行）的讀取（例如即時單一位元組命令），請改實作 `run(ser)` 而非 `processLine()`。若 `run()` 存在，分派器會優先呼叫 `run()`。

---

## 13. 使用方式

### 先決條件

```bash
pip install pyserial
```

### 執行

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| 引數 | 模擬物件 |
|---|---|
| `fluidnc` | FluidNC CNC（6 軸，相容 Grbl） |
| `marlin` | Marlin 3D 印表機 |
| `repetier` | Repetier 3D 印表機 |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl（在 dispatcher 中有參照，但此程式碼樹未包含該模組） |

### 執行階段範例（FluidNC）

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### 主控台顏色圖例

| 顏色 | 意義 |
|---|---|
| 藍色 | 從 ESP32 手持裝置收到的行 |
| 紫色 | 在阻塞式等待迴圈期間收到的行 |
| （預設） | 回傳給手持裝置的回應 |
| 綠色 | 模擬器狀態訊息 |
| 紅色 | 錯誤情況 |

### 虛擬序列埠配對（無需硬體）

在 Linux 上，可以使用 `socat` 建立 null-modem 配對，以便在沒有實體硬體的情況下執行模擬器：

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. 與其他模組的關係

```mermaid
graph LR
    SIM["tools_firmware_simulator\n此模組"]

    subgraph "ESP32 手持盒韌體"
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nGCode 主機 + 處理常式"]
    end

    subgraph "其他開發工具"
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 鮑率| SC
    SIM <-->|USB-序列橋接器| USC
    SC --> GCH
    USC --> GCH
    CC -.->|替代測試路徑| SIM
    BS -.->|建置脈絡| SIM
```

| 相關模組 | 關係 |
|---|---|
| [serial_client](serial_client.md) | 手動控制器端的主要傳輸層，連接到模擬器的序列埠。從這個模組的角度來看，模擬器取代了實體的 CNC 控制器。 |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | 在 ESP32 上執行的 GCode 主機服務與各韌體回應解析器（`cnc_fluidnc`、`cnc_grbl`、`cnc_grblhal`），模擬器會端到端地對其進行測試。 |
| [usb_serial](usb_serial.md) | 替代的傳輸方式；也可以透過連接到手動控制器 USB OTG 埠的 USB-序列 VCP 轉接器來存取模擬器。 |
| [tools_communication_clients](tools_build_scripts.md) | 替代的測試用戶端（BT、telnet、WebSocket），可以獨立於序列模擬器，將 GCode 注入同一個手動控制器管線。 |
| [tools_build_scripts](tools_build_scripts.md) | 建置管理的脈絡；模擬器是開發階段的輔助工具，而非建置產物或燒錄元件。 |

> **範圍邊界：** 模擬器只測試**通訊與 GCode 解析**路徑。LVGL UI 轉譯、硬體專屬的 BSP 初始化以及 FreeRTOS 排程，都不會由這個工具進行測試。若要進行 UI 層級的測試，請參閱 [UI 框架與畫面](UI_Framework_and_Screens.md) 文件，以及 [板級支援套件](bsp.md) 中的出廠測試應用程式。


## 設計文件（儲存庫）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
