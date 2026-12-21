---
title: "活動監控"
---

# 活動監控

## 簡介

`activity_monitoring`（`main/display/activity_monitoring.cpp/.h`）是實作吊掛式顯示器畫面閒置逾時與喚醒／睡眠行為的顯示層模組。它將平台層的 [`esp3d_activity_manager`](esp3d_activity_manager.md) 元件與 UI 系統其餘部分橋接起來：從 NVS 設定讀取已配置的逾時值、接上背光淡出動畫、以活動來源的身分訂閱連線狀態變化，並透過 LVGL 計時器驅動週期性的逾時檢查。

當 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 啟用時，模組會在可設定的閒置時間之後將畫面逐漸調暗至全黑，並在下一次使用者觸控或系統事件時恢復全亮度。當此功能停用時，模組仍會初始化其 LVGL 計時器（主體為 no-op），因此呼叫端永遠不需要針對該建置旗標加上保護。

整個模組都執行於 **Core 1**（LVGL 任務）上。不會進行任何跨核心呼叫。

---

## 在 UI 層中的位置

```mermaid
graph TD
    subgraph "UI 層 - main/display/"
        ACT["activity_monitoring\n(本模組)"]
        UI["ui_core\nUIManager / LVGL 任務"]
        SCR["common_screens\n啟動畫面 → setup() 呼叫者"]
        CNC["cnc_shared\n主畫面 → setup() 呼叫者"]
    end

    subgraph "平台元件"
        MGR["esp3d_activity_manager\nC 廣播器 + ActivitySubscriber"]
    end

    subgraph "平台服務"
        SETS["ESP3DSettings\n(NVS)"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|"lv_timer_create (1000 ms)"| UI
    ACT -->|"readUint32 / readByte"| SETS
    ACT -->|"訂閱 server_status"| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"BSP 觸控／按鈕回呼\nactivity_process_event()"| BSP["BSP board_init\n(所有開發板)"]
```

For the full architecture of `esp3d_activity_manager` (broadcaster, `ActivitySubscriber` state machine, BSP integration pattern) see [esp3d_activity_manager.md](esp3d_activity_manager.md).

---

## 模組架構

