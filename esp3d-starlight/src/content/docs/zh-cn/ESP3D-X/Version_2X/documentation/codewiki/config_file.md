---
title: "配置文件模块"
---

# 配置文件模块

## 概述

**配置文件**模块（`ESP3DConfigFile`）是一个轻量级的 INI 风格解析器，用于读取配置文件，并可选择性地撤销（revoke）存储在 [`ESP3DGlobalFileSystem`](filesystem.md) 所暴露的任意文件系统上的配置文件。它完全运行在固定大小的栈缓冲区上，因此在这款基于 ESP32 的手持控制器固件的内存限制下也是安全的。

该模块服务于两种不同的使用场景：

| 使用场景 | 构造函数 | `processFile()` 调用 |
|---|---|---|
| **带回调的完整扫描** | 提供一个 `processingFunction_t` | `processFile()` —— 遍历每一个 `(section, key, value)` 三元组 |
| **单个键查找** | 无回调（`fn = nullptr`） | `processFile(section, key, buf, size)` —— 在第一个匹配处停止 |

处理完成后，`revokeFile()` 可以用一份对指定受保护键进行掩码处理的净化副本原子性地替换原文件，然后删除原文件。这样可以防止凭据在后续启动时再次生效。

---

## 文件

| 文件 | 作用 |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | 类声明、`processingFunction_t` 类型定义 |
| `main/modules/config_file/esp3d_config_file.cpp` | 实现 |

---

## 依赖项

| 依赖项 | 用途 |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md)（`globalFs`） | 文件的打开 / 关闭 / 读取 / 写入 / 重命名 / 删除 / 存在性检查 |
| `esp3d_log` | 解析与 I/O 失败时的错误级别日志 |

---

## INI 格式

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**解析器强制执行的规则：**

