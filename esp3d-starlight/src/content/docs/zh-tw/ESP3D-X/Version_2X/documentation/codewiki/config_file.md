---
title: "Config File 模組"
---

# Config File 模組

## 總覽

**Config File** 模組（`ESP3DConfigFile`）是一個輕量的 INI 風格解析器，用於讀取並（選擇性地）撤銷儲存在 [`ESP3DGlobalFileSystem`](filesystem.md) 所提供任何檔案系統上的設定檔。它完全在固定大小的堆疊緩衝區上運作，因此在此 ESP32 手持控制器（pendant）韌體的記憶體限制下仍然安全。

此模組支援兩種不同的使用情境：

| 使用情境 | 建構子 | `processFile()` 呼叫 |
|---|---|---|
| **完整掃描並使用回呼** | 提供 `processingFunction_t` | `processFile()` — 拜訪每個 `(section, key, value)` 三元組 |
| **單一鍵值查詢** | 無回呼（`fn = nullptr`） | `processFile(section, key, buf, size)` — 在第一個符合項停止 |

處理完成後，`revokeFile()` 可以以原子方式將原始檔案取代為一份經過清理的複本（其中會遮罩指定的受保護鍵），然後刪除原始檔案。這可防止憑證在後續開機時被再次套用。

---

## 檔案

| 檔案 | 角色 |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | 類別宣告、`processingFunction_t` 型別別名 |
| `main/modules/config_file/esp3d_config_file.cpp` | 實作 |

---

## 相依項目

| 相依項目 | 用途 |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md)（`globalFs`） | 檔案開啟／關閉／讀取／寫入／重新命名／刪除／是否存在 |
| `esp3d_log` | 在解析與 I/O 失敗時記錄錯誤等級訊息 |

---

## INI 格式

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**解析器強制執行的規則：**

