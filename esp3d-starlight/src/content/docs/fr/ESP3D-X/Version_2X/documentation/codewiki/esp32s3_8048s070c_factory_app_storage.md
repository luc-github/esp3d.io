---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## Introduction

Le module `esp32s3_8048s070c_factory_app_storage` est la couche de stockage sur carte SD de l'application de récupération Factory sur la carte **ESP32-S3 8048S070C** (panneau capacitif tactile de 7,0 pouces, 800×480). Il encapsule le VFS FAT d'ESP-IDF au-dessus de SDSPI dans une API minimale à deux fonctions — `sdcard_mount` / `sdcard_unmount` — que la logique principale de l'application factory appelle chaque fois qu'elle doit lire un binaire de firmware ou une image de ressources UI depuis une carte SD.

Ce module a volontairement un périmètre étroit. Il ne gère que la configuration du bus SPI, le cycle de vie du handle de carte et l'enregistrement dans le VFS. Les E/S de fichiers, le flashage OTA et le rapport de progression sont exclusivement assurés par le module parent [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).

---

## Position du module dans l'application Factory

L'application factory est structurée en cinq sous-modules frères sous le module parent `esp32s3_8048s070c_factory_app`. Le module de stockage est le seul concerné par le stockage de masse persistant :

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>(main.c - orchestration, OTA, menu)"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>(gfx.c - framebuffer, primitives de dessin)"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>(boutons, encodeur, tactile, buzzer)"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>(sdcard.c - montage/démontage SPI SD) ◀ module actuel"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>(flash_all.py, flash_factory.py, …)"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

