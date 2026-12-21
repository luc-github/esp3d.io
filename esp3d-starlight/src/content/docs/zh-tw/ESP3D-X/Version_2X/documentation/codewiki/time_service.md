---
title: "時間服務 — ESP3D-X 參考"
---

# 時間服務 — ESP3D-X 參考

守衛：`ESP3D_TIMESTAMP_FEATURE`

時間服務負責管理系統時鐘同步。啟用後，可透過 NTP（網際網路時間）同步，或接受手動提供的時間戳記。它屬於 **Network & Web Services** 群組，且 NTP 運作需要作用中的 WiFi STA 連線。

---

## 檔案

| 檔案 | 角色 |
|---|---|
| `main/modules/time/esp3d_time_service.h` | `TimeService` 類別宣告 |
| `main/modules/time/esp3d_time_service.cpp` | 完整實作 |

---

## 全域實體

```cpp
extern TimeService esp3dTimeService;
```

在 `.cpp` 檔案中定義的單一 singleton。所有呼叫端都直接使用此實體。

---

## 類別宣告

```cpp
class TimeService final {
 public:
  TimeService();
  ~TimeService();
  bool begin();
  void end();
  void handle();
  const char* getCurrentTime();
  const char* getTimeZone();
  bool updateTimeZone(bool fromsettings = false);
  bool setTime(const char* stime);
  bool setTimeZone(const char* stime);
  bool started();
  bool isInternetTime(bool readfromsettings = false);
 private:
  int _get_time_zone_offset_min();
  bool _started;
  uint64_t _dispatch_time;
  bool _is_internet_time;
  std::string _time_zone;
  std::string _server_url[CONFIG_LWIP_SNTP_MAX_SERVERS];
  uint8_t _server_count;
};
```

---

## 生命週期

### `begin()` → `bool`

1. 無條件呼叫 `end()`，以重設任何先前狀態。
2. 無論網際網路時間設定為何，一律透過 `updateTimeZone(true)` 套用目前時區。
3. 若**未**設定 `esp3d_use_internet_time`，則立即回傳 `true`（手動模式 — 已套用時區，未啟動 SNTP）。
4. 檢查作用中的網路模式。只有在 **WiFi STA 模式**（`ESP3DNetworkMode::wifi_sta`）下才會啟動 NTP。其他所有模式 — off、AP、AP-config、AP-limited、BT-serial、BT-BLE — 皆回傳 `false`。
5. 從 NVS 鍵值 `esp3d_time_server1`、`esp3d_time_server2`、`esp3d_time_server3` 載入 NTP 伺服器 URL（最多 `CONFIG_LWIP_SNTP_MAX_SERVERS` 個伺服器；空字串會被略過）。
6. 設定 `SNTP_OPMODE_POLL` 與 `SNTP_SYNC_MODE_IMMED`，註冊每個伺服器，並呼叫 `esp_sntp_init()`。
7. 將啟動時的 tick 記錄到 `_dispatch_time`，以開始逾時倒數。

### `handle()`

由主應用程式迴圈呼叫。只有在 `_started` 為 `true` 且 `_dispatch_time != 0`（等待 NTP 同步）時才作用。

**輪詢間隔：**每 `TIMEOUT_NTP_REFRESH` = **5 000 ms**。

每次輪詢時：
- 呼叫 `time(nullptr)`，並檢查結果是否為 1970 年之後（`> 0`）。
- 時間有效時：格式化時間戳記並推送到 `ESP3DValuesIndex::status_bar_label`（若有定義 `ESP3D_HAS_STATUS_BAR`），然後設定 `_dispatch_time = 0` 以停止輪詢。
- 逾時時（`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**）：記錄失敗、設定 `_dispatch_time = 0`，並停止且不再重試。

### `end()`

若先前已啟動，則停止 SNTP（`esp_sntp_stop()`），將所有私有成員重設為預設值，並設定 `_started = false`。

---

## 計時常數

| 常數 | 值 | 用途 |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms（3 分鐘） | `begin()` 之後等待 NTP 同步成功的最長時間 |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | `handle()` 輪詢檢查之間的間隔 |

---

## NTP 設定

| NVS 設定鍵 | 含義 |
|---|---|
| `esp3d_use_internet_time` | `true` = NTP 同步；`false` = 僅限手動 |
| `esp3d_time_server1` | 主要 NTP 伺服器 URL |
| `esp3d_time_server2` | 次要 NTP 伺服器 URL |
| `esp3d_time_server3` | 第三 NTP 伺服器 URL |

SNTP 的設定為：
- `SNTP_OPMODE_POLL` — 週期性輪詢
- `SNTP_SYNC_MODE_IMMED` — 立即套用收到的時間（非漸進調整）

---

## 時區處理

### 儲存格式（`esp3d_timezone` NVS 鍵）

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### POSIX 符號反轉

POSIX 的 `TZ` 環境變數使用與 UTC 偏移慣例**相反**的符號。`updateTimeZone()` 在呼叫 `setenv("TZ", ...)` / `tzset()` 之前會先反轉符號：

| NVS 值 | 產生的 `TZ` 字串 |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true`：先從 NVS 讀取 `esp3d_timezone`。
- `fromsettings = false`（預設）：使用快取的 `_time_zone` 成員。
- 驗證字串是否符合 `[+-]HH:MM` 格式。
- 呼叫 `setenv("TZ", converted, 1)`，接著呼叫 `tzset()`。
- 若格式無效或 `setenv` 失敗，則回傳 `false`。

