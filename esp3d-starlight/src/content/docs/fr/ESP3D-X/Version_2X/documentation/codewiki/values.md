---
title: "ESP3DValues — Bus d'état observable"
---

# ESP3DValues — Bus d'état observable

`ESP3DValues` est le système d'état réactif central du firmware ESP3D-TFT.  
Il met en œuvre un **pattern publish-subscribe (pub/sub)** qui découple les producteurs de données du firmware CNC (transports, gestionnaires GCode) des consommateurs de l'interface (écrans, composants) — sans polling, avec une sécurité complète des threads et une empreinte mémoire conçue pour le tas limité de l'ESP32.

---

## Table des matières

1. [Objectif](#1-objectif)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [Structures de données](#3-data-structures)
4. [Disposition mémoire](#4-disposition-mémoire)
5. [Catalogue de valeurs](#5-value-catalog)
6. [Cycle de vie](#6-lifecycle)
7. [Opérations principales](#7-opérations-principales)
8. [Flux de mise à jour](#8-flux-de-mise-à-jour)
9. [Modèle d'abonnement](#9-subscription-model)
10. [Modèle de sécurité des threads](#10-modèle-de-sûreté-des-threads)
11. [Carte d'intégration des composants](#11-component-integration-map)
12. [Constantes de configuration](#12-constantes-de-configuration)
13. [Documentation associée](#13-documentation-associée)

---

## 1. Objectif

`ESP3DValues` résout un problème précis : **comment propager rapidement l'état d'une machine CNC (positions, vitesses, statut) depuis les tâches de transport d'arrière-plan vers la tâche LVGL de l'interface, sans polling, sans conditions de course et sans épuiser le tas de l'ESP32.**

Engagements de conception clés :

- **Piloté par événements** — aucune tâche n'interroge une valeur ; toutes les mises à jour passent par `set_value()` → `handle()` → callback
- **Sûr pour LVGL** — tous les callbacks d'abonnés sont déclenchés exclusivement depuis la tâche LVGL (Core 1), ce qui permet de mettre à jour les widgets directement sans synchronisation supplémentaire
- **Économe en mémoire** — les définitions résident en Flash (RODATA), les tampons d'exécution forment un seul bloc contigu du tas, et les abonnés utilisent un pool plat avec des pointeurs de fonction plutôt que `std::function`
- **À l'épreuve des interblocages** — les callbacks sont toujours invoqués _après_ la libération du mutex interne, de sorte que les appels réentrants à `set_value()` ou `unsubscribe()` depuis un callback ne peuvent pas provoquer d'interblocage

---

## 2. Aperçu de l'architecture

```mermaid
graph TB
    subgraph Producers["Producteurs (tâches d'arrière-plan)"]
        GH["Gestionnaire GCode\n(target/cnc/*)"]
        NET["Réseau / Transport\n(Serial, BT, Socket, WS)"]
        UPD["Service de mise à jour"]
    end

    subgraph ValuesModule["Module ESP3DValues\n(main/modules/values/)"]
        SV["set_value()\nMise en file de la mise à jour"]
        Q["File de mise à jour\n(circulaire, 30 emplacements)"]
        RT["Pool de tampons d'exécution\n(DRAM - malloc unique)"]
        DEF["Définitions statiques\n(Flash / RODATA)"]
        SUB["Pool d'abonnés\n(48 emplacements, listes chaînées)"]
        H["handle()\nRetrait de la file → Notification"]
    end

    subgraph Consumers["Consommateurs (tâche LVGL - Core 1)"]
        UI["Écrans et composants de l'interface"]
        AM["Moniteur d'activité"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|définit taille et init| RT
    Q -->|retrait de la file| H
    H -->|écriture| RT
    H -->|copie des callbacks| SUB
    H -->|invoque les callbacks| UI
    H -->|invoque les callbacks| AM
    RT -.->|get_value| UI
```

---

## 3. Data Structures

### `ESP3DValuesDefinition` (Flash / RODATA)

Compile-time description of each value. Stored as a `const` array in Flash — never copied to DRAM.

| Field | Type | Description |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Unique identifier for this value |
| `type` | `ESP3DValuesType` | Data type (`byte_t`, `integer_t`, `string_t`, `float_t`) |
| `size` | `size_t` | Maximum byte length of the value string (excluding null terminator) |
| `initial_value` | `const char*` | Pointer to a string literal in Flash used at initialisation and `clear()` |

### `ESP3DValueRuntime` (DRAM)

Per-value runtime state. The `value` pointer points into the single `_buffer_pool` allocation — no per-value `malloc`.

| Field | Type | Description |
|-------|------|-------------|
| `value` | `char*` | Pointer into buffer pool; always NUL-terminated |

### `ESP3DValuesUpdate` (DRAM — queue)

One slot in the circular update queue. At most 30 entries exist at once.

| Field | Type | Description |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Which value is being updated |
| `value[128]` | `char[]` | The new value string (max `MAX_VALUE_LENGTH`) |
| `action` | `ESP3DValuesCbAction` | `Add`, `Delete`, `Clear`, or `Update` |

### `SubscriptionSlot` (DRAM — pool)

One entry in the flat subscriber pool. Forms an intrusive singly-linked list per value.

| Field | Type | Size | Description |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | Raw function pointer — avoids `std::function` overhead |
| `next_slot` | `int8_t` | 1 B | Next slot in the chain for this value (`-1` = end) |
| `in_use` | `bool` | 1 B | Pool allocation flag |
| _(padding)_ | — | 2 B | Alignment to 8 B total |

### Callback Signature

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. Disposition mémoire

```mermaid
block-beta
    columns 2
    block:flash["Flash / RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n(index, type, size, init_val ptr)"]
        inits["Littéraux de chaîne\n'0.000', '?', 'idle', …"]
    end
    block:dram["DRAM - Tas"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n(pointeurs char* uniquement)"]
        pool["_buffer_pool\nMalloc unique - toutes les chaînes de valeurs\ncontiguës, terminées par NUL"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n(tête de liste chaînée par valeur)"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**Single-block pool allocation** is the critical design choice: instead of calling `malloc` once per value, `initialize()` calculates the total buffer size needed (sum of all `definition.size + 1`), allocates it in one shot, then distributes internal pointers within it. This minimises heap fragmentation on an already-tight ESP32 heap.

---

## 5. Value Catalog

Values are declared across three files using the **X-macro pattern**. The `ESP3D_VAL_DEF(name, type, size, init)` macro is redefined before each include — as an enum entry in `esp3d_values_list.h`, and as a definition-table row in `esp3d_values.cpp` — so the same `.inc` files serve both purposes without duplication.

### 5.1 Core Values (`esp3d_values.cpp` — always present)

| Index | Type | Size | Init | Description |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | Transport connection state (`U`/`T`/`C`/`?`/`A`) |
| `server_status` | string | 16 | `"?"` | CNC server reachability |
| `firmware_status` | string | 128 | `"?"` | Raw machine state string from firmware |
| `orientation` | string | 1 | `"0"` | Screen rotation / orientation |
| `target_fw_info` | string | 32 | `"?"` | Target firmware version summary |
| `local_message_history` | string | 128 | `""` | Pendant-local system messages (resource/theme warnings) |
| `critical_alert` | string | 128 | `""` | Critical alert raised outside the UI (gcode host task): `"<kind>[:<details>]"` (for example `overflow:free=… largest=…`) opens the critical alert on top of the active screen; empty = cleared. See [firmware_status.md](firmware_status.md#alerte-critique-criticalalert) (a14) |

#### Conditional Core Values

| Index | Build Condition | Description |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | Label shown in the status bar |
| `current_ip` | `ESP3D_WIFI_FEATURE` | Current WiFi IP address |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Telnet server state: `S` client, `X` none, `F` auth failed, `.` stopped (size 2, init `.`). Declared in the index enum but missing from the definitions before a14, so every `set_value()` failed |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | OTA/SD update progress `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | Human-readable update status message |

### 5.2 CNC System Values (`esp3d_system_values_defs.inc`)

Shared across **all** CNC firmware targets (grbl, grblHAL, FluidNC).

| Group | Indices | Notes |
|-------|---------|-------|
| Machine Position (MPos) | `position_mx/my/mz/ma/mb/mc` | From status report |
| Work Position (WPos) | `position_wx/wy/wz/wa/wb/wc` | From status report |
| Work Coord Offset (WCO) | `wco_x/y/z/a/b/c` | From status report |
| Speeds | `feed_rate`, `spindle_speed`, `rapid_rate` | Real-time rates |
| Overrides | `feed_override`, `rapid_override`, `spindle_override` | Percentage values |
| Machine State | `pin_states`, `accessory_states`, `homed_state`, `tool_length_ref` | Real-time pin/accessory states |
| Planner Buffer | `buffer_blocks`, `buffer_bytes` | Available planning capacity |
| Parser State | `parser_state`, `current_unit` | Modal state from `$G`; `current_unit`: `"0"`=mm, `"1"`=in |
| Job | `job_status`, `job_progress`, `job_duration`, `job_filename`, `job_total_lines`, `job_current_line` | GCode streaming progress |
| Misc | `axis_count`, `axis_names`, `probe_status`, `last_error_status`, `message_history` | Axis config, probe result, error history |
| Firmware Info | `fw_version`, `board_name`, `fw_has_sd`, `fw_has_mpg` | Populated from `$I` / welcome sequence at startup |

### 5.3 Target-Specific Values (`esp3d_target_values_defs.inc`)

Each firmware target provides its own `.inc` file in `main/target/cnc/<fw>/`.

#### grbl / grblHAL

| Index | Description |
|-------|-------------|
| `firmware_file_entry` | Current file entry during firmware file listing |
| `planner_blocks` | Planner buffer depth (format differs between grbl and grblHAL) |
| `homing_cycle_x/y/z/a/b/c` | Per-axis homing cycle capability flag |
| `homing_single_x/y/z/a/b/c` | Per-axis single-axis homing support flag |

#### FluidNC / none

`main/target/cnc/fluidnc/` and `main/target/none/` provide their own target-specific values via the same `.inc` mechanism.

---

## 6. Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - mutex init
    Constructed --> Initialized : initialize()
    note right of Initialized
        Allocates:
          _runtime_values[]
          _buffer_pool (single malloc)
          _subscriber_pool[]
          _first_subscriber[]
        Sets all values to initial_value
    end note
    Initialized --> Running : handle() called each LVGL tick
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - reset all values to initial_value
    Cleared --> Running : resumes normally
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

---

## 7. Opérations principales

### `initialize()`

Doit être appelé une seule fois avant toute autre méthode. Alloue les quatre blocs du tas (tableau des valeurs d'exécution, pool de tampons, pool d'abonnés, tableau d'index des premiers abonnés), initialise toutes les valeurs à partir des définitions en Flash et réinitialise la file de mise à jour.

### `handle()`

Appelé depuis la tâche LVGL à chaque tick (via `UIManager` / `tft_ui_task`). Vide la file de mise à jour circulaire, entrée par entrée. Pour chaque entrée :

1. Acquiert le mutex
2. Retire un `ESP3DValuesUpdate` de la file
3. Écrit la nouvelle valeur dans le pool de tampons (uniquement si elle diffère de la valeur actuelle — **détection de changement** ; une valeur inchangée n'est PAS notifiée, sauf pour les valeurs de flux, voir ci-dessous)
4. Copie la liste chaînée des abonnés dans un tableau local sur la pile
5. Libère le mutex
6. Invoque tous les callbacks copiés en dehors du mutex

### `set_value(index, value, action)`

Sûr pour les threads ; peut être appelé depuis n'importe quelle tâche FreeRTOS. Acquiert le mutex, vérifie si le même index possède déjà une entrée en attente dans la file (dans ce cas, la **remplace** sur place au lieu de l'ajouter), puis l'ajoute à la file. Renvoie `false` si la file est pleine (30 entrées).

**Conséquences pour les abonnés (pièges) :**
- Notification uniquement sur changement : une machine à états qui envoie une commande puis attend une valeur qu'elle peut *déjà* posséder (p. ex. `firmware_status == "IDLE"` après `?`) ne reçoit jamais le callback. Lisez d'abord la valeur courante avec `get_value(index, buf, size)` (voir l'écran de sonde `startProbeSequence()`).
- Fusion (coalescing) : une valeur intermédiaire brève (p. ex. `RUN` entre deux `IDLE`) peut être écrasée dans la file avant l'exécution de `handle()` et ne jamais être visible.

### Valeurs de flux (`is_stream_value()`)

Les valeurs qui portent une mise à jour **par ligne du firmware** (actuellement `firmware_file_entry`, les entrées de liste SD) contournent les deux mécanismes : elles ne sont jamais fusionnées avec une entrée en attente de la file et sont notifiées même si elles sont identiques à la valeur précédente — sinon une salve de lignes de liste ne conserverait que la dernière et les lignes répétées seraient perdues.

### Valeurs de déclenchement (`is_trigger_value()`)

Les valeurs utilisées uniquement comme **déclencheur de notification** (actuellement `message_history` et `local_message_history` : la valeur est le texte du dernier message, les abonnés relisent tout l'historique depuis son fournisseur) contournent seulement la détection de changement : elles sont notifiées même si elles sont identiques à la valeur précédente (le même message du firmware reçu deux fois constitue quand même une nouvelle entrée d'historique, sinon la liste de l'écran d'état du firmware ne se rafraîchirait pas), mais elles sont tout de même fusionnées dans la file (un seul rafraîchissement couvre un nombre quelconque de nouvelles entrées).

### `set_value_wait(index, value, max_wait_ms = 500, action)`

Identique à `set_value()`, mais lorsque la file est pleine, la fonction attend par pas de 10 ms (1 tick à `FREERTOS_HZ=100`) jusqu'à `max_wait_ms` que `handle()` la vide, au lieu de rejeter la mise à jour (une salve de liste à 115200 bauds, ~3 ms par ligne, peut dépasser la boucle de l'interface, qui vide la file au maximum toutes les ~100 ms). Utilisée par les gestionnaires gcode de FluidNC / grblHAL pour `firmware_file_entry`. **Ne doit pas être appelée depuis la tâche qui exécute `handle()`** (tâche de l'interface) : elle attendrait sa propre exécution jusqu'au dépassement du délai.

### `get_value(index)` _(ancien — pointeur non sûr)_

Renvoie un pointeur direct vers le tampon interne vivant. Rapide, mais le contenu pointé peut changer de façon concurrente. Sûr uniquement lorsqu'il est appelé depuis la tâche LVGL (la même tâche qui exécute `handle()`).

### `get_value(index, out_buffer, out_size)` _(copie sûre)_

Acquiert le mutex, copie la valeur courante dans le tampon de l'appelant, puis le libère. Préférez cette forme depuis toute tâche autre que la tâche LVGL.

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

Tous deux thread-safe. `subscribe` déduplique (renvoie silencieusement `true` si le callback est déjà enregistré). `unsubscribe` parcourt la liste chaînée correspondant à l'index donné et libère l'emplacement du pool. `unsubscribe_all()` réinitialise tout le pool de manière atomique.

---

## 8. Flux de mise à jour

```mermaid
sequenceDiagram
    participant T as Tâche de transport<br/>(Core 0)
    participant V as ESP3DValues
    participant Q as File de mise à jour
    participant L as Tâche LVGL<br/>(Core 1)
    participant CB as Callback d'écran

    T->>V: set_value(index, "1.234", Update)
    V->>V: verrouiller le mutex
    V->>Q: rechercher un index en double
    alt doublon trouvé
        V->>Q: remplacer la valeur dans l'entrée existante
    else aucun doublon et file non pleine
        V->>Q: mettre en file un nouveau ESP3DValuesUpdate
    end
    V->>V: déverrouiller le mutex

    loop à chaque tick LVGL
        L->>V: handle()
        V->>V: verrouiller le mutex
        V->>Q: dépiler la mise à jour suivante
        V->>V: comparer la nouvelle valeur et la valeur courante
        alt la valeur a réellement changé
            V->>V: copier avec strncpy dans le pool de tampons
            V->>V: copier la chaîne d'abonnés dans un tableau local
        end
        V->>V: déverrouiller le mutex
        alt la valeur a réellement changé
            loop pour chaque callback copié
                V->>CB: callback(index, new_value, action)
                CB->>CB: mettre à jour le widget LVGL<br/>(sûr - toujours sur la tâche LVGL)
            end
        end
    end
```

---

## 9. Subscription Model

Each value index has its own **intrusive singly-linked list** of `SubscriptionSlot` entries, all drawn from a shared flat pool of 48 slots total.

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= slot 3"]
    FS --> S3["Slot 3\ncb: onPositionUpdate\nnext: 7"]
    S3 --> S7["Slot 7\ncb: onJogUpdate\nnext: -1 (end)"]

    FS2["_first_subscriber[pos_B]\n= slot 1"]
    FS2 --> S1["Slot 1\ncb: onStatusUpdate\nnext: -1 (end)"]

    FREE["Free slots\nin_use=false\nslots 0, 2, 4, 5…"]
```

**Abonnement :**

1. Recherchez `pos = get_index_position(index)`
2. Parcourez la chaîne en `_first_subscriber[pos]` pour détecter les doublons
3. `allocate_slot()` — trouvez le premier emplacement avec `in_use == false` dans le pool
4. Définissez `callback`, insérez en tête de la liste chaînée

**Désabonnement :**

1. Parcourez la chaîne pour l'index donné
2. Recâblez `prev.next_slot` autour de l'emplacement trouvé
3. `free_slot()` — marquez comme inutilisé, effacez le callback

**Schéma de copie avant appel** (dans `handle()`) :
La chaîne d'abonnés est copiée dans un tableau local sur la pile tant que le mutex est détenu. Les callbacks sont ensuite appelés après la libération du mutex. Cela évite deux catégories de bugs :

- **Interblocage (deadlock)** : un callback qui rappelle `set_value()` vers `ESP3DValues` reacquerrait le même mutex non récursif
- **ABA / invalidation de parcours** : un callback qui appelle `unsubscribe()` pendant que la chaîne est parcourue

---

## 10. Modèle de sûreté des threads

```mermaid
graph LR
    T0["Tâches du Core 0\nTransport / GCode Handler"] -->|"set_value()\nacquiert le mutex"| MTX["pthread_mutex_t\n_mutex"]
    T1["Tâche LVGL du Core 1\nhandle() / get_value sûr"] -->|"handle() / get_value(safe)\nacquiert le mutex"| MTX
    MTX --> SHARED["Pool de tampons\nFile de mise à jour\nPool d'abonnés"]
```

| Concern | Mechanism |
|---------|-----------|
| Queue write/read races | `pthread_mutex_t` guards all queue read/write operations |
| Buffer write/read races | Mutex held during `strncpy` in `handle()` and safe `get_value()` |
| Callback re-entrancy / deadlock | Subscriber list snapshotted **under** mutex; callbacks fired **outside** it |
| Subscriber list ABA during notify | Snapshot taken before callbacks fire; no live traversal during invocation |
| LVGL thread safety | `handle()` is only called from the LVGL task; all callbacks therefore run on Core 1 |

> ⚠️ **Critical rule**: Call `handle()` exclusively from the LVGL task. UI widget updates from subscriber callbacks are safe precisely because this invariant is maintained. Violating it will cause LVGL corruption.

---

## 11. Component Integration Map

### Producers — write values via `set_value()`

| Component | Source Module | Values Written |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [CNC Firmware Integration](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | All CNC system + target values (positions, status, overrides, job progress…) |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [Communication Transports](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [Network & Web Services](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | Storage & Configuration | `update_progress`, `update_status` |
| `UIManager` | [UI Framework](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### Consumers — register via `subscribe()`, react in callbacks

| Screen / Component | Values Subscribed | Purpose |
|--------------------|------------------|---------|
| `status_screen` | positions, overrides, job status, feed/spindle, planner buffer, pins, connection | Main CNC status display |
| `jog_screen` | positions, connection, pins, planner buffer, axis count | Jogging display and safety interlock |
| `probe_screen` | positions, connection, firmware status, pins, probe status, axis count | Probing workflow |
| `firmware_status_screen` | `firmware_status`, `message_history` | Raw firmware message log |
| `connection_status_screen` | `connection_status`, `socket_server_status` | Transport/server indicator overlay |
| `files_screen` | `firmware_status`, `firmware_file_entry` | File listing from firmware |
| `update_screen` | `update_progress`, `update_status` | OTA/SD update progress bar |
| `main_screen` | `connection_status` | Navigation lock indicator |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, all system info | Firmware and machine info display |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | Tool change workflow state |
| `activity_monitoring` | `server_status` | Activity timeout tracking |

### Called by `handle()`

`handle()` is invoked by `tft_ui_task` → `UIManager::handle()` on every LVGL timer tick.  
See [`esp3d_core.md`](esp3d_core.md) for the full UI task loop and system initialisation.

```mermaid
graph LR
    TICK["FreeRTOS LVGL tick"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["Screen callbacks\nLVGL widget updates"]
```

---

## 12. Constantes de configuration

Définies dans `main/modules/values/esp3d_values.h` :

| Constante | Valeur | Rôle |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | Emplacements d'abonnement totaux partagés entre **toutes** les valeurs. Augmenté de 38 en a14 : budget = abonnés permanents (composants d'état de la connexion / du firmware, alerte critique, surveillance de l'activité : environ 6) + le plus grand écran vivant en même temps (écran de jog CNC : 33 avec le badge / bouton WCS). Avec 38, les abonnements de l'écran de jog échouaient et les boutons de retour à l'origine étaient absents. Coût par emplacement : 8 octets de tas + 4 octets de pile de la tâche LVGL (copie de `handle()`) |
| `MAX_VALUE_LENGTH` | `128` | Longueur maximale de chaîne mise en tampon dans la file de mise à jour |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | Capacité de la file circulaire pour les mises à jour en attente |
| `INVALID_SLOT_INDEX` | `-1` | Sentinelle : fin de la liste chaînée / aucun abonné |

> **Conseils de dimensionnement :**
>
> - Si `subscribe()` renvoie `false`, augmentez `MAX_TOTAL_SUBSCRIBERS`.
> - Si les journaux affichent "Update queue full", augmentez `MAX_UPDATE_QUEUE_SIZE`.
> - Les deux constantes sont dans la plage de `uint8_t` / `int8_t` ; gardez-les petites pour rester dans les limites du tas ESP32 et de la taille des structures.
> - `MAX_VALUE_LENGTH` (tampon de la file) est indépendant de la propriété `size` de chaque valeur dans le tableau de définitions ; les valeurs plus longues que 128 octets seront tronquées dans la file même si leur définition l'autorise davantage.

---

## 13. Documentation associée

| Document | Pertinence |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | Plateforme centrale, `ESP3DX::begin()`, initialisation du système et tâche LVGL |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Comment les transports définissent `connection_status` et `server_status` |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Comment les gestionnaires GCode analysent les réponses du firmware et écrivent les valeurs CNC |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Machine à états qui pilote les mises à jour de valeurs pendant le streaming d'un travail |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Comment les écrans s'abonnent aux valeurs et réagissent aux callbacks |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Cycle de vie de l'abonnement/désabonnement lié à la création/destruction des écrans |
| [`esp3d_log.md`](esp3d_log.md) | Macros de journalisation (`esp3d_log`, `esp3d_log_e`) utilisées dans tout le module des valeurs |