La couche BSP utilisée par le firmware **principal** (tâche LVGL, tactile, vidage de l'affichage) se trouve dans le module frère [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) ; ce code n'est **pas** actif pendant l'exécution de l'application factory.

---

## Fichiers source

| Fichier | Rôle |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | Implémentation — init du bus SPI, montage VFS FAT, cycle de vie du handle de carte |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | En-tête public — déclare `sdcard_mount()` et `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | Constantes de broches et de bus utilisées par `sdcard.c` |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | Macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

---

## Configuration matérielle

Toutes les constantes liées à la SD sont définies dans `hw_config.h` et utilisées à la compilation par `sdcard.c`. Aucune sélection de broches à l'exécution n'est effectuée.

### Affectation des broches SPI

| Signal | GPIO | Direction |
|---|---|---|
| `SD_MOSI` | GPIO 11 | Hôte → Carte |
| `SD_MISO` | GPIO 13 | Carte → Hôte |
| `SD_CLK`  | GPIO 12 | Horloge |
| `SD_CS`   | GPIO 10 | Chip Select (actif à l'état bas) |

### Constantes de bus et de montage

| Constante | Valeur | Description |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | Identifiant du périphérique SPI d'ESP-IDF |
| `SD_FREQ_KHZ` | `20000` (20 MHz) | Horloge SPI maximale pour les transferts SD |
| `SD_MOUNT_POINT` | `"/sdcard"` | Chemin de montage VFS pour l'accès aux fichiers POSIX |

> **Note sur le partage du bus SPI :** Le bus SPI (`SPI2_HOST`) est exclusivement dédié à la carte SD dans l'application factory. Le panneau de 7 pouces utilise une **interface RGB parallèle 16 bits** (pilote EK9716), et non SPI — il n'y a donc aucun conflit de bus entre l'affichage et la carte SD sur cette carte. Voir [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) pour la configuration du bus parallèle EK9716.

---

## Architecture : couches et dépendances

```mermaid
graph TD
    MAIN["App principale d'usine\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["État statique\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["Pilotes ESP-IDF"]
        SDSPI["driver/sdspi_host\n(protocole SPI↔SD)"]
        SPIDRV["driver/spi_common\n(bus SPI2_HOST)"]
        VFS["esp_vfs_fat\n(FAT sur SD → VFS POSIX)"]
        SDMMC["sdmmc_cmd\n(infos carte / sdmmc_card_t)"]
    end

    HW["Matériel de la carte SD\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\nConstantes de broche + fréquence"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|"constantes de compilation"| SDAPI
```

---

## Référence de l'API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monte la carte SD sur le chemin VFS `/sdcard` via SPI.

**Comportement :**
- Si la carte est déjà montée (`card != NULL`), retourne `ESP_OK` immédiatement — idempotent, peut être appelé plusieurs fois sans risque.
- Si le bus SPI (`SPI2_HOST`) n'a pas encore été initialisé pour cette session, appelle `spi_bus_initialize()` avec les constantes de broches de `hw_config.h` et positionne le drapeau interne `spi_bus_inited`.
- Configure le slot de périphérique SDSPI avec `SD_CS` et `SD_SPI_HOST`.
- Configure l'hôte avec `SD_FREQ_KHZ` (20 MHz max).
- Monte via `esp_vfs_fat_sdspi_mount()` avec :
  - `format_if_mount_failed = false` — l'application factory ne formate jamais une carte SD.
  - `max_files = 4` — limite conservatrice ; un seul fichier est ouvert à la fois pendant les opérations de flashage.
  - `disk_status_check_enable = true` — active la détection de présence de la carte.
- En cas de succès, journalise les informations de la carte (uniquement lorsque `FACTORY_LOG_LEVEL` est défini).

**Retour :** `ESP_OK` en cas de succès, ou le code `esp_err_t` de l'appel ESP-IDF en échec.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Démonte la carte SD du VFS.

**Comportement :**
- Appelle `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` et met le handle `card` à `NULL`.
- **Ne désinitialise PAS le bus SPI.** Le handle du bus est volontairement conservé entre les cycles de montage/démontage afin d'éviter toute interférence avec d'autres périphériques SPI. Voir [Décisions de conception](#décisions-de-conception) ci-dessous.

---

## État interne

Le module utilise deux variables de portée fichier (statiques) :

| Variable | Type | Valeur initiale | Description |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | Handle de la carte SD montée. `NULL` = non montée. |
| `spi_bus_inited` | `bool` | `false` | Indique si `spi_bus_initialize()` a déjà été appelé. Empêche une réinitialisation lors des appels de montage suivants. |

---

## Flux de données : séquence de montage et d'opération sur fichier

Ce diagramme montre le flux complet, depuis une action du menu de l'application factory, à travers ce module, jusqu'au matériel de la carte SD, puis jusqu'au chemin d'écriture OTA :

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>(programme principal de l'appli d'usine)
    participant SD as sdcard.c<br/>(ce module)
    participant SPIDRV as Pilote SPI<br/>(SPI2_HOST)
    participant VFS as ESP-IDF VFS FAT
    participant CARD as Carte SD matériel

    Note over MAIN: L'utilisateur sélectionne 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt carte déjà montée
        SD-->>MAIN: ESP_OK (retour immédiat)
    else premier montage
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: Initialisation SPI + séquence CMD0/CMD8/ACMD41
        CARD-->>VFS: Carte prête
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop Lecture de blocs de 1 Ko
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: Lecture SPI
        CARD-->>VFS: données
        VFS-->>MAIN: octets lus
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: terminé
    SD->>SD: card = NULL
    Note over SD: Bus SPI conservé actif (spi_bus_inited=true)
    SD-->>MAIN: (void)
```

---

## Machine à états

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Mise sous tension / réinitialisation

    Uninitialized --> BusReady : spi_bus_initialize() OK\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() ÉCHEC\n(retourne une erreur à l'appelant)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\n(card != NULL)
    BusReady --> BusReady : ÉCHEC du montage\n(card reste NULL, retourne une erreur)

    Mounted --> Mounted : sdcard_mount() appelé à nouveau\n(idempotent, retourne ESP_OK)
    Mounted --> BusReady : sdcard_unmount()\n(card = NULL, le bus reste actif)

    note right of BusReady
        Bus SPI initialisé mais
        aucune carte enregistrée auprès du VFS.
        Un nouveau montage ignore l'init du bus.
    end note

    note right of Mounted
        /sdcard accessible via
        les appels POSIX standard
        (fopen, fread, rename, remove).
    end note
```

---

## Intégration : comment le main de l'application Factory utilise ce module

Le main de l'application factory (`main.c`) appelle ce module dans trois contextes distincts :

### 1. Sonde de démarrage (`probe_sd_files`)

Appelé une fois au démarrage pour détecter les fichiers de mise à jour présents sur la carte SD. Le résultat détermine le code couleur des entrées de menu (vert = firmware disponible, cyan = ressources disponibles) :

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. Flashage du firmware (`action_sd_update`)

Monte la carte, ouvre `esp3dfw.bin`, le transmet par blocs de 1 Ko via `esp_ota_write`, puis le démonte. En cas de succès, le fichier source est renommé en `esp3dfw.ok` ; en cas d'échec, en `esp3dfw.bad` :

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. Flashage des ressources UI (`action_sd_update_res`)

Monte la carte, valide l'en-tête de build de `ui_resources.bin` (magic `"ESP3"` de 4 octets + tag de variante de 12 caractères), efface la partition flash `ui_resources`, puis écrit l'image directement. Le fichier est renommé en `ui_resources.ok` ou `ui_resources.bad` une fois l'opération terminée :

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### Convention de nommage des fichiers SD

| Nom du fichier sur la carte SD | Rôle |
|---|---|
| `esp3dfw.bin` | Image de firmware à flasher (entrée) |
| `esp3dfw.ok` | Renommé après un flashage de firmware réussi |
| `esp3dfw.bad` | Renommé après un flashage de firmware échoué |
| `ui_resources.bin` | Image de ressources UI à flasher (entrée) |
| `ui_resources.ok` | Renommé après un flashage des ressources réussi |
| `ui_resources.bad` | Renommé après un flashage des ressources échoué |

---

## Journalisation

Le module utilise deux mécanismes de journalisation :

| Macro / Fonction | Source | Actif quand |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0` (à la compilation) |
| `ESP_LOGE(TAG, ...)` | ESP-IDF `esp_log.h` | Toujours (les erreurs ne sont jamais supprimées) |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

Au démarrage de `app_main()`, `factory_log_silence_sd_stack()` place tous les tags de log ESP-IDF liés à la SD (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) à `ESP_LOG_NONE`. Cela empêche la pile SD d'ESP-IDF de saturer la console UART pendant le fonctionnement normal du menu de récupération. Les erreurs provenant de ce module remontent quand même, car `ESP_LOGE` contourne la suppression par tag au niveau de sévérité `ERROR`.

---

## Décisions de conception

### Le bus SPI n'est jamais désinitialisé

`sdcard_unmount()` omet volontairement un appel à `spi_bus_free()`. Le commentaire dans la source indique :
> *« Keep SPI bus initialized — freeing it can interfere with TFT SPI. The bus will be reused on next mount. »*

Sur cette carte précise, le TFT utilise un bus RGB parallèle 16 bits (et non SPI), donc le risque de conflit est plus faible que sur les cartes à panneau SPI. Cependant, le choix délibéré de ne pas libérer le bus est maintenu pour deux raisons :
1. **Cohérence** entre toutes les cartes de la famille BSP — le même schéma de `sdcard.c` apparaît dans `pibot_pendant_v1_0`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, et d'autres.
2. **Sécurité** — des variantes de carte futures ou des périphériques SPI supplémentaires ne pourraient pas être perturbés de façon accidentelle par une libération du bus.

L'avantage concret est que les cycles répétés `mount → unmount → mount` (par exemple, sonde au démarrage, puis flashage plus tard) évitent la surcharge liée à un nouvel appel de `spi_bus_initialize()`.

### `format_if_mount_failed = false`

L'application d'usine ne doit jamais formater silencieusement la carte SD de l'opérateur. Si le montage échoue (carte absente, format incorrect, corruption du système de fichiers), une erreur est renvoyée à l'appelant et affichée à l'écran. L'opérateur doit préparer la carte SD en externe.

### `max_files = 4`

Limite prudente. Un seul fichier est ouvert à la fois lors des opérations d'usine. La marge protège contre une allocation interne inattendue de descripteurs de fichiers par ESP-IDF.

### Montage idempotent

`sdcard_mount()` vérifie `card != NULL` avant de faire quoi que ce soit. Cela permet aux appelants d'appeler le montage sans condition et sans suivi d'état, et rend l'API sûre lors d'un futur refactoring qui pourrait appeler le montage depuis plusieurs chemins de code.

---

## Équivalent inter-cartes

Un schéma de module de stockage **identique** est utilisé par d'autres cartes de cette famille BSP. Le module frère dans `pibot_pendant_v1_0` est documenté dans [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md). Les seules différences entre les cartes sont les constantes de brochage dans le `hw_config.h` de chaque carte et l'identifiant de l'hôte SPI — la logique de `sdcard.c` elle-même est fonctionnellement identique sur toutes les cartes.

---

## Documentation associée

| Document | Pertinence |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | Orchestrateur principal — appelle `sdcard_mount`/`sdcard_unmount`, gère la logique OTA et d'écriture des partitions |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | Couche GFX — affiche les barres de progression de flashage pendant les opérations de mise à jour SD |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | Couche d'entrée — fournit les événements bouton/encodeur/tactile qui déclenchent les actions SD |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | Scripts de flashage côté PC pour la programmation initiale d'usine |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Couche BSP — utilisée uniquement par le firmware principal, inactive pendant l'application d'usine |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Équivalent sur la carte PiBot Pendant (même schéma, brochage différent) |
| `docs/Factory/` | Vue d'ensemble de l'architecture de l'application d'usine et du bootloader |
| `docs/ui_resources/development.md` | Format binaire de la partition `ui_resources` validé pendant `action_sd_update_res` |
