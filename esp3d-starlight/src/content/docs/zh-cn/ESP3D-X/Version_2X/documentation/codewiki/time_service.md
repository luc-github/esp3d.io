---
title: "时间服务 — ESP3D-X 参考"
---

# 时间服务 — ESP3D-X 参考

功能开关：`ESP3D_TIMESTAMP_FEATURE`

时间服务负责管理系统时钟同步。启用后，它可以通过 NTP（互联网时间）同步，也可以接受手动提供的时间戳。它属于 **网络与 Web 服务** 分组，NTP 运行需要一个活动的 WiFi STA 连接。

---

## 文件

| 文件 | 作用 |
|---|---|
| `main/modules/time/esp3d_time_service.h` | `TimeService` 类声明 |
| `main/modules/time/esp3d_time_service.cpp` | 完整实现 |

---

## 全局实例

```cpp
extern TimeService esp3dTimeService;
```

在 `.cpp` 文件中定义的唯一直例。所有调用方都直接使用该实例。

---

## 类声明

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

## 生命周期

### `begin()` → `bool`

1. 无条件调用 `end()`，以重置任何先前状态。
2. 无论互联网时间设置如何，都通过 `updateTimeZone(true)` 应用当前时区。
3. 如果未设置 `esp3d_use_internet_time`，则立即返回 `true`（手动模式——已应用时区，未启动 SNTP）。
4. 检查当前活动的网络模式。只有在 **WiFi STA 模式**（`ESP3DNetworkMode::wifi_sta`）下才会启动 NTP。其他所有模式——off、AP、AP-config、AP-limited、BT-serial、BT-BLE——都返回 `false`。
5. 从 NVS 键 `esp3d_time_server1`、`esp3d_time_server2`、`esp3d_time_server3` 加载 NTP 服务器 URL（最多 `CONFIG_LWIP_SNTP_MAX_SERVERS` 个服务器；空字符串会被跳过）。
6. 配置 `SNTP_OPMODE_POLL` 和 `SNTP_SYNC_MODE_IMMED`，注册每个服务器，并调用 `esp_sntp_init()`。
7. 将起始 tick 记录到 `_dispatch_time`，开始超时倒计时。

### `handle()`

由主应用循环调用。仅当 `_started` 为 `true` 且 `_dispatch_time != 0`（等待 NTP 同步）时才活动。

**轮询间隔：**每 `TIMEOUT_NTP_REFRESH` = **5 000 ms**。

每次轮询：
- 调用 `time(nullptr)`，并检查结果是否为 1970 年之后（`> 0`）。
- 时间有效时：格式化时间戳并推送到 `ESP3DValuesIndex::status_bar_label`（在定义了 `ESP3D_HAS_STATUS_BAR` 时），然后将 `_dispatch_time` 设为 `0` 以停止轮询。
- 超时时（`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**）：记录失败日志，将 `_dispatch_time` 设为 `0`，并停止且不再重试。

### `end()`

如果之前已启动，则停止 SNTP（`esp_sntp_stop()`），将所有私有成员重置为默认值，并将 `_started` 设为 `false`。

---

## 时间常量

| 常量 | 值 | 用途 |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms（3 分钟） | 在 `begin()` 之后等待 NTP 同步成功的最长时间 |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | `handle()` 轮询检查之间的间隔 |

---

## NTP 配置

| NVS 设置键 | 含义 |
|---|---|
| `esp3d_use_internet_time` | `true` = NTP 同步；`false` = 仅手动 |
| `esp3d_time_server1` | 主 NTP 服务器 URL |
| `esp3d_time_server2` | 备用 NTP 服务器 URL |
| `esp3d_time_server3` | 第三 NTP 服务器 URL |

SNTP 的配置为：
- `SNTP_OPMODE_POLL` — 周期性轮询
- `SNTP_SYNC_MODE_IMMED` — 立即应用接收到的时间（而非渐进调整）

---

## 时区处理

### 存储格式（`esp3d_timezone` NVS 键）

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### POSIX 符号取反

POSIX 的 `TZ` 环境变量使用的符号与 UTC 偏移约定**相反**。`updateTimeZone()` 在调用 `setenv("TZ", ...)` / `tzset()` 之前会取反符号：

| NVS 值 | 得到的 `TZ` 字符串 |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true`：首先从 NVS 读取 `esp3d_timezone`。
- `fromsettings = false`（默认）：使用缓存的 `_time_zone` 成员。
- 校验该字符串是否符合 `[+-]HH:MM` 格式。
- 调用 `setenv("TZ", converted, 1)`，然后调用 `tzset()`。
- 如果格式无效或 `setenv` 失败，则返回 `false`。

