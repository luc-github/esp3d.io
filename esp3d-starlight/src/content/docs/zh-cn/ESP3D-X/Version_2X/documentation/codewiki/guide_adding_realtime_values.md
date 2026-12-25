---
title: "添加实时数值"
---

# 添加实时数值
相关源文件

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

本页说明如何扩展 ESP3DValues 发布/订阅系统，以添加新的实时数据流，使其从 G-code 处理程序或网络模块传播到 UI 屏幕。这对于在手柄控制器界面中显示新的固件信息、机器状态或传感器数据至关重要。

---

## 系统架构

`ESP3DValues` 系统提供了一个集中式的发布/订阅架构，用于将来自各种服务的实时数据分发给多个 UI 组件，而无需紧密耦合。单例实例 `esp3dXValues` 管理所有全局状态。数据通常通过 `set_value()` 进入系统，并通过回调通知发送给订阅者。

### 数据流图

标题："实时数值传播流程"

```mermaid
flowchart LR
    subgraph subGraph4 ["订阅者（屏幕）"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["订阅 API"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["发布 API"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["通知所有订阅者"]
    end
    subgraph subGraph1 ["ESP3DValues 核心"]
        VALUES_MGR["esp3dXValues（全局实例）"]
        INDEX_ENUM["ESP3DValuesIndex（枚举）"]
        STORAGE["数值存储（_buffer_pool）"]
        SUBSCRIBERS["订阅注册表（_subscriber_pool）"]
    end
    subgraph subGraph0 ["数据源"]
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

Sources:

- `set_value` 在更新中的用法：[main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- `subscribe` 在主屏幕中的用法：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- `subscribe` 在状态屏幕中的用法：[main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## 值索引定义

所有实时值都由 `ESP3DValuesIndex` 枚举标识。该系统使用 X-Macro 模式来保持枚举与存储在 RAM/Flash 中的静态定义之间的一致性。

### 定义相关的关键文件

1. `esp3d_system_values_defs.inc`：包含系统级值，包括位置字符串（`position_wx`）、覆盖值和作业管理数据 [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`：包含按目标定义的固件特定值（例如 FluidNC 与 grblHAL）。
3. `esp3d_values.h`：使用上述包含文件动态声明 `ESP3DValuesIndex` 枚举。

### 常见的值类别

| 索引 | 用途 | 订阅者示例 |
| --- | --- | --- |
| `server_status` | 连接状态：'C'（已连接）、'T'（正在连接）、'?'（未连接） | `main_screen.cpp` 中的 `onConnectionStatusUpdate`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | 机器状态（Idle、Run、Hold、Alarm） | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | 用于存放 MSG:ERR 或 MSG:INFO 消息的缓冲区 | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | 刷写进度百分比（0-100） | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- `esp3d_system_values_defs.inc` 内容：[main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- 连接状态处理：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- 更新进度处理：[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## 添加新的值索引

要添加新的实时值，请按以下步骤操作：

### 1. 更新定义包含文件

使用 `ESP3D_VAL_DEF` 宏将新值添加到 `esp3d_system_values_defs.inc` 中。你必须指定保存该值的字符串表示形式所需的缓冲区大小（以字节为单位）。

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*当前定义的参考：*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. 发布值

在 `esp3dXValues` 全局实例上使用 `set_value` 方法。

来自 `update_screen.cpp` 的示例：更新服务回调到界面，界面再将进度传播到全局值系统：[main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## 在屏幕中订阅值

屏幕和界面组件订阅值更新，以便实时作出响应。

### 代码实体映射：订阅生命周期

标题为：“GenericScreen 中的订阅生命周期”

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: 创建屏幕
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: 返回 true（已注册）
    Note over SCR: 处理程序接收状态
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: 销毁屏幕
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: 返回 true（已移除）
```

来源：

- 状态屏幕订阅：[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- 主屏幕订阅：[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### 实现模式

1. 定义回调：回调签名必须为 `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)`。
2. 过滤动作：始终检查 `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. 更新 LVGL 对象：在更新 UI 元素之前，务必使用 `lv_obj_is_valid()` 验证对象是否有效 [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. 取消订阅：在 `prepareForDestruction()` 中移除订阅，防止系统调用指向已销毁屏幕的指针。

---

## 最佳实践

| 要求 | 实现细节 |
| --- | --- |
| 取消订阅 | 必须对系统值和目标值都在 `prepareForDestruction` 中调用 [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| 初始同步 | 订阅之后，回调不会自动触发。你可能需要调用 `get_value(index)` 来设置初始 UI 状态。 |
| 堆内存安全 | 避免在回调中编写复杂逻辑；只更新标签、样式或图标。 |
| 返回值 | 返回 `true` 以保持订阅。返回 `false` 会导致 `esp3dXValues` 自动移除该订阅者。 |

来源：

- 销毁保护用法：[main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- 回调返回逻辑：[main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- UI 刷新模式：[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
