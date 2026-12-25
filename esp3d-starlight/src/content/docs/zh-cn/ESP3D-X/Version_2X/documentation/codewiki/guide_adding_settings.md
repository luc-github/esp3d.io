---
title: "添加新设置"
---

# 添加新设置
相关源文件

- [main/core/commands/esp0.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp0.cpp)
- [main/core/commands/esp100.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp)
- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/commands/esp281.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp)
- [main/core/commands/esp400.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp)
- [main/core/commands/esp950.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp950.cpp)
- [main/core/esp3d_commands.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp)
- [main/core/esp3d_settings.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp)
- [main/core/includes/esp3d_commands.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h)
- [main/core/includes/esp3d_settings.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)

本指南说明如何使用基于 X-macro 的设置系统，向 Pibot CNC Pendant 固件添加新的持久化设置。设置保存在 NVS（非易失性存储器）中，并且可以选择在固件更新期间通过 INI 文件进行配置。

---

## 设置系统概述

设置系统使用 X-macro 在编译期生成代码，从单一定义产出类型安全的枚举、元数据表和校验检查。设置分为以下几类：

- 核心设置（[main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)）—— 系统、网络、服务、UI 和身份验证。
- 目标设置（[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)）—— 与 CNC/固件相关的设置，例如点动步长、探针配置或换刀行为。

所有设置都由 `ESP3DSettings` 类（[main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)）管理，具备自动 NVS 持久化和 schema 版本管理。全局实例名为 `esp3dXsettings`（[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)）。

Sources:[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## X-Macro 模式架构

X-macro 模式允许使用 `ESP3D_SET_DEF` 宏对每个设置只定义一次，该宏在编译期间会多次展开，以生成不同的代码产物。

### 自然语言到代码实体的映射（架构）

标题：设置系统实体映射

```mermaid
flowchart LR
    subgraph subGraph1 ["代码实体空间（实现）"]
        ENUM["ESP3DSettingIndex（类型安全的标识符）"]
        DESC["ESP3DSettingDescription（元数据结构体）"]
        TABLE["ESP3DSettingsData#91;#93;（查找表）"]
        NVS["nvs_handle（存储引擎）"]
    end
    subgraph subGraph0 ["定义层（自然语言空间）"]
        DEF["ESP3D_SET_DEF 宏（“唯一真实来源”）"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources:[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## 步骤 1：定义你的设置

### 设置定义语法

```
ESP3D_SET_DEF(enum_name,        // Identifier used in code (e.g., esp3d_baud_rate)
              "nvs_key",         // NVS storage key (max 15 chars, e.g., "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Max size (bytes for byte/int, string length)
              "default_value",   // Default as string
              ini_info)          // INI_ENTRY("section", "key") or NO_INI
```

### 示例：添加目标功能标志

添加到 [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)：

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources:[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## 步骤 2：NVS 键规则与校验

### NVS 键约束

| 规则 | 要求 | 理由 |
| --- | --- | --- |
| 最大长度 | 15 个字符 | ESP-IDF NVS API 的限制（[main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)） |
| 唯一性 | 必须全局唯一 | 防止存储冲突 |
| 命名约定 | 使用前缀 | `sys_`、`net_`、`tgt_`、`jog_`（[main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)） |

### 编译期校验

系统会在编译期通过实现文件中匿名命名空间内的 `static_assert` 自动校验 NVS 键（[main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)）：

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

来源：[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## 步骤 3：设置类型与大小

### 类型参考（[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)）

| 类型 | C 类型 | 大小字段 | 使用场景 |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | 布尔标志、小型枚举 |
| `integer_t` | `uint32_t` | 4 | 波特率、端口、时间间隔 |
| `string_t` | `char[]` | 最大长度 | SSID、密码、主机名 |
| `ip_t` | `uint32_t` | 4 | IPv4 地址（[main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)） |
| `float_t` | `char[]` | 15 | 浮点值（以字符串形式存储） |

来源：[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## 步骤 4：读取和写入设置

设置通过全局的 `esp3dXsettings` 实例访问（[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)）。

### 数据流程图

标题：设置访问流程

```mermaid
flowchart LR
    subgraph subGraph2 ["存储（NVS）"]
        FLASH["NVS 闪存分区（ESP3D_X）"]
    end
    subgraph subGraph1 ["设置服务（ESP3DSettings）"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["应用逻辑"]
        APP["界面/服务"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### 实现示例

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources:[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## 步骤 5：在 ESP400 命令中公开

`[ESP400]` 命令以 JSON 或文本格式将设置导出到外部客户端（WebUI、串口）（[main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)）。要包含你的设置：

1. 定义标签/值：如果是列表类型的设置，为界面标签添加字符串数组（[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)）。
2. 分发：在 `ESP400` 函数中调用 `dispatchSetting()`（[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)）。

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources:[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## 步骤 6：实现手动命令处理程序

对于需要立即生效的设置（例如更改波特率或主题），会在 `ESP3DCommands` 类中实现特定的 `ESP` 命令（[main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)）。

### 命令处理流程

标题：ESP 命令到设置更新流程

```mermaid
flowchart TD
    MSG["ESP3DMessage（例如 #91;ESP281#93;2）"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme()（立即执行）"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

Sources:[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## 步骤 7：架构版本管理

在新增或修改设置时，你必须更新版本管理系统，以确保 NVS 被正确初始化。

- 主版本号：如果你更改了现有设置的大小或类型，则递增 `ESP3D_SETTINGS_VERSION_MAJOR`。这会在 `checkSchemaVersion()` 执行期间触发所有设置完全重置为默认值（[main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)）。
- 次版本号：如果你新增了一个设置，则递增 `ESP3D_SETTINGS_VERSION_MINOR`。这会在初始化新设置的同时保留现有设置（[main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)）。

Sources:[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
