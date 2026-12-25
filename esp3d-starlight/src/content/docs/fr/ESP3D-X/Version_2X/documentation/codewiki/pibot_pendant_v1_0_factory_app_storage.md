---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

Module de stockage de carte SD pour l'application d'usine du PiBot Pendant v1.0. Il fournit
l'interface à deux fonctions (`sdcard_mount` / `sdcard_unmount`) utilisée par l'application
d'usine pour lire le firmware et les binaires de ressources depuis une carte SD et les transférer
en flux vers des partitions de flash via la couche FAT du VFS ESP-IDF.

> **Contexte multi-cartes :** Chaque carte prise en charge possède son propre fichier `sdcard.c`
> avec la même API `sdcard_mount` / `sdcard_unmount`. Le comportement générique et la justification
> de conception communs à toutes les cartes sont documentés dans
> [factory\_sdcard.md](factory_sdcard.md). Ce document couvre les détails propres au
> PiBot Pendant v1.0 : le câblage matériel exact, l'affectation des broches, la topologie à deux
> bus et la place du module dans l'arborescence des sous-modules de l'application d'usine PiBot.

---

## Table des matières

1. [Objectif du module](#1-objectif-du-module)
2. [Position dans l'application d'usine](#2-position-dans-lapplication-dusine)
3. [Architecture et composants](#3-architecture-et-composants)
4. [API publique](#4-api-publique)
5. [Configuration matérielle](#5-configuration-matérielle)
6. [Cycle de vie du bus SPI](#6-cycle-de-vie-du-bus-spi)
7. [Machine à états de montage / démontage](#7-machine-à-états-montage--démontage)
8. [Flux de données — Opérations SD dans l'application d'usine](#8-flux-de-données--opérations-sd-dans-lapplication-dusine)
9. [Contrôle de la journalisation](#9-contrôle-de-la-journalisation)
10. [Décisions de conception et contraintes](#10-décisions-de-conception-et-contraintes)
11. [Inventaire des fichiers](#11-inventaire-des-fichiers)

---

## 1. Objectif du module

L'application d'usine du PiBot Pendant v1.0 est une application ESP-IDF minimale et autonome,
stockée dans une partition `factory` dédiée. Son rôle principal est de permettre le flashage sur le
terrain du firmware principal du boîtier de commande et du binaire des ressources de l'interface,
sans câble USB ni serveur OTA — l'opérateur copie un fichier binaire sur une carte SD et
sélectionne l'action de mise à jour correspondante dans le menu de l'application d'usine.

Ce module de stockage gère l'ensemble de la couche carte SD :

- L'initialisation du bus SPI une seule fois par mise sous tension.
- Le montage et le démontage du système de fichiers FAT à la demande.
- L'exposition d'une paire `mount` / `unmount` claire afin que le reste de l'application d'usine
  puisse ouvrir des fichiers via des appels POSIX standard sans rien connaître du SPI ou de la
  configuration du VFS.

Le module garde volontairement un périmètre étroit. Il ne lit **pas** et n'écrit **pas** de
fichiers — cette responsabilité appartient aux fonctions appelantes dans `main.c`
(`action_sd_update`, `action_sd_update_res`, `probe_sd_files`), qui utilisent des appels standard
`fopen` / `fread` / `fclose` sur le point de montage VFS `/sdcard`.

---

## 2. Position dans l'application d'usine

L'application d'usine est divisée en cinq sous-modules ciblés. Ce module de stockage est le seul
endroit qui touche au matériel de la carte SD.

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - menu, logique de flash OTA)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - framebuffer brut)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(boutons, encodeur, tactile, buzzer)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - ce module)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(scripts de flash et de polices côté hôte)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|appels de dessin gfx_*| DISPLAY
    MAIN -->|lectures bouton / encodeur / tactile| INPUT
```

Le bootloader qui décide de lancer l'application d'usine ou le firmware principal est documenté dans [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 3. Architecture et composants

### 3.1 Diagramme de dépendance des composants

```mermaid
graph LR
    subgraph "Factory App Storage Module"
        sdcard_c["sdcard.c"]
    end

    subgraph "ESP-IDF Framework"
        VFS["esp_vfs_fat<br/>FAT over VFS"]
        SDSPI["sdspi_host<br/>SPI ↔ SDMMC bridge"]
        SPIDRV["spi_common<br/>SPI bus driver"]
        SDMMC["sdmmc_cmd<br/>card info helper"]
    end

    subgraph "Board Support"
        HWCFG["hw_config.h<br/>pin + frequency constants"]
        FACTLOG["factory_log.h<br/>FACTORY_LOGD macro<br/>+ silence helper"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 Symboles internes au module

| Symbole | Type | Visibilité | Rôle |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | privé au fichier | Pointe vers le descripteur de carte monté ; `NULL` lorsque la carte est démontée |
| `spi_bus_inited` | `static bool` | privé au fichier | Protège l'initialisation unique du bus SPI |
| `sdcard_mount()` | fonction | **publique** | Initialise le bus SPI (une seule fois) et monte le volume FAT |
| `sdcard_unmount()` | fonction | **publique** | Démonte le volume FAT ; laisse le bus SPI actif |

---

## 4. API publique

Déclarée dans `boards/pibot_pendant_v1_0/Factory/main/sdcard.h`.

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**Séquence des opérations :**

1. Renvoie `ESP_OK` immédiatement si `card != NULL` — les appelants peuvent l'appeler de manière
   spéculative sans payer le coût d'un remontage.
2. Si `spi_bus_inited == false`, appelle `spi_bus_initialize(SD_SPI_HOST, …)` avec la configuration
   des broches issue de `hw_config.h` et `max_transfer_sz = 4096`. Définit
   `spi_bus_inited = true` en cas de succès.
3. Construit `sdspi_device_config_t` avec `gpio_cs = SD_CS` et `host_id = SD_SPI_HOST`.
4. Construit `sdmmc_host_t` avec `slot = SD_SPI_HOST` et `max_freq_khz = SD_FREQ_KHZ`.
5. Appelle `esp_vfs_fat_sdspi_mount()` avec une configuration de montage qui :
   - définit `format_if_mount_failed = false` — l'outil d'usine ne doit jamais effacer les données
     de l'utilisateur de manière silencieuse
   - limite les fichiers ouverts à `max_files = 4`
   - active `disk_status_check_enable = true` pour détecter le retrait de la carte entre deux
     opérations
6. En cas de succès, stocke le pointeur de carte dans `card` et, si `FACTORY_LOG_LEVEL` est
   différent de zéro, affiche les informations de la carte via `sdmmc_card_print_info`.

**Valeurs de retour :**

| Valeur | Signification |
|---|---|
| `ESP_OK` | Carte montée (ou déjà montée) |
| `ESP_ERR_*` de `spi_bus_initialize` | Échec de l'initialisation du bus SPI |
| `ESP_ERR_*` de `esp_vfs_fat_sdspi_mount` | Aucune carte insérée, carte défectueuse ou erreur VFS |

Les appelants affichent un statut d'erreur sur tout retour différent de `ESP_OK` et n'engagent pas
les E/S de fichiers. Le module ne relance pas d'essai en interne.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Si `card != NULL`, appelle `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` et définit
`card = NULL`. Le bus SPI (`SD_SPI_HOST`) n'est **pas** libéré au démontage.
Voir [§6](#6-cycle-de-vie-du-bus-spi) pour la justification.

---

## 5. Configuration matérielle

Toutes les constantes sont définies dans `boards/pibot_pendant_v1_0/Factory/main/hw_config.h`.

### Bus SPI de la carte SD (`SPI3_HOST` / VSPI)

| Constante | Valeur | Rôle |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | Périphérique ESP32 VSPI |
| `SD_MOSI` | `GPIO_NUM_23` | SPI MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI MISO |
| `SD_CLK` | `GPIO_NUM_18` | Horloge SPI |
| `SD_CS` | `GPIO_NUM_5` | Sélection de carte SD (active à l'état bas) |
| `SD_FREQ_KHZ` | `20000` | Horloge maximale de 20 MHz |
| `SD_MOUNT_POINT` | `"/sdcard"` | Préfixe de chemin VFS pour toutes les E/S de fichiers |

### Bus SPI de l'écran TFT (`SPI2_HOST` / HSPI) — pour référence

| Constante | Valeur |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

Le PiBot Pendant v1.0 relie la carte SD et l'écran TFT à **des périphériques SPI ESP32 différents**
(`SPI3_HOST` contre `SPI2_HOST`) sur **des broches GPIO différentes** — ils sont électriquement
indépendants. Cela distingue le PiBot des cartes où les deux dispositifs partagent un seul hôte
SPI. Voir [§6](#6-cycle-de-vie-du-bus-spi) pour savoir pourquoi `SPI3_HOST` reste actif après le
démontage.

---

## 6. Cycle de vie du bus SPI

```mermaid
sequenceDiagram
    participant APP as Application d'usine (main.c)
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD (VSPI)
    participant SPI2 as SPI2_HOST - TFT (HSPI)

    Note over SPI2: Initialisé par ili9341_init() au démarrage - totalement indépendant

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [premier appel uniquement]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: descripteur de carte
    STORE-->>APP: ESP_OK

    APP->>APP: fopen / fread / fclose via le VFS

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: Couche hôte VFS + SDMMC supprimée<br/>Le pilote du bus SPI3 reste actif<br/>spi_bus_inited reste true

    APP->>STORE: sdcard_mount() [second appel, p. ex. après probe_sd_files]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [ignore spi_bus_initialize]
    SPI3-->>STORE: descripteur de carte
    STORE-->>APP: ESP_OK
```

**Pourquoi le bus SPI n'est jamais libéré :**

Bien que `SPI3_HOST` et `SPI2_HOST` soient des périphériques distincts sur cette carte, appeler `spi_bus_free()` puis `spi_bus_initialize()` à chaque cycle de montage/démontage ajoute une charge inutile et risque de perturber la gestion interne des canaux DMA d'ESP-IDF. Garder `SPI3_HOST` actif signifie que les appels suivants à `sdcard_mount` omitent l'initialisation du bus et passent directement à `esp_vfs_fat_sdspi_mount`, ce qui est plus rapide et évite tout risque de corruption de l'état interne de l'IDF. L'indicateur `spi_bus_inited` garantit que `spi_bus_initialize` est appelé au plus une fois par mise sous tension, quel que soit le nombre de cycles de montage/démontage.

La même structure de code s'exécute sur des cartes où le TFT et le SD **partagent** effectivement un seul hôte SPI — sur ces cartes, libérer le bus casserait immédiatement l'affichage. L'agencement à deux bus du PiBot rend la contrainte moins critique, mais la conception conservatrice est maintenue pour la portabilité et la sécurité.

---

## 7. Machine à états montage / démontage

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : power-on\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() FAILS\n(state unchanged)

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\nmount FAILS (no card / bad card)\ncard stays NULL

    Mounted --> Mounted : sdcard_mount() called again\ncard != NULL → return ESP_OK\n(no-op)

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nSPI3 bus stays alive

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\n(skips spi_bus_initialize)
```

**Invariance clé :** `spi_bus_inited` n'est jamais remis à `false`. Une fois que le bus SPI est
actif, il le reste pendant toute la durée de la session de l'application d'usine.

---

## 8. Flux de données — Opérations SD dans l'application d'usine

Trois fonctions de `main.c` utilisent ce module. Toutes suivent le même schéma
acquisition → utilisation → libération, `sdcard_mount` et `sdcard_unmount` encadrant chaque
session d'E/S de fichiers.

```mermaid
sequenceDiagram
    participant MENU as Menu de main.c
    participant STORE as sdcard.c
    participant VFS as VFS / FAT (/sdcard)
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - appelé au démarrage et après des mises à jour échouées
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* ou NULL → définit sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* ou NULL → définit sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - action de menu « Flash firmware »
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK (bus déjà actif)
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop Blocs de 1 KiB jusqu'à EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: rename esp3dfw.bin → esp3dfw.ok  [en cas de succès]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() - action de menu « Flash UI resources »
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop Blocs de 1 KiB jusqu'à EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: rename ui_resources.bin → ui_resources.ok  [en cas de succès]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### Conventions de fichiers sur la carte SD

Les fichiers doivent être placés à la racine du système de fichiers FAT de la carte SD :

| Nom du fichier | Objectif | Renommé en cas de succès | Renommé en cas d'échec |
|---|---|---|---|
| `esp3dfw.bin` | Firmware principal du boîtier de commande (binaire OTA) | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | Image de la partition de ressources d'icônes / polices de l'interface | `ui_resources.ok` | `ui_resources.bad` |

Le renommage du fichier source après chaque opération évite un re-flash accidentel au démarrage
suivant tout en laissant une artefact de diagnostic sur la carte. L'extension `.ok` / `.bad` permet
à un opérateur de distinguer une exécution précédemment réussie d'une exécution échouée, sans avoir
besoin d'un moniteur UART.

> Pour le format binaire de `ui_resources.bin` et la manière de le générer, voir le guide
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## 9. Contrôle de la journalisation

### Macro `FACTORY_LOGD`

`sdcard.c` émet des messages de trace via `FACTORY_LOGD(TAG, ...)` avec la balise `"SDCARD"`. La
macro se développe en `ESP_LOGI` lorsque `FACTORY_LOG_LEVEL` est non nul, et en une opération nulle
sans coût dans les builds de production :

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` est défini à la compilation par `ENABLE_FACTORY_DEBUG_LOG` dans
`Factory/CMakeLists.txt`. Les erreurs bloquantes (`ESP_LOGE`) et les avertissements (`ESP_LOGW`) de
`sdcard.c` ne sont **pas** conditionnés par cette macro — ils restent actifs dans tous les builds.
L'affichage des informations de la carte (`sdmmc_card_print_info`) est en outre protégé par
`#if FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

La pile de pilotes SD/FAT d'ESP-IDF est prolixe au niveau `INFO`. Dans les builds de débogage
(`FACTORY_LOG_LEVEL = 1`), le plafond de journalisation sdkconfig est relevé à `INFO` pour toutes les
balises, ce qui fait apparaître le bavardage du sous-système SD alors que cela n'apporte aucune
valeur pour le débogage de la logique propre de l'application d'usine.
`factory_log_silence_sd_stack()` applique des remplacements dynamiques de niveau à l'exécution afin
de supprimer huit balises internes précises des pilotes :

| Balise supprimée | Couche |
|---|---|
| `sdmmc` | Couche de protocole SDMMC |
| `vfs_fat_sdmmc` | Passerelle VFS FAT ↔ SDMMC |
| `sdmmc_periph` | Initialisation du périphérique SPI |
| `sdmmc_req` | Gestionnaire de requêtes SDMMC |
| `sdmmc_common` | Fonctions utilitaires SDMMC partagées |
| `fatfs` | Bibliothèque FatFs |
| `sdspi` | Pilote hôte SPI ↔ SDMMC |
| `sd_diskio` | Couche E/S disque |

Cette fonction est appelée depuis `main.c` avant le premier appel à `sdcard_mount()`. Elle n'a aucun
effet sur la balise `"SDCARD"` utilisée par `sdcard.c` lui-même.

> Les journaux internes d'IDF émis avant `app_main()` (initialisation de la flash SPI, table des
> partitions, bannière de démarrage) ne peuvent pas être conditionnés à l'exécution. Ils sont
> supprimés séparément par `sdkconfig.prod_log`, appliqué par `cmake/targets.cmake` lorsque
> `ENABLE_FACTORY_DEBUG_LOG` est OFF.

---

## 10. Décisions de conception et contraintes

| Décision | Justification |
|---|---|
| `format_if_mount_failed = false` | Un outil d'usine ne doit jamais effacer silencieusement les données de l'utilisateur. Un échec de montage se manifeste par une erreur visible à l'écran ; la carte SD n'est jamais reformatée. |
| `max_files = 4` | L'application d'usine ouvre au plus deux fichiers à la fois. Une limite faible réduit la table interne des descripteurs de fichiers de la couche FAT, ce qui économise de la RAM sur un appareil à mémoire limitée. |
| `disk_status_check_enable = true` | Détecte le retrait de la carte entre un appel à `probe_sd_files` et un appel ultérieur à `action_sd_update`, afin que le montage échoue correctement au lieu de fonctionner sur un état obsolète. |
| `max_transfer_sz = 4096` | Correspond au tampon de lecture de 1 Kio de la boucle de flash et laisse de la marge au moteur DMA. `SPI_DMA_CH_AUTO` sélectionne le canal automatiquement. |
| `SD_FREQ_KHZ = 20000` (20 MHz) | Horloge conservatrice bien dans la plage fiable des cartes SD typiques. Des vitesses plus élevées ne sont pas nécessaires pour un flashage firmware ponctuel. |
| Bus SPI jamais libéré | Évite la surcharge de `spi_bus_free` / `spi_bus_initialize` à chaque cycle de montage/démontage et élimine tout risque de perturbation de l'état DMA interne d'IDF. Ce schéma est également sûr sur les cartes qui partagent un hôte SPI entre le TFT et le SD. Voir [§6](#6-cycle-de-vie-du-bus-spi). |
| Garde de montage réentrante (`card != NULL`) | Les appelants peuvent invoquer `sdcard_mount` sans suivre si la carte est déjà montée — utile lorsque `probe_sd_files` et `action_sd_update*` s'enchaînent. |
| Garde d'initialisation SPI unique (`spi_bus_inited`) | `spi_bus_initialize` n'est pas idempotent : l'appeler deux fois sur le même hôte renvoie une erreur. Le drapeau booléen garantit qu'il n'est appelé qu'une seule fois par mise sous tension. |

---

## 11. Inventaire des fichiers

| Fichier | Rôle |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | Implémentation du module — `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | En-tête public — déclare `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | Constantes de broches et de fréquence au niveau de la carte (groupe `SD_*`, groupe `TFT_*`) |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | Macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

### Documentation associée

| Document | Relation |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | Référence inter-cartes pour le même schéma `sdcard_mount` / `sdcard_unmount` — couvre toutes les cartes prises en charge, la justification générique de la conception et le contrat de symboles de `hw_config.h` |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | Seul appelant de `sdcard_mount` / `sdcard_unmount` ; implémente `probe_sd_files`, `action_sd_update`, `action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | Pilote d'écran ILI9341 qui possède `SPI2_HOST` ; contexte de la topologie à deux bus décrite dans §5 et §6 |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Bootloader personnalisé qui lance l'application d'usine lors d'un appui sur le bouton ; documente la séquence de sauvegarde/restauration de l'otadata |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | Outils Python côté hôte (`flash_all.py`, `flash_factory.py`) pour le flashage initial en production sans carte SD |
