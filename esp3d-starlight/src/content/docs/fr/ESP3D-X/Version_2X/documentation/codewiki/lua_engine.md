---
title: "lua_engine"
---

# lua_engine

## Aperçu

La fonctionnalité **lua_engine** intègre un **moteur de script Lua 5.4** dans le firmware du boîtier de commande, ce qui permet aux scripts utilisateur de réagir aux messages CNC et de piloter les GPIO sans recompilation. Elle est conditionnée par l'indicateur de fonctionnalité `LUA_INTERPRETER_SERVICE` / `ESP3D_LUA_INTERPRETER_FEATURE`.

La fonctionnalité est divisée en deux couches :

| Couche | Emplacement | Responsabilité |
|---|---|---|
| **EspLuaEngine** (composant IDF) | `components/EspLuaEngine/` | VM Lua 5.4.7, pause/reprise/arrêt, enregistrement de fonctions/constantes |
| **ESP3DLuaInterpreter** (module) | `main/modules/lua_interpreter/` | Cycle de vie des scripts, GPIO, système de fichiers, intégration au bus de messages |

> **Module parent :** [Build_&_Development_Tools](Build_and_Development_Tools.md) — le scripting est une fonctionnalité d'extensibilité/outillage.
> **Remarque :** les sources C de Lua fournies en interne (`components/EspLuaEngine/src/lua-5.4.7/`) constituent du code tiers et ne sont volontairement pas documentées ici ; cette page couvre l'intégration au firmware.

---

## Architecture

```mermaid
flowchart TD
    CMD["[ESP300] exécuter un script<br/>[ESP301] statut / contrôle"] --> MOD["ESP3DLuaInterpreter<br/>(main/modules/lua_interpreter)"]
    BUS["esp3d_commands<br/>bus de messages"] -->|"dispatch() → file d'entrée (structures de 128 o)"| MOD
    MOD -->|"possède (allocation sur le tas à begin())"| ENG["EspLuaEngine<br/>VM Lua 5.4.7"]
    ENG -->|"file de sortie (ESP3DMessage*)"| PROC["esp3dCommands.process()<br/>achemine la sortie de print vers les clients"]
    ENG --> GPIO["GPIO<br/>pinMode / digitalWrite / digitalRead"]
    ENG --> FS["système de fichiers<br/>scripts /fs"]
```

Les scripts s'exécutent **de manière asynchrone dans une tâche FreeRTOS dédiée** ; un hook toutes les 1000 instructions vérifie les demandes de pause/arrêt. `handle()` défile au plus un message de sortie par appel afin de maintenir une latence de flux bornée, et `dispatch()` ne consomme jamais le message source (le routage normal continue).

---

## Utilisation

- **Exécuter un script** : `[ESP300]/fs/script.lua` — voir [esp3d_commands](esp3d_commands.md)
- **Contrôle** : `[ESP301]` statut / pause / reprise / arrêt
- **Démarrage automatique** : `ESP3D_LUA_AUTOSTART_SCRIPT` (p. ex. `"/fs/init.lua"`) dans `customizations/lua/customizations.h`

## API Lua exposée aux scripts

| Fonction | Rôle |
|---|---|
| `print(...)` | Sortie → bus de messages → clients connectés |
| `available()` / `readData()` | Lecture non bloquante des messages CNC entrants |
| `delay(ms)` / `yield()` / `millis()` | Synchronisation (delay est découpé, vérifie pause/arrêt) |
| `pinMode(pin, mode)` / `digitalWrite(pin, v)` / `digitalRead(pin)` | GPIO via le pilote IDF |

Modules Lua standard chargés : base, table, string, math, utf8. Les exemples typiques (renvoi des réponses CNC, bouton → G-code, clignotement de LED, commande + attente d'acquittement) se trouvent dans le guide utilisateur ci-dessous.

---

## Documents de conception associés (dépôt)

- [Lua Interpreter Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) — conception de la tâche, files d'attente, cycle de vie
- [Lua Scripting Guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md) — guide utilisateur avec exemples
