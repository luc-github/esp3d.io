---
title: "esp32s3_zx3d50ce02s_usrc_4832 — 出厂应用：存储模块"
---

# esp32s3_zx3d50ce02s_usrc_4832 — 出厂应用：存储模块

## 概述

`esp32s3_zx3d50ce02s_usrc_4832` 出厂应用中的 **Storage** 子模块为恢复固件提供 SD 卡访问能力。它由单个源文件实现：

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

它的两个公共函数 —— `sdcard_mount` 和 `sdcard_unmount` —— 是出厂应用与挂载在 SD 卡上的 FAT 文件系统之间唯一的通道。所有读取或写入 SD 卡的操作（固件刷写、UI 资源刷写、屏幕快照、文件探测）都要经过该模块。

> **上级上下文：** 完整的出厂应用请参见 [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)，开发板硬件配置请参见 [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)。

---

## 模块在出厂应用中的位置

```mermaid
graph TD
    subgraph FactoryApp ["工厂应用 - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["显示\ngfx.c / st7796_i80.c"]
        INPUT["输入\n按键 / 编码器 / 触摸 / 蜂鸣器"]
        STORAGE["★ 存储\nsdcard.c"]
        TOOLS["开发工具\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|"VFS 路径 /sdcard/"| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("SD 卡\n(SPI)")]
```

---

## 架构

### 组件关系

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - 调用方"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - 板级引脚常量"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"编译时读取"| PINS
```

### 对 ESP-IDF 的依赖

| ESP-IDF 组件 | 作用 |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` — 初始化共享的 SPI 总线 |
| `driver/sdspi_host.h` | `sdspi_device_config_t`，SD-over-SPI 主机适配器 |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` — FAT VFS 集成 |
| `sdmmc_cmd.h` | `sdmmc_card_t`、`sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW`，用于始终开启的错误级别日志 |
| `factory_log.h` | `FACTORY_LOGD` — 由 `FACTORY_LOG_LEVEL` 控制的调试日志 |

---

## 公共 API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

初始化 SPI 总线（仅首次调用时），并将 SD 卡以 FAT VFS 的形式挂载到 `SD_MOUNT_POINT` 所定义的路径（通常为 `/sdcard`）。

**幂等性：** 如果内部 `card` 指针非 NULL，函数会立即返回 `ESP_OK`，不会重新挂载。

**返回值：**
- `ESP_OK` —— 卡已挂载；可以通过标准 POSIX 调用（`fopen`、`fread`、`fwrite`、`fclose`、`rename`、`remove`）访问该 VFS 路径。
- 任意 `esp_err_t` 错误码 —— SPI 总线初始化失败，或卡不存在／无法挂载。

**首次调用时的行为：**
1. 使用 `hw_config.h` 中的引脚常量构建 `spi_bus_config_t`，并调用 `spi_bus_initialize()`。
2. 使用 `SD_CS` 和 `SD_SPI_HOST` 配置 `sdspi_device_config_t`。
3. 设置 `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`。
4. 以 `format_if_mount_failed = false` 调用 `esp_vfs_fat_sdspi_mount()`。
5. 保存得到的 `sdmmc_card_t *` 句柄。
6. 当设置了 `FACTORY_LOG_LEVEL` 时，可选地将卡信息打印到 `stdout`。

**副作用：**
- 将模块级标志 `spi_bus_inited` 置为 `true`。
- 填充静态 `card` 指针。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

卸载 FAT VFS 并清除 `sdmmc_card_t` 句柄。

**注意：** SPI 总线本身在卸载/重新挂载周期之间**有意保持已初始化**状态。SPI 外设与 TFT 显示屏驱动（`st7796_i80`）共享，或紧邻其存在；对总线去初始化可能会干扰它。下次调用 `sdcard_mount()` 时会透明地复用该总线。

---

## 状态机

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : 上电\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() 成功\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() 成功\ncard != NULL
    Mounted --> Mounted : 再次调用 sdcard_mount()\n提前返回 ESP_OK，不做任何操作
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL，总线保持存活
    BusReady --> Mounted : sdcard_mount()\n跳过 spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() 失败\n总线初始化错误
    BusReady --> BusReady : sdcard_mount() 失败\n卡不存在或文件系统错误
```

---

## 数据流

### 通过 SD 卡刷写固件 / 资源

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as SD 卡（SPI）
    participant FLASH as 内部 Flash（OTA / 分区）

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize()（仅首次调用）
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - 卡初始化 + FAT 解析
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop 读取 1 KB 数据块
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: SPI 读取
        SD-->>VFS: 数据
        VFS-->>MAIN: read_len 字节
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: SPI 总线保持存活（与 TFT 共享）
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### 启动时的文件探测

```mermaid
sequenceDiagram
    participant MAIN as main.c（probe_sd_files）
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK 或错误

    alt 挂载成功
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* 或 NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* 或 NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: 菜单项按 sd_has_fw / sd_has_res 着色
```

### 屏幕快照保存到 SD 卡（可选 `ENABLE_SNAPSHOT`）

```mermaid
sequenceDiagram
    participant MAIN as main.c（snapshot_take）
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: 每次 gfx_flush() 也会把像素写入已打开的 .raw 文件

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: SD 在本次会话中保持挂载，供下一次快照使用
```

