---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

Pilote de stockage sur carte SD pour l'application d'usine/de récupération ESP32-S3 HMI43V3. Ce module fournit le seul point d'accès au stockage externe : il monte la carte SD via SPI, l'expose comme un chemin POSIX VFS, puis la démonte proprement après chaque opération. Toute la logique métier (détection des fichiers, écritures OTA, programmation des partitions) se trouve dans le [module principal de l'application d'usine](esp32s3_hmi43v3_factory_app_main.md) ; ce module ne gère que le cycle de vie du bus SPI et le point de montage FAT-VFS.

---

## Aperçu

Le module de stockage est un sous-système mono-fichier (`sdcard.c`) qui encapsule la pile ESP-IDF `sdspi_host` + `esp_vfs_fat` en deux opérations simples : **monter** et **démonter**.

### Caractéristiques principales

| Propriété | Valeur |
|----------|-------|
| Interface | SPI (`sdspi_host`) |
| Système de fichiers | FAT via `esp_vfs_fat` |
| Point de montage | Défini par `SD_MOUNT_POINT` dans `hw_config.h` |
| Fichiers ouverts max. | 4 |
| Formatage automatique en cas d'échec | **Désactivé** — l'application d'usine ne doit jamais reformater une carte utilisateur |
| Vérification de l'état du disque | Activée |
| Libération du bus SPI au démontage | **Non** — le bus reste actif entre les opérations (voir [Décisions de conception](#décisions-de-conception)) |
| Tâches RTOS | Aucune — toutes les opérations s'exécutent de façon synchrone dans la tâche principale d'usine |

---

## Position du module dans l'application d'usine

Ce sous-module de stockage est l'un des cinq sous-modules qui composent [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) :

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - orchestration du menu, logique OTA"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - framebuffer et pilote LCD i80"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\ntactile / boutons / encodeur / buzzer (la plupart sans effet sur cette carte)"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - montage/démontage de la carte SD SPI"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / outils de police et d'instantané"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\nvia le VFS POSIX" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> Seul `main.c` appelle ce module. Les sous-modules d'affichage et d'entrée n'ont aucune dépendance vis-à-vis du stockage.

---

## Architecture

```mermaid
graph LR
    subgraph "Factory Application (main task)"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage (sdcard.c)"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["Module State\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "ESP-IDF Drivers"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n(fopen / fread / fclose)"]
    end

    subgraph "Hardware"
        SPIBUS["SPI Bus\n(SD_SPI_HOST)"]
        SDCARD["MicroSD Card\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "fopen / fread via VFS" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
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
    factory_app_main --> sdcard_storage : appelle le montage / le démontage
    factory_app_main ..> esp_vfs_fat : utilise le VFS (fopen / fread)
```

---

## Configuration matérielle

Toutes les affectations de GPIO et les constantes de temporisation sont définies dans `hw_config.h` (en-tête spécifique à la carte, qui ne fait pas partie de ce sous-module). Ce module ne référence que les macros suivantes :

| Constante | Rôle |
|----------|------|
| `SD_MOSI` | Sortie de données SPI vers la carte SD |
| `SD_MISO` | Entrée de données SPI depuis la carte SD |
| `SD_CLK` | SPI clock |
| `SD_CS` | Sélection de la carte SD (active à l'état bas) |
| `SD_SPI_HOST` | Identifiant de l'hôte SPI ESP-IDF (p. ex. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Fréquence d'horloge SPI maximale pour l'accès à la carte SD, en kHz |
| `SD_MOUNT_POINT` | Chemin de montage VFS (p. ex. `"/sdcard"`) |

Le bus SPI est configuré avec `max_transfer_sz = 4096` octets et `SPI_DMA_CH_AUTO` pour la sélection automatique du canal DMA.

> **Contexte de la carte :** Sur le HMI43V3, l'écran RM68120 utilise un **bus parallèle i80 16 bits** — et non SPI. La carte SD est donc le seul appareil SPI du périphérique `SD_SPI_HOST`. Voir [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) pour les affectations des broches physiques.

### Paramètres de montage VFS FAT

| Paramètre | Valeur | Justification |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | Ne doit jamais reformater discrètement la carte d'un technicien |
| `max_files` | `4` | Suffisant pour le flux de travail en usine (firmware + ressources + poignée de secours) |
| `allocation_unit_size` | `0` | Utilise la taille de cluster par défaut du système de fichiers |
| `disk_status_check_enable` | `true` | Active la vérification de la présence de la carte au niveau matériel |

---

## API Reference

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monte la carte SD en tant que VFS FAT sur `SD_MOUNT_POINT`.

**Comportement :**

1. **Garde d'idempotence** — si `card != NULL`, la fonction renvoie immédiatement `ESP_OK` sans rien réinitialiser.
2. Initialise le bus SPI lors du premier appel à l'aide de `spi_bus_initialize()` avec `SPI_DMA_CH_AUTO`. Lors des appels suivants (après un démontage), l'étape d'initialisation est ignorée car `spi_bus_inited` reste à `true`.
3. Configure le périphérique SDSPI avec la broche CS et la fréquence de la carte provenant de `hw_config.h`.
4. Appelle `esp_vfs_fat_sdspi_mount()` pour enregistrer la carte dans le VFS sur `SD_MOUNT_POINT`.
5. Lorsque `FACTORY_LOG_LEVEL` est différent de zéro, affiche la géométrie de la carte via `sdmmc_card_print_info()`.

**Valeurs de retour :**

| Valeur | Signification |
|-------|---------|
| `ESP_OK` | Carte montée avec succès (ou déjà montée) |
| `ESP_ERR_*` (de `spi_bus_initialize`) | Échec de l'initialisation du bus SPI — journalisé avec `ESP_LOGE` |
| `ESP_ERR_*` (de `esp_vfs_fat_sdspi_mount`) | Échec du montage FAT (par ex. carte absente) — journalisé avec `ESP_LOGW` |

**Responsabilité de l'appelant :** la valeur de retour doit toujours être vérifiée avant toute opération d'E/S fichier sur `SD_MOUNT_POINT`.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Démonte le VFS FAT et efface la poignée de carte interne.

**Comportement :**

1. Si `card == NULL` (non montée), la fonction ne fait rien et retourne silencieusement.
2. Appelle `esp_vfs_fat_sdcard_unmount()` et définit `card = NULL`.
3. **Ne libère pas le bus SPI.** `spi_bus_inited` reste à `true`, afin que le bus déjà initialisé puisse être réutilisé lors de l'appel suivant à `sdcard_mount()` sans surcoût de réinitialisation.

---

## État statique

| Variable | Type | Rôle |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | Poignée renvoyée par `esp_vfs_fat_sdspi_mount` ; `NULL` lorsque la carte est démontée |
| `spi_bus_inited` | `bool` | Empêche la double initialisation du bus SPI au cours de cycles montage/démontage répétés |

Les deux variables sont statiques au fichier, ce qui fait du module un singleton — adapté à cette application d'usine à tâche unique.

---

## Modèle d'états

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : mise sous tension\ncard=NULL, spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : l'appelant réessaie sdcard_mount()

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : l'appelant réessaie sdcard_mount()

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : sdcard_mount() appelé à nouveau\n(renvoie ESP_OK immédiatement)

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited reste true

    BUS_READY --> MOUNTED : sdcard_mount() réessayé\n(ignore spi_bus_initialize)
```

| State | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | pointeur valide | `true` |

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
    alt already mounted (card != NULL)
        STORE-->>MAIN: ESP_OK (no-op)
    else first mount or remount after unmount
        alt SPI bus not yet initialized
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / error
            alt error
                STORE-->>MAIN: return error (ESP_LOGE)
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / error
        alt error
            STORE-->>MAIN: return error (ESP_LOGW)
        else success
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### Séquence de démontage

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: aucune action, retour silencieux
    else carte montée
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited reste true
        STORE-->>MAIN: (void)
    end
```

---

## Modes d'utilisation dans l'application usine

La carte SD n'est jamais maintenue montée de façon permanente. Chaque consommateur dans `main.c` suit le même schéma **montage → utilisation → démontage** :

```mermaid
flowchart TD
    START([User action or startup])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Mount OK?}
    USE["fopen / fread / fwrite\n(POSIX via VFS at SD_MOUNT_POINT)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Show error status on display\n(red text)"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- No --> ERR
    CHECK -- Yes --> USE
    USE --> UNMOUNT
```

### Résumé des appelants

| Appelant dans `main.c` | Moment de l'appel | Rôle de la carte SD |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | Au démarrage et après certains chemins de récupération d'erreur | Détecte la présence de `esp3dfw.bin` / `ui_resources.bin` pour activer ou griser certains éléments de menu ; démonte la carte immédiatement après l'analyse |
| `action_sd_update()` | L'utilisateur touche Confirmer (✓) sur "SD → app0" ou "SD → app1" | Lit `esp3dfw.bin` par blocs de 1 Ko via `fread`, écrit dans la partition OTA via `esp_ota_write` ; renomme en `.ok` / `.bad` une fois terminé |
| `action_sd_update_res()` | L'utilisateur touche Confirmer (✓) sur "SD → resources" | Lit `ui_resources.bin`, valide l'en-tête de build de 16 octets, écrit directement dans la partition de données `ui_resources` via `esp_partition_write` |

## Déroulement de la procédure de flashage

Ce diagramme montre comment le module de stockage participe au processus complet de mise à jour du firmware, depuis la sélection dans le menu utilisateur jusqu'au redémarrage :

```mermaid
flowchart TD
    A([L'utilisateur sélectionne la mise à jour firmware par SD]) --> B["sdcard_mount()"]
    B --> C{Montage OK ?}
    C -- Non --> D["Afficher le statut 'No SD card!'\n(sdcard_unmount est un no-op)"]
    C -- Oui --> E["fopen(esp3dfw.bin)"]
    E --> F{Fichier trouvé ?}
    F -- Non --> G["Afficher 'No esp3dfw.bin!'\nfclose\nsdcard_unmount()"]
    F -- Oui --> I["Valider la taille du fichier\npar rapport à la taille de la partition cible"]
    I --> J{Taille valide ?}
    J -- Non --> K["Afficher 'Invalid size!'\nfclose\nsdcard_unmount()"]
    J -- Oui --> L["esp_ota_begin()"]
    L --> M["Boucle : fread d'un bloc de 1 KB\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{Tous les octets écrits ?}
    N -- erreur --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Oui --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRenommer en esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Logging

| Macro | Visibilité | Utilisée pour |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | Uniquement lorsque `FACTORY_LOG_LEVEL != 0` | Progression détaillée : montage démarré, chemin monté, garde déjà monté, démunté |
| `ESP_LOGE(TAG, ...)` | Toujours | Erreurs fatales : échec de l'initialisation du bus SPI |
| `ESP_LOGW(TAG, ...)` | Toujours | Avertissements non fatals : échec du montage FAT (carte absente ou illisible) |
| `sdmmc_card_print_info(stdout, card)` | Uniquement lorsque `FACTORY_LOG_LEVEL != 0` | Affiche la géométrie de la carte (capacité, classe de vitesse, largeur de bus) lorsque le montage réussit |

### Silence de la pile SD

Au démarrage de l'application, `factory_log_silence_sd_stack()` (depuis `factory_log.h`) définit toutes les balises de journal du sous-système SD d'ESP-IDF à `ESP_LOG_NONE` :

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Cela empêche la sortie d'initialisation verbeuse de la pile SD ESP-IDF de saturer la console de l'application d'usine. Les erreurs provenant de `sdcard.c` lui-même restent toujours visibles car elles utilisent directement `ESP_LOGE` / `ESP_LOGW` — elles contournent donc le filtre par tag appliqué aux pilotes du SDK.

---

## Décisions de conception

### Bus SPI conservé après le démontage

Le bus SPI est initialisé une seule fois lors du premier appel à `sdcard_mount()` et n'est **jamais libéré**, même après `sdcard_unmount()`. Le commentaire en ligne du code source indique :

> *"Le bus SPI reste initialisé — le libérer peut interférer avec le SPI du TFT. Le bus sera réutilisé au montage suivant."*

**Note spécifique à la carte :** sur le HMI43V3, l'affichage RM68120 utilise un **bus parallèle i80** (et non le SPI), il n'y a donc aucun périphérique TFT en concurrence sur `SD_SPI_HOST`. Le commentaire en ligne provient du modèle commun d'application d'usine partagé par toutes les cartes de la collection BSP (sur des cartes comme `esp32s3_bzm_tft35_gt911`, l'affichage ST7796 partage bien le périphérique SPI — voir [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)). Sur cette carte, conserver le bus reste la bonne approche car :

1. Cela évite la surcharge de `spi_bus_initialize()` à chaque cycle de montage/démontage (appelé plusieurs fois au cours d'une seule session d'usine).
2. Cela maintient un schéma de code cohérent et prévisible sur toutes les cartes, sans branches `#ifdef` spécifiques à une carte dans ce fichier de modèle partagé.

### Pas de formatage automatique

`format_if_mount_failed = false` garantit que l'application d'usine ne détruit jamais par accident le contenu de la carte SD. La carte est généralement celle d'un technicien et peut contenir des binaires firmware pour plusieurs variantes de cartes.

### Montage / démontage à la demande

La carte SD n'est montée que pendant la durée de chaque opération individuelle, puis immédiatement démontée. Cela permet de :

- maintenir la couche FAT inactive pendant les rendus intensifs en affichage (les redessins du menu d'usine sont pilotés par le DMA i80, sans rapport avec la SD) ;
- éviter de laisser la carte dans un état incohérent si la carte électronique perd l'alimentation en cours d'opération ;
- permettre au chemin VFS de refléter proprement la présence de la carte : les appelants qui reçoivent une erreur de montage savent que la carte est absente, au lieu de le découvrir en pleine lecture.

### Garde de montage idempotente

Le test `card != NULL` au début de `sdcard_mount()` rend la fonction sûre à appeler plusieurs fois sans réinitialiser deux fois la couche FAT. `probe_sd_files()` est appelée au démarrage et après certains chemins de récupération d'erreur — les appelants n'ont pas besoin de suivre eux-mêmes l'état du montage.

---

## Modules liés

| Module | Relation |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Seul appelant — invoque `sdcard_mount()` / `sdcard_unmount()` et effectue toutes les E/S de fichiers POSIX via le VFS (`probe_sd_files`, `action_sd_update`, `action_sd_update_res`) |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | Utilise le bus parallèle i80 (et non le SPI) ; aucune dépendance à l'exécution vis-à-vis du bus SPI de ce module |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Aucune dépendance directe ; les événements tactiles dans `main.c` déclenchent indirectement des opérations SD |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Scripts de flashage côté hôte utilisés pour programmer initialement les binaires présents sur la SD ; aucune dépendance à l'exécution |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Fournit `hw_config.h` avec les macros de brochage et de fréquence `SD_*` utilisées ici |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | Module parent — contexte complet de l'application d'usine, y compris la disposition des partitions, l'interaction avec le bootloader, la conception de l'affichage i80 et le flux OTA |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | Module analogue sur le boîtier de commande PiBot (même schéma SPI-FAT ; cette carte possède un buzzer, un encodeur et des boutons physiques) |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Frère le plus proche — même modèle d'implémentation ; l'affichage partage le bus SPI, ce qui explique pourquoi le commentaire sur le bus conservé fait référence au SPI du TFT |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Module analogue sur la carte d'affichage RGB 7 pouces |
