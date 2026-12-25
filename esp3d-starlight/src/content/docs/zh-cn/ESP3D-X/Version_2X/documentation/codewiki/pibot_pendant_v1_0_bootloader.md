---
title: "PiBot Pendant v1.0 — 自定义引导程序"
---

# PiBot Pendant v1.0 — 自定义引导程序

## 概述

`pibot_pendant_v1_0_bootloader` 模块为 PiBot CNC Pendant v1.0 硬件实现了**自定义 ESP-IDF 引导程序钩子**。它唯一的职责是在不需要任何上位机或串口连接的情况下，实现**由硬件触发的出厂恢复**。

当设备在**按住 BTN3（GPIO17）**的状态下上电时，引导程序会拦截启动流程，将当前的 OTA 路由数据备份到一个保留的闪存扇区，擦除正在使用的 OTA 数据，使 ESP-IDF 引导程序在下次启动时选择出厂分区，然后执行软件复位。用户松开按键后，设备会直接启动到[出厂应用](pibot_pendant_v1_0_factory_app.md)，由它从备份中恢复 OTA 路由数据——因此之后的再次断电重启会回到恢复前所运行的那个 OTA 分区。

该模块运行在 **FreeRTOS 启动之前**，因此只使用 ROM 级别的原语（`esp_rom_*`、`gpio_ll_*`）。不使用 IDF 驱动、不使用 LVGL，也不使用堆内存。

---

## 模块源码结构

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

两个文件实现了完全相同的逻辑。**`bootloader_components/`** 路径是当前 ESP-IDF 5.x 推荐的集成方式（作为组件与主项目并列放置）。**`custom_bootloader/`** 路径是较旧的方式。两者都被保留，以支持不同的构建配置。

---

## 架构

### 在启动序列中的位置

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### 组件关系

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## 闪存布局

引导加载程序及其备份扇区必须谨慎放置，以避免与分区表或任何数据分区重叠。这些约束条件已在 `hooks.c` 中以行内注释的形式记录，并总结如下。

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### 备份扇区约束条件