- 以 `;` 或 `#` 開頭的行（修剪後）會被靜默跳過。
- 區段標題是指第一個非空白字元為 `[`、最後一個非空白字元為 `]` 的行。
- 鍵／值配對需要 `=` 出現在位置 1 到 `len-2` 之間的某處（亦即鍵與值都必須非空——單獨的 `KEY=` 不被接受）。
- 區段、鍵與值的前後空白會被去除。
- 超過 `LINE_MAX_SIZE`（255）的行會被強制截斷；區段／鍵／值欄位各自有上限（請見[限制](#限制)）。
- 只有在先看到至少一個區段標題之後，鍵／值配對才有效；在第一個 `[section]` 之前出現的孤立 `KEY=value` 行會被忽略。

---

## API

### 型別：`processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

回呼簽名：`(section, key, value) → bool`。回傳 `false` 表示處理錯誤；解析器會記錄此情況，但會繼續處理到檔案結束。`processFile()` 的最終回傳值會反映回呼是否曾回傳 `false`。

---

### 建構子

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| 參數 | 說明 |
|---|---|
| `path` | 要讀取的 INI 檔案的檔案系統路徑。 |
| `fn` | 每個鍵／值配對都會呼叫的回呼。若要使用單一鍵值查詢模式，請傳入 `nullptr`。 |
| `scrambledpath` | `revokeFile()` 使用的目的路徑。只有在需要撤銷時才必須提供。 |
| `protectedkeys` | 以 `nullptr` 結尾的鍵名陣列，其值在撤銷後的檔案中會被 `********` 取代。若 `scrambledpath` 為 `nullptr` 則忽略。 |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

開啟檔案、逐行解析，並依以下方式分派：

- **回呼模式**（已設定 `_pfunction`）：對每個有效的 `(section, key, value)` 三元組呼叫回呼。若檔案無法開啟，或任何一次回呼呼叫回傳 `false`，則回傳 `false`。
- **查詢模式**（無回呼）：掃描直到 `section_request` 與 `key_request` 都符合為止，將值複製到 `value_found`（以 NUL 結尾，上限為 `max_size`），然後提前停止。只有在檔案無法開啟時才回傳 `false`。

在查詢模式中，「找不到」的結果會回傳 `true`，且不會修改 `value_found`——呼叫者必須在呼叫之前先以預設值初始化它。

---

### `revokeFile()`

```cpp
bool revokeFile();
```

必須在建構時已提供 `scrambledpath`。步驟如下：

1. 若 `scrambledpath` 已存在，則將其重新命名為 `scrambledpath1`、`scrambledpath2`……直到找到可用的名稱為止。
2. 以寫入方式開啟 `scrambledpath`，以讀取方式開啟 `path`。
3. 複製每個非空行。若該行的鍵符合 `protectedkeys` 中的任何項目（不分大小寫），則寫入 `KEY=********` 而非原始值。
4. 關閉兩個檔案，然後**刪除原始的 `path`**。

若任何步驟失敗，則回傳 `false` 並保留 `path` 不變。

**受保護鍵的比對**由 `isScrambleKey()` 執行：候選鍵字串必須符合原始行的開頭（不分大小寫），其後可有空格，接著是 `=`。這意味著受保護鍵項目 `"AP_Password"` 能正確比對 `AP_Password = secret`。

---

### 行檢查輔助方法

這些方法是 `public`，但設計上是供 `processFile()` 與 `revokeFile()` 使用的內部輔助方法。它們直接在所提供的緩衝區上就地操作。

| 方法 | 簽名 | 說明 |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | 去除前後空白；若 `maxsize > 0`，則截斷至該長度。回傳指向 `line` 內部位置的指標（而非複本）。 |
| `isComment` | `bool isComment(char* line)` | 若第一個字元為 `;` 或 `#`，則回傳 `true`。 |
| `isSection` | `bool isSection(char* line)` | 若該行以 `[` 開頭並以 `]` 結尾，則回傳 `true`。 |
| `isValue` | `bool isValue(char* line)` | 若 `=` 出現在非首、非尾的位置（長度需 ≥ 3），則回傳 `true`。 |
| `getSectionName` | `char* getSectionName(char* line)` | 就地去除 `line` 中的 `[` 與 `]`；回傳修剪後的內部指標。 |
| `getKeyName` | `char* getKeyName(char* line)` | 將第一個 `=` 取代為 `\0`；回傳修剪後的鍵。會修改 `line`。 |
| `getValue` | `char* getValue(char* line)` | 回傳 `getKeyName()` 插入的 `\0` 之後的修剪子字串。必須在同一個緩衝區上、於 `getKeyName()` 之後呼叫。 |

> **警告：** `getSectionName`、`getKeyName` 與 `getValue` 會修改其參數緩衝區。它們只能在 `processFile()` / `revokeFile()` 內的工作複本上呼叫。

---

## 限制

| 常數 | 值 | 套用對象 |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | 原始行長度（位元組，不含 `\0`） |
| `SECTION_MAX_SIZE` | 30 | 修剪後的區段名稱 |
| `KEY_MAX_SIZE` | 30 | 修剪後的鍵名稱 |
| `VALUE_MAX_SIZE` | 128 | 修剪後的值字串 |

所有內部緩衝區都是在堆疊上配置。解析期間不會進行動態配置。

---

## 已知呼叫者

### 更新服務（`ESP3DUpdateService`）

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

`ESP3DProtectedKeys` 定義於 `esp3d_update_service.cpp`：

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

完整清單與其適用的設定請見[更新服務](update_service.md)。

---

### 翻譯服務（`ESP3DTranslationService`）

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

語言包 `.lng` 檔案使用相同的 INI 格式。請見[翻譯](translations.md)。

---

### UI 主題解析器（`UIManager`）

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

開機時從 SD 載入的主題自訂檔案。請見[UI 核心](ui_core.md)。

---

### 巨集管理員

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

巨集清單儲存在內部快閃檔案系統上。

---

## 使用模式

### 完整掃描並使用回呼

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

### 單一鍵值查詢

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### 處理後撤銷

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

## 設計備註

- 此類別為 `final`——並非設計為基底類別。
- 標頭檔中的 `extern "C"` 區塊讓此標頭檔可以從 C 轉譯單元被 include，即使 `ESP3DConfigFile` 是 C++ 類別。
- `getValue()` 依賴 `getKeyName()` 寫入緩衝區的 `\0`。這兩個呼叫在 `processFile()` / `revokeFile()` 內一律成對出現於同一個在地的 `line[]` 陣列上。在未修改的緩衝區上呼叫 `getValue()` 屬於未定義行為。
- 回呼不帶有任何使用者資料指標。需要狀態的呼叫者（例如 UI 主題解析器、翻譯服務）會將其儲存在模組層級的指標中，在 `processFile()` 之前設定、之後清除。
