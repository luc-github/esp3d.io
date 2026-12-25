---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

Point d'entrée de l'application de récupération d'usine et logique d'orchestration pour la carte **ESP32S3-ZX3D50CE02S-USRC-4832** (480×320, ST7796 via Intel 8080). Ce module implémente le menu de récupération complet : mise en route du matériel, restauration de la sauvegarde OTA, menu navigable au tactile, flashage du firmware depuis la carte SD, flashage des ressources de l'interface utilisateur et capture facultative d'une image d'écran.

---

## Table des matières

1. [Rôle et périmètre du module](#1-rôle-et-périmètre-du-module)
2. [Contexte de la carte](#2-contexte-de-la-carte)
3. [Vue d'ensemble de l'architecture](#3-vue-densemble-de-larchitecture)
4. [Décomposition du module](#4-décomposition-du-module)
5. [Séquence d'initialisation matérielle](#5-séquence-dinitialisation-du-matériel)
6. [Mécanisme de restauration de la sauvegarde OTA](#6-mécanisme-de-restauration-de-la-sauvegarde-ota)
7. [Système de menu](#7-système-de-menu)
8. [Opérations de flash](#8-opérations-de-flash)
9. [Disposition de l'affichage](#9-mise-en-page-de-laffichage)
10. [Boutons virtuels et système tactile](#10-boutons-virtuels-et-système-tactile)
11. [Système de capture d'écran](#11-système-de-captures-décran)
12. [Système de journalisation](#12-système-de-journalisation)
13. [Constantes clés et configuration](#13-constantes-et-configuration-principales)
14. [Flux de données](#14-flux-de-données)
15. [Modules associés](#15-modules-associés)

---

## 1. Rôle et périmètre du module

Ce module est l'**orchestrateur de premier niveau** de l'application de récupération d'usine pour la carte ZX3D50CE02S-USRC-4832. Il s'exécute depuis la partition OTA `factory` de l'ESP32-S3 et y accède exclusivement via la commande logicielle `[ESP444]FACTORY` émise par le firmware principal du boîtier de commande — **et non** par l'appui maintenu sur un bouton physique au démarrage (la carte ne possède aucun bouton physique).

**Ce que ce module gère :**

| Responsabilité | Fonction |
|---|---|
| Point d'entrée de l'application | `app_main()` |
| Orchestration de l'initialisation matérielle | Initialisation ordonnée de l'écran → rétroéclairage → gfx → boutons → encodeur → tactile → buzzer |
| Restauration de la sauvegarde OTA | `restore_otadata_from_backup()` |
| Rendu et navigation du menu | `draw_menu()`, `menu_move()`, `menu_select()` |
| Commutation de la partition de démarrage | `boot_partition()`, `action_boot_partition()` |
| Flashage OTA du firmware depuis la SD | `action_sd_update()` |
| Flashage des ressources de l'interface depuis la SD | `action_sd_update_res()` |
| Distribution des entrées (tactile + physique) | `dispatch_button()`, `touch_hint_hit_test()` |
| Rendu de la progression et du résultat | `draw_progress()`, `draw_result()` |
| Capture d'écran (facultative) | `snapshot_take()`, `snapshot_check()` |

**Ce que ce module ne gère PAS** (délégué aux modules voisins) :

- Pilote d'écran bas niveau et primitives de dessin au pixel → voir [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- Pilotes des boutons, de l'encodeur, du tactile et du buzzer → voir [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- Montage/démontage de la carte SD → voir [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- Outils de flashage et de déploiement en usine → voir [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. Contexte de la carte

| Propriété | Valeur |
|---|---|
| SoC | ESP32-S3 |
| Identifiant de la carte | ESP32S3-ZX3D50CE02S-USRC-4832 |
| Écran | 480×320, contrôleur ST7796 via bus parallèle Intel 8080 (I80) |
| Pilote d'écran | `st7796_i80` (voir [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) |
| Contrôleur tactile | Capacitif (partage le GPIO RESET avec l'écran) |
| Boutons physiques | **Aucun** — tous en `GPIO_NUM_NC` |
| Encodeur physique | **Aucun** — `GPIO_NUM_NC` |
| Buzzer | **Aucun** — `GPIO_NUM_NC` |
| Extenseur d'E/S | **Aucun** (contrairement à esp32s3\_hmi43v3 qui utilise un TCA9554) |
| Rétroéclairage | GPIO simple actif haut (`TFT_LED`) |
| Bootloader personnalisé | **Aucun** — aucun mécanisme de déclenchement physique n'existe |
| Chemin d'accès à l'usine | Logiciel uniquement : commande `[ESP444]FACTORY` du firmware principal |

L'absence d'entrées physiques est la principale différence de conception par rapport à des cartes comme `pibot_pendant_v1_0` ou `esp32s3_hmi43v3`. Toute l'interaction utilisateur se fait via les **indices de boutons virtuels** affichés en bas de l'écran tactile.

---

## 3. Vue d'ensemble de l'architecture

```mermaid
graph TB
    subgraph "Firmware principal (application du boîtier de commande)"
        ESP444["Commande [ESP444]FACTORY"]
    end

    subgraph "Partition de récupération d'usine"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "Mise en route du matériel"
        DisplayInit["st7796_i80_init()\n(réinitialise aussi le tactile)"]
        BacklightGPIO["gpio_config / gpio_set_level\n(TFT_LED, actif haut)"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "Logique de récupération (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["Construction de menu_items[]"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["Boucle d'événements principale"]
    end

    subgraph "Sources d'entrée utilisateur"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "Actions"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nFlash via l'API OTA"]
        ResFlash["action_sd_update_res()\nÉcriture directe de la partition"]
    end

    subgraph "Modules voisins"
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\nbuttons/encoder/touch/buzzer"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|"définit la partition de démarrage sur factory\nsauvegarde otadata"| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"appels gfx_*()"| DisplayMod
    AppMain -.->|"buttons_*, touch_*, encoder_*"| InputMod
    AppMain -.->|"sdcard_mount/unmount"| StorageMod
```

---

## 4. Décomposition du module

Le module `esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` est constitué d'exactement deux fichiers source :

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\nAll recovery logic\nUI draw, OTA, SD flash"]
        FactoryLog["factory_log.h\nConditional debug logging\nSD stack silencing"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — Groupes fonctionnels

```mermaid
graph TB
    subgraph "Groupes fonctionnels de main.c"
        G1["Sauvegarde/restauration OTA\nrestore_otadata_from_backup()"]
        G2["Utilitaires de partition\nboot_partition()\nget_active_ota_label()"]
        G3["Sondage SD\nprobe_sd_files()"]
        G4["Système de menu\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["Dessin de l'interface\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["Icônes d'indices de boutons\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["Navigation tactile\ntouch_hint_hit_test()"]
        G8["Actions\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["Distribution des entrées\ndispatch_button()\nexecute_selected_action()"]
        G10["Capture d'écran (facultative)\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["Point d'entrée\napp_main()"]
        G12["Barre d'état\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — Porte de journalisation à la compilation

| Symbole | Comportement |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | Se développe en `ESP_LOGI` si `FACTORY_LOG_LEVEL != 0`, sinon en `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | Défini par `ENABLE_FACTORY_DEBUG_LOG` dans `Factory/CMakeLists.txt` ; par défaut `0` (silencieux) |
| `factory_log_silence_sd_stack()` | Appelle `esp_log_level_set()` sur 8 tags de pilotes SD/FAT pour supprimer les messages d'exécution |

`ESP_LOGW` et `ESP_LOGE` restent toujours actifs quel que soit `FACTORY_LOG_LEVEL`.

---

## 5. Séquence d'initialisation du matériel

L'ordre d'initialisation dans `app_main()` est **strictement contraint** par les lignes matérielles partagées :

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as Backlight GPIO
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: CRITICAL: Display RESET GPIO is physically<br/>shared with touch controller RESET.<br/>st7796_i80_init() issues the panel reset<br/>pulse that also brings touch out of reset.
    Display-->>App: ESP_OK or abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: Active-high, no IO expander,<br/>no PWM on this board

    App->>GFX: gfx_init()
    Note over GFX: Frame buffer and font setup

    App->>Btn: buttons_init()
    Note over Btn: No-op - BUTTON_n_PIN all NC

    App->>Enc: encoder_init()
    Note over Enc: No-op - ENCODER_n_PIN all NC

    App->>Touch: touch_init()
    Note over Touch: Must run AFTER st7796_i80_init().<br/>touch.c rst_pin is NC.

    App->>Buzz: buzzer_init()
    Note over Buzz: No-op - BUZZER_PIN is NC
```

> **Contrainte critique :** sur cette carte, `touch_init()` doit toujours être appelé après `st7796_i80_init()`. L'écran et le contrôleur tactile partagent le même GPIO `TFT_RST_PIN`. Si `touch_init()` tentait de basculer la ligne de réinitialisation de façon indépendante avant l'initialisation de l'écran, cela pourrait corrompre l'état du panneau. C'est différent des cartes avec un extenseur d'E/S (par ex., `esp32s3_hmi43v3` utilisant un TCA9554) où les lignes peuvent être contrôlées indépendamment.

---

## 6. Mécanisme de restauration de la sauvegarde OTA

### Objectif

Le firmware principal du boîtier de commande écrit une sauvegarde des métadonnées OTA de l'ESP32 (partition `otadata`) dans un secteur de flash réservé **avant** de basculer la partition de démarrage sur `factory`. Cela garantit que si l'appareil s'éteint pendant la récupération, un démarrage ultérieur cible toujours la bonne partition du firmware principal (`app0`) au lieu de reboucler indéfiniment vers factory.

### Disposition de la flash

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### Déroulement de la restauration

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55?}
    LogNoBackup["FACTORY_LOGD: Aucune sauvegarde trouvée\nreturn false"]
    ReadEntries["Lire entry1[32] et entry2[32]\ndepuis OTADATA_BACKUP_OFFSET"]
    CheckEmpty{Les deux entrées\nsont toutes à 0xFF ?}
    LogEmpty["ESP_LOGW: sauvegarde vide\ngoto clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{entry1 non vide ?}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{entry2 non vide ?}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n(empêche une re-restauration au prochain démarrage)"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|Non| LogNoBackup
    CheckMagic -->|Oui| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|Oui| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|Non| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|Oui| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|Non| WriteEntry2
    WriteEntry2 -->|Oui| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|Non| ClearBackup
    ClearBackup --> ReturnTrue
```

### Contraintes importantes

| Contrainte | Détail |
|---|---|
| Alignement de `OTADATA_BACKUP_OFFSET` | Doit être aligné sur 4 Ko |
| Plage de `OTADATA_BACKUP_OFFSET` | Après la fin du bootloader, avant la table de partitions à `0xC000` |
| Aucun chevauchement de partition | La première partition (NVS) commence à `0xD000` |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | Requis dans le `sdkconfig` de l'app factory — les adresses situées sous la première partition sont écrites directement. L'application factory est un outil de récupération privilégié ; c'est intentionnel. |
| Doit correspondre au firmware principal | Les valeurs `OTADATA_BACKUP_OFFSET` et `BACKUP_MAGIC` **doivent être identiques** à la fois dans `main.c` et dans le `esp444.cpp` du firmware principal. |

---

## 7. Système de menu

### Éléments du menu

Les éléments du menu sont construits dynamiquement au démarrage en fonction des partitions détectées et de la structure statique `menu_item_t` :

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| Condition | Éléments ajoutés |
|---|---|
| Toujours | `"Boot app0"` (MENU_ACTION_BOOT_APP0) |
| `has_app1 == true` | `"Boot app1"` (MENU_ACTION_BOOT_APP1) |
| Toujours | `"SD -> app0"` (MENU_ACTION_SD_UPDATE_APP0) |
| `has_app1 == true` | `"SD -> app1"` (MENU_ACTION_SD_UPDATE_APP1) |
| Toujours | `"SD -> resources"` (MENU_ACTION_SD_UPDATE_RES) |

`has_app1` est détecté avec `esp_partition_find_first(APP, ANY, "app1")` au démarrage. Sur cette variante de carte, seule `app0` est livrée par défaut.

### État du menu

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### Logique de navigation

```mermaid
flowchart LR
    subgraph "Navigation (menu_move)"
        MoveUp["menu_move(-1)\ndirection = -1"]
        MoveDown["menu_move(+1)\ndirection = +1"]
        CalcTarget["target = selected + direction"]
        WrapTop{target < 0?}
        WrapBot{target >= count?}
        SetBottom["target = count - 1"]
        SetTop["target = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|Oui| SetBottom
    WrapTop -->|Non| WrapBot
    WrapBot -->|Oui| SetTop
    WrapBot -->|Non| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

`menu_select()` appelle en plus `clear_status()` si un message d'état est affiché, puis ne redessine que les deux éléments de menu concernés (ancienne et nouvelle sélection) plutôt que l'écran entier.

---

## 8. Opérations de flash

### 8.1 Flash du firmware (`action_sd_update`)

Flash `esp3dfw.bin` depuis la carte SD vers une partition OTA cible à l'aide de l'API OTA ESP-IDF.

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Find target partition by label
    Part-->>Main: update_part or NULL → show_status error

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK or → show_status error

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file or NULL → show_status error

    Main->>Main: Validate fw_size (>0, ≤partition size)

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop 1 KB chunks until fw_size written
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len bytes
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: draw_progress(percent) on change
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: rename esp3dfw.bin → esp3dfw.ok (or .bad)
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) then esp_restart() or draw_menu()
```

**Gestion des erreurs :** si une étape échoue, `esp_ota_abort()` est appelé, le fichier est renommé en `.bad` et le menu de récupération est redessiné. La taille du tas est journalisée avant et après le montage de la carte SD afin d'aider au diagnostic des échecs d'allocation sur les builds contraints.

### 8.2 Flashage des ressources (`action_sd_update_res`)

Flashe `ui_resources.bin` depuis la carte SD vers la partition `ui_resources` à l'aide d'une écriture directe de la partition (et non de l'API OTA, puisqu'il s'agit d'une partition de données).

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + write
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Trouver la partition de données "ui_resources"
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: Lit les 16 premiers octets pour vérifier l'en-tête de build :<br/>magie 'ESP3' + chaîne de variante de 12 caractères.<br/>Journalise la variante pour détecter les divergences.

    Main->>Main: Valider res_size (>0, ≤ taille de la partition)
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Blocs de 1 Ko jusqu'à l'écriture de res_size
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: draw_progress(percent) en cas de changement
    end

    Main->>Main: renommer ui_resources.bin → .ok ou .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: esp_restart() en cas de succès, ou draw_menu() en cas d'échec
```

**Vérification de l'en-tête de compilation :** Les 16 premiers octets de `ui_resources.bin` contiennent `"ESP3"` + une chaîne de 12 caractères indiquant la variante (générée par `generate_resources.py`). Cette information est journalisée afin de détecter tôt les incompatibilités de carte/transport — le flash n'est pas bloqué en cas d'incompatibilité, seul un avertissement est journalisé.

### Convention de nommage des fichiers

| Étape | Nom du fichier firmware | Nom du fichier de ressources |
|---|---|---|
| Avant le flash | `esp3dfw.bin` | `ui_resources.bin` |
| Après succès | `esp3dfw.ok` | `ui_resources.ok` |
| Après échec | `esp3dfw.bad` | `ui_resources.bad` |

Cela évite de re-flasher un binaire défectueux lors des accès suivants si le renommage réussit avant le redémarrage.

---

## 9. Mise en page de l'affichage

L'interface de récupération utilise **font8×16** (et non font12×24) car le canevas de 480 px est plus étroit que celui des cartes qui utilisent la police plus large (p. ex. `esp32s3_hmi43v3` à 800 px). La hauteur de 320 px offre plus de place verticale que sur certaines autres cartes (p. ex. `esp32s3_4827s043c` à 272 px), ce qui laisse une marge supplémentaire avec les mêmes constantes de mise en page.

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### Constantes de mise en page

| Constante | Valeur | Description |
|---|---|---|
| `MENU_START_Y` | 94 | Y du premier élément de menu |
| `MENU_ITEM_H` | 34 | Hauteur par élément de menu (y compris l'espacement) |
| `MENU_PAD_X` | 20 | Marge gauche/droite des éléments de menu |
| `FONT_WIDTH` | 8 | Largeur en pixels d'un caractère |
| `FONT_HEIGHT` | 16 | Hauteur en pixels d'un caractère |
| `BTN_CIRCLE_R` | 22 | Rayon des cercles des boutons virtuels |
| `BTN_HINT_H` | 53 | Hauteur totale de la barre d'indication des boutons (2×22+9) |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y de la ligne d'état/pied de page |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y du séparateur supérieur de la barre d'indication |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Centre Y de tous les cercles d'indication |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | Centre X : bouton haut |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | Centre X : bouton bas |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | Centre X : bouton OK |

### Palette de couleurs

| Constante | Valeurs RGB | Usage |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | Remplissage de la boîte de sélection |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | Texte de l'élément sélectionné |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | Icônes des boutons haut/bas |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | Icône du bouton OK/sélection |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | Flash de retour lors d'un appui tactile |

---

## 10. Boutons virtuels et système tactile

Comme la carte ne possède pas de boutons physiques, la seule saisie réelle est l'écran tactile capacitif. L'application de récupération affiche trois **indices de boutons virtuels** en bas de l'écran et leur associe les coordonnées tactiles.

### Correspondance des boutons virtuels

| Bouton virtuel | Icône | Action | Centre du cercle X |
|---|---|---|---|
| `BTN_1` | ↑ Flèche vers le haut | `menu_move(-1)` | 140 (`SCREEN_WIDTH/2 - 100`) |
| `BTN_2` | ↓ Flèche vers le bas | `menu_move(+1)` | 240 (`SCREEN_WIDTH/2`) |
| `BTN_3` | ✓ Coche | `execute_selected_action()` | 340 (`SCREEN_WIDTH/2 + 100`) |

### Test de détection tactile

Le test de détection utilise les **milieux de colonne entre les centres des boutons**, et non les tiers de l'écran, car les icônes sont regroupées autour du centre de l'écran. Utiliser les tiers de l'écran attribuerait BTN_1 et BTN_3 aux mauvaises colonnes.

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1 (up)"]
    RetBtn2["return BTN_2 (down)"]
    RetBtn3["return BTN_3 (OK)"]

    Touch --> CheckY
    CheckY -->|Yes| ReturnNone
    CheckY -->|No| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|Yes| RetBtn1
    CheckX1 -->|No| CheckX2
    CheckX2 -->|Yes| RetBtn2
    CheckX2 -->|No| RetBtn3
```

### Traitement des événements tactiles (boucle principale)

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|Oui| HitTest
    WasPressed -->|Non| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|Oui| PressFeedback
    ValidBtn -->|Non| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

La détection de front `touch_was_pressed` (`pressed && !was_pressed`) empêche les déclenchements répétés provoqués par un doigt maintenu. Le flash violet (`BTN_PRESSED_COLOR`) et le délai de 80 ms fournissent un retour visuel équivalent à un retour haptique avant l'exécution de l'action.

### Primitives de dessin d'icônes

Toutes les primitives d'icônes sont construites uniquement à partir de segments `gfx_hline()` (aucune prise en charge de lignes diagonales n'est requise) :

| Fonction | Icône | Géométrie |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | Contour de cercle | Algorithme du point milieu, symétrie à 8 directions |
| `draw_up_arrow(cx,cy,color)` | ↑ Flèche | Tête de 7 lignes + fût de 10 lignes ; tient dans r=22 |
| `draw_down_arrow(cx,cy,color)` | ↓ Flèche | Fût de 10 lignes + tête de 7 lignes ; tient dans r=22 |
| `draw_check_mark(cx,cy,color)` | ✓ Coche | Épaisseur de 4 px, deux bras avec une ligne de jonction |

Chaque cercle de bouton est dessiné deux fois (rayons `r` et `r-1`) afin d'obtenir un contour plus marqué, sans remplissage.

---

## 11. Système de captures d'écran

Le système de captures d'écran est **compilé conditionnellement** via `#ifdef ENABLE_SNAPSHOT`. Lorsqu'il est activé, appuyer sur GPIO0 (le bouton BOOT de l'ESP32-S3 sur l'empreinte du devkit) capture l'état actuel de l'écran dans un fichier `.raw` de la carte SD. Il s'agit principalement d'une aide au développement et à la documentation.

```mermaid
flowchart TD
    Check["snapshot_check()\nappelé à chaque itération de la boucle principale\net à chaque jalon clé du flash"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{toujours enfoncé ?}
    Take["snapshot_take()"]
    WaitRelease["Attente du relâchement de GPIO0\n+ rebond de 50 ms"]
    Return["return (aucune capture)"]

    Check --> GPIO0
    GPIO0 -->|Non| Return
    GPIO0 -->|Oui| Debounce
    Debounce --> Recheck
    Recheck -->|Non| Return
    Recheck -->|Oui| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### Séquence de capture d'instantané

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as Full screen redraw

    Snap->>SD: sdcard_mount()
    Snap->>Snap: snap_find_next_number() on first call\n(scans /sdcard/snap000.raw .. snap999.raw)
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: All subsequent gfx_* calls<br/>write pixels to both display and file
    Snap->>Draw: draw_menu() - or - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### Variables d'état de la capture

| Variable | Rôle |
|---|---|
| `s_snap_in_flash` | `true` pendant le flash OTA/des ressources ; la capture redessine l'écran de progression du flash au lieu du menu |
| `s_flash_last_percent` | Dernier pourcentage de progression ; passé à `draw_progress()` lors du redessin pendant une capture de flash |
| `s_snapshot_count` | Incrémenté de façon monotone après chaque capture ; initialisé à la première capture en parcourant les fichiers existants |

`snapshot_check()` est également appelée à ces points de contrôle stratégiques du flash : après `draw_flashing_screen()`, à chaque mise à jour du pourcentage de progression et après `draw_result()`.

---

## 12. Système de journalisation

### Conception de `factory_log.h`

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n(option Factory/CMakeLists.txt)"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n(définition à la compilation :\n0=silencieux, 1=actif)"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ ESP_LOGI si niveau≠0\n→ do {} while(0) si niveau=0"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ esp_log_level_set() × 8 balises\n→ ESP_LOG_NONE à l'exécution"]

    ENABLE_FLAG -->|"ON → =1"| LOG_LEVEL
    ENABLE_FLAG -->|"OFF → =0"| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### Balises de la pile SD mises en silence à l'exécution

`factory_log_silence_sd_stack()` (premier appel dans `app_main`) définit ces balises à `ESP_LOG_NONE` :

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

Elles sont mises en silence car :
- **Versions de production (niveau 0) :** `sdkconfig.prod_log` les supprime déjà, mais la mise en silence à l'exécution garantit l'exactitude si la référence sdkconfig venait à être modifiée.
- **Versions de débogage (niveau 1) :** la limite de `sdkconfig` est relevée à `INFO` pour tout, ce qui rend la pile SD prolixe et masque la logique propre de l'application d'usine.

Les journaux de démarrage internes d'ESP-IDF émis avant `app_main()` sont traités séparément via `sdkconfig.prod_log`, et non par ce mécanisme d'exécution.

---

## 13. Constantes et configuration principales

### Constantes de la disposition de la flash

| Constante | Valeur | Notes |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse otadata standard de l'ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Octets par entrée OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **Doit correspondre à `esp444.cpp` dans le firmware principal** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage en octets dans le secteur de sauvegarde pour le mot magique |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle ; **doit correspondre au firmware principal** |

### Chemins de fichiers SD

| Constante | Chemin | Description |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binaire du firmware principal |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Cible de renommage en cas de succès |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Cible de renommage en cas d'échec |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binaire des ressources de l'interface |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Cible de renommage en cas de succès |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Cible de renommage en cas d'échec |

### Tampon de flash

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

Un tampon statique de 1 Ko évite la fragmentation du tas pendant la récupération. `action_sd_update()` et `action_sd_update_res()` réutilisent tous les deux ce schéma, avec des déclarations locales distinctes.

### Limites du menu

| Constante | Valeur | Description |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | Nombre total maximal d'entrées de menu (taille du tableau) |
| Nombre typique (sans app1) | 3 | Boot app0, SD→app0, SD→resources |
| Nombre typique (avec app1) | 5 | + Boot app1, SD→app1 |

---

## 14. Flux de données

### Boucle d'événements principale

```mermaid
flowchart TD
    Start["app_main() - initialisation terminée\nmenu dessiné"]
    Loop["Boucle principale (infinie)"]

    Snap["snapshot_check()\nsi ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nsens horaire = haut"]
    MoveDown["menu_move(+1)\nsens anti-horaire = bas"]

    Btn["button_wait_press(timeout 100 ms)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|Oui| MoveUp
    EncUp -->|Non| EncDown
    EncDown -->|Oui| MoveDown
    EncDown -->|Non| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|Non| UpdateWas
    EdgeDetect -->|Oui| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|Oui, aucun| UpdateWas
    ValidBtn -->|Non, trouvé| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### Chemin d'exécution de l'action

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1?}
    BTN2{BTN_2?}
    BTN3{BTN_3?}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ OTA API write\n→ esp_restart() on OK"]
    SDApp1["action_sd_update('app1')\n→ OTA API write\n→ esp_restart() on OK"]
    SDRes["action_sd_update_res()\n→ direct partition write\n→ esp_restart() on OK"]

    Dispatch --> BTN1
    BTN1 -->|Yes| MenuUp
    BTN1 -->|No| BTN2
    BTN2 -->|Yes| MenuDown
    BTN2 -->|No| BTN3
    BTN3 -->|Yes| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. Modules associés

Ce module orchestre l'application de récupération en appelant tous les modules frères de `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Documentation de chaque sous-système :

| Module | Documentation | Responsabilité |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Couche d'abstraction GFX (`gfx_*`) et pilote ST7796 I80 (`st7796_i80_init`, `st7796_i80_flush_ready_cb`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Pilotes d'entrées physiques : boutons, encodeur, tactile (`touch_read`, `touch_point_t`), buzzer — tous sans effet sur cette carte |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | Montage/démontage de la carte SD (`sdcard_mount`, `sdcard_unmount`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | Outils côté hôte : `flash_all.py`, `flash_factory.py`, générateur de polices, convertisseur raw vers PNG |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Package de support de la carte pour le firmware principal du boîtier de commande (intégration LVGL, `board_init`, callback de synchro verticale I80) — distinct de l'application d'usine |

Pour des applications d'usine analogues sur d'autres cartes :

- **PiBot Pendant v1.0** (dispose de boutons physiques, d'un encodeur, d'un buzzer et d'un écran ILI9341 SPI) : [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3** (écran I80 comme cette carte, mais utilise un extenseur d'E/S TCA9554 pour une réinitialisation indépendante de l'écran et du tactile, ainsi qu'un contrôleur RM68120) : [esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

Pour la documentation de référence au niveau du projet :

- `docs/Factory/` — documentation de l'application d'usine et du bootloader
- `docs/guides/esp32_memory_constraints.md` — référence sur le tas et la fragmentation
- `docs/guides/board_build_guidelines.md` — configuration de build par carte
- `docs/ui_resources/development.md` — format binaire de la partition `ui_resources` et mécanismes de mise à jour
