---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

Pilote de stockage carte SD pour l'application d'usine de restauration ESP32-S3 BZM TFT3.5" GT911. Ce module fournit le seul point d'accès au stockage externe utilisé par l'application d'usine pour monter la carte SD via SPI, lire depuis celle-ci les fichiers binaires de firmware et de ressources d'interface, puis la démonter proprement après chaque opération.

---

## Aperçu

Le module de stockage est un sous-système en un seul fichier (`sdcard.c`) qui encapsule la pile `sdspi_host` + `esp_vfs_fat` de l'ESP-IDF en deux opérations simples : **monter** et **démonter**. Il est volontairement minimal — toute la logique métier (détection des fichiers, écritures OTA, flashage des partitions) réside dans le module principal de l'application d'usine. Ce module ne gère que le cycle de vie du bus SPI et le point de montage FAT-VFS.

### Caractéristiques principales

| Propriété | Valeur |
|---|---|
| Interface | SPI (`sdspi_host`) |
| Système de fichiers | FAT via `esp_vfs_fat` |
| Point de montage | Défini par `SD_MOUNT_POINT` dans `hw_config.h` |
| Nombre maximum de fichiers ouverts | 4 |
| Formatage automatique en cas d'échec | Désactivé |
| Vérification de l'état du disque | Activée |
| Libération du bus SPI au démontage | **Non** — le bus est conservé pour ne pas gêner l'affichage TFT |

---

## Architecture

Le module de stockage se situe dans la couche de l'application d'usine, un niveau sous la logique d'orchestration principale et un niveau au-dessus des pilotes SPI / FAT de l'ESP-IDF.

```mermaid
graph TD
    subgraph Factory_Application ["Application d'usine - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n(orchestrateur de l'application)"]
        STORAGE["sdcard.c\n← ce module →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n(affichage)"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n(entrées)"]
    end

    subgraph ESP_IDF_Drivers ["Pilotes ESP-IDF"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX VFS\n(fopen / fread / fclose)"]
    end

    SD_HW["Carte SD\n(SPI)"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\nvia VFS"| VFS
```

### Position du module dans la hiérarchie de la carte

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init, LVGL, tactile)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"BSP d'exécution normale\n(binaire séparé)"| FACTORY
```

---

## Relations entre les composants

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : lit la configuration des broches
    sdcard_storage --> esp_vfs_fat : monte le système de fichiers FAT
    sdcard_storage --> sdspi_host : initialise le bus SPI
    factory_app_main --> sdcard_storage : appelle mount / unmount
    factory_app_main ..> esp_vfs_fat : utilise le VFS (fopen/fread)
```

---

## Référence de l'API

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monte la carte SD en `SD_MOUNT_POINT` via SPI.

**Comportement :**

1. Renvoie `ESP_OK` immédiatement si elle est déjà montée — garde idempotente via `card != NULL`.
2. Initialise le bus SPI (`spi_bus_initialize`) une seule fois — protégé par `spi_bus_inited` ; les appels suivants ignorent cette étape.
3. Configure le périphérique SDSPI avec `SD_CS` et `SD_SPI_HOST`.
4. Monte via `esp_vfs_fat_sdspi_mount` avec la politique suivante :
   - `format_if_mount_failed = false` — ne formate jamais la carte de façon destructive
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. Affiche les informations de la carte sur `stdout` lorsque `FACTORY_LOG_LEVEL` est différent de zéro.

**Renvoie :** `ESP_OK` en cas de succès, ou la première erreur `esp_err_t` provenant soit de l'initialisation du bus SPI, soit du montage FAT.

**Gestion des erreurs :** Les erreurs sont journalisées avec `ESP_LOGE` (toujours visibles). Les appelants vérifient la valeur de retour et affichent des messages d'état à l'utilisateur via le module d'affichage.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Démonte la carte SD et libère la couche FAT, mais **conserve délibérément le bus SPI**.

**Comportement :**

1. Aucune action si `card == NULL`.
2. Appelle `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` et remet `card = NULL`.
3. N'appelle **pas** `spi_bus_free` — c'est volontaire afin d'éviter tout conflit avec le pilote d'affichage TFT ST7796 qui partage ou dépend du même état du périphérique SPI. Le bus reste disponible pour être réutilisé lors du prochain appel à `sdcard_mount`.

