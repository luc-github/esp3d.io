---
title: "工厂更新动作分发"
---

# 工厂更新动作分发

## 简介

`factory_update_actions_dispatch` 模块是工厂恢复应用程序中的**中央动作路由器**。
它位于菜单/输入系统与具体更新操作之间的交汇处，负责把用户的菜单选择转换为
一个具体动作——要么切换当前生效的 OTA 启动分区，要么转交给 SD 卡刷写流程。

它承担三项职责明确的任务：

| 职责 | 函数 |
|---|---|
| 底层 OTA 分区切换 | `boot_partition()` |
| 带用户反馈的界面感知启动动作 | `action_boot_partition()` |
| 菜单动作分发 switch | `execute_selected_action()` |

该模块在所有开发板变体中完全一致：
`esp32_2432s028r`、`esp32_3248s035c/r`、`esp32s3_4827s043c`、
`esp32s3_8048_touch_lcd_7`、`esp32s3_8048s043c/050c/070c`、
`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`，
以及 `pibot_pendant_v1_0`。

---

## 架构概述

### 在工厂应用中的位置

```mermaid
graph TD
    subgraph Factory_Application["工厂应用"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / 触摸 OK"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### 与同级模块的关系

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"在调度之前运行<br/>（启动时）"| dispatch
    dispatch -->|"SD 操作"| sd_flash
    dispatch -->|"状态消息"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## 组件

### `boot_partition(label)` — 底层 OTA 分区切换

**签名：** `static void boot_partition(const char *label)`

该原语用于设置下一次启动目标并立即重启。它是一个
**单向门**：成功时调用 `esp_restart()` 且永不返回。失败时
（分区未找到、OTA API 错误）它会记录错误并返回给调用者，
以便界面显示失败信息。

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**前提条件：** 在调用此函数之前，otadata 扇区必须已由
`restore_otadata_from_backup()` 恢复（参见 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)）。
如果没有有效的 otadata，`esp_ota_set_boot_partition()`
可能会静默地标记错误的槽位或破坏启动链。

**使用的分区标签：**

| 标签 | 槽位 | 可用性 |
|---|---|---|
| `"app0"` | 主 OTA 槽位 | 始终存在 |
| `"app1"` | 备用 OTA 槽位 | 仅 8 MB 开发板 |

---

### `action_boot_partition(label)` — 界面感知的启动包装器

**签名：** `static void action_boot_partition(const char *label)`

为 `boot_partition()` 提供用户可见的反馈包装：显示一条青色状态
消息，等待 500 毫秒以便用户阅读，然后委托给
`boot_partition()`。如果调用返回（失败路径），则重新绘制菜单
并显示一条红色错误消息。

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

这是唯一暴露给 `execute_selected_action()` 的启动操作；裸的 `boot_partition()` 原语永远不会从分发层直接调用。

---

### `execute_selected_action()` — 中央分发开关

**签名：** `static void execute_selected_action(void)`

读取 `menu_items[menu_selected].action`（一个由 `app_main` 在启动时构建的 `menu_action_t` 枚举值），并路由到正确的处理函数。

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` 和 `action_sd_update_res()` 定义于
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md)。

#### `menu_action_t` 枚举

在每个开发板的 `main.c` 中定义完全相同：

| 值 | 含义 | 处理者 |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | 重启进入 `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | 重启进入 `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | 将 `esp3dfw.bin` 刷写到 `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | 将 `esp3dfw.bin` 刷写到 `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | 将 `ui_resources.bin` 刷写到 `ui_resources` 分区 | `action_sd_update_res()` |

只有当启动时通过 `esp_partition_find_first()` 检测到 `app1` 分区时，才会把 `app1` 的条目以及对应的 SD 更新条目添加到 `menu_items[]` 中。
在 4 MB 的开发板上，该 switch 永远不会到达这两种情况。

---

## 数据流

### 启动操作流程

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as ESP-IDF OTA API
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt 已找到分区
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: 系统重启 - 不会返回
    else 未找到分区或 OTA 错误
        Prim-->>Action: return (失败)
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### SD 更新操作流程

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>或 action_sd_update_res()
    Note over SdFlash: 完整 SD 刷写流程<br/>参见 factory_update_actions_sd_flash.md
```

---

## 处理流程 — 完整恢复菜单生命周期

```mermaid
flowchart TD
    A([app_main 启动]) --> B[restore_otadata_from_backup]
    B --> C[初始化硬件 / LCD / 触摸]
    C --> D[检测分区 / 构建 menu_items]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{事件循环}

    G -->|编码器 / 按键 / 触摸事件| H{dispatch_button}
    H -->|BTN_1 上| I[menu_move -1]
    H -->|BTN_2 下| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|成功| R([esp_restart])
    M -->|失败| G
    N -->|成功| R
    N -->|失败| G
    O -->|成功| R
    O -->|失败| G
    P -->|成功| R
    P -->|失败| G
    Q -->|成功| R
    Q -->|失败| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## 开发板变体

