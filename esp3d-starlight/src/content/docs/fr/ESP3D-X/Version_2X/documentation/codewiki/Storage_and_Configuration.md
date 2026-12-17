---
title: "Module de stockage et de configuration"
---

# Module de stockage et de configuration

## Objectif

Le module `Storage_&_Configuration` (`main/modules/`) fournit un accès unifié et sûr en mémoire à tous les stockages persistants et aux données de configuration du boîtier de commande ESP32. Il masque les systèmes de fichiers de la flash interne et de la carte SD derrière une seule API de type POSIX, gère toutes les opérations de mise à jour de firmware et de ressources provenant de la carte SD au démarrage, analyse les fichiers de configuration au format INI et gère l'interrogation facultative du matériel de capteurs. Tous les autres modules qui lisent ou écrivent des fichiers — gestionnaires HTTP, hôte GCode, écran de mise à jour, service de traduction — passent par cette couche.

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph Consumers
        HTTP[Gestionnaires HTTP]
        CMD[Commandes ESP\n720 / 740 / 780]
        GH[Hôte GCode]
        UI[Écrans de fichiers CNC]
        TRANS[Service de traduction]
        MACRO[Gestionnaire de macros]
    end

    subgraph Storage_Configuration["Stockage & Configuration"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n(routeur de chemins)\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Backend Flash"]
            FLH["flashFs · ESP3DFlash\nmontage : /fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["Backend SD (ESP3D_SD_CARD_FEATURE)"]
            SDDRV["sd · ESP3DSd\nmontage : /sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n(dormant - aucun SKU actif)"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## Détail des sous-modules

### 1. Système de fichiers — routeur de chemins à trois niveaux

```mermaid
graph LR
    path([argument path]) --> pfx{Préfixe ?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(flash interne)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(carte SD)"]
    pfx -->|"/"| ROOT["racine virtuelle\nrépertorie fs/ et sd/"]
    pfx -->|autre| ERR["NULL / false"]
```

**Niveau 1 — Routeur** (`esp3d_globalfs.h`) : inspecte le préfixe du chemin et transmet la requête au backend approprié. Expose une API unifiée de type POSIX (`open`, `close`, `exists`, `remove`, `rename`, `opendir`, `readdir`, `stat`, `getSpaceInfo`).

**Niveau 2 — Backends** :
- `ESP3DFlash` (`esp3d_flash.h`) : flash interne, point de montage `/fs`, étiquette de partition `flashfs`. Utilise un compteur d'imbrication `uint16_t` pour le contrôle d'accès.
- `ESP3DSd` (`esp3d_sd.h`) : carte SD, point de montage `/sd`. Utilise un `pthread_mutex_t` + un compteur de surveillance pour un accès concurrent et de longue durée sécurisé.

**Niveau 3 — Implémentations** (sélectionnées à la compilation, une par support) :
- Flash : `esp_flash_fatFs.cpp` (`ESP3D_FATFS_FEATURE`) ou `esp_flash_littleFs.cpp` (`ESP3D_LITTLEFS_FEATURE`)
- SD : `esp_sd_spi.cpp` (`SD_INTERFACE_TYPE=0`) ou `esp_sd_sdio.cpp` (`SD_INTERFACE_TYPE=1`)

---

### 2. Service de mise à jour

S'exécute **une seule fois au démarrage**, avant le lancement de LVGL. Il détecte et exécute une mise à jour provenant de la carte SD par cycle de démarrage, selon un ordre de priorité :

```mermaid
flowchart LR
    P1["① firmware\nesp3dfw.bin\n→ partition OTA"]
    P2["② config\nesp3dcnf.ini\n→ NVS"]
    P3["③ ressources\nui_resources.bin\n→ partition ui_resources"]
    P4["④ couleurs_theme\nesp3dtheme.ini\n→ partition ui_resources"]
    P5["⑤ paquets_langue\n/ui_*.lng\n→ partition ui_resources"]
    P6["⑥ correctifs_ressources\n/esp3dres/*.bin|*.fnt\n→ partition ui_resources"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

Après chaque mise à jour, le fichier source est renommé en `.ok` (succès, avec les secrets brouillés pour la configuration) ou en `.bad` (échec), puis l'appareil redémarre. La progression est transmise à l'écran de mise à jour LVGL via `ESP3DValues`.

---

### 3. Fichier de configuration — analyseur INI

`ESP3DConfigFile` (`esp3d_config_file.h`) est un analyseur INI léger qui fonctionne entièrement avec des tampons de pile de taille fixe (aucune allocation sur le tas). Il est utilisé par :

| Appelant | Fichier | Action |
|---|---|---|
| Service de mise à jour | `/sd/esp3dcnf.ini` | Analyse de tous les réglages → NVS ; révocation avec les secrets masqués |
| Service de traduction | `/fs/*.lng` | Analyse des paires clé/valeur de langue |
| UIManager | `/sd/esp3dtheme.ini` | Analyse des remplacements de jetons de thème |
| Gestionnaire de macros | `/fs/macros.ini` | Analyse de la liste de macros GCode stockée |

Deux modes : **analyse complète avec rappel** (`processingFunction_t`) ou **recherche d'une clé unique** (`processFile(section, key, buf, size)`). `revokeFile()` remplace de manière atomique le fichier original par une copie assainie qui masque les clés protégées (mots de passe, jetons, codes PIN).

---

### 4. Capteurs (dormants)

`ESP3DSensor` (`esp3d_sensor.h`) gère l'interrogation périodique d'un capteur matériel sélectionné à la compilation — DHT11/22, BMP280/BME280 ou ADC analogique. Les résultats sont normalisés dans `ESP3DSensorData` et exposés via la commande `[ESP210]` et mDNS. **Aucune carte n'active actuellement `SENSOR_SERVICE`** ; il s'agit d'une base réservée pour de futurs SKU.

---

## Carte des dépendances

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n(NVS)"]
    RES["esp3d_resources\n(partition ui_resources)"]
    VAL["ESP3DValues\n(observables)"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["Écran de mise à jour\n(LVGL)"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

---

## Référence des composants principaux

| Composant | Fichier | Description |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | Façade de routage des chemins — point d'entrée préféré pour tous les appelants |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | Pilote du système de fichiers de la flash interne |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | Pilote du système de fichiers de la carte SD avec surveillance et mutex |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | Structure de configuration des broches et de l'interface SD au niveau de la carte |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | Orchestrateur de mise à jour SD au démarrage |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | Analyseur de fichiers au format INI et révocateur |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | Façade d'interrogation des capteurs (dormante) |

## Documentation associée

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — Protocole du bus SD partagé (transfert de propriété ESP32 ↔ MCU)
- `docs/guides/esp32_memory_constraints.md` — Budget mémoire tas ; règles d'allocation SD/flash
- `docs/guides/ui_resources_guide.md` — Format de la partition de ressources UI validé par le service de mise à jour
- `docs/ui_resources/development.md` — Format binaire, structure de partition et mécanisme de patch
- `main/core/includes/esp3d_settings.h` — Réglages NVS lus par le service de mise à jour et le module de capteurs
- `main/modules/values/esp3d_values.h` — Système d'observables utilisé pour remonter la progression de la mise à jour à LVGL

## Modules associés

- [sensors](sensors.md)


## Documents de conception (dépôt)

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