---

## État statique

| Variable | Type | Rôle |
|---|---|---|
| `card` | `sdmmc_card_t *` | Poignée renvoyée par `esp_vfs_fat_sdspi_mount` ; `NULL` lorsque la carte est démontée |
| `spi_bus_inited` | `bool` | Empêche la double initialisation du bus SPI au cours de cycles montage/démontage répétés |

Les deux variables sont statiques au fichier, ce qui fait de l'ensemble du module un singleton — approprié pour cette application d'usine à tâche unique.

---

## Flux de données

### Séquence de montage

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt déjà montée (card != NULL)
        STORE-->>MAIN: ESP_OK (aucune action)
    else première montage / remontage après démontage
        alt bus SPI pas encore initialisé
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / erreur
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / erreur
        STORE-->>MAIN: ESP_OK / erreur
    end
```

### Séquence de démontage

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited reste vrai\nle bus SPI reste actif
    end
    STORE-->>MAIN: (void)
```

---

## Modes d'utilisation dans l'application d'usine

La carte SD n'est jamais laissée montée en permanence. Chaque consommateur dans `main.c` suit le même schéma **monter → utiliser → démonter** :

```mermaid
flowchart TD
    START([Action de l'utilisateur / démarrage])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Montage OK ?}
    USE["fopen / fread / fwrite\n(POSIX via VFS)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Afficher l'erreur sur l'affichage\nCouleur ROUGE"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- Non --> ERR
    CHECK -- Oui --> USE
    USE --> UNMOUNT
```

### Résumé des appelants

| Appelant dans `main.c` | Quand il est invoqué | Rôle |
|---|---|---|
| `probe_sd_files()` | Au démarrage et après toute opération de flashage échouée | Détecte la présence de `esp3dfw.bin` / `ui_resources.bin` pour activer ou griser les éléments de menu |
| `action_sd_update()` | L'utilisateur sélectionne "SD → app0" ou "SD → app1" | Lit `esp3dfw.bin` et l'écrit dans la partition OTA cible par blocs de 1 Ko via `esp_ota_write` ; appelle `sdcard_unmount` après le succès comme après l'échec |
| `action_sd_update_res()` | L'utilisateur sélectionne "SD → resources" | Lit `ui_resources.bin` et l'écrit directement dans la partition de données `ui_resources` via `esp_partition_write` ; valide l'en-tête de build de 16 octets avant le flashage |

---

## Déroulement d'une opération de flashage

Ce diagramme montre comment le module de stockage participe au processus complet de mise à jour du firmware :

