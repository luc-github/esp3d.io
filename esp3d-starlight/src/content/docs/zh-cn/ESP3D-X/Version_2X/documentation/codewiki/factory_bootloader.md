---
title: "出厂引导程序模块"
---

# 出厂引导程序模块

## 简介

`factory_bootloader` 模块实现了自定义的 ESP-IDF 第二阶段引导程序钩子，可在所有受支持的开发板变体上启用**硬件触发的出厂恢复模式**。当在上电过程中按住指定的恢复按键时，引导程序会透明地备份 OTA 分区选择元数据（`otadata`），将其擦除以强制下一次启动进入出厂应用程序，并发起软件复位——所有这些都发生在用户应用程序执行之前。

随后，[出厂应用程序](factory_app.md)会在其自身启动过程中恢复已备份的 `otadata`，从而确保在恢复菜单中关机后，设备在下次正常启动时能回到正确的 OTA 固件。

本模块是出厂恢复系统的入口点。它与以下部分协同工作：
- **[factory_app](factory_app.md)** —— 恢复用户界面（刷写、分区选择、SD 更新）
- **[factory_tools](factory_tools.md)** —— 部署完整出厂固件包的刷写脚本
- **[build_system](tools_build_scripts.md)** —— 各开发板变体的构建流水线

---

## 系统启动架构

```mermaid
graph TB
    subgraph "上电 / 复位"
        ROM[ROM 引导程序]
    end

    ROM --> BL["ESP-IDF 2nd-Stage Bootloader\n(custom hooks linked in)"]

    BL --> BEFORE["bootloader_before_init()\n- reserved, currently no-op"]
    BEFORE --> AFTER["bootloader_after_init()\n- recovery trigger detection"]

    AFTER -- "按键未按下" --> READ_OTA["Read otadata\nSelect OTA partition"]
    READ_OTA --> OTA_APP["Normal OTA Application\n(app0 / app1)"]

    AFTER -- "Button held\n→ backup + erase otadata\n→ software reset" --> BL2["Bootloader re-runs\notadata empty → selects factory"]
    BL2 --> FACTORY["Factory Application\n(factory partition)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- first call in app_main"]
    RESTORE --> MENU["Recovery Menu\n(flash / boot / SD update)"]
    MENU -- "用户选择 OTA 启动" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **关键要点：** 引导程序与出厂应用通过单个共享的闪存扇区（备份扇区）进行协作。引导程序向其写入；出厂应用读取并清除它。整个过程不涉及 IPC 或共享 RAM —— 仅使用闪存。

---

## 模块结构

每个开发板都在其 `Factory/` 目录树中的两个平行位置提供引导程序钩子：

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

对于给定的开发板，这两个文件在功能上是完全相同的。`bootloader_components/` 路径是规范的集成路径：ESP-IDF 在构建引导程序时会自动检测并链接放在该位置的任何组件。

### 包含此模块的开发板

| 开发板 | 模块标签 | 恢复按钮 | 蜂鸣器反馈 |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader`（本模块） | GPIO0（BOOT 按钮） | 否 |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | 是 |

> 项目中的所有其他开发板（esp32_3248s035c、esp32s3_8048s043c 等）共用相同的恢复机制，但仅在 [factory_app](factory_app.md) 中实现；它们不附带自定义的引导程序组件。引导程序模块是特定于开发板的，并与主固件分开编译。

---

## 组件架构