---

## 硬件配置

所有引脚分配和总线参数都是从 `hw_config.h` 在编译时解析出的板级特定常量。`sdcard.c` 本身中不会出现原始 GPIO 编号。

| 常量 | 作用 |
|---|---|
| `SD_MOSI` | GPIO — SPI MOSI 连接到 SD 卡 |
| `SD_MISO` | GPIO — SPI MISO 来自 SD 卡 |
| `SD_CLK` | GPIO — SPI 时钟 |
| `SD_CS` | GPIO — SD 卡片选 |
| `SD_SPI_HOST` | SPI 外设索引（`SPI2_HOST` 或 `SPI3_HOST`） |
| `SD_FREQ_KHZ` | 最大 SPI 时钟频率，单位 kHz |
| `SD_MOUNT_POINT` | VFS 挂载路径字符串，通常为 `"/sdcard"` |

> 本开发板通过 **Intel 8080（i80）** 并行接口驱动 ST7796 显示屏面板——而非 SPI。SD 卡是 SPI 总线上唯一的设备。`spi_bus_inited` 保护标志确保总线只被初始化一次。

---

## 共享 SPI 总线设计说明

`sdcard_unmount()` 有意省略了对 `spi_bus_free()` 的任何调用：

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

理由：
- `spi_bus_free()` 对可能正被其他驱动使用的活动外设具有破坏性。
- 在没有活动卡句柄的情况下保持总线存活开销很小。
- 重新挂载时，会检测到 `spi_bus_inited = true`，从而跳过 `spi_bus_initialize()`，以零成本复用已有的总线注册。

---

## 挂载配置细节

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` 是一项硬性安全要求：出厂应用绝不能重新格式化存有用户固件或 UI 资源图片的 SD 卡。

---

## 出厂应用中的使用模式

所有调用者都遵循严格的**挂载 → 操作 → 卸载**模式。每个调用者负责在返回主菜单前调用 `sdcard_unmount()`。

### 模式 1 — 临时探测（启动与故障后）

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### 模式 2 — 刷写操作（用户发起的菜单操作）

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### 模式 3 — 屏幕快照（可选 `ENABLE_SNAPSHOT`）

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **注意：** `snapshot_take()` 是唯一一个在每次操作后**不会**立即卸载卡片的调用者。卡片会保持挂载状态，以避免同一次启动会话中连续快照之间产生 SPI 重新协商的开销。

---

## SD 卡文件清单

| 文件名 | 说明 |
|---|---|
| `esp3dfw.bin` | 通过 OTA 刷写的主固件二进制文件 |
| `esp3dfw.ok` | 刷写成功后由 `esp3dfw.bin` 重命名而来 |
| `esp3dfw.bad` | 刷写失败后由 `esp3dfw.bin` 重命名而来 |
| `ui_resources.bin` | UI 资源分区镜像（图标、字体、主题调色板） |
| `ui_resources.ok` | 刷写成功后由 `ui_resources.bin` 重命名而来 |
| `ui_resources.bad` | 刷写失败后由 `ui_resources.bin` 重命名而来 |
| `snapNNN.raw` | 原始屏幕截图（480×320，RGB565），按顺序编号 |

成功时重命名 / 失败时重命名的策略，使操作者能在下次检查存储卡时区分成功的更新（`*.ok`）与传输损坏的文件（`*.bad`）。

---

## 错误处理

| 错误情形 | 检测点 | 行为 |
|---|---|---|
| SPI 总线初始化失败 | `sdcard_mount()` — `spi_bus_initialize()` 返回错误 | `ESP_LOGE`，返回错误码；调用方在显示屏上显示红色状态 |
| 卡未插入 / 挂载失败 | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` 返回错误 | `ESP_LOGW`，返回错误码；调用方依据返回值控制所有文件 I/O |
| 已挂载（`card != NULL`） | `sdcard_mount()` — 前置守卫 | 静默返回 `ESP_OK` — 完全幂等 |
| 挂载成功后未找到文件 | 调用方 — `fopen()` 返回 `NULL` | 执行 `sdcard_unmount()`，随后在显示屏上显示红色状态消息 |
| 文件大小无效或超出分区 | 调用方 — 写入开始前的范围检查 | 执行 `sdcard_unmount()`，随后显示红色状态消息；写入不会开始 |
| 刷写过程中读取错误 | 调用方 — `fread()` 返回 0 | `ok = false`；中止 OTA；二进制文件重命名为 `*.bad`；跳过 `esp_restart()` |

---

## 与其他开发板存储模块的关系

本仓库中的所有开发板都共用同一套由两个函数组成的 `sdcard_mount` / `sdcard_unmount` 接口。各开发板之间唯一的差异是从各自 `hw_config.h` 中解析出的硬件引脚分配。以下开发板具备功能等价的存储模块：

| 开发板 | 文档 |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

关于量产固件的 SD 卡子系统（与这个出厂阶段的模块相对），请参阅[存储与配置](Storage_and_Configuration.md)章节以及 `main/modules/filesystem/esp3d_sd.h`。
