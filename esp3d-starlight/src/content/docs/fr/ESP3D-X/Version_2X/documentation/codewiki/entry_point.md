---
title: "Module Point d'entrée"
---

# Module Point d'entrée

## Aperçu

Le module **point d'entrée** est le pont en un seul fichier entre l'environnement d'exécution ESP-IDF et l'ensemble du firmware ESP3D-X. Il se compose de `main/main.cpp`, qui ne contient que la fonction obligatoire `app_main()` requise par ESP-IDF. Toute la logique réelle de démarrage est immédiatement déléguée à `ESP3DX::begin()`, ce qui fait de ce module une passerelle mince mais architecturalement déterminante.

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

La classe `ESP3DX` (définie dans `main/core/includes/esp3d_x.h`, implémentée dans `main/core/esp3d_x.cpp`) orchestre le démarrage de chaque sous-système dans une séquence stricte, ordonnée selon les dépendances. Comprendre cette séquence est essentiel pour toute personne travaillant sur le comportement du démarrage, le feature gating ou le budget mémoire.

---

## Architecture

### Position dans le système

```mermaid
graph TD
    ESPIDF["Environnement d'exécution ESP-IDF\n(le planificateur FreeRTOS démarre)"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP : board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS Flash\nPersistance des paramètres"]
    SETTINGS["ESP3DSettings\nConfiguration stockée dans NVS"]
    FS["Système de fichiers Flash\nFlash + SD en option"]
    VALUES["ESP3DValues\nÉtat système observable"]
    UI["ESP3DXUi → tft_ui_task\nLVGL sur le cœur 1"]
    STREAM["ESP3DXStream\nChaîne de traitement GCode"]
    NETWORK["ESP3DXNetwork → networkTask\nWiFi / BT sur le cœur 0"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` est appelée une seule fois par l'ordonnanceur ESP-IDF sur le **cœur 0**, une fois tous les périphériques matériels prêts. Il s'agit d'un symbole à linkage `C` (`extern "C"`) car le code de démarrage d'ESP-IDF est en C, tandis que le firmware est en C++.

---

