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
3. [Structures de données](#3-structures-de-données)
4. [Disposition mémoire](#4-disposition-mémoire)
5. [Catalogue de valeurs](#5-catalogue-de-valeurs)
6. [Cycle de vie](#6-lifecycle)
7. [Opérations principales](#7-opérations-principales)
8. [Flux de mise à jour](#8-flux-de-mise-à-jour)
9. [Modèle d'abonnement](#9-modèle-dabonnement)
10. [Modèle de sécurité des threads](#10-modèle-de-sûreté-des-threads)
11. [Carte d'intégration des composants](#11-carte-dintégration-des-composants)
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

## 3. Structures de données

### `ESP3DValuesDefinition` (Flash / RODATA)

Description de chaque valeur à la compilation. Stockée sous forme d'un tableau `const` en Flash — jamais copiée en DRAM.

| Champ | Type | Description |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Identifiant unique de cette valeur |
| `type` | `ESP3DValuesType` | Type de données (`byte_t`, `integer_t`, `string_t`, `float_t`) |
| `size` | `size_t` | Longueur maximale en octets de la chaîne de la valeur (terminateur nul exclu) |
| `initial_value` | `const char*` | Pointeur vers une chaîne littérale en Flash utilisée à l'initialisation et par `clear()` |

### `ESP3DValueRuntime` (DRAM)

État d'exécution par valeur. Le pointeur `value` pointe dans l'allocation unique de `_buffer_pool` — aucun `malloc` par valeur.

| Champ | Type | Description |
|-------|------|-------------|
| `value` | `char*` | Pointeur dans le pool de tampons; toujours terminé par NUL |

### `ESP3DValuesUpdate` (DRAM — queue)

Un emplacement dans la file de mise à jour circulaire. Il existe au maximum 30 entrées à la fois.

| Champ | Type | Description |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Quelle valeur est mise à jour |
| `value[128]` | `char[]` | La nouvelle chaîne de valeur (max `MAX_VALUE_LENGTH`) |
| `action` | `ESP3DValuesCbAction` | `Add`, `Delete`, `Clear`, or `Update` |

### `SubscriptionSlot` (DRAM — pool)

Une entrée du pool plat d'abonnés. Forme une liste simplement chaînée intrusive par valeur.

| Champ | Type | Taille | Description |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 o | Pointeur de fonction brut — évite la surcoût de `std::function` |
| `next_slot` | `int8_t` | 1 o | Emplacement suivant dans la chaîne pour cette valeur (`-1` = fin) |
| `in_use` | `bool` | 1 o | Drapeau d'allocation du pool |
| _(padding)_ | — | 2 o | Alignement sur 8 o au total |

### Signature du callback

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

**L'allocation du pool en un seul bloc** est le choix de conception critique : au lieu d'appeler `malloc` une fois par valeur, `initialize()` calcule la taille totale du tampon nécessaire (somme de tous les `definition.size + 1`), l'alloue en une seule fois, puis répartit les pointeurs internes à l'intérieur. Cela minimise la fragmentation du tas, déjà limité, d'un ESP32.

---

## 5. Catalogue de valeurs

Les valeurs sont déclarées dans trois fichiers à l'aide du **modèle X-macro**. La macro `ESP3D_VAL_DEF(name, type, size, init)` est redéfinie avant chaque inclusion — comme entrée d'enum dans `esp3d_values_list.h`, puis comme ligne du tableau de définitions dans `esp3d_values.cpp` — afin que les mêmes fichiers `.inc` servent aux deux usages sans duplication.

### 5.1 Valeurs principales (`esp3d_values.cpp` — toujours présentes)

| Index | Type | Taille | Init | Description |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | État de la connexion de transport (`U`/`T`/`C`/`?`/`A`) |
| `server_status` | string | 16 | `"?"` | Accessibilité du serveur CNC |
| `firmware_status` | string | 128 | `"?"` | Chaîne brute d'état de la machine provenant du firmware |
| `orientation` | string | 1 | `"0"` | Rotation / orientation de l'écran |
| `target_fw_info` | string | 32 | `"?"` | Résumé de la version du firmware cible |
| `local_message_history` | string | 128 | `""` | Messages système propres au boîtier de commande (avertissements de ressources/thèmes) |
| `critical_alert` | string | 128 | `""` | Alerte critique levée en dehors de l'interface web (tâche hôte gcode) : `"<kind>[:<details>]"` (par exemple `overflow:free=… largest=…`) ouvre l'alerte critique au-dessus de l'écran actif ; vide = effacée. Voir [firmware_status.md](firmware_status.md#alerte-critique-criticalalert) (a14) |

#### Valeurs principales conditionnelles

| Index | Condition de compilation | Description |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | Libellé affiché dans la barre d'état |
| `current_ip` | `ESP3D_WIFI_FEATURE` | Adresse IP WiFi actuelle |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | État du serveur Telnet : `S` client, `X` aucun, `F` authentification échouée, `.` arrêté (taille 2, init `.`). Déclaré dans l'enum de l'index mais absent des définitions avant a14, donc chaque `set_value()` échouait |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | Progression de la mise à jour OTA/SD `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | Message d'état de mise à jour lisible par l'humain |

### 5.2 Valeurs système CNC (`esp3d_system_values_defs.inc`)

Partagées par **toutes** les cibles firmware CNC (grbl, grblHAL, FluidNC).

| Groupe | Indices | Notes |
|-------|---------|-------|
| Position machine (MPos) | `position_mx/my/mz/ma/mb/mc` | Depuis le rapport d'état |
| Position de travail (WPos) | `position_wx/wy/wz/wa/wb/wc` | Depuis le rapport d'état |
| Décalage de coordonnées de travail (WCO) | `wco_x/y/z/a/b/c` | Depuis le rapport d'état |
| Vitesses | `feed_rate`, `spindle_speed`, `rapid_rate` | Vitesses en temps réel |
| Dépassements | `feed_override`, `rapid_override`, `spindle_override` | Valeurs en pourcentage |
| État de la machine | `pin_states`, `accessory_states`, `homed_state`, `tool_length_ref` | États des broches/accessoires en temps réel |
| Tampon du planificateur | `buffer_blocks`, `buffer_bytes` | Capacité de planification disponible |
| État de l'analyseur | `parser_state`, `current_unit` | État modal provenant de `$G` ; `current_unit` : `"0"`=mm, `"1"`=in |
| Tâche | `job_status`, `job_progress`, `job_duration`, `job_filename`, `job_total_lines`, `job_current_line` | Progression du streaming GCode |
| Divers | `axis_count`, `axis_names`, `probe_status`, `last_error_status`, `message_history` | Configuration des axes, résultat de la sonde, historique des erreurs |
| Informations firmware | `fw_version`, `board_name`, `fw_has_sd`, `fw_has_mpg` | Renseigné à partir de `$I` / de la séquence de bienvenue au démarrage |

### 5.3 Valeurs spécifiques à la cible (`esp3d_target_values_defs.inc`)

Chaque cible firmware fournit son propre fichier `.inc` dans `main/target/cnc/<fw>/`.

#### grbl / grblHAL

| Index | Description |
|-------|-------------|
| `firmware_file_entry` | Entrée de fichier actuelle lors du listage des fichiers firmware |
| `planner_blocks` | Profondeur du tampon du planificateur (le format diffère entre grbl et grblHAL) |
| `homing_cycle_x/y/z/a/b/c` | Indicateur de capacité de cycle de recherche d'origine par axe |
| `homing_single_x/y/z/a/b/c` | Indicateur de support du retour à zéro mono-axe par axe |

#### FluidNC / none

`main/target/cnc/fluidnc/` et `main/target/none/` fournissent leurs propres valeurs spécifiques à la cible via le même mécanisme `.inc`.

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

## 9. Modèle d'abonnement

Chaque index de valeur possède sa propre **liste simplement chaînée intrusive** d'entrées `SubscriptionSlot`, toutes issues d'un pool plat partagé de 48 emplacements au total.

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

| Préoccupation | Mécanisme |
|---------|-----------|
| Concurrence en écriture/lecture de la file | `pthread_mutex_t` protège toutes les opérations de lecture/écriture de la file |
| Concurrence en écriture/lecture du tampon | Mutex détenu pendant `strncpy` dans `handle()` et `get_value()` sûr |
| Réentrance des callbacks / interblocage | Liste des abonnés capturée **sous** le mutex ; callbacks déclenchés **en dehors** de celui-ci |
| Problème ABA de la liste d'abonnés pendant la notification | Capture effectuée avant le déclenchement des callbacks ; aucun parcours en direct pendant l'appel |
| Sûreté de thread LVGL | `handle()` n'est appelé que depuis la tâche LVGL ; tous les callbacks s'exécutent donc sur le Core 1 |

> ⚠️ **Règle critique** : appelez `handle()` exclusivement depuis la tâche LVGL. Les mises à jour de widgets de l'interface depuis les callbacks d'abonnés sont sûres précisément parce que cet invariant est respecté. Le violer provoquera une corruption de LVGL.

---

## 11. Carte d'intégration des composants

### Producteurs — écrire les valeurs via `set_value()`

| Composant | Module source | Valeurs écrites |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [Intégration du firmware CNC](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Toutes les valeurs système + cibles du CNC (positions, état, overrides, progression du travail…) |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [Transports de communication](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [Réseau et services web](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | Stockage et configuration | `update_progress`, `update_status` |
| `UIManager` | [UI Framework](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### Consommateurs — s'enregistrer via `subscribe()`, réagir dans les callbacks

| Écran / Composant | Valeurs suivies par abonnement | Objectif |
|--------------------|------------------|---------|
| `status_screen` | positions, overrides, état du travail, avance/broche, tampon du planificateur, broches, connexion | Affichage principal de l'état du CNC |
| `jog_screen` | positions, connexion, broches, tampon du planificateur, nombre d'axes | Affichage du jogging et verrouillage de sécurité |
| `probe_screen` | positions, connexion, état du firmware, broches, état de la sonde, nombre d'axes | Séquence de sonde |
| `firmware_status_screen` | `firmware_status`, `message_history` | Journal brut des messages du firmware |
| `connection_status_screen` | `connection_status`, `socket_server_status` | Superposition d'indicateur de transport/serveur |
| `files_screen` | `firmware_status`, `firmware_file_entry` | Liste des fichiers fournie par le firmware |
| `update_screen` | `update_progress`, `update_status` | Barre de progression de la mise à jour OTA/SD |
| `main_screen` | `connection_status` | Indicateur de verrouillage de la navigation |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, toutes les informations système | Affichage des informations du firmware et de la machine |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | État du processus de changement d'outil |
| `activity_monitoring` | `server_status` | Suivi du délai d'inactivité |

### Appelé par `handle()`

`handle()` est appelé par `tft_ui_task` → `UIManager::handle()` à chaque tick du timer LVGL. Voir [`esp3d_core.md`](esp3d_core.md) pour la boucle complète de la tâche UI et l'initialisation du système.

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
