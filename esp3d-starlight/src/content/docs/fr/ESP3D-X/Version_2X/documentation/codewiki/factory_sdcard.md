---
title: "Module de carte SD d'usine (`factory_sdcard`)"
---

# Module de carte SD d'usine (`factory_sdcard`)

Le module `factory_sdcard` fournit les opérations de montage et de démontage de la carte SD pour l'application Factory. Il constitue la seule couche d'accès au stockage utilisée lors des mises à jour du firmware en mode usine — l'application d'usine monte la carte, lit les fichiers binaires qu'elle contient (firmware, ressources de l'interface), les programme dans les partitions appropriées, puis les démonte une fois terminé.

Chaque carte prise en charge fournit son propre fichier `sdcard.c`, mais toutes les implémentations sont **fonctionnellement identiques** : accès SPI via `esp_vfs_fat` d'ESP-IDF, avec les numéros de broches propres à chaque carte injectés par `hw_config.h`.

---

## Table des matières

1. [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
2. [Position du module dans l'application Factory](#position-du-module-dans-lapplication-dusine)
3. [Cartes prises en charge](#cartes-prises-en-charge)
4. [API publique](#api-publique)
5. [État interne](#état-interne)
6. [Déroulement du montage](#flux-du-processus-de-montage)
7. [Conception du partage du bus SPI](#conception-du-partage-du-bus-spi)
8. [Référence de configuration (`hw_config.h`)](#référence-de-configuration-hw_configh)
9. [Journalisation](#logging)
10. [Dépendances](#dependencies)
11. [Modules associés](#modules-liés)

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph "Application Factory"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "Pile ESP-IDF"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Matériel"
        SPI_HW[Bus SPI<br/>MOSI / MISO / CLK]
        CS[Broche CS]
        SD_CARD[Carte SD<br/>Système de fichiers FAT]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## Position du module dans l'application d'usine

L'application d'usine fonctionne comme une application ESP-IDF autonome (distincte du firmware principal du boîtier de commande). `factory_sdcard` se situe au bas de la pile d'appels de stockage — elle n'a aucune connaissance des fichiers lus ; cette responsabilité appartient à [`factory_update_actions`](factory_app.md).

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[Flash partitions via esp_ota_*]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT e.g. /sdcard"| F
```

`factory_sdcard` est appelé par `factory_update_actions` pour trois opérations :

| Fonction appelante | Appel à `factory_sdcard` |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → analyse des fichiers → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → transfert du binaire du firmware → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → transfert du binaire des ressources → `sdcard_unmount()` |

---

## Cartes prises en charge

Toutes les cartes listées ci-dessous utilisent la même implémentation de `sdcard_mount` / `sdcard_unmount`. L'affectation des broches diffère et est entièrement contrôlée par le fichier `hw_config.h` de chaque carte.

| Carte | Chemin du fichier |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## API publique

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monte la carte SD sur le VFS FAT au point de montage `SD_MOUNT_POINT`.

**Comportement :**
- **Idempotent** : renvoie `ESP_OK` immédiatement si la carte est déjà montée (`card != NULL`).
- Initialise le bus SPI uniquement lors du premier appel (protégé par `spi_bus_inited`).
- Monte la carte à l'aide de `esp_vfs_fat_sdspi_mount()` avec `format_if_mount_failed = false` — la carte n'est **jamais reformatée** par l'application d'usine.
- Active la vérification de l'état du disque (`disk_status_check_enable = true`).
- Autorise jusqu'à 4 fichiers ouverts simultanément.
- Affiche les informations de la carte sur stdout lorsque `FACTORY_LOG_LEVEL` est différent de zéro.

**Valeurs renvoyées :**

| Valeur | Signification |
|---|---|
| `ESP_OK` | Carte montée avec succès (ou déjà montée) |
| `ESP_ERR_*` (from `spi_bus_initialize`) | Échec de l'initialisation du bus SPI |
| `ESP_ERR_*` (from `esp_vfs_fat_sdspi_mount`) | Échec du montage (carte absente, erreur de format, etc.) |

Les appelants peuvent appeler `sdcard_mount()` plusieurs fois sans risque — les appels répétés sont sans effet.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Démonte la carte SD du VFS. Le périphérique du bus SPI est volontairement **laissé initialisé** après le démontage (voir [Conception du partage du bus SPI](#conception-du-partage-du-bus-spi)).

**Comportement :**
- Sans effet si `card == NULL` (non montée actuellement).
- Appelle `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`.
- Réinitialise `card` à `NULL`.
- N'appelle **pas** `spi_bus_free()`.

---

## État interne

Le module utilise deux variables statiques de portée fichier, ce qui rend l'implémentation non réentrante (acceptable — l'application d'usine est mono-tâche) :

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : mise sous tension

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() OK
    BusInit --> Unmounted : spi_bus_initialize() FAIL

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - no-op]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - no-op]

    note right of Mounted
        spi_bus_inited reste vrai
        même après le démontage
    end note
```

---

## Flux du processus de montage

```mermaid
flowchart TD
    A([sdcard_mount called]) --> B{card != NULL?}
    B -- Yes --> C([return ESP_OK\nalready mounted])
    B -- No --> D{spi_bus_inited?}

    D -- No --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- No --> G([return ret\nSPI init failed])
    F -- Yes --> H[spi_bus_inited = true]

    D -- Yes --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- No --> K([return ret\nMount failed])
    J -- Yes --> L{FACTORY_LOG_LEVEL != 0?}
    L -- Yes --> M[sdmmc_card_print_info stdout]
    L -- No --> N
    M --> N([return ESP_OK])
```

---

## Conception du partage du bus SPI

De nombreuses cartes partagent le même bus SPI entre le pilote d'affichage TFT et la carte SD. L'application d'usine initialise l'affichage avant même d'accéder à la carte SD.

**Contrainte essentielle** : appeler `spi_bus_free()` après le démontage de la carte SD détruirait le bus SPI partagé, ce qui provoquerait un dysfonctionnement du pilote d'affichage lors de tout redessin ultérieur (barres de progression, écrans de résultat, etc.).

**Solution** : `sdcard_unmount()` n'appelle jamais `spi_bus_free()`. L'indicateur `spi_bus_inited` garantit que le bus n'est initialisé qu'une seule fois par cycle d'alimentation. Le bus reste actif pendant toute la durée de vie de l'application d'usine.

```mermaid
sequenceDiagram
    participant App as Application Factory (main)
    participant LCD as Pilote LCD (SPI)
    participant SDCard as factory_sdcard
    participant SPI as Matériel du bus SPI

    App->>LCD: lcd_init() - acquiert le bus SPI
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [premier appel uniquement]
    SDCard-->>App: ESP_OK

    App->>SDCard: [lit les fichiers du firmware via le VFS FAT]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() volontairement NON appelé
    SDCard-->>App: terminé

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: LCD toujours fonctionnel - bus intact
```

> **Note** : Cette conception est spécifique au contexte de l'application d'usine. Le firmware principal du boîtier de commande gère le partage de la carte SD au moyen d'un mécanisme d'arbitrage différent — voir [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Référence de configuration (`hw_config.h`)

Chaque carte fournit un `hw_config.h` définissant les constantes utilisées par `sdcard.c`. Tous les symboles suivants doivent être présents :

| Symbole | Type | Description |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | SPI MOSI GPIO number |
| `SD_MISO` | `int` / `gpio_num_t` | SPI MISO GPIO number |
| `SD_CLK` | `int` / `gpio_num_t` | Numéro de GPIO de l'horloge SPI |
| `SD_CS` | `int` / `gpio_num_t` | Numéro de GPIO de sélection de la carte SD |
| `SD_SPI_HOST` | `spi_host_device_t` | SPI peripheral (e.g., `SPI2_HOST`, `SPI3_HOST`) |
| `SD_FREQ_KHZ` | `int` | Fréquence maximale de l'horloge SPI en kHz (par ex. `4000`) |
| `SD_MOUNT_POINT` | `const char *` | Chaîne de chemin de montage VFS (par ex. `"/sdcard"`) |

Voici les **seules** différences spécifiques à la carte — le corps de `sdcard.c` est totalement indépendant de la carte.

---

## Logging

| Macro / appel | Actif quand | Objectif |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | Messages de débogage : tentative de montage, succès, confirmation de démontage. Mis en silence dans les builds de production par `factory_log_silence_sd_stack`. |
| `ESP_LOGE(TAG, ...)` | Toujours | Erreur bloquante : échec de l'init du bus SPI — toujours visible quel que soit `FACTORY_LOG_LEVEL`. |
| `ESP_LOGW(TAG, ...)` | Toujours | Avertissement : échec de montage (carte absente, erreur de système de fichiers, etc.). |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | Affiche la capacité de la carte, la classe de vitesse et le CID en cas de montage réussi. |

Voir [`factory_logging`](factory_app.md) pour savoir comment `FACTORY_LOGD` et `factory_log_silence_sd_stack` sont définis et comment ils suppriment la sortie verbeuse de la pile SD ESP-IDF pendant le fonctionnement normal de l'application factory.

---

## Dependencies

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "Board Layer"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "Factory App"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**API ESP-IDF utilisées :**

| API | En-tête | Rôle |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | Initialise le périphérique du bus SPI (une fois par cycle d'alimentation) |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | Initialise la configuration du slot SD SPI avec les valeurs par défaut sûres |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | Initialise la configuration de l'hôte SDSPI avec les valeurs par défaut sûres |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | Monte le système de fichiers FAT via SPI dans le VFS |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | Démonte proprement le système de fichiers FAT du VFS |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | Affiche les informations de la carte sur stdout (builds de débogage uniquement) |

## Modules liés

| Module | Relation |
|---|---|
| [`factory_update_actions`](factory_app.md) | **Appelant principal** — encapsule chaque opération de flash basée sur la SD avec `sdcard_mount()` / `sdcard_unmount()` |
| [`factory_logging`](factory_app.md) | Fournit la macro `FACTORY_LOGD` et `factory_log_silence_sd_stack` utilisées à l'intérieur de `sdcard.c` |
| [`factory_lcd_drivers`](factory_app.md) | Partage le bus SPI sur de nombreuses cartes — la raison pour laquelle `spi_bus_free()` n'est jamais appelé au démontage |
| [`factory_core`](factory_app.md) | Point d'entrée de plus haut niveau de l'application factory ; pilote le cycle de vie global montage → flash → démontage |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | Abstraction du bus SPI/I2C du firmware principal — **non utilisée** par l'application factory ; la factory gère le SPI directement |
| [`filesystem` (firmware principal)](Core_Platform_and_Infrastructure.md) | Abstraction SD du firmware principal (`esp3d_sd.h`, `esp_sd_spi.cpp`) — chemin de code et cycle de vie différents ; voir [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) pour les détails de coexistence |
