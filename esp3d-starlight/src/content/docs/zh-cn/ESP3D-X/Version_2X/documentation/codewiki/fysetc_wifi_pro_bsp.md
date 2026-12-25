---
title: "FYSETC WiFi Pro — 开发板支持包（BSP）"
---

# FYSETC WiFi Pro — 开发板支持包（BSP）

## 简介

`fysetc_wifi_pro_bsp` 模块是 **FYSETC WiFi Pro** 开发板的开发板支持包（BSP）。与本项目中其他所有受支持的开发板不同，FYSETC WiFi Pro 是一个**无显示器的 WiFi + SD 桥接器**：它没有显示屏、没有触摸屏，也没有任何物理输入控件。它唯一的用途是通过 WiFi（WebUI、WebDAV、mDNS、SSDP）共享机器的 SD 卡插槽，从而为 CNC 机器提供无线连接能力。

由于没有显示硬件，这个 BSP 是整个代码库中最小的一个——`board_init()` 只是记录开发板身份信息并返回 `ESP_OK`。所有的复杂性都集中在硬件引脚布局、SD 多路复用方案以及面向 WiFi 的 sdkconfig 调优上。

---

## 开发板概述

| 属性                | 值                                           |
|---------------------|----------------------------------------------|
| **MCU**             | ESP32（Xtensa LX6 双核，240 MHz）            |
| **闪存**            | 4 MB（DIO，80 MHz）                          |
| **PSRAM**           | 无                                           |
| **显示屏**          | 无                                           |
| **触摸**            | 无                                           |
| **硬件输入**        | 无（无按键、编码器、电位器）                 |
| **连接性**          | WiFi（STA + 回退）、UART（控制台/串口）      |
| **存储**            | 通过 SPI 的 SD 卡（与 CNC MCU 共享）         |
| **默认主机名**      | `FYSETC-WIFI-PRO`                            |
| **开发板标识符**    | `FYSETC_WIFI_PRO`                            |
| **版本**            | v1.0                                         |

---

## 架构

### 系统上下文

FYSETC WiFi Pro 位于 CNC 机器与用户的 WiFi 网络之间。它物理插入 CNC 机器的 SD 卡插座，并在自身与 CNC MCU 之间对 SPI SD 总线进行多路复用。

```mermaid
graph TD
    subgraph WiFi["WiFi 网络"]
        Browser["浏览器 / WebUI"]
        WebDAVClient["WebDAV 客户端"]
        Discovery["mDNS / SSDP 发现"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["WiFi 协议栈（STA）"]
        WebServer["HTTP / WebUI 服务器"]
        WebDAVSvc["WebDAV 服务"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["SD 共享服务\n（SPI MUX）"]
        Serial["UART 串口"]
        BSP["BSP：board_init()"]
    end

    subgraph CNC["CNC 机床"]
        CNCMCU["CNC 主控 MCU\n（Marlin / grbl / FluidNC ...）"]
        SDCard["SD 卡"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|发现| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|经 GPIO26 的 SPI 多路选择器| SDCard
    CNCMCU -->|SPI 片选（CS）| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### 模块架构

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h：引脚\ntasks_def.h：任务\nsd_def.h：SD 配置\nserial_def.h：UART 配置"]
    end

    subgraph Platform["核心平台"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["应用服务"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI 共享)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|记录身份信息| esp3d_log
    board_init -->|返回 ESP_OK| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|sd_def.h 配置| board_init
    SerialClient -->|serial_def.h 配置| board_init
```

---

## BSP 文件结构

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## BSP 公共 API

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` 是 `ESP3DX::begin()` 调用的唯一必需入口点。在这块开发板上它被有意做得极简：仅记录开发板名称和版本，然后立即返回 `ESP_OK`。没有需要初始化的显示、LVGL、触摸或硬件控制子系统。

> **为什么如此精简？**
> 本项目中的其他每块开发板都会在 `board_init()` 中初始化 LVGL、其显示驱动以及触摸控制器。FYSETC WiFi Pro 没有这些外设，因此该函数除了记录标识信息之外不做任何事。所有真正的初始化都由应用层（`ESP3DX::begin()`）完成。

### 显示存根（`#if ESP3D_DISPLAY_FEATURE`）

`board_init.h` 将 `get_lvgl_display()` 和 `get_lvgl_lock()` 存根放在 `ESP3D_DISPLAY_FEATURE` 编译标志之后。该标志在这块开发板上始终为 `OFF`（在 `board_config.cmake` 中强制设定），因此这些存根在生产环境中永远不会被编译。

---

## 硬件配置（`board_config.h`）

### UART（控制台 / 串口 CNC 链路）