```mermaid
graph LR
    subgraph "hooks.c - 自定义引导程序"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - 仅引导程序上下文"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "仅适用于 PiBot Pendant v1.0 变体"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Bootloader 上下文约束：** 自定义钩子运行在 ESP-IDF 第二阶段 bootloader 内部。没有 FreeRTOS，没有堆分配器，没有外设驱动 —— 只有 ROM 函数和 HAL 寄存器级的 GPIO / SPI-flash API 可用。

---

## 恢复触发流程

```mermaid
flowchart TD
    START([bootloader_after_init 被调用]) --> INIT_GPIO["配置恢复按键 GPIO：\n 引脚选择 · 输入使能 · 上拉使能\n→ 100 ms 稳定延时"]

    INIT_GPIO --> INIT_BUZ{PiBot 型号？}
    INIT_BUZ -- 是 --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- 否 --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()？\n5 次采样 × 5 ms\n5 次中 ≥ 3 次为低电平 = 按下"}
    CHECK -- "未按下" --> NORMAL([返回 - 继续正常启动])
    CHECK -- "已按下" --> BEEP1{PiBot？}
    BEEP1 -- 是 --> SH["beep_short()\n短促确认提示音"]
    BEEP1 -- 否 --> WAIT
    SH --> WAIT

    WAIT["轮询按键释放\n10 ms 间隔，最长 5 秒"]
    WAIT --> TO{"超时？"}
    TO -- "≥ 5 s 仍按住" --> ABORT([中止——返回正常启动])
    TO -- "5 s 内释放" --> DELAY1["100 ms 延时"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{成功？}
    SUCCESS -- "任一步骤出错" --> ERR_BEEP{PiBot？}
    ERR_BEEP -- 是 --> BEEP_ERR["beep_error()\n错误提示音"]
    ERR_BEEP -- 否 --> RETURN_ERR([返回 - 正常启动])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- 确定 --> BEEP2{PiBot？}
    BEEP2 -- 是 --> CF["beep_confirm()\n2700 Hz → 3200 Hz 双音"]
    BEEP2 -- 否 --> DELAY2
    CF --> DELAY2["200 毫秒延迟"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([重启 - 引导程序选择出厂固件])
```

### 按键去抖算法

`is_button_pressed()` 会间隔 5 ms 采集五次 GPIO 采样，只有当其中至少三次读到低电平（LOW）时才返回 `true`。这个 25 ms 的时间窗口可以滤除输入线上的电气噪声，而无需硬件去抖电路。

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

## 闪存布局与备份策略

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>引导程序 - ROM + 第二阶段<br/><i>自定义钩子链接于此</i>"]
    B["<b>0x8000</b><br/>分区表"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - 主应用程序 NVS"]
    D["<b>0xD000 - 0xEFFF</b><br/>NVS 备份区域 - 扇区 A &amp; B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← 备份扇区</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF 其余部分]<br/><i>由引导程序写入，由工厂应用清除</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>由引导程序擦除 → 强制选择工厂分区"]
    G["<b>factory partition</b><br/>恢复应用程序"]
    H["<b>ota_0  (app0)</b><br/>常规固件"]
    I["<b>ota_1  (app1)</b><br/>备用固件 - 如果存在"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### 备份扇区布局（位于 `0xF000`）

| 偏移 | 大小 | 内容 |
|--------|------|---------|
| `0x000` | 32 B | `otadata` 条目 1 —— 扇区 1 的副本 |
| `0x020` | 32 B | `otadata` 条目 2 —— 扇区 2 的副本 |
| `0x040` | 4 B  | 魔数 `0xAA55AA55` —— 有效备份标记 |
| `0x044` | 其余部分 | `0xFF` —— 已擦除，未使用 |

魔数是出厂应用在启动时检查的哨兵值。如果缺失或不正确，则不会尝试恢复，出厂应用会正常运行（例如，用户通过分区启动命令而非恢复触发器启动了它）。

---

## OTA 数据备份与恢复周期

```mermaid
sequenceDiagram
    participant User as 用户
    participant BL as 自定义 Bootloader
    participant Flash as SPI Flash
    participant FA as 出厂应用
    participant OTA as OTA 应用

    Note over User,OTA: 阶段 1 - 触发恢复（上电时按住按钮）

    User->>BL: 上电时按住恢复按钮
    BL->>Flash: 读取 otadata[0x10000] → entry1（32 B）
    BL->>Flash: 读取 otadata[0x11000] → entry2（32 B）
    BL->>Flash: 擦除备份扇区 [0xF000]
    BL->>Flash: 在 0xF000 写入 [entry1 | entry2 | 0xAA55AA55]
    BL->>Flash: 擦除 otadata 扇区 1 [0x10000]
    BL->>Flash: 擦除 otadata 扇区 2 [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: Bootloader 重新运行 - 空的 otadata → 选择 factory 分区

    BL->>FA: 启动 Factory 应用程序

    Note over User,OTA: 阶段 2 - Factory 应用启动（在任何 UI 之前进行恢复）

    FA->>Flash: 读取 0xF040 处的 magic
    Flash-->>FA: 0xAA55AA55 → 确认备份有效
    FA->>Flash: 从 0xF000 读取 entry1（32 B）
    FA->>Flash: 从 0xF020 读取 entry2（32 B）
    FA->>Flash: 擦除 otadata 扇区 1 [0x10000]
    FA->>Flash: 擦除 otadata 扇区 2 [0x11000]
    FA->>Flash: 写入 entry1 → 0x10000
    FA->>Flash: 写入 entry2 → 0x11000
    FA->>Flash: 擦除备份扇区 [0xF000]  ← 清除标记

    Note over User,OTA: 阶段 3 - 恢复菜单交互

    FA->>User: 显示恢复菜单
    alt 用户通过 SD 卡刷入新固件
        User->>FA: 选择 "SD → app0" / "SD → app1"
        FA->>Flash: 将新固件写入 OTA 分区
    else 用户选择要启动的分区
        User->>FA: 选择 "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → 引导程序读取已恢复的 otadata → 启动正确的 OTA 应用

    Note over Flash: 备份扇区已清除 - 下次上电时不会误触发恢复
```

---

## 函数参考

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

空函数，其唯一目的是防止链接器丢弃自定义 bootloader 组件。ESP-IDF 的 bootloader 链接步骤会静默地丢弃没有被引用符号的目标文件。该函数在 ESP-IDF 的 bootloader hook 头文件中被声明为 `extern`；通过名称引用它即可将整个编译单元拉入链接过程。

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

由 ESP-IDF 的第二阶段 bootloader 在任何硬件外设初始化**之前**调用。目前为空操作，保留用于将来的用途，例如早期时钟配置或电源轨时序控制。

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

由 bootloader 在**所有**标准硬件初始化完成**之后**调用。这是主要的恢复触发入口点。步骤：

1. 将恢复按钮 GPIO 配置为输入，并启用内部上拉。
2. 可选地使能蜂鸣器 GPIO 输出（仅 PiBot 变体）。
3. 等待 100 ms，让上拉电压稳定。
4. 使用 `is_button_pressed()` 采样按钮。
5. 若未按下 → 立即返回（正常启动路径继续执行）。
6. 若已按下 → 等待释放（最长 5 s），然后调用 `backup_and_erase_otadata()` 并执行 `esp_rom_software_reset_system()`。

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

如果在间隔 5 ms 采集的 5 个采样中，给定 GPIO 引脚至少有 3 次读到的电平为 LOW，则返回 `true`。低电平有效的按键逻辑；调用前必须将该 GPIO 配置为上拉输入。

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

核心的 Flash 操作例程，使用 ROM SPI-Flash API（在 bootloader 上下文中可用）。操作按以下顺序执行：

| 步骤 | ROM API | Flash 地址 |
|------|---------|---------------|
| 读取 `otadata` 条目 1 | `esp_rom_spiflash_read` | `0x10000`（32 B） |
| 读取 `otadata` 条目 2 | `esp_rom_spiflash_read` | `0x11000`（32 B） |
| 擦除备份扇区 | `esp_rom_spiflash_erase_sector` | 扇区 `0xF` → `0xF000` |
| 写入备份 + 魔数 | `esp_rom_spiflash_write` | `0xF000`（4096 B） |
| 擦除 `otadata` 扇区 1 | `esp_rom_spiflash_erase_sector` | 扇区 `0x10` → `0x10000` |
| 擦除 `otadata` 扇区 2 | `esp_rom_spiflash_erase_sector` | 扇区 `0x11` → `0x11000` |

每一步都会单独检查。任何一步失败时，函数会记录错误，并在（PiBot 上）发出 `beep_error()`，然后提前返回——保持 `otadata` 不变，从而可以干净地正常启动。

---

### PiBot Pendant v1.0 — 蜂鸣器辅助函数

这些函数仅存在于 `pibot_pendant_v1_0_bootloader` 变体中。它们使用直接的 GPIO 位操作（bit-banging）——不使用硬件定时器，也不使用 PWM 外设——因此与 bootloader 的执行环境兼容。

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

通过在 `BUZZER_PIN` 上按请求的频率翻转 GPIO，在请求的时长内产生方波。半周期 = `1 000 000 / (2 × frequency)` µs。时序由 `esp_rom_delay_us()` 控制。

#### `beep_short()`

当首次确认恢复按钮被按下时播放的一声短音。让用户立即听到反馈，确认该操作已被识别。

#### `beep_confirm()`

双音上升序列 —— 2700 Hz，随后 3200 Hz，中间间隔 100 ms —— 在 `otadata` 成功备份并擦除后播放。表示恢复出厂设置流程已确定执行。

#### `beep_error()`

在 `backup_and_erase_otadata()` 内部发生任何 Flash 读/写失败时播放的错误音。表示恢复流程无法完成，系统将回退到正常启动。

---

## 开发板变体对比

| 属性 | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| 模块标签 | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| 恢复按钮 | GPIO0（BOOT，低电平有效） | BTN3（GPIO，低电平有效） |
| 蜂鸣器 | 无 | 有 —— GPIO 位操作（bit-bang） |
| 按钮按下时发声 | — | `beep_short()` |
| 备份成功时发声 | — | `beep_confirm()` |
| Flash 错误时发声 | — | `beep_error()` |
| 恢复过程中的显示 | 无（无显示开发板） | ILI9341（通过出厂应用） |
| 分区 CSV | `partitions_16mb.csv` | 开发板专用 CSV |

---

## 配置常量

定义在每个开发板的 `hooks.c` 中。**必须**与该开发板的分区表 CSV 保持同步。

| 常量 | 值 | 说明 |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | Flash 擦除单位 —— 4096 B |
| `BOOT_BUTTON_PIN` | `0`（WROOM-CAM） | 用于触发恢复的 GPIO 引脚 |
| `OTADATA_OFFSET` | `0x10000` | `otadata` 分区起始地址 |
| `OTADATA_SECTOR_1` | `0x10` | Flash 扇区索引 —— `otadata` 条目 1 |
| `OTADATA_SECTOR_2` | `0x11` | Flash 扇区索引 —— `otadata` 条目 2 |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | 备份扇区起始地址 |
| `OTADATA_BACKUP_SECTOR` | `0xF` | Flash 扇区索引 —— 备份 |
| `OTADATA_ENTRY_SIZE` | `32` | 一个 `otadata` 条目的字节大小 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数（magic word）的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 有效备份的哨兵值 |
| `RELEASE_TIMEOUT_US` | `5 000 000` | 等待按钮释放的最长时间（5 秒） |
| `POLL_INTERVAL_US` | `10 000` | 按钮轮询周期（10 毫秒） |

---

## 集成 —— 添加新的开发板

为新的开发板添加出厂 bootloader 恢复功能：

1. **创建组件目录：**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **从最接近的现有变体复制 `hooks.c`** 并更新：
   - 将恢复按钮的 GPIO 常量调整为与开发板硬件匹配。
   - 将 `OTADATA_OFFSET` 和 `OTADATA_BACKUP_OFFSET` 调整为与新开发板的分区 CSV 匹配。
   - 如果开发板带有蜂鸣器，添加 `buzzer_tone()` / `beep_*()` 辅助函数。

3. **在 `custom_bootloader/` 中添加 `CMakeLists.txt`**：
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **验证分区 CSV** —— 备份扇区地址不得与任何应用程序定义的分区重叠。

5. **更新出厂应用**（`main.c`），使其使用相同的 `OTADATA_BACKUP_OFFSET` 和 `BACKUP_MAGIC` 值，这样 `restore_otadata_from_backup()` 才能定位由 bootloader 写入的备份。

6. **部署** —— 使用该开发板的 factory tools 脚本；`flash_all.py` 和 `flash_factory.py` 辅助脚本请参见 [factory_tools](factory_tools.md)。

---

## 安全特性

| 特性 | 如何保证 |
|---|---|
| 按钮按住过久不会丢失数据 | 释放超时（5 秒）：若未释放，则从不调用 `backup_and_erase_otadata()` |
| 刷写出错不会丢失数据 | 每次刷写操作都单独检查；函数会在 `otadata` 被擦除之前提前返回 |
| 出厂启动具有幂等性 | 恢复成功后，出厂应用会清除备份扇区；未按下按钮再次进入出厂模式时找不到有效的 magic，因此会跳过恢复 |
| 不依赖 FreeRTOS / 堆 | 仅使用 ROM 的 SPI 刷写函数和 ROM 延时函数 —— 在 bootloader 上下文中有效 |
| 分区对齐 | `hooks.c` 中的常量必须与 CSV 保持一致；不一致会在开发板启动调试阶段被发现 |

---

## 相关文档

- [factory_app.md](factory_app.md) —— 恢复菜单、`restore_otadata_from_backup()`、SD 刷写流程
- [factory_tools.md](factory_tools.md) —— `flash_all.py` 和 `flash_factory.py` 部署脚本
- [build_system.md](tools_build_scripts.md) —— 各开发板的构建变体流水线
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) —— 支持蜂鸣器的 PiBot Pendant v1.0 bootloader 变体


## 设计文档（代码仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