```mermaid
flowchart TD
    A([L'utilisateur sélectionne une mise à jour SD]) --> B["sdcard_mount()"]
    B --> C{Montage OK ?}
    C -- Non --> D["Afficher l'état 'No SD card!'"]
    C -- Oui --> E["fopen(esp3dfw.bin)"]
    E --> F{Fichier trouvé ?}
    F -- Non --> G["Afficher l'état 'No esp3dfw.bin!'"]
    G --> H["sdcard_unmount()"]
    F -- Oui --> I["Valider la taille du fichier\npar rapport à la taille de la partition"]
    I --> J{Taille valide ?}
    J -- Non --> K["Afficher l'état 'Invalid size!'\nsdcard_unmount()"]
    J -- Oui --> L["esp_ota_begin()"]
    L --> M["Boucle : fread d'un bloc de 1 Ko\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{Tous les octets écrits ?}
    N -- erreur --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Oui --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRenommer en esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Journalisation

La journalisation dans ce module suit la convention de l'application d'usine :

| Macro | Visibilité | Utilisée pour |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | Uniquement lorsque `FACTORY_LOG_LEVEL != 0` | Progression détaillée : montage démarré, chemin monté, démontage |
| `ESP_LOGE(TAG, ...)` | Toujours | Erreurs fatales : échec d'initialisation du bus SPI, échec de montage |
| `ESP_LOGW(TAG, ...)` | Toujours | Avertissements non fatals : échec de montage (carte absente) |

### Silencement de la pile SD

Au démarrage de l'application, `factory_log_silence_sd_stack()` (provenant de `factory_log.h`) place toutes les étiquettes de journal du sous-système SD de l'ESP-IDF à `ESP_LOG_NONE` :

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Cela empêche la sortie d'initialisation détaillée de la pile SD de l'ESP-IDF de polluer la console de l'application d'usine. Les erreurs provenant de `sdcard.c` lui-même sont toujours émises car elles utilisent directement `ESP_LOGE` / `ESP_LOGW` — elles ne sont pas supprimées par le filtre par étiquette appliqué aux pilotes du SDK.

---

## Décisions de conception

### Bus SPI conservé après le démontage

Le bus SPI initialisé pour la carte SD n'est jamais libéré, même après `sdcard_unmount`. Cela est documenté directement dans le code source :

> *« Laisser le bus SPI initialisé — le libérer peut interférer avec le SPI du TFT. Le bus sera réutilisé lors du prochain montage. »*

Le pilote d'affichage ST7796 (`st7796.c`) de la même application d'usine utilise également le SPI. Appeler `spi_bus_free` entre deux accès à la carte SD risque de perturber le périphérique d'affichage. Conserver le bus est le compromis correct dans ce contexte contraint d'application d'usine à tâche unique, où il n'existe aucune couche d'arbitrage des ressources externes.

### Pas de formatage automatique

`format_if_mount_failed = false` garantit que l'application d'usine ne détruit jamais accidentellement le contenu de la carte SD. C'est essentiel : la carte SD est généralement celle d'un technicien et peut contenir plusieurs binaires de firmware pour différentes cartes.

### Montage / démontage à la demande

La carte SD n'est montée que pendant la durée de chaque opération, puis immédiatement démontée. Cela maintient la couche FAT inactive pendant les rendus intensifs en affichage et évite de laisser la carte dans un état incohérent si la carte électronique perd l'alimentation en cours d'opération.

### Garde de montage idempotente

Le test `card != NULL` au début de `sdcard_mount` rend la fonction sûre à appeler plusieurs fois sans réinitialiser deux fois la couche FAT. C'est important car `probe_sd_files` est appelée à la fois au démarrage et après certains chemins de récupération d'erreur — les appelants n'ont pas besoin de suivre eux-mêmes l'état du montage.

---

## Configuration matérielle

Toutes les affectations de broches et les paramètres du bus sont centralisés dans `hw_config.h`. Le module de stockage lit les constantes suivantes :

| Constante | Rôle |
|---|---|
| `SD_MOSI` | Sortie de données SPI vers la carte SD |
| `SD_MISO` | Entrée de données SPI depuis la carte SD |
| `SD_CLK` | Horloge SPI |
| `SD_CS` | Sélection de carte de la SD (active à l'état bas) |
| `SD_SPI_HOST` | Identifiant de l'hôte SPI de l'ESP-IDF (par ex. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Fréquence d'horloge SPI maximale pour l'accès à la SD |
| `SD_MOUNT_POINT` | Chemin de montage VFS (par ex. `"/sdcard"`) |

Le bus SPI est configuré avec `max_transfer_sz = 4096` octets et `SPI_DMA_CH_AUTO` pour la sélection automatique du canal DMA.

---

## Modules associés

| Module | Relation |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | Consommateur direct — appelle `sdcard_mount` / `sdcard_unmount` et effectue toutes les E/S de fichiers POSIX via le VFS |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Partage le périphérique SPI (ST7796) ; la conception volontaire de conservation du bus SPI existe à cause de cette co-dépendance |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Aucune dépendance directe ; les événements d'entrée déclenchent indirectement les opérations SD via `main.c` |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Scripts de flashage côté hôte utilisés pour programmer initialement les binaires basés sur la SD ; aucune dépendance d'exécution vis-à-vis de ce module |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | Package de support de la carte pour le firmware en fonctionnement normal ; non actif pendant l'exécution de l'application d'usine |

Pour le module de stockage analogue sur les cartes partageant le même modèle d'application d'usine, voir :
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

Pour le contexte plus large de l'application d'usine (disposition des partitions, interaction avec le bootloader, flux OTA), voir [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md).
