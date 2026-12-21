---
title: "翻譯服務模組"
---

# 翻譯服務模組

**翻譯服務**（Translation Service）為 ESP3D-X 手持控制器韌體提供執行時期的多語言使用者介面支援。它從存放於 `ui_resources` 快閃分割區中、以記憶體對映方式存取的 LNG1 二進位區塊提供翻譯後字串，並針對每個標籤提供備援機制，回退至直接編譯進韌體 `.rodata` 的英文字串。正常運作期間絕不會對任何字串進行堆積區（heap）複製。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [關鍵檔案](#關鍵檔案)
3. [LNG1 二進位區塊格式](#lng1-二進位-blob-格式)
4. [ID 對應系統](#id-對映系統)
5. [服務生命週期](#服務生命週期)
6. [翻譯查詢流程](#翻譯查詢流程)
7. [語言清單管理](#語言清單管理)
8. [SD 卡語言包更新](#sd-卡語言包更新)
9. [資料結構](#資料結構)
10. [公開 API 參考](#公開-api-參考)
11. [設定常數](#設定常數)
12. [記憶體考量](#記憶體考量)
13. [製作語言包](#撰寫語言包)
14. [相關模組](#相關模組)

---

## 架構總覽

翻譯系統跨三個層級運作：

```mermaid
graph TD
    subgraph FW["韌體（編譯時嵌入）"]
        EN["esp3d_translations_english()\n.rodata - 零 DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n（X 巨集定義）"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n（Flash，非 DRAM）"]
    end

    subgraph PART["ui_resources 分割區（mmapped Flash）"]
        SLOT1["lang1 資料區塊\n（LNG1 格式）"]
        SLOT2["lang2 資料區塊\n（LNG1 格式）"]
        SLOT3["lang3 資料區塊\n（LNG1 格式）"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\n讀取設定 → 掃描槽位 → 固定資料區塊"]
        LOOKUP["lookup()\n在資料區塊中進行二元搜尋\n備援 → english()"]
        TRANSLATE["translate(label, ...)\n格式化字串或傳回指標"]
        LIST["getLanguagesList()\n掃描插槽標頭"]
    end

    subgraph SETTINGS["ESP3DSettings (NVS)"]
        LANG_SETTING["esp3d_ui_language\n（語言代碼字串）"]
    end

    subgraph SD["SD 卡（選用）"]
        LNG_FILE["ui_*.lng INI 檔案"]
    end

    subgraph UPDATE["SD 更新路徑"]
        PARSE["lngPackIniCallback()"]
        BUILD["LngPackBuild 緩衝區\n（約 9 KB 堆積、單次分配）"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["UI 畫面"]
        LANG_SCR["languages_screen.cpp\n（選取＋套用）"]
        ALL_SCR["所有其他畫面\n（esp3dTranslationService.translate）"]
    end

    DEFS --> EN
    DEFS --> IDMAP
    LANG_SETTING --> BEGIN
    SLOT1 & SLOT2 & SLOT3 --> BEGIN
    BEGIN --> LOOKUP
    EN --> LOOKUP
    LOOKUP --> TRANSLATE
    SLOT1 & SLOT2 & SLOT3 --> LIST
    LIST --> LANG_SCR
    TRANSLATE --> ALL_SCR
    LANG_SCR --> LANG_SETTING

    LNG_FILE --> PARSE --> BUILD --> WRITE
    WRITE --> SLOT1
```

開機時 `begin()` 會從 NVS 讀取已保存的語言代碼，掃描三個分割區槽位，並鎖定符合的 blob 指標。之後所有 `translate()` 呼叫都會在該 blob 中進行二元搜尋；blob 中不存在的標籤會退回使用編譯進程式內的英文表。字串資料絕不會被複製到 DRAM。

---

## 關鍵檔案

| 檔案 | 用途 |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | `ESP3DTranslationService` 類別宣告 |
| `main/modules/translations/esp3d_translation_service.cpp` | 服務實作、blob 驗證、SD 更新路徑 |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`、`ESP3DTranslationIdMap[]`、查詢輔助函式 |
| `main/display/esp3d_lang_packs.h` | 由建置系統產生的槽位數量與 djb2 ID 常數（`ESP3D_LANG_SLOT_*`） |
| `main/display/esp3d_translations_list.h` | `ESP3DLabel` 列舉（每個可翻譯字串一個值） |

由 `esp3d_translations_id_map.h` 引入的 `.inc` 檔案是由建置系統產生的 X-macro 表格：

| `.inc` 檔案 | 範圍 |
|---|---|
| `esp3d_translations_defs.inc` | 共用網頁介面標籤 |
| `esp3d_system_translations_defs.inc` | 系統／通訊標籤 |
| `esp3d_target_translations_defs.inc` | CNC 目標專屬標籤 |

---

## LNG1 二進位 Blob 格式

`ui_resources` 分割區中的每個語言槽位都只存放一個 LNG1 blob。其格式為小端序（little-endian），且必須與 `tools/build_scripts/lang_packs.py` 一致。

### 位元組佈局

```
┌─────────────────────────────────────────────┐  offset 0
│  LangBlobHeader  (40 bytes, packed)          │
│    magic[4]   = "LNG1"                       │
│    code[8]    = language code, NUL-padded    │
│    name[24]   = display name UTF-8, NUL-pad  │
│    count      = uint16_t  number of entries  │
│    reserved   = uint16_t  (must be 0)        │
├─────────────────────────────────────────────┤  offset 40
│  LangBlobEntry × count  (4 bytes each)       │
│    file_id   = uint16_t  (sorted ascending)  │
│    offset    = uint16_t  → string in blob    │
│  …                                           │
├─────────────────────────────────────────────┤  offset 40 + count×4
│  String pool                                 │
│  NUL-terminated UTF-8 strings               │
│  Last byte of blob MUST be NUL              │
└─────────────────────────────────────────────┘  offset blobSize-1
```

### 結構定義

```cpp
#pragma pack(push, 1)
struct LangBlobHeader {
    char magic[4];      // 'LNG1'
    char code[8];       // language code, NUL-padded (e.g. "fr")
    char name[24];      // display name, NUL-padded UTF-8
    uint16_t count;     // number of entries
    uint16_t reserved;
};
struct LangBlobEntry {
    uint16_t file_id;   // l_X numeric id
    uint16_t offset;    // byte offset from blob start to NUL-terminated string
};
#pragma pack(pop)

static_assert(sizeof(LangBlobHeader) == 40, "LNG1 header must be 40 bytes");
static_assert(sizeof(LangBlobEntry)  ==  4, "LNG1 entry must be 4 bytes");
```

### 驗證規則（由 `validateLangBlob()` 強制執行）

| 規則 | 詳細說明 |
|---|---|
| 最小大小 | ≥ `sizeof(LangBlobHeader)`（40 位元組） |
| 魔術數字 | `hdr->magic == "LNG1"` |
| 非空 | `hdr->count > 0` |
| 項目可容納 | `40 + count × 4 ≤ blobSize` |
| NUL 結尾 | `blob[blobSize - 1] == 0` |
| 已排序 | `entries[i].file_id > entries[i-1].file_id`（嚴格遞增） |
| 有效偏移量 | 每個 `entry.offset` ≥ entriesEnd 且 < blobSize |

---

## ID 對映系統

每個可翻譯的字串都有兩個必須保持同步的識別碼：

| 識別碼 | 類型 | 使用位置 |
|---|---|---|
| `ESP3DLabel` | C++ 列舉值 | 原始碼 — 傳遞給 `translate()` |
| `file_id`（l_X） | `uint16_t` | SD 上的 `.lng` 檔案、LNG1 blob 項目 |

此對映維護於 `ESP3DTranslationIdMap[]`，這是一張由 X-macros 在編譯期產生的表格：

```cpp
// X-macro definition format (in .inc files)
// ESP3D_TR_DEF(label_name, file_id, english_text)
ESP3D_TR_DEF(language, 0, "Language")
ESP3D_TR_DEF(yes,      1, "Yes")
...

// Expanded into:
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[] = {
    {0, ESP3DLabel::language},
    {1, ESP3DLabel::yes},
    ...
};
```

此服務使用 O(1) 快速路徑：`fileIdForLabel()` 會檢查 `ESP3DTranslationIdMap[idx].label == label`（當表格依列舉順序產生時即為真），只有在這個假設不成立時才退回線性掃描。

```cpp
static uint16_t fileIdForLabel(ESP3DLabel label) {
    uint16_t idx = static_cast<uint16_t>(label);
    if (idx < ESP3DTranslationIdMapSize &&
        ESP3DTranslationIdMap[idx].label == label) {
        return ESP3DTranslationIdMap[idx].file_id;   // O(1)
    }
    return getFileIdFromLabel(label);                // O(n) fallback
}
```

---

## 服務生命週期

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings（NVS）
    participant RES  as esp3d_resources（記憶體映射 flash）

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr"（或 "default" / ""）

    alt code == "default" 或為空
        SVC-->>MAIN: _started=true、_blob=nullptr（英文）
    else 要求的語言
        loop 插槽 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: blob 指標 + 大小
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: 比較 code（strcasecmp）
            alt 找到符合項目
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char*（常駐於快閃記憶體，不做複製）

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### `begin()` 步驟

1. 清除所有狀態（`_blob = nullptr`、`_blobSize = 0`、`_blobCount = 0`）。
2. 從 NVS 讀取 `ESP3DSettingIndex::esp3d_ui_language`。
3. 若儲存的語系代碼為空或是 `"default"`：標記為已啟動並返回 — 此時使用英文。
4. 走訪三個分割區槽位（`lang1`、`lang2`、`lang3`）：
   - 透過 `esp3d_resources_get_blob()` 取得 blob 指標。
   - 用 `validateLangBlob()` 進行驗證。
   - 將 blob 的 `code` 欄位（不區分大小寫）與要求的代碼比較。
   - 相符時：儲存 `_blob`、`_blobSize`、`_blobCount` 並結束迴圈。
5. 若沒有任何槽位相符：記錄錯誤並退回英文（`_blob` 維持為 `nullptr`）。
6. 設定 `_started = true`。

### `end()` 步驟

清除 `_blob`、`_blobSize`、`_blobCount`。不會更動 NVS；語言偏好設定在重新啟動後仍會保留。

---

## 翻譯查詢流程

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- 否 --> Z["return '???'"]
    B -- 是 --> C{標籤有效？}
    C -- 否 --> Z
    C -- 是 --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- 是 --> F["在 LangBlobEntry[] 中進行二分搜尋\n依 file_id"]
    F --> G{找到了？}
    G -- 是 --> CHK{"與英文相同的 printf 轉換嗎？(a14)"}
    CHK -- 是 --> H["Return blob + entry.offset\n(mmapped flash pointer)"]
    CHK -- 否 --> I
    G -- 否 --> I["esp3d_translations_english(label)\n(firmware .rodata pointer)"]
    E -- 否 --> I

    H --> J{包含 '%' 嗎？}
    I --> J
    J -- 否 --> K["Return pointer directly\n(zero copy)"]
    J -- 是 --> L["vsnprintf into localBuffer[64]\nor malloc if larger"]
    L --> M["儲存於靜態 std::string\n（在格式化互斥鎖之下）\n傳回 c_str()"]
```

二進位搜尋在已排序的 `LangBlobEntry` 陣列上以 O(log n) 執行。存在於 blob 中的標籤會直接回傳指向 mmapped flash 的指標。不存在於 blob 中的標籤（例如在套件建置之後才加入韌體的標籤）會透明地回退為英文。

**a14 安全規則：**

- **格式檢查。** 只有當套件字串與英文參照具有完全相同、且順序一致的 `printf` 轉換時，才會被使用（`%%` 會跳過；結尾單獨出現的 `%` 也算是一個轉換）。否則 `translate()` 會讀取到缺少或錯誤的變數引數而可能當機：此時會改用英文字串，並記錄一則標明字串 id 的錯誤日誌。任一端不含 `%` 的字串會走不進行檢查的快速路徑。因此語言套件永遠不會改變格式；需要數字的訊息會使用不含指定符的固定格式，將標籤包在其中。
- **格式化互斥鎖。** `translate()` 與 `getEntry()` 會由 LVGL 任務與 gcode 主機任務呼叫；共用的靜態格式化緩衝區（`std::string`、`char[]`）現在是在互斥鎖保護下寫入，因為未同步的併發寫入會造成資料競態（有堆積區損毀的風險）。回傳的指標仍是共用緩衝區：會保留它的呼叫端（標題、單位標籤）必須先複製一份。
- **記憶體不足。** 儲存格式化後的翻譯，或列舉語言套件（`getLanguagesList()`）時會捕捉 `std::bad_alloc`：記錄一則含可用堆積區與最大區塊的錯誤日誌，並回傳到目前為止已收集到的內容，而不是重置開發板。

---

## 語言清單管理

`getLanguagesList()` 會掃描全部三個分割區槽位，以建立 `getLanguagesLabels()` 與 `getLanguagesValues()` 所回傳的清單。「English (default)」項目一律會先插入，其值為 `"default"`。

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

這些向量由 `languages_screen.cpp` 使用，以填入語言選擇介面。在使用者確認選取後，畫面會將所選的代碼寫入 NVS（`esp3d_ui_language`）並觸發重新啟動。下次開機時的 `begin()` 會鎖定新的 blob。

---

## SD 卡語言包更新

當更新服務在 SD 卡上找到 `.lng` 檔案時，會呼叫 `esp3d_lang_packs_update_from_sd()`（只有在啟用 `ESP3D_SD_CARD_FEATURE` 時才會編入）。這會將 INI 格式的語言包轉換為 LNG1 blob，並寫入對應的分割區槽位。

### .lng 檔案格式

```ini
[info]
code        = fr
name        = Français
target_slot = 1          ; 1, 2, or 3 — must not be 0

[translations]
l_0  = Langue
l_1  = Oui
l_2  = Non
...
```

- 區段與鍵名不區分大小寫。
- 字串值支援跳脫序列：`\n`、`\t`、`\r`、`\\`。
- 未知的 `l_X` ID（不存在於此韌體版本中）會被靜默略過。
- 重複的 ID 保留第一次出現的項目。
- `"default"` 這個代碼為保留值，會被拒絕。

### 更新順序

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["掃描 SD 根目錄尋找 /ui_*.lng"]
    B --> C{找到檔案了嗎？}
    C -- 否 --> Z["回傳 0"]
    C -- 是 --> D["malloc LngPackBuild\n（約 9 KB 堆積區，單一區塊）"]
    D --> E{配置成功嗎？}
    E -- 否 --> Z
    E -- 是 --> F["針對每個 ui_*.lng 檔案"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["透過 ESP3DConfigFile 解析 INI\n+ lngPackIniCallback()"]
    G1 --> G2["驗證：slot、code、name、count"]
    G2 --> G3["Sort entries by file_id\n(insertion sort)"]
    G3 --> G4["Compact pool:\nmove strings after real entries"]
    G4 --> G5["就地組裝 LangBlobHeader 與項目"]
    G5 --> G6["esp3d_resources_write_blob()\n→ partition slot"]
    G6 --> H{成功？}
    H -- 是 --> I["重新命名 /ui_x.lng → /ui_x.ok"]
    H -- 否 --> J["重新命名 /ui_x.lng → /ui_x.bad"]
    I & J --> K["下一個檔案"]
    K --> F
    F --> L["free LngPackBuild"]
    L --> M["傳回已寫入的數量"]
```

### 資源池壓縮

`LngPackBuild` 會從 `kLngPoolStart` 開始預先配置資源池（最壞情況的項目區域 = `40 + ESP3DTranslationIdMapSize × 4`）。解析之後，實際的項目數量即為已知，並用 `memmove` 將資源池向左移動，以消除未使用的空隙。如此可避免任何二次配置。

```
Before compaction:
[header 40B][entries×MAX][unused gap][pool strings]
                         ↑ kLngPoolStart

After compaction:
[header 40B][entries×actual][pool strings]
```

字串偏移會先依位移量調整，再寫入最終的 blob。

### 更新後的檔案命名

| 結果 | 重新命名為 |
|---|---|
| 成功 | `/ui_x.ok` |
| 失敗 | `/ui_x.bad` |

若目的名稱已存在，則在重新命名前先變更為編號版本（`/ui_x.ok1`、`/ui_x.ok2`、…），並採用與主更新服務相同的模式。

---

## 資料結構

### `LangBlobHeader`（內部，`esp3d_translation_service.cpp`）

| 欄位 | 類型 | 大小 | 說明 |
|---|---|---|---|
| `magic` | `char[4]` | 4 B | 必須為 `"LNG1"` |
| `code` | `char[8]` | 8 B | 語言代碼，以 NUL 補齊（例如 `"fr"`） |
| `name` | `char[24]` | 24 B | 顯示名稱，以 NUL 補齊的 UTF-8 |
| `count` | `uint16_t` | 2 B | `LangBlobEntry` 記錄數量 |
| `reserved` | `uint16_t` | 2 B | 保留，必須為 0 |
| **總計** | | **40 B** | 由 `static_assert` 驗證 |

### `LangBlobEntry`（內部，`esp3d_translation_service.cpp`）

| 欄位 | 類型 | 大小 | 說明 |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | 數字型 l_X id；陣列依遞增排序 |
| `offset` | `uint16_t` | 2 B | 從 blob 起點到 NUL 字串的位元組偏移 |
| **總計** | | **4 B** | 由 `static_assert` 驗證 |

### `ESP3DTranslationIdEntry`（`esp3d_translations_id_map.h`）

| 欄位 | 類型 | 說明 |
|---|---|---|
| `file_id` | `uint16_t` | 用於 `.lng` 檔案與 LNG1 blob 的數字型 l_X id |
| `label` | `ESP3DLabel` | 原始碼中使用的內部列舉值 |

### `LngPackBuild`（內部匿名命名空間，僅限 SD 更新）

| 欄位 | 類型 | 說明 |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | 累積已解析的項目 |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | 工作緩衝區（8 192 B）；成為最終的 blob |
| `poolPos` | `uint32_t` | 寫入 `blob` 的游標（起始於 `kLngPoolStart`） |
| `count` | `uint16_t` | 已累積的有效項目數量 |
| `slot` | `int` | 來自 `[info]` 中 `target_slot` 的目標槽位（1–3） |
| `code[9]` | `char` | 來自 `[info]` 的語言代碼 |
| `name[25]` | `char` | 來自 `[info]` 的顯示名稱 |

整個更新過程僅配置一次 `malloc(sizeof(LngPackBuild))`（約 9 KB），之後立即釋放。

---

## 公開 API 參考

### `ESP3DTranslationService`

#### 生命週期

| 方法 | 回傳 | 說明 |
|---|---|---|
| `begin()` | `bool` | 讀取 NVS 語言設定、掃描分割區槽位、釘住作用中的 blob。成功時回傳 `true`（包含英文備援的情況）。 |
| `handle()` | `void` | 無操作；為與其他服務模組保持一致而存在。 |
| `end()` | `void` | 釋放 blob 參照（`_blob = nullptr`）。NVS 設定會保留。 |

#### 翻譯存取

| 方法 | 回傳 | 說明 |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | 翻譯 `label`，可套用選擇性的 `printf` 風格格式化。對於不含 `%` 的字串，會直接回傳 mmapped 指標（零複製）。 |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | 回傳未經格式化的原始翻譯字串。`%d`/`%s` 格式指定子會原封不動保留（供 `[ESP460]` 指令傾印使用）。 |
| `getEntry(ESP3DLabel label)` | `const char*` | 回傳某個 label 對應的 l_X 鍵字串（例如 `"l_0"`）。供 WebUI/ESP3D 指令處理程式使用。 |

#### 語言管理

| 方法 | 回傳 | 說明 |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | 掃描所有分割區槽位並填入內部的 label/value 向量。回傳總數量，包含內建的英文項目。 |
| `getLanguagesLabels()` | `std::vector<std::string>` | 顯示名稱（例如 `"Français"`）。請先呼叫 `getLanguagesList()`。 |
| `getLanguagesValues()` | `std::vector<std::string>` | 儲存於 NVS 中的代碼值（例如 `"fr"`）。請先呼叫 `getLanguagesList()`。 |
| `getLanguageCode()` | `const char*` | 目前作用中的語言代碼（英文時為 `"default"`）。 |

#### 狀態

| 方法 | 回傳 | 說明 |
|---|---|---|
| `started()` | `bool` | 在 `begin()` 呼叫成功後為 `true`。 |

### 全域實體

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

所有畫面都直接呼叫 `esp3dTranslationService.translate(ESP3DLabel::some_label)`。

### C 輔助函式（SD 更新）

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

掃描 SD 根目錄的 `/ui_*.lng` 檔案，將每個檔案轉換為 LNG1 blob，寫入該檔案 `[info]` 區段中 `target_slot` 所指定的槽，並將檔案重新命名為 `.ok` 或 `.bad`。傳回成功寫入的語言包數量。

### C 英文備援

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

針對任何標籤，傳回指向韌體 `.rodata` 的指標。當作用中的 blob 沒有該標籤的項目，或尚未載入任何 blob（英文模式）時，會由 `lookup()` 呼叫。

---

## 設定常數

`main/display/esp3d_lang_packs.h` 中的所有常數都由 `tools/build_scripts/generate_resources.py` 自動產生，不可手動編輯。

| 常數 | 值 | 說明 |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | `ui_resources` 分割區中的語言槽數量 |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | 每個槽的最大 blob 大小（位元組） |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | 槽 1 的 djb2 資源 ID |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | 槽 2 的 djb2 資源 ID |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | 槽 3 的 djb2 資源 ID |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | `kLangSlotIds[]` 陣列的初始值 |

此服務透過以下方式將槽索引對應到資源 ID：

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

作用中語言的 NVS 鍵為 `ESP3DSettingIndex::esp3d_ui_language`（短字串，例如 `"fr"` 或 `"default"`）。

---

## 記憶體考量

翻譯服務的設計目標是在 ESP32 嚴苛的堆積記憶體限制下運作（在藍牙模式下，可用記憶體低至約 10 KB）。

| 面向 | 策略 |
|---|---|
| 字串儲存 | 直接指向 mmapped flash 或 `.rodata` 的指標——不做 DRAM 複本 |
| ID 對映表 | 以 `static const` 陣列儲存於 flash（非 DRAM） |
| 語言清單 | `std::vector<std::string>`，僅在呼叫 `getLanguagesList()` 時才建立 |
| `translate()` 格式化 | 短字串使用堆疊上的 `char localBuffer[64]`；只有在格式化結果超過 63 bytes 時才改用 `malloc`（複製到 `static std::string` 後立即釋放） |
| SD 更新緩衝區 | 單一 `malloc(sizeof(LngPackBuild))` ≈ 9 KB；僅在更新期間配置，之後立即釋放 |
| 資料槽驗證 | `validateLangBlob()` 完全在 mmapped 區域內驗證；不會有任何資料被複製到 DRAM |

**重要**：當需要格式化時，`translate()` 會回傳一個 `static std::string::c_str()` 指標。下一次以格式指定子呼叫 `translate()` 時，此指標即會失效。呼叫端必須立即使用該結果，或在進行另一次格式化翻譯呼叫前先將其複製起來。

---

## 撰寫語言包

1. **取得字串清單** —— 執行 `tools/language_packs/build_template.py`，產生包含所有 `l_X` 鍵及其英文預設值的 `.lng` 範本。

2. **填入翻譯** —— 編輯 `[translations]` 區段。支援的轉義序列：`\n`、`\t`、`\r`、`\\`。請保留英文文字中的每一個 `%d` / `%s` / `%lu`…，並維持相同順序：轉換格式不一致的字串會被忽略並改以英文顯示（a14）。

3. **設定後設資料**：於 `[info]` 區段中：
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. **稽核**：使用 `tools/language_packs/audit_translations.py` 偵測缺漏或未識別的鍵值。

5. **透過 SD 卡部署** — 將檔案命名為 `/ui_mypack.lng` 並複製到 SD 卡根目錄（名稱必須以 `ui_` 開頭、以 `.lng` 結尾）。下次開機時，更新服務會轉換它並重新命名為 `/ui_mypack.ok`。之後即可從 **Settings → Language** 選取寫入此位置的語言代碼。

6. **透過建置系統部署** — 將 `.lng` 檔案放入資源資訊清單，讓 `generate_resources.py` 在建置時將其納入。完整流程請參見 `docs/ui_resources/development.md`。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings`（NVS）會儲存目前啟用的語言代碼；`ESP3DX::begin()` 會呼叫 `esp3dTranslationService.begin()` |
| [`values`](values.md) | `ESP3DValues` 可觀察系統會在語言變更後觸發網頁介面重新整理 |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` 會產生 `esp3d_lang_packs.h`；`build_template.py` 與 `audit_translations.py` 支援語言包製作 |
| [`Storage_&_Configuration`](Storage_and_Configuration.md)（透過 `config_file` 模組） | `ESP3DConfigFile` 會解析來自 SD 卡的 `.lng` INI 檔案；`esp3d_sd` 提供目錄列舉以供更新掃描使用 |


## 設計文件（儲存庫）

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