### `setTimeZone(const char* stime)` → `bool`

将字符串存入 `_time_zone` 并调用 `updateTimeZone()`。**不会**持久化到 NVS——如果需要持久化，调用方必须保存到设置中。

### `getTimeZone()` → `const char*`

返回 `_time_zone.c_str()`。其有效性持续到下一次 `setTimeZone()` 或 `end()` 调用为止。

### `_get_time_zone_offset_min()` → `int`（私有）

以**分钟**为单位返回时区偏移，对 `+` 时区取反符号（POSIX 约定）。`setTime()` 在应用手动提供的时间戳时用它计算正确的 `timeval`。

---

## 手动时间

### `setTime(const char* stime)` → `bool`

解析 ISO-8601 时间戳字符串，并通过 `settimeofday()` 设置系统时钟。

接受的格式：
- `%Y-%m-%dT%H:%M:%S`（含秒）
- `%Y-%m-%dT%H:%M`（不含秒）

字符串中的任何时区后缀都会被忽略；改为通过 `_get_time_zone_offset_min()` 应用已存储的 `_time_zone` 偏移。

如果解析失败，则返回 `false`。

---

## 当前时间输出

### `getCurrentTime()` → `const char*`

返回按以下格式化的当前本地时间：

```
%Y-%m-%d %H:%M:%S
```

示例：`"2026-09-01 14:32:07"`

> **警告：**返回值指向内部的**静态缓冲区**。每次调用都会覆盖它，并且在并发调用方之间**不是线程安全的**。

---

## 状态栏集成

当定义了 `ESP3D_HAS_STATUS_BAR` 时，`handle()` 在 NTP 同步成功后将格式化后的时间字符串推送到可观察系统：

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

此更新只触发一次——在收到第一个有效时间之后立即触发——而不是在每次轮询时触发。

---

## 网络模式限制

NTP 的启动取决于调用 `begin()` 时的网络模式：

| 网络模式 | 是否启动 NTP |
|---|---|
| `wifi_sta` | 是 |
| `wifi_ap` | 否 |
| `wifi_ap_config` | 否 |
| `wifi_ap_limited` | 否 |
| `off` | 否 |
| `bt_serial` | 否 |
| `bt_ble` | 否 |

在所有非 STA 模式下，`begin()` 都返回 `false`。时区仍会被无条件应用。

---

## 状态查询

| 方法 | 返回值 |
|---|---|
| `started()` | 如果 `begin()` 成功且尚未调用 `end()`，则为 `true` |
| `isInternetTime(bool readfromsettings = false)` | 如果 NTP 模式处于活动状态则为 `true`；当 `readfromsettings = true` 时从 NVS 读取 |

---

## 设置键汇总

| 键 | 读取方 |
|---|---|
| `esp3d_use_internet_time` | `begin()`、`isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

所有读取都通过 [ESP3DSettings](config_file.md)（基于 NVS）进行。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [连接管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 提供在 `begin()` 中查询的活动网络模式，用于控制 NTP 启动 |
| [ESP3DSettings](config_file.md) | 为全部五个设置键提供 NVS 读取 |
| [ESP3DValues](values.md) | 在 NTP 同步成功后接收 `status_bar_label` 推送 |
| [mDNS](mdns.md) | 在 `_device-info._tcp` 的 TXT 记录中通告 `time = "ntp"` / `"manual"` |