The module has two concrete artefacts: a **global subscriber object** and a **private LVGL timer**, joined by the single public function `setup()`.

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["LVGL 計時器\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n（僅呼叫一次）"]
        SRV["onServerStatusActivity()\nserver_status 監聽器"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — 全域畫面訂閱者

於靜態初始化階段建構，早於 `setup()` 被呼叫。其逾時值起始為 `0`（停用），並在 `initialize()` 內設定為 NVS 的值。

**喚醒 lambda**（當 `activity_process_event()` 喚醒處於睡眠中的訂閱者時觸發）：

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**睡眠 lambda**（當 `handle()` 偵測到已流逝時間 ≥ 逾時值時觸發）：

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **LVGL 注意事項：** `vTaskDelay()` 是在睡眠 lambda 內被呼叫，而該 lambda 執行於 LVGL 計時器回呼之中。此延遲是有上限的（完整淡出最多約 1.25 秒），且可立即透過 `interruptFade()` 中斷。請勿在此回呼中加入更重的作業。

---

## 初始化流程

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- 否 --> C["讀取 esp3d_screen_timeout\n(NVS，uint32_t 秒 → 毫秒)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- 是 --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- 否 --> Z["return"]
    H -- 是 --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- 是 --> Z
    I -- 否 --> J["g_screenSubscriber.enable()\n向 activity_manager 註冊插槽\n_isActive = true"]
    J --> Z
```

`setup()` is **idempotent** — it is safe to call from multiple screens:

| Call | Effect |
|---|---|
| First call (e.g., splash screen) | Runs full initialisation: reads NVS, starts LVGL timer, subscribes to `server_status`, enables subscriber |
| Subsequent calls (e.g., main screen) | No-op if subscriber is already enabled; re-enables it if it was explicitly disabled |

---

## 資料流

### 週期性逾時檢查（LVGL 計時器 → 睡眠）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務（核心 1）
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as 背光驅動程式

    loop 每 1000 毫秒
        LVGL->>TCB: 觸發計時器
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout 且 _isActive
            GS->>GS: _isActive = false
            GS->>BL: sleep lambda → 淡出至 0（每步 50 毫秒）
        else
            GS->>GS: 無操作－仍在逾時視窗內
        end
    end
```

### 連線狀態事件 → 畫面喚醒

```mermaid
sequenceDiagram
    participant NET as 網路／傳輸層
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt 畫面原本處於睡眠
        GS->>GS: _isActive = true
        GS->>BL: 喚醒 lambda → 恢復亮度
    end
```

This ensures the screen wakes whenever a CNC connection is established or lost, even with no physical user input.

### 硬體輸入 → 喚醒／直通

This path is owned by the BSP layer, not by this module. See [esp3d_activity_manager.md](esp3d_activity_manager.md) — *BSP Integration Pattern* and *Data Flow: Input Event to Screen Wake-Up* for the full sequence, including how `activity_process_event()` returns `false` to suppress the first touch on wake-up.

---

## 亮度漸變動畫

```mermaid
flowchart LR
    A["_onSleep() 被呼叫\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\n且 _fading？"}
    D -- 是 --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- 否 --> F{"_fading 仍為 true？"}
    F -- 是 --> G["backlight_set(0)\n_fading = false\n（已完成）"]
    F -- 否 --> H["被喚醒中斷\n不再寫入"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

喚醒 lambda 中的 `interruptFade()` 呼叫會以原子方式清除 `_fading`，使淡出迴圈在下一輪迭代時直接結束，而不會寫入 `backlight_set(0)`。隨後喚醒 lambda 會立即寫入目標亮度。

---

## 執行時設定

### 初始化時讀取的設定

| 設定索引 | 型別 | 用途 |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t`（秒） | 閒置門檻值；`0` 表示停用逾時 |
| `esp3d_brightness_level` | `uint8_t` | 喚醒時恢復的亮度；淡出的起始點 |

兩者皆透過 `esp3dXsettings` 讀取。關於 `ESP3DSettings` 的 NVS API，請參見 [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)。

### 執行期間更新逾時

畫面逾時設定畫面（`screen_timeout_screen.cpp`）可在執行期間更新逾時值，無需重新啟動系統：

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` 會重設閒置計時並標記 `_isActive = true`，避免在逾時先前已過期的情況下造成錯誤的立即睡眠。

---

## 建置設定

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| 符號 | OFF 時 |
|---|---|
| `g_screenSubscriber` | 不會被編譯 |
| 喚醒／睡眠 lambda | 不會被編譯 |
| `onServerStatusActivity` | 不會被編譯 |
| LVGL 計時器 | 會建立，但回呼主體為空的 no-op |
| `setup()` | 可安全呼叫；會記錄 `system_initialized` 並建立計時器 |

呼叫端不需要在 `ActivityMonitoring::setup()` 外圍加上編譯期條件保護。

---

## 公開 API

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| 屬性 | 說明 |
|---|---|
| 執行緒 | 必須從 LVGL 任務（Core 1）呼叫 |
| 冪等性 | 是 — 可從任何畫面、以任何次數安全呼叫 |
| 首次呼叫的副作用 | 讀取 NVS、啟動 LVGL 計時器、訂閱 `server_status`、啟用訂閱者 |
| 後續呼叫的副作用 | 若訂閱者處於停用狀態則啟用；已啟用時為 no-op |
| 是否需要功能開關保護 | 否 — 無論 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 為何都可安全呼叫 |

### `ActivityMonitoring::g_screenSubscriber`（受功能開關控制）

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

對外公開以供兩種使用情境：
1. **執行期間更新逾時** — 在設定畫面中呼叫 `g_screenSubscriber.setTimeout(ms)`。
2. **狀態查詢** — 供診斷畫面使用 `g_screenSubscriber.isActive()`、`g_screenSubscriber.getElapsedTime()`。

對於標準的「使用者有動作」通知路徑，請從 activity manager 呼叫 `activity_process_event()`（BSP 回呼已經這樣做了）。

---

## 關鍵設計決策

| 決策 | 理由 |
|---|---|
| 使用 LVGL 計時器（而非 FreeRTOS 任務） | 逾時檢查是每秒一次的輕量檢查。放在 LVGL 計時器內執行可避免專屬任務、堆疊配置以及任何同步開銷。 |
| `_fading` 為 `static volatile bool` | 睡眠 lambda 執行於 Core 1 的 LVGL 計時器回呼內。喚醒路徑同樣在 Core 1 上執行（透過 LVGL 輸入回呼中的 `activity_process_event()`）。`volatile` 旗標即已足夠；由於兩條路徑共用同一核心，不需要 mutex。 |
| 畫面訂閱者的 `linkedToUI = true` | 第一次觸控必須喚醒畫面，而不是觸發 UI 元件。這點由 `activity_process_event()` 向 BSP 輸入回呼回傳 `false` 來強制執行，該回呼接著回報 `LV_INDEV_STATE_RELEASED`，而不是把座標傳給 LVGL。 |
| 訂閱 `server_status` | 連線事件是有意義的 UI 狀態轉換。無論是否有實體操作，在連線／中斷連線的過程中畫面都應保持喚醒。 |
| 冪等的 `setup()` | 畫面會被建立與銷毀。`setup()` 的呼叫者（例如主畫面）並不知道啟動畫面是否已執行過初始化。單一冪等的進入點消除了彼此協調的需要。 |

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | 完整的 ActivitySubscriber 狀態機、C 廣播器 API、BSP 整合模式、輸入事件消費序列 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 畫面生命週期；`setup()` 在啟動畫面與主畫面 `create()` 函式中的呼叫位置 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 安全的 LVGL 計時器模式；適用於活動計時器的物件生命週期規則 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 喚醒／睡眠 lambda 所使用的 `disp_backlight` API（`backlight_set`、`backlight_config_t`） |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` 的 NVS 讀取與 `ESP3DValues` 訂閱 API |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | `activity_process_event()` 的回傳值如何在 BSP 輸入管線中抑制喚醒觸控事件 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | heap 記憶體預算背景，說明靜態訂閱者表的設計 |
