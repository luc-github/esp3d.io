---
title: "更新服务"
---

# 更新服务

## 概述

**更新服务**（`ESP3DUpdateService`）是手持控制器固件上所有基于 SD 卡的更新操作的中枢协调器。它处理六种不同的更新类型——固件（OTA）、配置设置（INI）、UI 资源（图片 + 字体分区）、单个资源补丁、主题调色板以及语言包——全部来自 SD 卡。

该服务在启动期间以同步阻塞方式运行（在 LVGL UI 任务启动之前），并暴露一个进度回调，使更新屏幕可以通过 `ESP3DValues` 可观察系统渲染实时反馈。

全局单例 `esp3dUpdateService` 在头文件中声明，是整个固件中使用的唯一实例。

---

## 架构

```mermaid
graph TD
    subgraph Boot["启动顺序（核心 0）"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["SD 卡\n（ESP3DSD）"]
        SD -->|"文件扫描"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["更新执行"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["烧录目标"]
        FW --> OTA["ESP-IDF OTA\n（ota_1 分区）"]
        CFG --> NVS["NVS 设置\n（ESP3DSettings）"]
        RES --> UIRES["ui_resources 分区\n（原始闪存写入）"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["进度反馈"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["更新界面\n（LVGL）"]
    end

    subgraph PostUpdate["更新后"]
        OTA --> RENAME1["重命名 .bin → .ok / .bad"]
        CFG --> RENAME2["重命名 .ini → .ok / .bad"]
        RES --> RENAME3["重命名 .bin → .ok / .bad"]
        THEME --> RENAME4["重命名 .ini → .ok / .bad"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## 模块位置

| 文件 | 角色 |
|---|---|
| `main/modules/update/esp3d_update_service.h` | 类声明、枚举、文件路径宏 |
| `main/modules/update/esp3d_update_service.cpp` | 所有更新逻辑的实现 |

---

## 更新类型

`ESP3DUpdateType` 枚举定义了该服务能够检测并应用的更新集合，并按优先级排序：

```mermaid
graph LR
    subgraph Priority["检测优先级（最高 → 最低）"]
        direction TB
        P1["① firmware\nesp3dfw.bin"]
        P2["② config\nesp3dcnf.ini"]
        P3["③ resources\nui_resources.bin"]
        P4["④ theme_colors\nesp3dtheme.ini"]
        P5["⑤ language_packs\n/ui_*.lng"]
        P6["⑥ sounds\nesp3dsound.ini"]
        P7["⑦ resource_patches\n/esp3dres/*.bin|*.fnt"]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    end
```

每个启动周期只执行**一种**更新类型。一旦发现优先级更高的更新文件，优先级较低的文件将被忽略，直到下次启动。

| 枚举值 | 优先级 | 源文件 | 刷写目标 |
|---|---|---|---|
| `firmware` | 1（最高） | `/esp3dfw.bin` | OTA 分区（`ota_1`） |
| `config` | 2 | `/esp3dcnf.ini` | NVS（所有设置） |
| `resources` | 3 | `/ui_resources.bin` | `ui_resources` 数据分区 |
| `theme_colors` | 4 | `/esp3dtheme.ini` | `ui_resources` 分区（调色板槽位） |
| `language_packs` | 5 | `/ui_*.lng`（任意匹配的文件） | `ui_resources` 分区（语言槽位） |
| `sounds`（a14） | 6 | `/esp3dsound.ini`（部分更新：其中未提及的事件保留原有声音） | `ui_resources` 分区（声音槽位），通过 `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7（最低） | `/esp3dres/*.bin`、`/esp3dres/*.fnt` | `ui_resources` 分区（单个条目） |
| `none` | — | — | — |

> **注意：** `firmware` 更新需要一个有效的第二个 OTA 槽位（`ota_1`）。采用单应用槽位布局的开发板无法自行更新固件——服务会通过 `canUpdate()` 检测到这一点并完全跳过固件检查，但仍会应用资源/配置/主题/语言更新。

---

## 文件命名约定

更新完成后，服务会重命名源文件以标示结果。如果上一次运行已经存在 `.ok` 或 `.bad` 文件，则会先为旧文件添加数字后缀（`*.ok1`、`*.ok2`……）以保留历史记录。

```mermaid
stateDiagram-v2
    [*] --> Detected: 在 SD 上找到源文件

    Detected --> InProgress: 调用了 begin()
    InProgress --> Success: Flash 写入已验证
    InProgress --> Failure: 任何阶段出错

    Success --> OkFile: 重命名 → .ok\n（配置中的机密信息已打乱）
    Failure --> BadFile: 重命名 → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: 向调用者返回 false
```

