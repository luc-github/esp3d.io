---
title: "lua_engine"
---

# lua_engine

## Descripción general

La función **lua_engine** incorpora un **motor de scripting Lua 5.4** en el firmware del mando CNC, lo que permite que los scripts del usuario reaccionen a los mensajes de CNC y controlen los GPIO sin recompilar. Está condicionada al indicador de función `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE`.

La función se divide en dos capas:

| Capa | Ubicación | Responsabilidad |
|---|---|---|
| **EspLuaEngine** (componente IDF) | `components/EspLuaEngine/` | VM Lua 5.4.7, pausa/reanudación/parada, registro de funciones/constantes |
| **ESP3DLuaInterpreter** (módulo) | `main/modules/lua_interpreter/` | Ciclo de vida de los scripts, GPIO, sistema de archivos, integración con el bus de mensajes |

> **Módulo principal:** [Build_&_Development_Tools](Build_and_Development_Tools.md) — el scripting es una función de extensibilidad/herramientas.
> **Nota:** los fuentes C de Lua incluidos (`components/EspLuaEngine/src/lua-5.4.7/`) son código de terceros y no se documentan aquí de forma intencionada; esta página cubre la integración con el firmware.

---

## Arquitectura

```mermaid
flowchart TD
    CMD["[ESP300] ejecutar script<br/>[ESP301] estado / control"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>bus de mensajes"] -->|"dispatch() → cola de entrada (estructuras de 128 B)"| MOD
    MOD -->|"es propietaria (asignación en el heap en begin())"| ENG["EspLuaEngine<br/>VM Lua 5.4.7"]
    ENG -->|"cola de salida (ESP3DMessage*)"| PROC["esp3dCommands.process()<br/>enruta la salida de print a los clientes"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["sistema de archivos<br/>scripts /fs"]
```

Los scripts se ejecutan **de forma asíncrona en una tarea FreeRTOS dedicada**; un hook cada 1000 instrucciones comprueba las solicitudes de pausa/parada. `handle()` extrae como máximo un mensaje de salida por llamada para mantener acotada la latencia del flujo, y `dispatch()` nunca consume el mensaje de origen (el enrutamiento normal continúa).

---

## Uso

- **Ejecutar un script**: `[ESP300]/fs/script.lua` — consulte [esp3d_commands](esp3d_commands.md)
- **Control**: `[ESP301]` estado / pausa / reanudación / parada
- **Arranque automático**: `ESP3D_LUA_AUTOSTART_SCRIPT` (p. ej. `"/fs/init.lua"`) en `customizations/lua/customizations.h`

## API de Lua expuesta a los scripts

| Función | Propósito |
|---|---|
| `print(...)` | Salida → bus de mensajes → clientes conectados |
| `available()` / `readData()` | Lectura sin bloqueo de los mensajes CNC entrantes |
| `delay(ms)` / `yield()` / `millis()` | Temporización (delay se divide en fragmentos, comprueba pausa/parada) |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | GPIO mediante el controlador IDF |

Módulos estándar de Lua cargados: base, table, string, math, utf8. Los ejemplos típicos (repetir las respuestas del CNC, botón → G-code, parpadeo de LED, comando + espera de acuse) se encuentran en la guía para el usuario final más abajo.

---

## Documentos de diseño relacionados (repositorio)

- [Arquitectura del intérprete Lua](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) — diseño de la tarea, colas, ciclo de vida
- [Guía de scripting Lua](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md) — guía para el usuario final con ejemplos
