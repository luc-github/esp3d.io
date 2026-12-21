---
title: "新增即時數值"
---

# 新增即時數值
相關原始程式檔

- [main/display/cnc/esp3d_system_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/esp3d_system_translations_defs.inc)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/cnc/screens/main_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp)
- [main/display/cnc/screens/settings_list_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/settings_list_screen.cpp)
- [main/display/esp3d_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_defs.inc)
- [main/display/screens/polling_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp)
- [main/display/screens/screen_timeout_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/screen_timeout_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/esp3d_system_values_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)

本頁說明如何擴充 ESP3DValues 的發布／訂閱（pub/sub）系統，以新增新的即時資料串流，並將其從 G-code 處理程式或網路模組傳遞至 UI 畫面。這對於在手持介面（pendant interface）中顯示新的韌體資訊、機器狀態或感測器資料而言至關重要。

---

## 系統架構

`ESP3DValues` 系統提供一個集中式的發布／訂閱架構，可將即時資料從各種服務分送到多個 UI 元件，而無需緊密耦合。單例（singleton）實體 `esp3dXValues` 負責管理所有全域狀態。資料通常透過 `set_value()` 進入系統，並透過回呼通知傳遞給訂閱者。

### 資料流程圖

標題：「即時數值傳遞流程」

```mermaid
flowchart LR
    subgraph subGraph4 ["訂閱者（畫面）"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["訂閱 API"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["發布 API"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["通知所有訂閱者"]
    end
    subgraph subGraph1 ["ESP3DValues 核心"]
        VALUES_MGR["esp3dXValues（全域實體）"]
        INDEX_ENUM["ESP3DValuesIndex（列舉）"]
        STORAGE["數值儲存（_buffer_pool）"]
        SUBSCRIBERS["訂閱註冊表（_subscriber_pool）"]
    end
    subgraph subGraph0 ["資料來源"]
        GCODE_HANDLER["ESP3DGCodeHandlerService processStatus()"]
        NETWORK["ESP3DWebsocketClient onWebsocketEvent()"]
        UPDATE["update_screen.cpp updateCallbackWithDisplay()"]
    end
    GCODE_HANDLER --> SET_VALUE
    NETWORK --> SET_VALUE
    UPDATE --> SET_VALUE
    SET_VALUE --> VALUES_MGR
    VALUES_MGR --> STORAGE
    VALUES_MGR --> NOTIFY
    NOTIFY --> SUBSCRIBERS
    SUBSCRIBE --> SUBSCRIBERS
    UNSUBSCRIBE --> SUBSCRIBERS
    GET_VALUE --> STORAGE
    SUBSCRIBERS --> UPDATE_SCR
    SUBSCRIBERS --> FW_STATUS_SCR
    SUBSCRIBERS --> FW_COMP
    SUBSCRIBERS --> MAIN_SCR
```

資料來源：

- 更新（update）中 `set_value` 的用法：[main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- 主畫面（main）中 `subscribe` 的用法：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- 狀態畫面（status screen）中 `subscribe` 的用法：[main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## 數值索引定義

所有即時數值都是透過 `ESP3DValuesIndex` 列舉來識別。此系統採用 X-Macro 模式，以維持列舉與存放於 RAM/Flash 中的靜態定義之間的一致性。

### 定義相關的關鍵檔案

1. `esp3d_system_values_defs.inc`：包含系統層級的數值，例如位置字串（`position_wx`）、覆寫設定，以及工作管理資料 [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`：包含依目標平台（target）定義的韌體專屬數值（例如 FluidNC 與 grblHAL）。
3. `esp3d_values.h`：使用上述 include 檔案動態宣告 `ESP3DValuesIndex` 列舉。

### 常見的數值類別

| 索引 | 用途 | 訂閱者範例 |
| --- | --- | --- |
| `server_status` | 連線狀態：'C'（已連線）、'T'（連線中）、'?'（未連線） | `main_screen.cpp` 中的 `onConnectionStatusUpdate`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | 機器狀態（Idle、Run、Hold、Alarm） | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | MSG:ERR 或 MSG:INFO 訊息的緩衝區 | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | 燒錄進度百分比（0-100） | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

資料來源：

- `esp3d_system_values_defs.inc` 的內容：[main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- 連線狀態處理：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- 燒錄進度處理：[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## 新增數值索引

若要新增即時數值，請依照以下步驟進行：

### 1. 更新定義 Include

使用 `ESP3D_VAL_DEF` 巨集將新數值加入 `esp3d_system_values_defs.inc`。你必須指定儲存該數值字串表示法所需的緩衝區大小（以位元組為單位）。

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*目前定義的參考：*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. 發布數值

在 `esp3dXValues` 全域執行個體上使用 `set_value` 方法。

`update_screen.cpp` 的範例：
更新服務回呼至 UI，UI 再將進度傳遞給全域數值系統：
[main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                         std::to_string(percent).c_str());
```

---

## 在畫面中訂閱數值

畫面與 UI 元件會訂閱數值更新，以便即時作出反應。

### 程式碼實體對應：訂閱生命週期

標題：「GenericScreen 中的訂閱生命週期」

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: 畫面建立
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true（已註冊）
    Note over SCR: 處理函式接收狀態
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: 畫面銷毀
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true（已移除）
```

資料來源：

- 狀態畫面訂閱：[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- 主畫面訂閱：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### 實作模式

1. 定義回呼（Callback）：回呼簽名必須為 `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)`。
2. 過濾動作：一律檢查 `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. 更新 LVGL 物件：在更新 UI 元素之前，務必使用 `lv_obj_is_valid()` 驗證物件是否有效 [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. 取消訂閱：在 `prepareForDestruction()` 中移除訂閱，避免系統呼叫指向已銷毀畫面的指標。

---

## 最佳實踐

| 需求 | 實作細節 |
| --- | --- |
| 取消訂閱 | 必須在 `prepareForDestruction` 中為系統值與目標值（target values）呼叫 [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| 初始同步 | 訂閱之後，回呼不會自動觸發。您可能需要呼叫 `get_value(index)` 來設定初始的 UI 狀態。 |
| 堆積（Heap）安全 | 避免在回呼內放入複雜邏輯；只更新標籤、樣式或圖示。 |
| 傳回值 | 傳回 `true` 以維持訂閱。傳回 `false` 會使 `esp3dXValues` 自動移除該訂閱者。 |

資料來源：

- 銷毀防護（destruction guard）的用法：[main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- 回呼傳回邏輯：[main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- UI 重新整理模式：[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