分发逻辑与 `menu_action_t` 枚举在所有受支持的开发板上都**完全相同**。差异是各开发板特有的，并在其他地方处理：

| 方面 | 差异内容 | 归属 |
|---|---|---|
| LCD 驱动 | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| 触摸命中测试的列计算 | 宽画布开发板使用图标中心中点，而不是屏幕三等分 | [factory_input_dispatch](factory_input_dispatch.md) |
| 恢复触发 | Bootloader 钩子（pibot）与软件 `[ESP444]FACTORY` 命令（其他所有开发板） | [custom_bootloader](factory_app.md) |
| `app1` 可用性 | 菜单项在启动时根据分区探测结果有条件地添加 | `factory_app_entry`（`app_main`） |

所有开发板都使用相同的 `OTADATA_BACKUP_OFFSET = 0xB000` 和
`BACKUP_MAGIC = 0xAA55AA55`。这些值**必须**与主固件的 `esp444.cpp` 完全一致。

---

## 依赖

### 内部（同一工厂应用）

| 模块 | 作用 |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | 在任何启动操作运行之前恢复 otadata |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | 实现 `action_sd_update()` 和 `action_sd_update_res()` —— 完整的 SD 刷写流水线 |
| [factory_input_dispatch](factory_input_dispatch.md) | 当 BTN_3 / 触摸-OK 触发时调用 `execute_selected_action()` |
| [factory_menu_system](factory_menu_system.md) | 提供 `menu_items[]`、`menu_selected`、`draw_menu()`、`show_status()`、`clear_status()` |
| [factory_visual_feedback](factory_visual_feedback.md) | SD 刷写操作使用的 `draw_flashing_screen()`、`draw_progress()`、`draw_result()` |

### 外部（ESP-IDF）

| API | 用途 |
|---|---|
| `esp_partition_find_first()` | 按标签定位 OTA 分区 |
| `esp_ota_set_boot_partition()` | 将下次启动的目标写入 otadata |
| `esp_restart()` | 触发立即系统重启 |
| `esp_ota_get_boot_partition()` | 查询当前活动的 OTA 槽位（供 `get_active_ota_label()` 用于菜单标题） |

## 关键设计决策

**`boot_partition()` 在设计上是一扇单向门。**
成功时它会立即重启。UI 感知的包装函数 `action_boot_partition()`
负责处理失败路径，从而让 `boot_partition()` 保持精简，不涉及 UI
相关内容。任何需要回退行为的调用方都必须检查 `boot_partition()`
是否已返回。

**`execute_selected_action()` 不持有任何状态。**
它只读取 `menu_items[menu_selected].action` 并进行分发。所有 SD 刷写
状态（文件句柄、OTA 句柄、字节计数器、进度）都保存在
`factory_update_actions_sd_flash` 内部。所有菜单光标状态都保存在
`factory_menu_system` 内部。这使分发层保持轻薄，易于验证。

**`app1` 条目是在运行时省略的，而不是在编译时省略的。**
`has_app1` 标志由启动时探测分区表来设置。单个
固件二进制文件在 4 MB（仅 app0）和 8 MB（app0 + app1）
两种 flash 变体上都能正常工作，无需单独的构建版本，也无需在分发
switch 中使用 `#ifdef` 保护。

**otadata 必须在本模块运行之前恢复。**
`restore_otadata_from_backup()` 作为 `app_main` 中的第一条语句被调用，
位于硬件初始化之前。如果跳过这一步，`esp_ota_set_boot_partition()`
就会写入过期或已擦除的 otadata 扇区，导致设备在恢复完成后
无法正常启动。

**工厂 sdkconfig 中必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。**
位于 `0xB000` 的 otadata 备份处于第一个分区之下。ESP-IDF 默认会中止
对该区域的 flash 写入（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。
危险写入被有意启用——工厂应用是一个具有直接 flash 访问权限的
特权恢复工具，而不是普通的用户空间应用。

---

## 相关文档

- [factory_update_actions.md](factory_update_actions.md) —— 父模块：所有更新动作子模块汇总
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) —— otadata 备份/恢复机制
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) —— SD 卡 OTA 刷写流水线
- [factory_input_dispatch.md](factory_input_dispatch.md) —— 调用 `execute_selected_action()` 的按键/编码器/触摸事件路由
- [factory_menu_system.md](factory_menu_system.md) —— 菜单渲染、导航以及 `menu_items[]` 数组
- [factory_visual_feedback.md](factory_visual_feedback.md) —— 进度条、结果显示以及屏幕闪烁覆盖层
- [factory_app_entry.md](factory_app_entry.md) —— `app_main`：硬件初始化、分区检测和菜单构建