- 以 `;` 或 `#` 开头的行（去除空白后）会被静默跳过。
- 节（section）头是这样的一行：其第一个非空格字符是 `[`，最后一个非空格字符是 `]`。
- 键值对要求 `=` 出现在位置 1 到 `len-2` 之间的某处（也就是说键和值都必须非空 —— 单独的 `KEY=` 不被接受）。
- 节、键和值的首尾空白都会被去除。
- 超过 `LINE_MAX_SIZE`（255）的行会被硬性截断；节/键/值字段各自有上限（参见 [限制](#限制)）。
- 只有在至少先看到一个节头之后，键值对才有效；出现在第一个 `[section]` 之前的孤立 `KEY=value` 行会被忽略。

---

## API

### 类型：`processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

回调签名：`(section, key, value) → bool`。返回 `false` 表示处理出错；解析器会记录这一点，但会继续处理到文件末尾。`processFile()` 最终的返回值会反映回调是否有任何一次返回了 `false`。

---

### 构造函数

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| 参数 | 说明 |
|---|---|
| `path` | 要读取的 INI 文件的文件系统路径。 |
| `fn` | 针对每个键值对调用的回调。单键查找模式下传入 `nullptr`。 |
| `scrambledpath` | `revokeFile()` 使用的目标路径。仅在需要撤销时才必填。 |
| `protectedkeys` | 以 `nullptr` 结尾的键名数组，这些键的值在撤销后的文件中会被替换为 `********`。如果 `scrambledpath` 为 `nullptr`，则忽略该参数。 |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

打开文件，逐行解析，并按如下方式分发：

- **回调模式**（设置了 `_pfunction`）：为每一个有效的 `(section, key, value)` 三元组调用回调。如果文件无法打开，或任何一次回调调用返回了 `false`，则返回 `false`。
- **查找模式**（无回调）：一直扫描到 `section_request` 和 `key_request` 都匹配为止，把值复制到 `value_found`（以 NUL 结尾，长度上限为 `max_size`），然后提前停止。只有在文件无法打开时才返回 `false`。

在查找模式下，“未找到”的结果会返回 `true`，且 `value_found` 保持不变 —— 调用方必须在调用之前用默认值对其进行初始化。

---

### `revokeFile()`

```cpp
bool revokeFile();
```

要求构造时已提供 `scrambledpath`。步骤如下：

1. 如果 `scrambledpath` 已存在，则将其重命名为 `scrambledpath1`、`scrambledpath2`……直到找到一个未被占用的名称。
2. 以写方式打开 `scrambledpath`，以读方式打开 `path`。
3. 逐行复制非空行。如果该行的键与 `protectedkeys` 中的任一条目匹配（不区分大小写），则写入 `KEY=********` 而不是原始值。
4. 关闭两个文件，然后**删除原始的 `path`**。

如果任何一步失败，则返回 `false` 并保持 `path` 不变。

**受保护键的匹配**由 `isScrambleKey()` 完成：候选键字符串必须与原始行的开头匹配（不区分大小写），其后可以跟若干空格，然后是 `=`。这意味着 `AP_Password = secret` 能被受保护键条目 `"AP_Password"` 正确匹配。

---

### 行检查辅助函数

这些方法是 `public` 的，但只打算作为 `processFile()` 和 `revokeFile()` 使用的内部辅助函数。它们就地作用于传入的缓冲区。

| 方法 | 签名 | 说明 |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | 去除首尾空白；如果 `maxsize > 0`，则截断到该长度。返回指向 `line` 内部的指针（不是副本）。 |
| `isComment` | `bool isComment(char* line)` | 如果第一个字符是 `;` 或 `#`，返回 `true`。 |
| `isSection` | `bool isSection(char* line)` | 如果该行以 `[` 开头、以 `]` 结尾，返回 `true`。 |
| `isValue` | `bool isValue(char* line)` | 如果 `=` 出现在非首位也非末位的位置，返回 `true`（要求长度 ≥ 3）。 |
| `getSectionName` | `char* getSectionName(char* line)` | 就地从 `line` 中去掉 `[` 和 `]`；返回去除空白后的内部指针。 |
| `getKeyName` | `char* getKeyName(char* line)` | 把第一个 `=` 替换为 `\0`；返回去除空白后的键。会修改 `line`。 |
| `getValue` | `char* getValue(char* line)` | 返回 `getKeyName()` 插入的 `\0` 之后去除空白的子串。必须对同一缓冲区、在 `getKeyName()` 之后调用。 |

> **警告：** `getSectionName`、`getKeyName` 和 `getValue` 会修改其参数缓冲区。它们只能在 `processFile()` / `revokeFile()` 内部的工作副本上调用。

---

## 限制

| 常量 | 值 | 适用范围 |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | 原始行长度（字节，不含 `\0`） |
| `SECTION_MAX_SIZE` | 30 | 去除空白后的节名 |
| `KEY_MAX_SIZE` | 30 | 去除空白后的键名 |
| `VALUE_MAX_SIZE` | 128 | 去除空白后的值字符串 |

所有内部缓冲区都在栈上分配。解析过程中不会发生动态内存分配。

---

## 已知调用方

### 更新服务（`ESP3DUpdateService`）

```cpp
// main/modules/update/esp3d_update_service.cpp
ESP3DConfigFile updateConfiguration(
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE,          // e.g. /sd/esp3dcnf.ini
    ESP3DUpdateService::processingFileFunction,
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE_OK,       // e.g. /sd/esp3dcnf.ok
    ESP3DProtectedKeys);                            // nullptr-terminated

updateConfiguration.processFile();   // applies all settings to NVS
updateConfiguration.revokeFile();    // deletes .ini, writes .ok with secrets masked
```

`ESP3DProtectedKeys` 定义在 `esp3d_update_service.cpp` 中：

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

完整列表及其适用的设置请参见 [更新服务](update_service.md)。

---

### 翻译服务（`ESP3DTranslationService`）

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

语言包 `.lng` 文件使用相同的 INI 格式。参见 [翻译](translations.md)。

---

### UI 主题解析器（`UIManager`）

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

启动时从 SD 卡加载的主题自定义文件。参见 [UI 核心](ui_core.md)。

---

### 宏管理器

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

存储在内核 flash 文件系统上的宏列表。

---

## 用法模式

### 带回调的完整扫描

```cpp
bool myCallback(const char* section, const char* key, const char* value) {
    // process each entry
    return true;  // return false to signal an error (parsing continues)
}

ESP3DConfigFile cfg("/sdcard/settings.ini", myCallback);
if (!cfg.processFile()) {
    // file open failure, or at least one callback returned false
}
```

### 单键查找

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### 先处理再撤销

```cpp
static const char* protected_keys[] = { "password", nullptr };

ESP3DConfigFile cfg(
    "/sdcard/esp3dcnf.ini",
    myCallback,
    "/sdcard/esp3dcnf.ok",
    protected_keys);

cfg.processFile();  // apply settings
cfg.revokeFile();   // delete .ini, write .ok with password=********
```

---

## 设计说明

- 该类是 `final` 的 —— 不打算作为基类使用。
- 头文件中的 `extern "C"` 块使得即使 `ESP3DConfigFile` 是 C++ 类，该头文件也能被 C 编译单元包含。
- `getValue()` 依赖于 `getKeyName()` 写入缓冲区的 `\0`。这两个调用在 `processFile()` / `revokeFile()` 中总是成对出现在同一个局部 `line[]` 数组上。在未修改的缓冲区上调用 `getValue()` 属于未定义行为。
- 该回调不携带用户数据指针。需要状态的调用方（例如 UI 主题解析器、翻译服务）会把它存放在一个模块级指针中，在 `processFile()` 之前设置，之后清除。
