---
title: "Plateforme centrale & Infrastructure"
---

# Plateforme centrale & Infrastructure

## Objectif

`Core_Platform_&_Infrastructure` est la couche fondamentale du firmware du boîtier de commande CNC ESP3D-X. Elle gère l'ensemble du cycle de vie du firmware, depuis le point d'entrée `app_main` d'ESP-IDF jusqu'à l'initialisation de tous les sous-systèmes, et fournit les services partagés dont dépend chaque autre module : les paramètres persistants, le bus de messages inter-modules, le répartiteur de commandes `[ESPxxx]`, un système d'état d'exécution observable, un sous-système de journalisation structurée avec des backends branchables, un service de traduction multi-langue et un système centralisé de suivi de l'activité des utilisateurs. Tous les autres modules (UI, intégration CNC, réseau, transports) s'appuient sur les services définis ici.

---

## Architecture

### Composition des modules

```mermaid
graph TB
    subgraph CPI["Plateforme centrale & infrastructure"]
        direction TB
        EP["point d'entrée\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · Paramètres · Messages\nCommandes · HAL · utilitaires LVGL"]
        CMD["esp3d_commands\nmain/core/commands/\nGestionnaires ESP0…ESP950"]
        LOG["esp3d_log\ncomponents/esp3d_log/\nMacros · Backends · Hooks"]
        VAL["values\nmain/modules/values/\nBus observable ESP3DValues"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\nDétection des entrées · Délais d'inactivité"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nFormat blob LNG1"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### Séquence d'initialisation

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi (tâche LVGL Cœur 1)
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [Cœur 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - écran, tactile, tick LVGL
    X->>SET: valider le schéma NVS / reset() si nécessaire
    X->>VAL: initialize() - allouer le pool de tampons
    X->>TR: begin() - épingler le blob LNG1 depuis la partition
    X->>UI: begin() - lancer tft_ui_task sur le Cœur 1
    X->>STR: begin() - pipeline GCode
    X->>NET: begin() - WiFi ou BT networkTask
```

### Répartition des tâches FreeRTOS après le démarrage

```mermaid
graph LR
    subgraph "Cœur 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "Cœur 1"
        UI["tft_ui_task\nGestionnaire LVGL"]
    end
    subgraph "Services partagés"
        VAL2["ESP3DValues\n(observable, protégé par mutex)"]
        SET2["ESP3DSettings\n(NVS)"]
        LOG2["esp3d_log\n(protégé par mutex)"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### Flux de données du bus de messages

```mermaid
flowchart TD
    SERIAL["Tâche RX série"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["Tâche RX BT"]         -->|ESP3DMessage| CMD2
    HTTP["Gestionnaire HTTP"] -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → exécution"| HANDLER["Gestionnaire ESPxxx"]
    CMD2 -->|"GCode → transfert"| GCODE["Hôte GCode"]
    HANDLER -->|"dispatch() normal"| TXQ["File TX cible (arrière)"]
    HANDLER -->|"dispatch() haute"| TXF["File TX cible (avant)"]
    TXQ --> TX["Transport TX"]
    TXF --> TX
```

### Flux de mise à jour des valeurs observables

```mermaid
sequenceDiagram
    participant T as Tâche de transport (cœur 0)
    participant V as ESP3DValues
    participant Q as File de mise à jour (30 emplacements)
    participant L as Tâche LVGL (cœur 1)
    participant CB as Callback d'écran

    T->>V: set_value(index, "1.234", Update)
    V->>Q: enfile (ou remplace le doublon)
    loop à chaque tick LVGL
        L->>V: handle()
        V->>Q: défile → écrit dans le pool de tampons
        V->>V: instantané de la liste des abonnés
        V->>CB: invoque les callbacks (hors mutex)
        CB->>CB: met à jour le widget LVGL (sûr sur le cœur 1)
    end
```

---

## Référence des sous-modules

| Sous-module | Chemin | Rôle |
|---|---|---|
| `entry_point` | `main/main.cpp` | Pont `app_main` léger → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`, `ESP3DSettings`, `ESP3DJsonSettings`, `ESP3DClient`/`ESP3DMessage`, `ESP3DCommands`, `esp3d_hal`, utilitaires de snapshot LVGL, historique des messages système, utilitaires de chaînes |
| `esp3d_commands` | `main/core/commands/` | Implémentations des gestionnaires `[ESP0]`–`[ESP950]` |
| `esp3d_log` | `components/esp3d_log/` | Macros à seuil de sévérité (`esp3d_log`, `_d`, `_w`, `_e`), sortie sérialisée par mutex, 5 backends branchables, API de hook à l'exécution |
| `values` | `main/modules/values/` | Bus pub/sub `ESP3DValues` — pool en bloc unique, file de mise à jour circulaire, listes chaînées d'abonnés, tous les callbacks sur le Core 1 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | Agrégation des entrées BSP → délai d'inactivité → fondu/réveil du rétroéclairage, suppression du premier toucher |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService` — recherche binaire dans le blob LNG1 en flash mmappée, repli sur le `.rodata` anglais, mise à jour du pack de langue par carte SD |

---

## Contraintes clés

| Contrainte | Détail |
|---|---|
| LVGL s'exécute **uniquement sur le Core 1** | Ne jamais appeler les API LVGL depuis des tâches du Core 0 ou des ISR |
| `ESP3DValues::handle()` est appelé depuis la tâche LVGL | Tous les callbacks d'abonnés sont donc sûrs pour l'UI |
| Les macros de log se compilent à zéro lorsque `ESP3D_LOG=0` | Toujours encapsuler dans `{}` pour éviter un `if` orphelin lorsque la journalisation est supprimée |
| Les écritures NVS sont sérialisées par un mutex | Non récursif ; ne jamais appeler `write` depuis un callback de lecture |
| Allocation en bloc unique du pool de tampons | Minimise la fragmentation du tas sur les ~10 KB de tas disponibles (mode BT) |
| `std::string` interdite dans les chemins critiques | Utiliser `snprintf` vers des tampons fixes ; protéger toute `std::string` avec `try/catch(std::bad_alloc)` |

---

## Références de documentation

| Document | Contenu |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | Guide anti-fragmentation du tas ; budgets RAM au pire cas par configuration |
| `docs/guides/esp3d_log_guide.md` | Niveaux des macros de log, choix du backend, enregistrement des hooks à l'exécution |
| `docs/architecture/connection_management.md` | Comment les transports définissent les valeurs observables `connection_status` et `server_status` |
| `docs/architecture/gcode_host_architecture.md` | Comment les gestionnaires GCode écrivent les valeurs CNC dans `ESP3DValues` |
| `docs/architecture/screens_architecture.md` | Comment les écrans de l'UI s'abonnent aux valeurs et répondent via des callbacks |
| `docs/ui_resources/development.md` | Format de la partition `ui_resources` ; pipeline de blobs police/image/langue |
| `docs/features/feature_resource_matrix.md` | Matrice de compatibilité des feature flags ; règles d'exclusion mutuelle |
| `cmake/sanity_check.cmake` | Application des contraintes de feature flags à la compilation |

## Documents de conception (dépôt)

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
