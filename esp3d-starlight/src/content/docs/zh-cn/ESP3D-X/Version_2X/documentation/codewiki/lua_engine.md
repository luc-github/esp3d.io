---
title: "lua_engine"
---

# lua_engine

## 概述

**lua_engine** 特性在手持控制器固件中嵌入了一个 **Lua 5.4 脚本引擎**，使用户脚本无需重新编译即可响应 CNC 消息并驱动 GPIO。该功能由特性标志 `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE` 控制开关。

该功能分为两层：

| 层 | 位置 | 职责 |
|---|---|---|
| **EspLuaEngine**（IDF 组件） | `components/EspLuaEngine/` | Lua 5.4.7 虚拟机、暂停/恢复/停止、函数/常量注册 |
| **ESP3DLuaInterpreter**（模块） | `main/modules/lua_interpreter/` | 脚本生命周期、GPIO、文件系统、消息总线集成 |

> **父模块：** [Build_&_Development_Tools](Build_and_Development_Tools.md) —— 脚本是一种可扩展性/工具类特性。
> **注意：** 随仓库内置的 Lua C 源码（`components/EspLuaEngine/src/lua-5.4.7/`）属于第三方代码，有意不在本文档中说明；本页介绍的是固件集成部分。

---

## 架构

```mermaid
flowchart TD
    CMD["[ESP300] 运行脚本<br/>[ESP301] 状态 / 控制"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>消息总线"] -->|"dispatch() → 输入队列（128 B 结构体）"| MOD
    MOD -->|"持有（在 begin() 时进行堆分配）"| ENG["EspLuaEngine<br/>Lua 5.4.7 虚拟机"]
    ENG -->|"输出队列（ESP3DMessage*）"| PROC["esp3dCommands.process()<br/>将打印输出路由到客户端"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["文件系统<br/>/fs 脚本"]
```

脚本**在专用的 FreeRTOS 任务中异步运行**；每 1000 条指令有一个钩子用于检查暂停/停止请求。`handle()` 每次调用最多从队列中取出一条输出消息，以将流延迟保持在有限范围内；而 `dispatch()` 从不消耗源消息（正常路由继续进行）。

---

## 用法

- **运行脚本**：`[ESP300]/fs/script.lua` —— 参见 [esp3d_commands](esp3d_commands.md)
- **控制**：`[ESP301]` 状态 / 暂停 / 恢复 / 停止
- **自动启动**：`customizations/lua/customizations.h` 中的 `ESP3D_LUA_AUTOSTART_SCRIPT`（例如 `"/fs/init.lua"`）

## 暴露给脚本的 Lua API

| 函数 | 用途 |
|---|---|
| `print(...)` | 输出 → 消息总线 → 已连接的客户端 |
| `available()` / `readData()` | 非阻塞读取传入的 CNC 消息 |
| `delay(ms)` / `yield()` / `millis()` | 计时（delay 被切片处理，会检查暂停/停止） |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | 通过 IDF 驱动访问 GPIO |

已加载的标准 Lua 模块：base、table、string、math、utf8。典型示例（回显 CNC 响应、按钮 → G 代码、LED 闪烁、命令 + 等待确认）见下方的最终用户指南。

---

## 相关设计文档（仓库）

- [Lua 解释器架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) —— 任务设计、队列、生命周期
- [Lua 脚本编写指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md) —— 含示例的最终用户指南