| 符号                    | 值              | 说明                    |
|-------------------------|-----------------|-------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1      | 发送                    |
| `UART_RX_PIN`           | GPIO_NUM_3      | 接收                    |
| `UART_PORT_IDX`         | UART_NUM_0      | 硬件 UART 端口          |
| `UART_BAUD_RATE_BPS`    | 115200          | 默认波特率              |
| `UART_RX_BUFFER_SIZE`   | 512 字节        | 硬件 RX 环形缓冲区      |
| `UART_TX_BUFFER_SIZE`   | 0（无缓冲）     | 写入为同步操作          |
| `UART_RX_FLUSH_TIMEOUT` | 1500 毫秒       | RX 空闲刷新超时         |

### SD 卡 SPI

| 符号                    | 值             | 说明                        |
|-------------------------|----------------|-----------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2     | SPI MISO（D0）              |
| `SD_MOSI_PIN`           | GPIO_NUM_15    | SPI MOSI（CMD）             |
| `SD_CLK_PIN`            | GPIO_NUM_14    | SPI 时钟（CLK）             |
| `SD_CS_PIN`             | GPIO_NUM_26    | SPI 片选 / **MUX 选择线**   |
| `SD_SPI_HOST_IDX`       | SPI2_HOST      | ESP-IDF SPI 主机            |
| `SD_SPI_FREQ_HZ`        | 20 MHz         | SPI 时钟频率                |
| `SD_MAX_TRANSFER_SIZE`  | 4096 字节      | DMA 传输上限                |
| `SD_ALLOCATION_SIZE`    | 4096 字节      | FatFS 簇分配单元            |

### SD 共享总线（MUX）

FYSETC WiFi Pro 采用**软件多路复用**方案，在 ESP32 与 CNC MCU 之间共享 SD 卡。这里没有独立的 MUX 芯片——CS 线本身就充当总线仲裁者。

| 符号                       | 值            | 说明                                             |
|----------------------------|---------------|--------------------------------------------------|
| `SD_SHARED_MUX_PIN`        | GPIO_NUM_26   | 与 CS 相同——驱动 MUX 选择                        |
| `SD_SHARED_MUX_ESP_VALUE`  | LOW（0）      | ESP32 拥有 SD 总线                               |
| `SD_SHARED_MUX_IDLE_VALUE` | HIGH（1）     | CNC MCU 拥有 SD 总线（ESP32 处于空闲）           |
| `SD_SHARED_SWITCH_DELAY_MS`| 10 毫秒       | MUX 切换后的稳定延时                             |
| `SD_WATCHDOG_MS`           | 300 000 毫秒  | 强制释放前的最大保持时间                         |
| `SD_CS_SENSE_PIN`          | GPIO_NUM_32   | 检测 CNC MCU 的 CS 活动——LOW 表示 MCU 忙         |
| `SD_CS_SENSE_ACTIVE_VALUE` | LOW（0）      | 表示 MCU 正在驱动 SD CS 线                       |
| `SD_POWER_PIN`             | GPIO_NUM_27   | SD 卡电源控制                                    |
| `SD_POWER_ACTIVE_VALUE`    | LOW（0）      | LOW = SD 卡已上电                                |
| `SD_SHARED_D1_PIN`         | GPIO_NUM_4    | SDIO D1 隔离（MCU 拥有总线时为 INPUT_PULLUP）    |
| `SD_SHARED_D2_PIN`         | GPIO_NUM_12   | SDIO D2 隔离（MCU 拥有总线时为 INPUT_PULLUP）    |

