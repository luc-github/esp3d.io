---
title: "lua_engine"
---

# lua_engine

## 總覽

**lua_engine** 功能在吊掛盒（pendant）韌體中嵌入了 **Lua 5.4 指令碼引擎**，可讓使用者腳本回應 CNC 訊息並驅動 GPIO，而無需重新編譯。此功能由功能旗標 `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE` 控制是否啟用。

此功能分為兩層：

| 層級 | 位置 | 職責 |
|---|---|---|
| **EspLuaEngine**（IDF 元件） | `components/EspLuaEngine/` | Lua 5.4.7 虛擬機器、暫停／繼續／停止、函式與常數註冊 |
| **ESP3DLuaInterpreter**（模組） | `main/modules/lua_interpreter/` | 腳本生命週期、GPIO、檔案系統、訊息匯流排整合 |

> **上層模組：**[Build_&_Development_Tools](Build_and_Development_Tools.md)——指令碼屬於擴充性／工具類功能。
> **注意：**隨附的 Lua C 原始碼（`components/EspLuaEngine/src/lua-5.4.7/`）為第三方程式碼，本文件刻意不予說明；本頁僅涵蓋韌體整合部分。

---

## 架構

```mermaid
flowchart TD
    CMD["[ESP300] 執行腳本<br/>[ESP301] 狀態 / 控制"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>訊息匯流排"] -->|"dispatch() → 輸入佇列（128 B 結構）"| MOD
    MOD -->|"持有（於 begin() 時以堆積配置）"| ENG["EspLuaEngine<br/>Lua 5.4.7 VM"]
    ENG -->|"輸出佇列（ESP3DMessage*）"| PROC["esp3dCommands.process()<br/>將 print 輸出路由至客戶端"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["檔案系統<br/>/fs 腳本"]
```

腳本**在專屬的 FreeRTOS 任務中非同步執行**；每 1000 條指令會執行一次 hook 來檢查暫停／停止請求。`handle()` 每次呼叫最多只從佇列中取出一則輸出訊息，以將串流延遲控制在有限範圍內；而 `dispatch()` 絕不會消耗來源訊息（正常路由仍會繼續進行）。

---

## 使用方式

- **執行腳本**：`[ESP300]/fs/script.lua`——請參見 [esp3d_commands](esp3d_commands.md)
- **控制**：`[ESP301]` 狀態／暫停／繼續／停止
- **自動啟動**：`customizations/lua/customizations.h` 中的 `ESP3D_LUA_AUTOSTART_SCRIPT`（例如 `"/fs/init.lua"`）

## 提供給腳本的 Lua API

| 函式 | 用途 |
|---|---|
| `print(...)` | 輸出 → 訊息匯流排 → 已連線的客戶端 |
| `available()` / `readData()` | 非阻塞式讀取傳入的 CNC 訊息 |
| `delay(ms)` / `yield()` / `millis()` | 計時（delay 會被切片處理，並檢查暫停／停止） |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | 透過 IDF 驅動程式操作 GPIO |

已載入的標準 Lua 模組：base、table、string、math、utf8。常見範例（回顯 CNC 回應、按鈕 → G-code、LED 閃爍、發送命令並等待 ack）請見下方的終端使用者指南。

---

## 相關設計文件（儲存庫）

- [Lua 直譯器架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)——任務設計、佇列、生命週期
- [Lua 指令碼指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)——含範例的終端使用者指南
