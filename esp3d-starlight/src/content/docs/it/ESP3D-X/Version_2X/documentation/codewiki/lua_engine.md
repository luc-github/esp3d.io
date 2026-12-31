---
title: "lua_engine"
---

# lua_engine

## Panoramica

La funzione **lua_engine** integra un **motore di scripting Lua 5.4** nel firmware della pulsantiera, consentendo agli script dell'utente di reagire ai messaggi CNC e di controllare i GPIO senza ricompilare. È abilitata dal flag `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE`.

La funzione è suddivisa in due livelli:

| Livello | Posizione | Responsabilità |
|---|---|---|
| **EspLuaEngine** (componente IDF) | `components/EspLuaEngine/` | VM Lua 5.4.7, pausa/ripresa/arresto, registrazione di funzioni/costanti |
| **ESP3DLuaInterpreter** (modulo) | `main/modules/lua_interpreter/` | Ciclo di vita degli script, GPIO, filesystem, integrazione con il bus dei messaggi |

> **Modulo principale:** [Build_&_Development_Tools](Build_and_Development_Tools.md) — lo scripting è una funzione di estensione/tooling.
> **Nota:** i sorgenti C di Lua inclusi nel progetto (`components/EspLuaEngine/src/lua-5.4.7/`) sono codice di terze parti e non sono documentati qui intenzionalmente; questa pagina copre l'integrazione nel firmware.

---

## Architettura

```mermaid
flowchart TD
    CMD["[ESP300] esegui script<br/>[ESP301] stato / controllo"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>bus dei messaggi"] -->|"dispatch() → coda di input (struct da 128 B)"| MOD
    MOD -->|"possiede (allocazione heap in begin())"| ENG["EspLuaEngine<br/>VM Lua 5.4.7"]
    ENG -->|"coda di output (ESP3DMessage*)"| PROC["esp3dCommands.process()<br/>instrada l'output di print verso i client"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["filesystem<br/>script in /fs"]
```

Gli script vengono eseguiti **in modo asincrono in un task FreeRTOS dedicato**; un hook ogni 1000 istruzioni controlla le richieste di pausa/arresto. `handle()` estrae dalla coda al massimo un messaggio di output per chiamata, così la latenza dello stream resta limitata, e `dispatch()` non consuma mai il messaggio di origine (l'instradamento normale continua).

---

## Utilizzo

- **Eseguire uno script**: `[ESP300]/fs/script.lua` — vedi [esp3d_commands](esp3d_commands.md)
- **Controllo**: `[ESP301]` stato / pausa / ripresa / arresto
- **Avvio automatico**: `ESP3D_LUA_AUTOSTART_SCRIPT` (ad es. `"/fs/init.lua"`) in `customizations/lua/customizations.h`

## API Lua esposte agli script

| Funzione | Scopo |
|---|---|
| `print(...)` | Output → bus dei messaggi → client connessi |
| `available()` / `readData()` | Lettura non bloccante dei messaggi CNC in arrivo |
| `delay(ms)` / `yield()` / `millis()` | Gestione dei tempi (il delay è frazionato, controlla pausa/arresto) |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | GPIO tramite il driver IDF |

Moduli Lua standard caricati: base, table, string, math, utf8. Gli esempi tipici (eco delle risposte CNC, pulsante → G-code, LED lampeggiante, comando + attesa ack) sono nella guida per l'utente finale qui sotto.

---

## Documenti di design correlati (repository)

- [Architettura dell'interprete Lua](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) — design del task, code, ciclo di vita
- [Guida allo scripting Lua](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md) — guida per l'utente finale con esempi