| 约束条件 | 数值 / 原因 |
|---|---|
| **最小地址** | `≥ 0x6000` — 必须位于 bootloader 二进制文件结束位置（约 0x5980）之后 |
| **最大地址** | `≤ 0xB000` — 必须位于 0xC000 处的分区表之前（备份区 + 4 KB ≤ 0xC000） |
| **对齐** | 必须按 4 KB 对齐（flash 扇区边界） |
| **位于分区之外** | ESP-IDF 的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`（默认值）会中止对已知分区地址的写入。0xB000 位于 0xD000 处的 NVS 之前，因此是安全的。 |
| **选定的偏移量** | **0xB000**（满足 8 MB pibot_pendant_v1_0 布局的全部约束条件） |

> ⚠️ **移植警告**：适配其他开发板时，请根据实际的 bootloader 二进制文件大小和 `CONFIG_PARTITION_TABLE_OFFSET` 重新计算 `OTADATA_BACKUP_OFFSET`。**该值必须在 `hooks.c`（bootloader）和 `main.c`（factory app）中以完全相同的方式定义**。

> ⚠️ **SDK 配置要求**：factory app 的 sdkconfig **必须**设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，这样 `esp_flash_erase_region()` 才能清除备份扇区（它位于第一个分区之下）。参见 `sdkconfig.8mb` 和 `docs/Factory/factory_app_technical_doc.md`。

---

## 恢复流程（详细流程）

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

## API 参考

除三个 ESP-IDF 钩子入口点外，所有函数均为 `static`（模块私有）。未发布任何头文件；这些钩子由 IDF bootloader 框架按命名约定调用。

### Bootloader 钩子入口点

#### `void bootloader_hooks_include(void)`

**用途**：ESP-IDF 自定义 bootloader 钩子机制所需的、对链接器可见的符号。调用该函数可强制链接器包含钩子目标文件。其中不包含任何逻辑。

---

#### `void bootloader_before_init(void)`

**用途**：由 IDF bootloader 框架在任何硬件初始化**之前**调用。目前为将来使用而保留（空函数体）。

**时机**：在时钟、flash 或 GPIO 初始化之前。

---

#### `void bootloader_after_init(void)`

**用途**：主钩子入口点。在 IDF bootloader 完成其自身的硬件初始化**之后**调用。实现完整的恢复触发逻辑。

**时序**：
1. 将 GPIO26 设为输出（蜂鸣器）。
2. 将 GPIO17 设为带上拉的输入（BTN3）。
3. 等待 100 ms，使上拉稳定。
4. 采样 GPIO17；若未按下 → 立即返回（正常启动）。
5. 若已按下 → `beep_short()`，等待释放（最长 5 s）。
6. 若按住超过 5 s → `HOOK_LOGW`，中止 → 返回（正常启动）。
7. `backup_and_erase_otadata()` → `beep_confirm()` → 软件复位。

**约束**：不得使用任何 IDF 驱动 API、FreeRTOS、堆分配或 LVGL。仅使用 `esp_rom_*` 和 `gpio_ll_*` 原语。

---

### 内部函数

#### `static bool is_button_pressed(gpio_num_t pin)`

**用途**：带消抖的按钮读取。在 25 ms 内对 GPIO 采样 5 次，若有 ≥ 3 次采样读到低电平则返回 `true`（低电平有效按钮，已启用上拉）。

| 参数 | 说明 |
|---|---|
| `pin` | 要采样的 GPIO 编号 |

**返回值**：若按钮被视为已按下（多数表决），则返回 `true`。

**为何在 ROM 层面消抖**：在 bootloader 阶段没有可用的中断或硬件滤波器。在 25 ms 内进行 5 次采样并采用多数表决，可以消除触点抖动和短暂毛刺，而无需定时器外设。

---

#### `static void backup_and_erase_otadata(void)`

**用途**：从 flash 读取两个 otadata 扇区，将它们连同魔数标记一起写入位于 `OTADATA_BACKUP_OFFSET` 的备份扇区，然后擦除正在使用的 otadata 扇区。该函数返回后，IDF bootloader（在下次复位时）会发现 otadata 为空，并回退到工厂分区。

**Flash 操作**（全部通过 `esp_rom_spiflash_*`）：

| 步骤 | 操作 | 地址 |
|---|---|---|
| 1 | 读取 otadata 条目 1（32 B） | `0x10000` |
| 2 | 读取 otadata 条目 2（32 B） | `0x11000` |
| 3 | 擦除备份扇区（4 KB） | `0xB000` |
| 4 | 写入备份扇区（entry1 + entry2 + magic） | `0xB000` |
| 5 | 擦除 otadata 扇区 1（4 KB） | `0x10000` |
| 6 | 擦除 otadata 扇区 2（4 KB） | `0x11000` |

**错误处理**：任何 ROM SPI 失败都会触发 `beep_error()`（400 Hz，500 ms）并提前返回。该函数**不会**复位；调用方的恢复序列被中止，继续进行正常启动。

**备份扇区布局**（位于 0xB000 的单个 4 KB 扇区内）：

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

---

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**用途**：软件模拟（bit-bang）方波蜂鸣器驱动。使用 `esp_rom_delay_us` 忙等待循环，在请求的时长内以请求的频率翻转 GPIO26。

| 参数 | 说明 |
|---|---|
| `frequency` | 音调频率，单位 Hz |
| `duration_ms` | 音调持续时间，单位毫秒 |

**为什么采用软件模拟**：在 bootloader 阶段，LEDC 和 RMT 外设尚未初始化。`esp_rom_delay_us` 是唯一可用的定时原语。

---

#### `static void beep_short(void)`

播放一段简短的确认音：**2700 Hz，持续 100 ms**。当检测到 BTN3 被按下时立即触发，以音频反馈提示已进入恢复模式。

#### `static void beep_confirm(void)`

播放双音确认提示：**2700 Hz 持续 150 ms**，静音 100 ms，**3200 Hz 持续 150 ms**。在 `backup_and_erase_otadata()` 成功后播放，紧接着执行软件复位。

---

#### `static void beep_error(void)` *（内部）*

播放低频错误提示音：**400 Hz 持续 500 ms**。在 `backup_and_erase_otadata()` 内部发生任何 flash 读/写失败时播放。

---

## 硬件引脚分配

| 信号 | GPIO | 方向 | 备注 |
|---|---|---|---|
| 蜂鸣器 | GPIO26 | 输出 | 位操作方式生成的方波 |
| BTN3 | GPIO17 | 输入 | 低电平有效，已启用内部上拉电阻 |
| BTN1 | GPIO4 | — | **启动时未使用** — GPIO4 在 ESP32 上是 strapping（启动模式选择）引脚；在 bootloader 阶段使用它有可能改变启动模式 |
| BTN2 | GPIO16 | — | bootloader 未使用 |

---

## 日志

bootloader 运行时，标准的 ESP-IDF 日志系统尚不可用。`ESP_LOG*` 宏会被 `CONFIG_BOOTLOADER_LOG_LEVEL_NONE` 移除。本模块围绕 `esp_rom_printf` 定义了自己的轻量封装：

| 宏 | 始终打印 | 由 `FACTORY_LOG_LEVEL` 控制 |
|---|---|---|
| `HOOK_LOGE` | ✅ 错误 | — |
| `HOOK_LOGW` | ✅ 警告 | — |
| `HOOK_LOGI` | — | ✅ 通过 CMakeLists.txt 中的 `ENABLE_FACTORY_DEBUG_LOG` 设置 |

`FACTORY_LOG_LEVEL` 默认为 `0`（抑制 info 日志）。在开发板的 `CMakeLists.txt` 中设置 `ENABLE_FACTORY_DEBUG_LOG=1` 即可启用调试输出。

---

## 关键常量

| 常量 | 值 | 描述 |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — 本地定义；在 bootloader 上下文中不可用 |
| `BUZZER_PIN` | `GPIO_NUM_26` | 蜂鸣器输出 |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | 恢复触发按钮 |
| `OTADATA_OFFSET` | `0x10000` | flash 中 otadata 的起始位置 — 必须与分区表一致 |
| `OTADATA_SECTOR_1` | `0x10` (16) | otadata 条目 1 的扇区索引 |
| `OTADATA_SECTOR_2` | `0x11` (17) | otadata 条目 2 的扇区索引 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 预留的备份扇区 — **必须与出厂应用的 `main.c` 一致** |
| `OTADATA_BACKUP_SECTOR` | `0x0B` (11) | 备份的扇区索引 |
| `OTADATA_ENTRY_SIZE` | `32` | 单个 otadata 条目的大小（字节） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数标记的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 魔数 — 向出厂应用表明备份有效 |
| `RELEASE_TIMEOUT_US` | `5,000,000` | 等待按钮释放的最大时长 5 秒 |
| `POLL_INTERVAL_US` | `10,000` | 等待期间的轮询间隔 10 ms |

---

## 与出厂应用的关系

bootloader 与出厂应用构成**两阶段恢复握手**。bootloader 写入备份并触发出厂应用启动；出厂应用读取备份，并在显示任何界面之前恢复 OTA 路由。

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

参见 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)，了解 `main.c` 中 `restore_otadata_from_backup` 的实现。

---

## 集成路径

该模块提供两种目录布局，分别对应两种 ESP-IDF 集成方式：

### `bootloader_components/custom_bootloader/`（当前方式，ESP-IDF 5.x）

作为**组件**（component）与出厂应用工程并列放置。ESP-IDF 会自动发现它，并在构建时将钩子链接进 bootloader 二进制文件。推荐用于 ESP-IDF 5.x 工程。

### `custom_bootloader/`（旧版）

较早的 ESP-IDF 做法：在项目根目录下放置一个 `custom_bootloader` 目录。用于 ESP-IDF 4.x。为保持兼容性而保留。

两种路径的编译与链接完全相同；请根据所使用的 ESP-IDF 版本选择。

---

## 与其他开发板 Bootloader 的对比

`ESP32_S3_WROOM_CAM` 开发板使用了结构相同的 bootloader 钩子模式（`backup_and_erase_otadata`、`is_button_pressed`、`bootloader_after_init`），但没有蜂鸣器反馈函数。pibot_pendant_v1_0 的 bootloader 在此基线之上增加了适合手持控制器物理蜂鸣器的音频反馈。

| 特性 | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅（空操作） | ✅（空操作） |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅（GPIO26） |
| 恢复按钮 GPIO | 因开发板而异 | GPIO17（BTN3） |

---

## 构建说明

- **目标芯片**：ESP32（Xtensa LX6 双核），8 MB SPI 闪存
- **ESP-IDF 版本**：5.x
- **Bootloader 二进制大小**：约 18 816 字节（约 0x4980）——决定最小备份扇区地址
- **分区表偏移**：`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** 必须在**出厂应用**的 sdkconfig 中设置（不是 bootloader 的 sdkconfig）。参见 `sdkconfig.8mb`。
- 调试日志：在 `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt` 中设置 `ENABLE_FACTORY_DEBUG_LOG=1`

---

## 同级模块

| 模块 | 作用 |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | 出厂应用：恢复 otadata 备份，提供 SD 更新与分区管理界面 |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | 开发板支持包：为主固件提供 LVGL、触摸、编码器、按键、电位器、开关驱动 |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | 用于各变体构建的 Python 构建自动化脚本 |

硬件引脚映射与原理图请参见 `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`。  
出厂应用的技术约束（危险写入、sdkconfig）请参见 `docs/Factory/factory_app_technical_doc.md`。


## 设计文档（仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