> 关于完整的共享 SD 仲裁状态机与所有权协议，请参阅 [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## SD 共享总线——数据流

```mermaid
sequenceDiagram
    participant ESP as ESP32（WiFi Pro）
    participant MUX as GPIO26（CS / MUX）
    participant SENSE as GPIO32（CS 检测）
    participant SD as SD 卡
    participant MCU as CNC MCU

    Note over ESP,MCU: 空闲状态：MCU 占用总线（GPIO26 为高电平）

    MCU->>MUX: 将 CS 拉低（开始 SPI 传输）
    SENSE-->>ESP: GPIO32 变为低电平，ESP 检测到 MCU 正忙
    MCU->>SD: SPI 传输（读 / 写）
    MCU->>MUX: 释放 CS 为高电平（传输完成）
    SENSE-->>ESP: GPIO32 变为高电平，总线空闲

    ESP->>MUX: 将 GPIO26 置低（ESP 占用总线）
    ESP->>SD: SPI 事务（WebDAV 读取 / 写入）
    ESP->>MUX: 将 GPIO26 置为高电平（释放总线）

    Note over MCU: MCU 可能随时收回总线控制权
```

## 与显示板的对比

与项目中的其他所有开发板相比，本 BSP 有意做了精简。下表将其与典型的显示板（例如 `pibot_pendant_v1_0_bsp`）进行对比：

| BSP 能力                          | FYSETC WiFi Pro | 显示板（典型）           |
|----------------------------------|:---------------:|:------------------------:|
| `board_init()`                   | ✓               | ✓                        |
| `init_lvgl()`                    | —               | ✓                        |
| `lvgl_flush_cb()`                | —               | ✓                        |
| `notify_lvgl_flush_ready()`      | —               | ✓（SPI 显示板）          |
| `disp_on_vsync_event()`          | —               | ✓（RGB 显示板）          |
| `increase_lvgl_tick()`           | —               | ✓                        |
| `init_touch_controller()`        | —               | ✓                        |
| `touch_read_cb()`                | —               | ✓                        |
| `button_read_cb()`               | —               | ✓（仅 pibot）            |
| `encoder_read_cb()`              | —               | ✓（仅 pibot）            |
| `potentiometer_read_cb()`        | —               | ✓（仅 pibot）            |
| `control_event_t`                | —               | ✓                        |
| `control_events_init()`          | —               | ✓                        |
| SD 卡（SPI，共享 MUX）           | ✓               | 可选（部分开发板）       |
| 出厂应用                         | —               | ✓（大多数开发板）        |
| 自定义引导程序                   | —               | ✓（pibot、cam 板）       |
| `TFT_UI_SERVICE`                 | 关闭（强制）    | 开启                     |
| `TFT_TOUCH_SERVICE`              | 关闭（强制）    | 开启                     |
| `BUZZER_SERVICE`                 | 关闭（强制）    | 可选                     |
| `WIFI_SERVICE`                   | 开启            | 可选                     |

UI 系统、LVGL 任务和显示驱动的文档**不适用于**本开发板。相关系统请参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 和 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 构建系统

### CMake 开发板选择（`board_config.cmake`）

当向 CMake 传入 `FYSETC_WIFI_PRO=ON` 时：

- 目标锁定为 `esp32`。
- `MEMORY_4_MB=ON` 为**必需**——其他任何内存大小都会触发致命的 CMake 错误。
- `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 和 `BUZZER_SERVICE` 被**强制设为 OFF**。
- `SD_CARD_SERVICE` 和 `SD_SHARED_SERVICE` 被**强制设为 ON**。
- 所有硬件输入标志（`HARDWARE_BUTTONS`、`HARDWARE_ENCODER`、`HARDWARE_SWITCH`、`HARDWARE_POTENTIOMETER`）均设为 OFF。
- 编译期宏定义：`-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`、`-DESP3D_FALLBACK_MODE="1"`。

### IDF 组件（`components/bsp/CMakeLists.txt`）

BSP 组件的依赖极少——没有显示驱动、没有 LVGL、没有触摸库：

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### 构建变体（`build_scripts/variants.py`）

该开发板**只有一个生产变体**，**没有工厂变体**：

| 变体名称             | 描述                                                                       |
|----------------------|----------------------------------------------------------------------------|
| `4mb_wifi_generic`   | 完整 WiFi 桥接：串口 + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA      |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**`4mb_wifi_generic` 中启用的功能特性：**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** 表示固件不解析 CNC 特定的响应（没有位置跟踪，没有 GCode 主机状态机）。该开发板纯粹充当一个透明的 WiFi SD 桥接器，并带有 WebUI。关于何时激活 CNC 固件目标，请参阅 [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。

### 构建

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

## 分区布局

4 MB 闪存使用自定义分区表。引导程序被扩展到 48 KB（分区表从偏移 `0xC000` 开始），以容纳 IDF 5.x 引导程序的体积：

| Name      | Type | SubType | Offset    | Size    | 用途                            |
|-----------|------|---------|-----------|---------|--------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | ESP3D 设置（NVS）              |
| otadata   | data | ota     | 0x010000  | 8 KB    | OTA 槽位选择                   |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | 主应用程序                     |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI + 配置文件（SPIFFS）     |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **重要：** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` 必须在 sdkconfig 中设置。它已在 `sdkconfig.4mb.wifi` 中预先配置好，并在全新构建时自动应用。

---

## FreeRTOS 任务布局

> **没有 LVGL 任务。** 该开发板不运行任何 UI 任务。两个核心都完全可用于网络与数据处理。

| 任务                          | 栈       | 核心 | 优先级 | 配置符号组                |
|-------------------------------|----------|------|--------|---------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0      | `NETWORK_*`               |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10     | `UART_*`                  |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5      | `ESP3D_SOCKET_*`          |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5      | `ESP3D_SOCKET_CLIENT_*`   |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5      | `ESP3D_RENDERING_*`       |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14     | `ESP3D_GCODE_HOST_*`      |
| `streamTask`                  | 8 192 B  | 1    | 0      | `STREAM_*`                |
| httpd（IDF 内部）             | 8 192 B  | 任意 | —      | `ESP3D_HTTP_STACK_SIZE`   |
| wifi_scan / server_scan       | 4 096 B  | 任意 | idle+1 | 临时，不绑定核心          |

```mermaid
graph LR
    subgraph Core0["核心 0：网络"]
        N["networkTask\npri=0，4 KB"]
        U["serial_rx_task\npri=10，4 KB"]
        S["socket_rx_task\npri=5，4 KB"]
        SC["socket_client_rx\npri=5，8 KB"]
    end
    subgraph Core1["核心 1：数据处理"]
        R["rendering_rx_task\npri=5，4 KB"]
        G["gcode_host_task\npri=14，4 KB"]
        ST["streamTask\npri=0，8 KB"]
    end
    subgraph Unpinned["未绑定（临时）"]
        W["wifi_scan\n4 KB，idle+1"]
        SS["server_scan\n4 KB，idle+1"]
    end
```

流式传输块大小随 PSRAM 而定。该开发板没有 PSRAM，因此 `STREAM_CHUNK_SIZE` 为 1024 字节（见 `tasks_def.h`）。

---

## sdkconfig 要点（`sdkconfig.4mb.wifi`）

| 设置项                                 | 值      | 说明                                            |
|----------------------------------------|---------|--------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`           | 4MB     | 开发板限制                                      |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`  | y       | 为吞吐量提供最高 CPU 频率                       |
| `CONFIG_PARTITION_TABLE_OFFSET`        | 0xC000  | 为 48 KB 引导程序留出空间                       |
| `CONFIG_SPIRAM`（未设置）              | —       | 该开发板没有 PSRAM                              |
| `CONFIG_FATFS_LFN_STACK`              | y       | 长文件名无需堆分配                              |
| `CONFIG_FATFS_SECTOR_4096`            | y       | 现代 SD 卡扇区大小                              |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`        | 1024    | WebUI 需要较大的请求头                          |
| `CONFIG_HTTPD_WS_SUPPORT`             | y       | httpd 中的 WebSocket 支持                       |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM`| 5       | 静态 WiFi 缓冲区——减少堆碎片                    |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`    | y       | 静态 TX 缓冲区                                  |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`       | y       | SD SPI 中断服务程序在 WiFi 缓存压力下仍可运行   |
| `CONFIG_UART_ISR_IN_IRAM`             | y       | UART 中断服务程序在 flash 缓存未命中时仍可运行  |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`      | y       | 捕获 `std::bad_alloc` 所需                      |
| `CONFIG_ESP_GDBSTUB_ENABLED`          | y       | GDB 远程调试支持                                |

关于静态 WiFi 缓冲区对堆碎片的影响，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## SD 共享服务配置（`sd_def.h`）

`sd_def.h` 头文件定义了由 `ESP3DSD::begin()` 使用的 `esp3dSdConfig` 结构体：

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

共享 SD 仲裁逻辑（CS 检测在 `GPIO32`，电源控制在 `GPIO27`，D1/D2 隔离在 `GPIO4`/`GPIO12`）由 BSP 之上的 SD Shared Service 层处理。BSP 不直接调用任何仲裁函数。完整的归属权协议请参见 [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## 刷写参数（`flash_params.json`）

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

供 `build_one.py` 在调用 `esptool.py` 时使用。这款经典 ESP32 必须使用 DIO 模式（而非 ESP32-S3，后者使用 QIO）。

---

## 初始化流程

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log: FYSETC WiFi Pro v1.0\n无屏 WiFi+SD 板卡"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nNVS 初始化"]
    F --> G["ESP3DValues::begin()\n可观察系统初始化"]
    G --> H["ESP3DNetwork::begin()\nWiFi STA 启动"]
    H --> I["网络服务启动\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 用于 CNC 串口链路"]
```

BSP 的职责到步骤 E 为止。之后的部分都由应用核心（`ESP3DX`）驱动。这是有意为之的设计：无头开发板没有需要初始化的显示硬件，而其他所有服务（SD、UART、WiFi）都会根据 BSP 头文件中定义的配置结构体自行完成初始化。

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | ESP32 与 CNC MCU 之间的 SD 总线仲裁协议 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性、WiFi/CNC 传输使用模型 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 完整的硬件/连接/服务 × SKU 矩阵 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆内存碎片、WiFi 内存预算、静态缓冲区策略 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 如何新增或修改开发板 BSP |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输生命周期与连接状态系统 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode 主机（在 TARGET_FW_NONE 模式下不启用） |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 显示驱动架构（不适用于该开发板） |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI 屏幕系统（不适用于该开发板） |
