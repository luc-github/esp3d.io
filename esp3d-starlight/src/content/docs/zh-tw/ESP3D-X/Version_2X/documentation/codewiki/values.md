---
title: "ESP3DValues — 可觀察狀態匯流排"
---

# ESP3DValues — 可觀察狀態匯流排

`ESP3DValues` 是 ESP3D-TFT 韌體的核心反應式狀態系統。  
它實作了**發布－訂閱（pub/sub）模式**，將 CNC 韌體資料的生產者（傳輸層、GCode 處理函式）與介面的消費者（螢幕、元件）彼此解耦——無需輪詢、具備完整的執行緒安全性，且記憶體佔用是針對 ESP32 受限的堆積所設計。

---

## 目錄

1. [目的](#1-目的)
2. [架構總覽](#2-架構總覽)
3. [資料結構](#3-資料結構)
4. [記憶體佈局](#4-記憶體配置)
5. [數值目錄](#5-值目錄)
6. [生命週期](#6-生命週期)
7. [核心操作](#7-核心操作)
8. [更新流程](#8-更新流程)
9. [訂閱模型](#9-訂閱模型)
10. [執行緒安全模型](#10-執行緒安全模型)
11. [元件整合對照表](#11-元件整合地圖)
12. [設定常數](#12-設定常數)
13. [相關文件](#13-相關文件)

---

## 1. 目的

`ESP3DValues` 解決一個特定的問題：**如何將快速變動的 CNC 機器狀態（位置、速度、狀態）從背景傳輸任務傳遞到 LVGL 介面任務，而不需輪詢、不產生競態，也不耗盡 ESP32 的堆積。**

關鍵的設計承諾：

- **事件驅動** — 沒有任何任務會輪詢數值；所有更新都透過 `set_value()` → `handle()` → 回呼流動
- **LVGL 安全** — 所有訂閱者回呼都只在 LVGL 任務（Core 1）中觸發，因此可以直接更新小工具，無需額外同步
- **節省記憶體** — 定義存放於 Flash（RODATA），執行期緩衝區為單一連續的堆積區塊，訂閱者使用帶函式指標的扁平池，而非 `std::function`
- **防止死結** — 回呼一律在內部互斥鎖釋放_之後_才呼叫，因此在回呼中再次呼叫 `set_value()` 或 `unsubscribe()` 不會造成死結

---

## 2. 架構總覽

```mermaid
graph TB
    subgraph Producers["生產者（背景任務）"]
        GH["GCode 處理常式\n(target/cnc/*)"]
        NET["網路／傳輸\n(Serial、BT、Socket、WS)"]
        UPD["更新服務"]
    end

    subgraph ValuesModule["ESP3DValues 模組\n(main/modules/values/)"]
        SV["set_value()\n佇列更新"]
        Q["更新佇列\n(循環、30 個槽位)"]
        RT["執行期緩衝池\n(DRAM - 單次 malloc)"]
        DEF["靜態定義\n(Flash / RODATA)"]
        SUB["訂閱者池\n(48 個槽位、鏈結串列)"]
        H["handle()\n出列 → 通知"]
    end

    subgraph Consumers["消費者（LVGL 任務 - Core 1）"]
        UI["UI 畫面與元件"]
        AM["活動監控器"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|定義大小與初始化| RT
    Q -->|dequeue| H
    H -->|write| RT
    H -->|快照回呼| SUB
    H -->|呼叫回呼| UI
    H -->|呼叫回呼| AM
    RT -.->|get_value| UI
```

---

## 3. 資料結構

### `ESP3DValuesDefinition`（Flash / RODATA）

每個值的編譯期描述。以 `const` 陣列儲存在 Flash 中 — 絕不會被複製到 DRAM。

| 欄位 | 類型 | 說明 |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | 此值的唯一識別碼 |
| `type` | `ESP3DValuesType` | 資料類型（`byte_t`、`integer_t`、`string_t`、`float_t`） |
| `size` | `size_t` | 值字串的最大位元組長度（不含結尾的 null 終止字元） |
| `initial_value` | `const char*` | 指向 Flash 中字串常值的指標，用於初始化與 `clear()` |

### `ESP3DValueRuntime`（DRAM）

每個值的執行期狀態。`value` 指標指向單一 `_buffer_pool` 配置之中 — 不會為每個值個別進行 `malloc`。

| 欄位 | 類型 | 說明 |
|-------|------|-------------|
| `value` | `char*` | 指向緩衝區集區的指標；一律以 NUL 結尾 |

### `ESP3DValuesUpdate`（DRAM — 佇列）

循環更新佇列中的一個槽位。同時最多存在 30 個項目。

| 欄位 | 類型 | 說明 |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | 正在被更新的是哪個值 |
| `value[128]` | `char[]` | 新的值字串（上限為 `MAX_VALUE_LENGTH`） |
| `action` | `ESP3DValuesCbAction` | `Add`、`Delete`、`Clear` 或 `Update` |

### `SubscriptionSlot`（DRAM — 集區）

扁平訂閱者集區中的一個項目。為每個值形成一個侵入式單向串列串鏈。

| 欄位 | 類型 | 大小 | 說明 |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | 原始函式指標 — 避免 `std::function` 的額外開銷 |
| `next_slot` | `int8_t` | 1 B | 此值的串鏈中的下一個槽位（`-1` 表示結尾） |
| `in_use` | `bool` | 1 B | 集區配置旗標 |
| _(padding)_ | — | 2 B | 對齊至總共 8 B |

### 回呼簽名

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. 記憶體配置

```mermaid
block-beta
    columns 2
    block:flash["Flash／RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n（index、type、size、init_val 指標）"]
        inits["字串常數\n'0.000'、'?'、'idle'、…"]
    end
    block:dram["DRAM－堆積區"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n（僅含 char* 指標）"]
        pool["_buffer_pool\n單次 malloc－所有數值字串\n連續配置、以 NUL 結尾"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n（每個數值一個串列頭）"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**單一區塊集區配置**是關鍵的設計選擇：`initialize()` 不會為每個值各呼叫一次 `malloc`，而是先計算所需的總緩衝區大小（所有 `definition.size + 1` 的總和），一次配置完畢，再在其中分配內部指標。這能在本已緊繃的 ESP32 堆積區上，將碎片化降到最低。

---

## 5. 值目錄

值是在三個檔案中透過 **X-macro 模式**宣告的。`ESP3D_VAL_DEF(name, type, size, init)` 巨集在每次 include 之前被重新定義 —— 在 `esp3d_values_list.h` 中作為列舉項目，在 `esp3d_values.cpp` 中作為定義表格的一列 —— 因此相同的 `.inc` 檔案能同時服務兩種用途而不需重複。

### 5.1 核心值（`esp3d_values.cpp` —— 永遠存在）

| 索引 | 類型 | 大小 | 初始值 | 說明 |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | 傳輸連線狀態（`U`/`T`/`C`/`?`/`A`） |
| `server_status` | string | 16 | `"?"` | CNC 伺服器可達性 |
| `firmware_status` | string | 128 | `"?"` | 來自韌體的原始機器狀態字串 |
| `orientation` | string | 1 | `"0"` | 螢幕旋轉 / 方向 |
| `target_fw_info` | string | 32 | `"?"` | 目標韌體版本摘要 |
| `local_message_history` | string | 128 | `""` | 手持控制器本機系統訊息（資源/主題警告） |
| `critical_alert` | string | 128 | `""` | 在 UI 之外觸發的重大警示（gcode 主機任務）：`"<kind>[:<details>]"`（例如 `overflow:free=… largest=…`）會在使用中的畫面上方開啟重大警示；空值 = 已清除。請參見 [firmware_status.md](firmware_status.md#critical-alert-criticalalert)（a14） |

#### 條件式核心值

| 索引 | 建置條件 | 說明 |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | 狀態列中顯示的標籤 |
| `current_ip` | `ESP3D_WIFI_FEATURE` | 目前 WiFi IP 位址 |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Telnet 伺服器狀態：`S` CLIENT、`X` 無、`F` 驗證失敗、`.` 已停止（大小 2，初始值 `.`）。在 a14 之前已在索引列舉中宣告，但定義中缺少，因此每次 `set_value()` 都會失敗 |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | OTA/SD 更新進度 `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | 易於閱讀的更新狀態訊息 |

### 5.2 CNC 系統值（`esp3d_system_values_defs.inc`）

由**所有** CNC 韌體目標共用（grbl、grblHAL、FluidNC）。

| 群組 | 索引 | 備註 |
|-------|---------|-------|
| 機器位置（MPos） | `position_mx/my/mz/ma/mb/mc` | 來自狀態回報 |
| 工作位置（WPos） | `position_wx/wy/wz/wa/wb/wc` | 來自狀態回報 |
| 工作座標偏移（WCO） | `wco_x/y/z/a/b/c` | 來自狀態回報 |
| 速率 | `feed_rate`、`spindle_speed`、`rapid_rate` | 即時速率 |
| 覆寫 | `feed_override`、`rapid_override`、`spindle_override` | 百分比值 |
| 機器狀態 | `pin_states`、`accessory_states`、`homed_state`、`tool_length_ref` | 即時接腳/配件狀態 |
| 規劃緩衝區 | `buffer_blocks`、`buffer_bytes` | 可用規劃容量 |
| 解析器狀態 | `parser_state`、`current_unit` | 來自 `$G` 的模態狀態；`current_unit`：`"0"`=mm、`"1"`=in |
| 工作 | `job_status`、`job_progress`、`job_duration`、`job_filename`、`job_total_lines`、`job_current_line` | GCode 串流進度 |
| 其他 | `axis_count`、`axis_names`、`probe_status`、`last_error_status`、`message_history` | 軸設定、探測結果、錯誤歷史 |
| 韌體資訊 | `fw_version`、`board_name`、`fw_has_sd`、`fw_has_mpg` | 啟動時由 `$I` / 問候序列填入 |

### 5.3 目標專屬值（`esp3d_target_values_defs.inc`）

每個韌體目標都在 `main/target/cnc/<fw>/` 中提供自己的 `.inc` 檔案。

#### grbl / grblHAL

| 索引 | 說明 |
|-------|-------------|
| `firmware_file_entry` | 韌體檔案清單期間的目前檔案項目 |
| `planner_blocks` | 規劃緩衝區深度（grbl 與 grblHAL 的格式不同） |
| `homing_cycle_x/y/z/a/b/c` | 各軸的歸零循環能力旗標 |
| `homing_single_x/y/z/a/b/c` | 各軸的單軸歸零支援旗標 |

#### FluidNC / none

`main/target/cnc/fluidnc/` 與 `main/target/none/` 透過相同的 `.inc` 機制提供其目標專屬值。

---

## 6. 生命週期

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - mutex 初始化
    Constructed --> Initialized : initialize()
    note right of Initialized
        配置：
          _runtime_values[]
          _buffer_pool（單一次 malloc）
          _subscriber_pool[]
          _first_subscriber[]
        將所有值設為 initial_value
    end note
    Initialized --> Running : 每次 LVGL tick 都會呼叫 handle()
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - 將所有值重設為 initial_value
    Cleared --> Running : 正常恢復
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

---

## 7. 核心操作

### `initialize()`

必須在任何其他方法之前呼叫一次。配置四個堆積區區塊（執行期數值陣列、緩衝區池、訂閱者池、首位訂閱者索引陣列），從 Flash 定義初始化所有數值，並重設更新佇列。

### `handle()`

由 LVGL 任務在每個 tick 時呼叫（透過 `UIManager` / `tft_ui_task`）。逐筆處理循環更新佇列。對於每一筆項目：

1. 取得互斥鎖
2. 自佇列中取出一筆 `ESP3DValuesUpdate`
3. 將新值寫入緩衝區池（僅當與目前數值不同時 — **變更偵測**；數值未變更時不會發出通知，串流數值除外，請見下文）
4. 將訂閱者鏈結串列快照至本地堆疊陣列
5. 釋放互斥鎖
6. 在互斥鎖之外呼叫所有已快照的回呼

### `set_value(index, value, action)`

執行緒安全；可從任何 FreeRTOS 任務呼叫。取得互斥鎖，檢查佇列中是否已有相同索引的待處理項目（若有，則**就地取代**該項目而非附加），然後入佇列。若佇列已滿（30 筆項目）則回傳 `false`。

**訂閱者的影響（注意事項）：**
- 僅變更時通知：送出命令後，等待一個它可能*已經*擁有的數值的狀態機（例如 `?` 之後的 `firmware_status == "IDLE"`）永遠不會收到回呼。請先以 `get_value(index, buf, size)` 讀取目前數值（請參照探測畫面的 `startProbeSequence()`）。
- 合併：短暫的中間數值（例如兩個 `IDLE` 之間的 `RUN`）可能在 `handle()` 執行之前就在佇列中被覆寫，因而永遠不被看見。

### 串流數值（`is_stream_value()`）

每條韌體行只帶來一次更新的數值（目前是 `firmware_file_entry`、SD 清單項目）會繞過這兩種機制：它們永遠不會與佇列中待處理的項目合併，即使與前一個數值相同也會收到通知——否則大量連續的清單行只會保留最後一行，重複的行也會遺失。

### 觸發數值（`is_trigger_value()`）

僅作為**通知觸發條件**使用的數值（目前是 `message_history` 與 `local_message_history`：其數值為最後一則訊息的文字，訂閱者會從其提供者重新讀取完整歷史）只繞過變更偵測：即使與前一個數值相同也會收到通知（同一條韌體訊息收到兩次仍是一筆新的歷史記錄，否則韌體狀態畫面的清單就不會更新），但它們仍會在佇列中被合併（一次更新即可涵蓋任意數量的新項目）。

### `set_value_wait(index, value, max_wait_ms = 500, action)`

與 `set_value()` 相同，但當佇列已滿時，它會以 10 ms 為步長等待（在 `FREERTOS_HZ=100` 時為 1 個 tick），最多等待 `max_wait_ms` 讓 `handle()` 排空佇列，而不是丟棄這次更新（在 115200 鮑率下，清單的大量輸出每行約 3 ms，可能比 UI 迴圈更快，而 UI 迴圈最多每約 100 ms 才排空佇列一次）。FluidNC / grblHAL 的 gcode 處理程式會針對 `firmware_file_entry` 使用它。**絕對不可在執行 `handle()` 的任務（UI 任務）中呼叫**：否則它會等待自己直到逾時。

### `get_value(index)` _(舊版 — 不安全指標)_

直接傳回指向內部緩衝區的指標。速度很快，但被指標指向的內容可能同時被變更。只有在 LVGL 任務（執行 `handle()` 的同一個任務）中呼叫時才是安全的。

### `get_value(index, out_buffer, out_size)` _(安全複製)_

取得互斥鎖，將目前數值複製到呼叫者的緩衝區，然後釋放。在 LVGL 任務以外的任何任務，都建議使用此方式。

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

兩者皆為執行緒安全。`subscribe` 會去重（若回呼已註冊，則靜默地傳回 `true`）。`unsubscribe` 會走訪指定索引的鏈結串列，並釋放該池槽位。`unsubscribe_all()` 會以原子方式重設整個池。

---

## 8. 更新流程

```mermaid
sequenceDiagram
    participant T as 傳輸任務<br/>（核心 0）
    participant V as ESP3DValues
    participant Q as 更新佇列
    participant L as LVGL 任務<br/>（核心 1）
    participant CB as 螢幕回呼

    T->>V: set_value(index, "1.234", Update)
    V->>V: 鎖定互斥鎖
    V->>Q: 掃描重複索引
    alt 發現重複
        V->>Q: 取代既有項目中的值
    else 無重複且佇列未滿
        V->>Q: 將新的 ESP3DValuesUpdate 加入佇列
    end
    V->>V: 解除互斥鎖

    loop 每個 LVGL tick
        L->>V: handle()
        V->>V: 鎖定互斥鎖
        V->>Q: 從佇列取出下一個更新
        V->>V: 比較新值與目前值
        alt 數值確實改變
            V->>V: strncpy 至緩衝區池
            V->>V: 將訂閱者鏈結快照至區域陣列
        end
        V->>V: 解除互斥鎖
        alt 數值確實改變
            loop 針對每個已快照的回呼
                V->>CB: callback(index, new_value, action)
                CB->>CB: 更新 LVGL 小工具<br/>（安全 - 一律在 LVGL 任務上執行）
            end
        end
    end
```

---

## 9. 訂閱模型

每個值索引都有自己的 **侵入式單向鏈結串列**，由 `SubscriptionSlot` 項目組成，全部取自一個共用的扁平池，總計 48 個槽位。

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= 槽位 3"]
    FS --> S3["槽位 3\n回呼：onPositionUpdate\n下一個：7"]
    S3 --> S7["槽位 7\n回呼：onJogUpdate\n下一個：-1（結束）"]

    FS2["_first_subscriber[pos_B]\n= 槽位 1"]
    FS2 --> S1["槽位 1\n回呼：onStatusUpdate\n下一個：-1（結束）"]

    FREE["空閒槽位\nin_use=false\n槽位 0、2、4、5…"]
```

**訂閱：**

1. 查詢 `pos = get_index_position(index)`
2. 走訪 `_first_subscriber[pos]` 的串列以偵測重複項目
3. `allocate_slot()` — 在池中尋找第一個 `in_use == false` 的槽位
4. 設定 `callback`，插入到鏈結串列的頭部

**取消訂閱：**

1. 走訪指定索引的串列
2. 修改 `prev.next_slot`，將找到的槽位繞過
3. `free_slot()` — 標記為未使用，清除回呼

**先快照再呼叫模式**（在 `handle()` 中）：
在持有互斥鎖期間，訂閱者串列會先被快照到一個區域堆疊陣列中。之後在釋放互斥鎖才呼叫回呼。這可避免兩類錯誤：

- **死結**：回呼中呼叫 `set_value()` 回到 `ESP3DValues`，會再次取得同一個非遞迴互斥鎖
- **ABA／走訪失效**：回呼在串列正被走訪時呼叫 `unsubscribe()`

---

## 10. 執行緒安全模型

```mermaid
graph LR
    T0["Core 0 任務\nTransport / GCode 處理常式"] -->|"set_value()\n取得互斥鎖"| MTX["pthread_mutex_t\n_mutex"]
    T1["Core 1 LVGL 任務\nhandle() / get_value 安全"] -->|"handle() / get_value(safe)\n取得互斥鎖"| MTX
    MTX --> SHARED["緩衝池\n更新佇列\n訂閱者池"]
```

| 關注事項 | 機制 |
|---------|-----------|
| 佇列寫入／讀取競態 | `pthread_mutex_t` 保護所有佇列讀寫操作 |
| 緩衝區寫入／讀取競態 | 在 `handle()` 的 `strncpy` 期間持有互斥鎖，以及安全的 `get_value()` |
| 回呼重入／死結 | 在**持有**互斥鎖時建立訂閱者清單快照；回呼在**鎖外**觸發 |
| 通知期間的訂閱者清單 ABA | 在回呼觸發前取得快照；呼叫期間不進行即時遍歷 |
| LVGL 執行緒安全 | `handle()` 僅由 LVGL 任務呼叫；因此所有回呼都在 Core 1 上執行 |

> ⚠️ **關鍵規則**：請務必只從 LVGL 任務呼叫 `handle()`。來自訂閱者回呼的 UI 元件更新之所以安全，正是因為維持了此不變式。違反它將導致 LVGL 損壞。

---

## 11. 元件整合地圖

### 生產者 — 透過 `set_value()` 寫入數值

| 元件 | 來源模組 | 寫入的數值 |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [CNC 韌體整合](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 所有 CNC 系統數值與目標數值（位置、狀態、速率調整、工作進度…） |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [通訊傳輸層](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [網路與網頁服務](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | 儲存與設定 | `update_progress`, `update_status` |
| `UIManager` | [UI 框架](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### 消費者 — 透過 `subscribe()` 註冊，並在回呼中回應

| 螢幕／元件 | 訂閱的數值 | 用途 |
|--------------------|------------------|---------|
| `status_screen` | 位置、速率調整、工作狀態、進給／主軸、規劃器緩衝區、接腳、連線 | 主要 CNC 狀態顯示 |
| `jog_screen` | 位置、連線、接腳、規劃器緩衝區、軸數 | 點動顯示與安全互鎖 |
| `probe_screen` | 位置、連線、韌體狀態、接腳、探測狀態、軸數 | 探測工作流程 |
| `firmware_status_screen` | `firmware_status`, `message_history` | 原始韌體訊息記錄 |
| `connection_status_screen` | `connection_status`, `socket_server_status` | 傳輸／伺服器狀態指示圖層 |
| `files_screen` | `firmware_status`, `firmware_file_entry` | 來自韌體的檔案清單 |
| `update_screen` | `update_progress`, `update_status` | OTA／SD 更新進度列 |
| `main_screen` | `connection_status` | 導覽鎖定指示 |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, 所有系統資訊 | 韌體與機器資訊顯示 |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | 換刀工作流程狀態 |
| `activity_monitoring` | `server_status` | 活動逾時追蹤 |

### 由 `handle()` 呼叫

`handle()` 由 `tft_ui_task` → `UIManager::handle()` 在每個 LVGL 計時器滴答時呼叫。  
完整的 UI 任務迴圈與系統初始化請見 [`esp3d_core.md`](esp3d_core.md)。

```mermaid
graph LR
    TICK["FreeRTOS LVGL 滴答計時"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["螢幕回呼\nLVGL 小工具更新"]
```

---

## 12. 設定常數

定義於 `main/modules/values/esp3d_values.h`：

| 常數 | 值 | 用途 |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | **所有**值共用的訂閱槽位總數。在 a14 中由 38 提高：預算 = 永久訂閱者（連線／韌體狀態元件、嚴重警示、活動監控：約 6 個）＋同時存活的最大畫面（CNC 點動畫面：含 WCS 徽章／按鈕共 33 個）。若為 38，點動畫面的訂閱會失敗，且歸零按鈕會消失。每個槽位的成本：8 位元組的堆積記憶體＋4 位元組的 LVGL 任務堆疊（`handle()` 快照） |
| `MAX_VALUE_LENGTH` | `128` | 更新佇列中緩衝的最大字串長度 |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | 待處理更新用的環形佇列容量 |
| `INVALID_SLOT_INDEX` | `-1` | 哨兵值：鏈結串列結束／無訂閱者 |

> **容量調整指引：**
>
> - 若 `subscribe()` 回傳 `false`，請提高 `MAX_TOTAL_SUBSCRIBERS`。
> - 若記錄出現 "Update queue full"，請提高 `MAX_UPDATE_QUEUE_SIZE`。
> - 這兩個常數都在 `uint8_t` / `int8_t` 範圍內；請保持數值較小，以符合 ESP32 堆積記憶體與結構體大小的限制。
> - `MAX_VALUE_LENGTH`（佇列緩衝區）與定義表中各值的 `size` 無關；即使定義允許更長，超過 128 位元組的值在佇列中仍會被截斷。

---

## 13. 相關文件

| 文件 | 相關性 |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | 核心平台、`ESP3DX::begin()`、系統初始化與 LVGL 任務 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 各傳輸層如何設定 `connection_status` 與 `server_status` |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode 處理程式如何解析韌體回應並寫入 CNC 數值 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 在工作串流期間驅動數值更新的狀態機 |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 各畫面如何訂閱數值並回應回呼 |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 與畫面建立／銷毀綁定的訂閱／取消訂閱生命週期 |
| [`esp3d_log.md`](esp3d_log.md) | values 模組各處使用的記錄巨集（`esp3d_log`、`esp3d_log_e`） |