### `setTimeZone(const char* stime)` → `bool`

將字串存入 `_time_zone` 並呼叫 `updateTimeZone()`。**不會**寫入 NVS 保存 — 若需要保存，呼叫端必須自行存入設定。

### `getTimeZone()` → `const char*`

回傳 `_time_zone.c_str()`。有效到下一次呼叫 `setTimeZone()` 或 `end()` 為止。

### `_get_time_zone_offset_min()` → `int`（私有）

以**分鐘**為單位回傳時區偏移量，且 `+` 時區的符號會取反（POSIX 慣例）。`setTime()` 使用它來計算套用手動提供的時間戳記時正確的 `timeval`。

---

## 手動時間

### `setTime(const char* stime)` → `bool`

解析 ISO-8601 時間戳記字串，並透過 `settimeofday()` 設定系統時鐘。

可接受的格式：
- `%Y-%m-%dT%H:%M:%S`（含秒）
- `%Y-%m-%dT%H:%M`（不含秒）

字串中任何時區後綴都會被忽略；改為透過 `_get_time_zone_offset_min()` 套用已儲存的 `_time_zone` 偏移量。

若解析失敗則回傳 `false`。

---

## 目前時間輸出

### `getCurrentTime()` → `const char*`

以下列格式回傳目前的本地時間：

```
%Y-%m-%d %H:%M:%S
```

範例：`"2026-09-01 14:32:07"`

> **警告：**傳回值指向內部的**靜態緩衝區**。每次呼叫都會覆寫它，且在並發呼叫端之間**不是執行緒安全**的。

---

## 狀態列整合

若有定義 `ESP3D_HAS_STATUS_BAR`，`handle()` 會在 NTP 同步成功後，將格式化後的時間字串推送到可觀察的系統：

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

此更新只觸發一次 — 在收到第一個有效時間之後立即觸發 — 而非每次輪詢 tick 都觸發。

---

## 網路模式限制

NTP 的啟動取決於呼叫 `begin()` 時的網路模式：

| 網路模式 | 是否啟動 NTP |
|---|---|
| `wifi_sta` | 是 |
| `wifi_ap` | 否 |
| `wifi_ap_config` | 否 |
| `wifi_ap_limited` | 否 |
| `off` | 否 |
| `bt_serial` | 否 |
| `bt_ble` | 否 |

在所有非 STA 模式下，`begin()` 皆回傳 `false`。時區仍會無條件被套用。

---

## 狀態查詢

| 方法 | 回傳 |
|---|---|
| `started()` | 若 `begin()` 成功且尚未呼叫 `end()`，則為 `true` |
| `isInternetTime(bool readfromsettings = false)` | 若 NTP 模式作用中則為 `true`；當 `readfromsettings = true` 時從 NVS 讀取 |

---

## 設定鍵摘要

| 鍵 | 讀取者 |
|---|---|
| `esp3d_use_internet_time` | `begin()`、`isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

所有讀取都透過 [ESP3DSettings](config_file.md)（以 NVS 為後端）進行。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [連線管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 提供 `begin()` 中查詢的作用中網路模式，以決定是否啟動 NTP |
| [ESP3DSettings](config_file.md) | 為全部五個設定鍵提供 NVS 讀取 |
| [ESP3DValues](values.md) | 在 NTP 同步成功後接收 `status_bar_label` 推送 |
| [mDNS](mdns.md) | 在 `_device-info._tcp` TXT 記錄中公告 `time = "ntp"` / `"manual"` |