| 源文件 | 成功时 | 失败时 |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(机密信息已打乱)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(由翻译服务重命名)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## 依赖关系图

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["ESP-IDF OTA 与\n分区 API"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"订阅回调"| SCR["Update Screen\n(display/screens/update_screen.cpp)"]
```

- **[存储与配置 — 文件系统](filesystem.md)** — SD 卡访问通过 `sd.accessFS()` / `sd.releaseFS()` 进行门控。所有文件 I/O 都经由 `ESP3DSD` 抽象层完成。
- **[存储与配置 — 配置文件](config_file.md)** — INI 解析与 `.ok` 文件生成（含机密信息打乱）完全委托给 `ESP3DConfigFile`。
- **[核心平台 — 设置](config_file.md)** — 设置校验与 NVS 写入通过 `ESP3DSettings` 完成。
- **[UI 框架 — 屏幕](common_screens.md)** — 更新屏幕订阅 `ESP3DValuesIndex::update_progress` 与 `update_status`，以实时渲染进度条和状态文本。
- **[UI 框架 — 资源](ui_core.md)** — `esp3d_resources_patch_sd()` 将单独的二进制/字体补丁应用到 `ui_resources` 分区。另见 [UI 资源 — 开发参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 检测流程

```mermaid
flowchart TD
    A["调用 detect()"] --> B{"SD card\naccessible?"}
    B -->|否| Z["返回无"]
    B -->|是| C{"check_update_on_sd\nsetting enabled?"}
    C -->|否| Z
    C -->|是| D{"canUpdate() &&\nesp3dfw.bin exists\nand valid size?"}
    D -->|是| E["_pendingUpdate = firmware"]
    D -->|否| F{"esp3dcnf.ini\n存在？"}
    F -->|是| G["_pendingUpdate = config"]
    F -->|否| H{"ui_resources.bin\n存在且大小有效？"}
    H -->|是| I["_pendingUpdate = resources"]
    H -->|否| J{"esp3dtheme.ini\n存在？"}
    J -->|是| K["_pendingUpdate = theme_colors"]
    J -->|否| L{"any /ui_*.lng\nin SD root?"}
    L -->|是| M["_pendingUpdate = language_packs"]
    L -->|否| SN{"esp3dsound.ini\nexists?"}
    SN -->|是| SO["_pendingUpdate = sounds"]
    SN -->|否| N{"/esp3dres/*.bin\nor *.fnt found?"}
    N -->|是| O["_pendingUpdate = resource_patches"]
    N -->|否| Z

    E --> P["sd.releaseFS()\n返回类型"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## 固件更新流程

固件更新使用 ESP-IDF OTA API。该服务会验证是否存在真正的第二个 OTA 槽位（单槽开发板会被 `canUpdate()` 拒绝），并在刷写 flash 之前验证二进制文件能否放入分区。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: 验证 fileSize > 0 && fileSize ≤ partition.size
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop 读取 1 KB 数据块
        SVC->>SD: fread(chunk, 1024)
        SVC->>IDF: esp_ota_write(handle, chunk, size)
        SVC->>SVC: callback(progress%, "Writing...")
    end
    SVC->>IDF: esp_ota_end(handle)
    SVC->>IDF: esp_ota_set_boot_partition(partition)
    SVC->>SD: rename("esp3dfw.bin", "esp3dfw.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

> **内存说明：** 1 KB 的分块缓冲区是在堆上分配的（`malloc(CHUNK_BUFFER_SIZE)`），而不是在栈上分配的，以避免栈溢出。它在写入循环结束后立即被释放。

---

## UI 资源更新流程

`ui_resources` 分区保存了 LVGL 使用的所有图片、字体、主题数据和语言槽位。在擦除分区之前，会根据 `ESP3` 魔数头和开发板特定的 `RESOURCES_VARIANT` 键对二进制文件进行验证，以防止将错误开发板的镜像刷写到正常的分区上。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as ui_resources 分区

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: 校验大小，读取前 16 字节
    SVC->>SVC: 检查魔数 "ESP3"（第 0-3 字节）
    SVC->>SVC: 检查 RESOURCES_VARIANT（第 4-15 字节）
    alt 头部无效或变体不匹配
        SVC->>SD: 重命名 → .bad
        SVC-->>SVC: 返回 false（不擦除）
    end
    Note over SVC: a14：文件大小必须等于分区大小
    SVC->>SVC: 读取最后 96 字节：'ESPB' + 构建名称 + 固件版本
    alt 没有尾部数据，或名称 / 版本与 RESOURCES_BUILD_NAME / ESP3D_X_VERSION 不同
        SVC->>SD: 重命名 → .bad
        SVC-->>SVC: 返回 false（不擦除）
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop 读取 1 KB 数据块
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**构建尾部信息（a14）：** 变体键无法区分开发板、分辨率或发布版本，因此文件的最后 96 字节记录了确切的构建信息（安装器变体名称和固件版本）。没有尾部信息的文件（“来自旧版固件的套件？”）会失败并提示 `Resources file not built for this firmware`；不匹配时则提示 `Resources file built for another firmware`。因此，一个套件只适用于一个变体和一个固件版本；参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)。

有关此头部检查所校验的二进制格式的详细信息，请参阅 [UI 资源 — 开发参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 配置更新流程

配置更新会解析一个 INI 格式的文件（`/esp3dcnf.ini`），并通过 `ESP3DSettings` 将每个键/值对写入 NVS。解析成功后，`revokeFile()` 会把该 INI 文件重命名为 `.ok`，并对受保护的安全键的值进行混淆处理，以免凭据以明文形式留在 SD 卡上。

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path, callback, okPath, protectedKeys)"]
    C --> D["processFile()\n→ 遍历每个节/键/值"]
    D --> E{"processSpecialValue?\n(radio_mode, TargetFW, output…)"}
    E -->|是| F["string → enum → writeByte()"]
    E -->|否| G["findSettingByIni(section, key)"]
    G --> H{"设置\n类型？"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / bool 解析 → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|未知| M["跳过（不是错误）"]
    F & I & J & K & L & M --> N["revokeFile()\n重命名 .ini → .ok\n打乱受保护的密钥"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### 受保护的键（在 `.ok` 文件中被混淆）

当 `.ini` 被重命名为 `.ok` 时，以下设置会自动被混淆，因此在配置更新成功后，敏感凭据绝不会以明文形式存储在 SD 卡上：

| 键 | 设置 |
|---|---|
| `NOTIF_TOKEN1` | 通知服务令牌 1 |
| `NOTIF_TOKEN2` | 通知服务令牌 2 |
| `AP_Password` | Wi-Fi 接入点密码 |
| `STA_Password` | Wi-Fi 站点密码 |
| `ADMIN_PASSWORD` | HTTP 管理员密码 |
| `USER_PASSWORD` | HTTP 用户密码 |
| `BT_Pin` | 蓝牙 PIN |
| `BLE_Passkey` | BLE 通行密钥 |

---

## INI 特殊值映射

某些设置在写入 NVS 之前需要先将字符串转换为枚举。`processSpecialValue()` 会在通用的 `findSettingByIni()` 查找之前处理这些值。等于混淆哨兵值（`HIDDEN_SETTING_VALUE`）的值会被静默跳过。

| 节 | 键 | 可接受的字符串值 |
|---|---|---|
| `network` | `radio_mode` | `BT`、`STA`、`AP`、`SETUP`、`OFF` |
| `network` | `sta_fallback` | `BT`、`WIFI-SETUP`、`OFF` |
| `network` | `STA_IP_mode` | `DHCP`、`STATIC` |
| `system` | `TargetFW` | `GRBL`、`GRBLHAL`、`MARLIN`、`SMOOTHIEWARE`、`REPETIER`、`HP_GL`、`FLUIDNC`、`None` |
| `system` | `output` | `USB-OTG`（`USB` 作为 2026-10-30 之前写入的 INI 文件的别名保留）、`USB-CDC`（USB CDC 设备构建版本，a14）、`SERIAL`、`UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`、`PushOver`、`Email`、`Telegram`、`IFTTT` |

所有 `byte_t` 设置都接受布尔字符串（`yes`/`no`、`on`/`off`、`true`/`false`、`1`/`0`）。未知的节/键组合会被记录日志并静默跳过——它们不会被当作错误处理。

---

## 进度反馈与界面集成

该服务通过 `ESP3DValues` 可观察层向 LVGL 更新屏幕通报更新进度，使更新逻辑与显示栈完全解耦。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as 更新界面（LVGL / 核心 1）

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **资源更新期间的字体安全：** 更新屏幕对所有标签仅使用内置的 `lv_font_montserrat_14`（已嵌入固件二进制文件中）。它从不使用 `ui_resources` 分区中的 XIP 字体，因为该分区在资源更新过程中可能被部分擦除，使其闪存映射的数据读取不安全。

`ESP3DUpdateWaitBeforeRebootFn` 钩子让更新屏幕可以把重启推迟到其最后一个渲染周期完成之后，而不是由服务执行固定时长的盲目 `esp3d_hal::wait()` 休眠。

---

## 状态状态机

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService 已构造

    idle --> detecting: 已调用 detect()
    detecting --> idle: 未找到更新 / 已在 _pendingUpdate 中设置类型

    idle --> in_progress: 已调用 begin() / executeXxxUpdate()
    in_progress --> success: Flash 写入已校验，\n文件重命名为 .ok
    in_progress --> failed: 出现任何错误，\n文件重命名为 .bad（如适用）

    success --> [*]: esp_restart()
    failed --> [*]: 向调用方返回 false\n（auto_reboot_on_fail 也会触发重启）

    idle --> idle: 已调用 end()（重置为空闲状态）
```

---

## 公共 API 参考

### `ESP3DUpdateService`

```cpp
// Lifecycle
bool begin(ESP3DUpdateProgressCallback callback = nullptr,
           bool detectType = true,
           bool auto_reboot_on_fail = true,
           uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
void handle();   // reserved for periodic tasks, currently no-op
void end();      // resets status and pendingUpdate to idle/none

// Detection (does NOT execute the update)
ESP3DUpdateType detect();

// Individual executors (called internally by begin())
bool executeFirmwareUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeConfigUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcesUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcePatches(ESP3DUpdateProgressCallback callback = nullptr);
bool executeThemeColorsUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeLangPacksUpdate(ESP3DUpdateProgressCallback callback = nullptr);

// Status queries
ESP3DUpdateType   getPendingUpdate()    const;  // set after detect()
ESP3DUpdateStatus getStatus()           const;
size_t            getFirmwareSize()     const;  // valid after detect() if firmware pending
size_t            getResourcesSize()    const;  // valid after detect() if resources pending
const char*       getErrorMessage()     const;  // last error string

// Partition capability checks
bool   canUpdate();              // safe OTA slot available and distinct from running
bool   canUpdateResources();     // ui_resources partition present in partition table
size_t maxUpdateSize();          // OTA partition size in bytes (0 if none)
size_t maxResourcesUpdateSize(); // ui_resources partition size in bytes (0 if absent)

// INI file processing callback (static; passed to ESP3DConfigFile)
static bool processingFileFunction(const char* section,
                                   const char* key,
                                   const char* value);
```

### 回调类型

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### 文件路径宏

| 宏 | 值 |
|---|---|
| `ESP3D_FW_FILE` | `/esp3dfw.bin` |
| `ESP3D_FW_FILE_OK` | `/esp3dfw.ok` |
| `ESP3D_FW_FILE_BAD` | `/esp3dfw.bad` |
| `ESP3D_CONFIG_FILE` | `/esp3dcnf.ini` |
| `ESP3D_CONFIG_FILE_OK` | `/esp3dcnf.ok` |
| `ESP3D_CONFIG_FILE_BAD` | `/esp3dcnf.bad` |
| `ESP3D_RESOURCES_FILE` | `/ui_resources.bin` |
| `ESP3D_RESOURCES_FILE_OK` | `/ui_resources.ok` |
| `ESP3D_RESOURCES_FILE_BAD` | `/ui_resources.bad` |
| `ESP3D_THEME_FILE` | `/esp3dtheme.ini` |
| `ESP3D_THEME_FILE_OK` | `/esp3dtheme.ok` |
| `ESP3D_SOUND_FILE` / `_OK` / `_BAD` (a14) | `/esp3dsound.ini` / `.ok` / `.bad` |
| `ESP3D_THEME_FILE_BAD` | `/esp3dtheme.bad` |

---

## 构建期功能开关

更新服务根据 `CMakeLists.txt` 中的功能选项进行条件编译：

| 开关 | 受控行为 |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | 所有来自 SD 的更新路径（固件、配置、资源、主题、语言、补丁） |
| `ESP3D_DISPLAY_FEATURE` | 资源补丁、主题颜色、语言包（需要 `esp3d_resources` 和 `UIManager`） |
| `ESP3D_WIFI_FEATURE` | Wi-Fi 专用的 INI 键（`STA_IP_mode`、`sta_fallback`、`STA`/`AP`/`SETUP` 无线模式） |
| `ESP3D_NOTIFICATIONS_FEATURE` | `NOTIF_TYPE` INI 键映射 |
| `ESP3D_USB_SERIAL_FEATURE` | `USB` 输出客户端 INI 值 |
| `ESP3D_UART_EXT_FEATURE` | `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` 输出客户端 INI 值 |

---

## 内存限制

- 分块缓冲区（`CHUNK_BUFFER_SIZE` = 1024 字节）在堆上分配，并在写入循环结束后立即释放。  
- 任何更新路径中都不存在大的栈分配。  
- `std::string` 仅用于 `renameToOk()` / `renameToBad()` 中避免文件后缀冲突，这两个函数在主刷写完成之后运行——不在热路径上。  
- 所有 `malloc()` 调用都有保护；返回 `nullptr` 时会记录错误并立即返回 `false`。  

关于一般的内存预算指导，请参见 [ESP32 内存限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相关文档

- [存储与配置 — 文件系统](filesystem.md)
- [存储与配置 — 配置文件](config_file.md)
- [核心平台 — 设置](config_file.md)
- [UI 框架 — 核心](ui_core.md)
- [UI 框架 — 常用屏幕](common_screens.md)
- [功能特性 — OTA 更新](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [UI 资源 — 开发参考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [UI 资源指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [开发板构建指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [ESP32 内存限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
