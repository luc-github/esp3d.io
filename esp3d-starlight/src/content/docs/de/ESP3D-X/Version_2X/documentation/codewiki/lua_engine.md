---
title: "lua_engine"
---

# lua_engine

## Übersicht

Die Funktion **lua_engine** bettet eine **Lua-5.4-Skript-Engine** in die Firmware des CNC-Handbediengeräts ein, sodass Benutzerskripte auf CNC-Nachrichten reagieren und GPIO steuern können, ohne neu kompilieren zu müssen. Sie wird über das Feature-Flag `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE` aktiviert.

Die Funktion ist in zwei Schichten aufgeteilt:

| Schicht | Speicherort | Zuständigkeit |
|---|---|---|
| **EspLuaEngine** (IDF-Komponente) | `components/EspLuaEngine/` | Lua-5.4.7-VM, Pause/Fortsetzen/Stopp, Registrierung von Funktionen/Konstanten |
| **ESP3DLuaInterpreter** (Modul) | `main/modules/lua_interpreter/` | Skript-Lebenszyklus, GPIO, Dateisystem, Integration in den Nachrichten-Bus |

> **Übergeordnetes Modul:** [Build_&_Development_Tools](Build_and_Development_Tools.md) — Skripting ist eine Erweiterungs-/Tooling-Funktion.
> **Hinweis:** Die mitgelieferten Lua-C-Quellen (`components/EspLuaEngine/src/lua-5.4.7/`) sind Fremdcode und werden hier bewusst nicht dokumentiert; diese Seite behandelt die Firmware-Integration.

---

## Architektur

```mermaid
flowchart TD
    CMD["[ESP300] Skript ausführen<br/>[ESP301] Status / Steuerung"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>Nachrichten-Bus"] -->|"dispatch() → Eingabe-Warteschlange (128-B-Strukturen)"| MOD
    MOD -->|"besitzt (Heap-Allokierung bei begin())"| ENG["EspLuaEngine<br/>Lua-5.4.7-VM"]
    ENG -->|"Ausgabe-Warteschlange (ESP3DMessage*)"| PROC["esp3dCommands.process()<br/>leitet die Print-Ausgabe an Clients weiter"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["Dateisystem<br/>/fs-Skripte"]
```

Skripte laufen **asynchron in einem dedizierten FreeRTOS-Task**; ein Hook alle 1000 Anweisungen prüft Pause-/Stopp-Anfragen. `handle()` entnimmt pro Aufruf höchstens eine Nachricht aus der Warteschlange, um die Latenz des Streams begrenzt zu halten, und `dispatch()` verbraucht die Quellnachricht niemals (die normale Weiterleitung läuft weiter).

---

## Verwendung

- **Ein Skript ausführen**: `[ESP300]/fs/script.lua` — siehe [esp3d_commands](esp3d_commands.md)
- **Steuerung**: `[ESP301]` Status / Pause / Fortsetzen / Stopp
- **Autostart**: `ESP3D_LUA_AUTOSTART_SCRIPT` (z. B. `"/fs/init.lua"`) in `customizations/lua/customizations.h`

## Die für Skripte verfügbare Lua-API

| Funktion | Zweck |
|---|---|
| `print(...)` | Ausgabe → Nachrichten-Bus → angeschlossene Clients |
| `available()` / `readData()` | Nicht blockierendes Lesen eingehender CNC-Nachrichten |
| `delay(ms)` / `yield()` / `millis()` | Timing (delay wird aufgeteilt, prüft Pause/Stopp) |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | GPIO über den IDF-Treiber |

Geladene Standard-Lua-Module: base, table, string, math, utf8. Typische Beispiele (CNC-Antworten ausgeben, Taste → G-Code, LED blinken, Befehl + Warten auf Bestätigung) befinden sich in der Endbenutzeranleitung unten.

---

## Verwandte Design-Dokumente (Repository)

- [Architektur des Lua-Interpreters](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) — Task-Design, Warteschlangen, Lebenszyklus
- [Lua-Skripting-Anleitung](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md) — Endbenutzeranleitung mit Beispielen