## Relations entre les composants

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\nBackend de journalisation série"]
    BSP["board_init.h\nBSP (spécifique à la carte)"]
    NVS_LIB["nvs_flash (ESP-IDF)"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\nSystème de fichiers"]
    UPDATE["esp3d_update_service.h\nOTA + mise à jour des ressources"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\nTraductions"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"instancie &\nappelle begin()"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

Les lignes pointillées représentent les sous-systèmes **facultatifs à la compilation**, contrôlés par les drapeaux de fonctionnalités CMake.

---

## Séquence d'initialisation (flux de démarrage)

`ESP3DX::begin()` s'exécute sur la tâche principale (cœur 0) et suit un ordre strict et séquentiel. Les étapes marquées `[optional]` ne sont compilées que lorsque le drapeau de fonctionnalité CMake correspondant est activé.

```mermaid
sequenceDiagram
    participant IDF as Exécution ESP-IDF
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Flash / SD FS
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [Cœur 0]
    Note over MAIN: Constructeur ESP3DX → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [efface si corrompu]
    X->>BSP: board_init() [LCD, tactile, tick LVGL]
    X->>SET: isValidSettingsNvs() → lit ou reset()

    Note over X: [facultatif] Buzzer, Lua, Capteur, USB, Caméra

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [facultatif : SD_CARD_FEATURE]

    X->>UPD: detect() [facultatif : UPDATE_FEATURE]
    Note over UPD: Recherche sur la carte SD le firmware/config/ressources - ne les applique PAS encore

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [facultatif : DISPLAY_FEATURE]
    Note over UI: Crée tft_ui_task sur le Cœur 1 (boucle LVGL)

    alt Mise à jour en attente [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → applique la mise à jour + redémarrage
        Note over X: Retourne false - le système redémarre
    else Aucune mise à jour
        X->>STR: esp3dXstream.begin() [pipeline GCode]
        X->>NET: esp3dXnetwork.begin() [facultatif : WIFI ou BT]
        Note over NET: Crée networkTask sur le Cœur 0
        X-->>MAIN: return true
    end
```

### Observations clés

| Étape | Notes |
|---|---|
| `esp3d_log_init()` | Appelé dans le **constructeur** de `ESP3DX`, avant `begin()`. Le backend de journal série est actif dès la toute première ligne. |
| `board_init()` | Spécifique au BSP. Initialise le panneau d'affichage, le contrôleur tactile, le timer de tick LVGL et tout GPIO spécifique à la carte. Voir la [documentation des Board Support Packages](Board_Support_Packages.md). |
| Validation de la NVS | Si la NVS est corrompue ou si la version ne correspond pas, `ESP3DSettings::reset()` est appelé pour rétablir les valeurs d'usine avant que quoi que ce soit d'autre ne lise les paramètres. |
| `esp3dXValues.initialize()` | Toujours exécuté, quel que soit le drapeau de fonctionnalité d'affichage. Le code réseau et CNC peut appeler `set_value` / `get_value` même dans les builds sans écran. |
| `esp3dXui.begin()` | Retourne immédiatement après la création de `tft_ui_task`. L'interface s'exécute de manière indépendante sur le **cœur 1**. La tâche appelante ne se bloque que lorsqu'une mise à jour est en attente. |
| Chemin de mise à jour | Si une mise à jour est détectée, `begin()` attend que l'écran de mise à jour soit visible (`waitFirstFrameRendered`), applique la mise à jour, puis **retourne `false`**. Le système redémarre. Le chemin de démarrage normal n'est jamais exécuté. |
| `esp3dXnetwork.begin()` | Crée `networkTask`, qui initialise la pile TCP/IP (`esp_netif_init`) et démarre le WiFi ou le Bluetooth selon la configuration du build. Le WiFi et le Bluetooth sont mutuellement exclusifs (contrainte matérielle). |

---

## Résumé des drapeaux de fonctionnalités

Le comportement du point d'entrée change sensiblement selon les drapeaux de compilation définis dans `CMakeLists.txt` :

```mermaid
graph TD
    FLAGS["Options de fonctionnalités CMake"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ tâche UI, traductions,\n  mise à jour de l'écran"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ détection de la mise à jour SD et\n  application avant le démarrage normal"]
    WIFI["ESP3D_WIFI_FEATURE\n→ networkTask avec la pile TCP/IP"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ networkTask avec Bluetooth\n(mutuellement exclusif avec WiFi)"]
    SD["ESP3D_SD_CARD_FEATURE\n→ init du système de fichiers SD, détection de mise à jour"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ init/désinit de l'hôte USB OTG"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ module sonore (esp3d_sound)"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

Voir `cmake/features.cmake` pour les définitions de macros et `cmake/sanity_check.cmake` pour les règles d'exclusion mutuelle (par ex. WiFi + BT, client socket + WebUI).

**Sources de `main/CMakeLists.txt` (a14) :**

- `TFT_UI_SERVICE` avec `UI_TIER` = `SMALL` ne compile que `display/small_ui` (tableau de bord autonome des cartes 1.47", rien de l'interface du boîtier de commande) ; tout autre niveau compile l'interface complète du boîtier de commande.
- `USB_CDC_DEVICE_SERVICE` ajoute `modules/usb_cdc_device` (client USB CDC device, voir [Communication_Transports.md](Communication_Transports.md)).
- `ESP3D_LOG_BACKEND` = 5 ajoute `modules/log/usb_cdc` (voir [logging_backends.md](logging_backends.md)).

---

## Topologie des tâches FreeRTOS après le démarrage

Une fois que `begin()` s'est terminé avec succès, le système se stabilise dans la répartition de tâches suivante :

```mermaid
graph LR
    subgraph "Cœur 0"
        MAIN_TASK["tâche principale\n(app_main se termine,\nla tâche est supprimée)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(facultatif)"]
        USB_TASK["usb_lib_task\n(facultatif)"]
        CAM_TASK["tâche caméra\n(facultatif)"]
    end

    subgraph "Cœur 1"
        UI_TASK["tft_ui_task\n(gestionnaire LVGL)"]
    end

    subgraph "État partagé"
        VALUES_SYS["ESP3DValues\n(protégé par mutex)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **Contrainte critique** : LVGL est mono-thread et s'exécute exclusivement sur le **cœur 1**, à l'intérieur de `tft_ui_task`. Aucune autre tâche ne doit jamais appeler directement les API LVGL. Les données partagées sont échangées via `ESP3DValues` (observable, protégé par mutex). Voir la [documentation sur l'interface utilisateur et les écrans](UI_Framework_and_Screens.md) pour le modèle complet de threading LVGL.

---

## Détail du chemin de démarrage en cas de mise à jour

Lorsqu'une mise à jour de firmware ou de ressources est détectée sur la carte SD, la séquence de démarrage s'écarte du fonctionnement normal :

```mermaid
flowchart TD
    A["begin() démarre"] --> B[Init FS + SD]
    B --> C{SD disponible ?}
    C -- Non --> D[Ignorer la détection de mise à jour]
    C -- Oui --> E["UpdateService::detect()"]
    E --> F{Mise à jour trouvée ?}
    F -- Non --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - fonctionnement normal]

    F -- Oui --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\naffiche update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\nappliquer firmware / ressources / configuration"]
    O --> P{Succès ?}
    P -- Oui --> Q[waitUpdateCompletionRendered\n+ délai fixe]
    P -- Non --> Q
    Q --> R[Redémarrage du système]
    R --> A
```

---

## Modules liés

| Module | Relation |
|---|---|
| [Plateforme principale et infrastructure](Core_Platform_and_Infrastructure.md) | Définit `ESP3DX`, `ESP3DSettings`, `ESP3DValues`, `ESP3DCommands` et le système de journalisation initialisé au démarrage |
| [Board Support Packages](Board_Support_Packages.md) | `board_init()` appelé directement dans `begin()` — fournit l'affichage, le tactile et le tick LVGL pour chaque cible matérielle |
| [Interface utilisateur et écrans](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` démarre la tâche LVGL ; le point d'entrée conditionne le flux de mise à jour à `waitFirstFrameRendered` |
| [Intégration du firmware CNC](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` démarre la tâche du pipeline GCode après la vérification de mise à jour |
| [Réseau et services web](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` crée la tâche réseau (WiFi ou Bluetooth, exclusif au build) |
| [Stockage et configuration](Storage_and_Configuration.md) | Systèmes de fichiers Flash et SD initialisés tôt dans `begin()`, avant tout service qui lit des fichiers |
| [Pilotes des périphériques matériels](Hardware_Peripheral_Drivers.md) | Pilotes de bas niveau utilisés par `board_init()` pour l'affichage, le tactile, l'encodeur et le buzzer |
