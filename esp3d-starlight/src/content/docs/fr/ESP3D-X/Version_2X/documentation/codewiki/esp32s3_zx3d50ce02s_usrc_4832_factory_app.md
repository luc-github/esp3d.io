---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## Introduction

`esp32s3_zx3d50ce02s_usrc_4832_factory_app` est le **firmware d'usine/de récupération** de la carte **ESP32-S3 ZX3D50CE02S-USRC-4832** — un module d'affichage 480×320 piloté via le bus parallèle 8080/i80 (dalle ST7796) avec un contrôleur tactile capacitif FT5x06 sur I2C.

Cette application s'exécute depuis la **partition factory** (un slot OTA dédié et protégé) et fournit un environnement de récupération minimal et autonome. Contrairement à la plupart des autres cartes de la collection Board Support Package, **cette carte n'a aucun bouton physique, aucun encodeur rotatif et aucun buzzer** (toutes ces broches valent `GPIO_NUM_NC`). La navigation est entièrement tactile, grâce à trois boutons virtuels à l'écran dessinés en bas de l'écran. Tous les pilotes restent silencieusement sans effet lorsque leurs broches valent `GPIO_NUM_NC`, ce qui conserve une structure de code identique à celle des cartes équipées physiquement.

### Objectif

| Objectif | Mécanisme |
|------|-----------|
| **Restauration OTA au démarrage** | Lit la sauvegarde à l'offset flash `0xB000`, la réécrit dans `otadata` à `0x10000`, puis efface la sauvegarde afin qu'elle ne s'exécute qu'une seule fois |
| **Mise à jour du firmware** | Flash `esp3dfw.bin` depuis la carte SD vers `app0` ou `app1` à l'aide de `esp_ota_begin/write/end` |
| **Mise à jour des ressources** | Flash `ui_resources.bin` depuis la carte SD directement dans la partition de données `ui_resources` |
| **Sélection du démarrage** | Appelle `esp_ota_set_boot_partition()` et `esp_restart()` pour sélectionner `app0` ou `app1` |

### Notes spécifiques à la carte

- **Entrée** : exclusivement via la commande logicielle `[ESP444]FACTORY` envoyée depuis le firmware principal — aucun bouton physique de maintien en réinitialisation n'existe.
- **Pas de bootloader personnalisé** : `ENABLE_CUSTOM_BOOT_LOADER` est désactivé. Le `esp444.cpp` du firmware principal gère lui-même la sauvegarde d'`otadata` et le changement de partition.
- **Ligne de réinitialisation partagée** : `TFT_RST_PIN` réinitialise physiquement à la fois la dalle ST7796 et le contrôleur tactile FT5x06. `touch_init()` **doit** être exécuté après `st7796_i80_init()` — et non avant.
- **Transferts i80 asynchrones** : contrairement aux cartes SPI ou RGB parallèle, le pilote ST7796 i80 utilise une file de transferts de type DMA. Un sémaphore binaire synchronise la couche GFX avec le callback d'ISR de fin de vidage de la dalle.

---

## Aperçu de l'architecture

L'application factory est une **application ESP-IDF bare-metal** — pas de LVGL, pas d'abstraction de système d'exploitation au-delà des primitives FreeRTOS. Une bibliothèque graphique légère personnalisée (`gfx`), adossée directement au pilote de dalle ST7796 i80, affiche un menu navigable au tactile. Un auxiliaire OTA gère le flashage du firmware et des ressources depuis la carte SD.

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\nPilote d'affichage]
    A --> D[gfx_init\nCouche graphique]
    A --> E[touch_init\nFT5x06 via I2C]
    A --> F[buttons_init / encoder_init / buzzer_init\ntous sans effet sur cette carte]
    A --> G[probe_sd_files\nDétection FW + RES sur la SD]
    A --> H[draw_menu\nRendu initial]
    A --> I[Boucle d'événements principale]

    I --> J[encoder_read - sans effet]
    I --> K[button_wait_press - sans effet]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\nMise à jour de la sélection]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 ou app1]
    O --> Q[action_sd_update\nFlashage OTA du firmware]
    O --> R[action_sd_update_res\nFlashage des ressources]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph Factory App
        MAIN[main.c\nMenu & OTA orchestration]
        GFX[gfx.c\nGraphics primitives]
        ST7796[st7796_i80.c\nDisplay driver wrapper]
        TOUCH[touch.c\nFT5x06 wrapper]
        BUTTONS[buttons.c\nGPIO buttons - no-op]
        ENCODER[encoder.c\nPCNT encoder - no-op]
        BUZZER[buzzer.c\nBit-bang buzzer - no-op]
        SDCARD[sdcard.c\nSPI SD card]
        FLOG[factory_log.h\nDebug log gate]
    end

    subgraph Shared Hardware Drivers
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph ESP-IDF APIs
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## Sous-modules

### 1. Logique de l'application principale
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

Orchestre l'ensemble de la session de récupération :
- `app_main()` — séquence d'initialisation, détection des partitions, construction du menu, boucle d'événements
- `restore_otadata_from_backup()` — restaure l'état OTA depuis la sauvegarde flash au démarrage
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` — gestionnaires d'actions du menu avec affichage de la progression
- Rendu complet du menu : `draw_menu`, `draw_menu_item`, `draw_header`, `draw_footer_zone`, icônes de boutons virtuels en pixel-art
- Test de collision tactile pour la barre de boutons virtuels : `touch_hint_hit_test()`
- Sous-système de capture facultatif (`snapshot_take`, `snapshot_check`) conditionné par `ENABLE_SNAPSHOT`
- `factory_log.h` — verrou `FACTORY_LOGD` à la compilation et silencieux de la pile SD (`factory_log_silence_sd_stack`)

### 2. Affichage
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

Toutes les primitives graphiques et l'interface matérielle ST7796 i80 :
- `gfx.c` — moteur de rendu à tampon de lignes sans framebuffer : effacement, remplissage, lignes horizontales/verticales, rectangles, texte bitmap 8×16, capture facultative d'instantanés `.raw` vers la carte SD
- `st7796_i80.c` — fine couche d'abstraction au-dessus du composant partagé `disp_st7796_i80` ; sémaphore binaire pour la synchronisation des transferts asynchrones ; échange d'octets par ligne (big-endian GFX → ordre natif de la dalle) dans un tampon statique `scratch[]`

### 3. Entrées
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

Toutes les sources d'entrée physiques et virtuelles — toutes sans effet de manière transparente sur cette carte :
- `buttons.c` — interrogation GPIO avec anti-rebond de 50 ms ; ignore `gpio_config()` si toutes les broches valent `GPIO_NUM_NC`
- `encoder.c` — décodeur quadrature basé sur PCNT (4 impulsions/cran, limite ±1000, filtre anti-glitch de 1000 ns) ; ignore l'initialisation PCNT lorsque les broches de l'encodeur valent `GPIO_NUM_NC`
- `touch.c` / `touch.h` — couche d'abstraction d'interrogation I2C du FT5x06 ; `TOUCH_X_MAX`/`TOUCH_Y_MAX` fixes ; coordonnées remises à l'échelle en pixels d'écran ; pas de réinitialisation indépendante (`TFT_RST_PIN` partagé)
- `buzzer.c` — onde carrée en bit-bang à 2700 Hz / 40 ms à l'aide de `esp_rom_delay_us` ; ignore `gpio_config()` lorsque la broche du buzzer vaut `GPIO_NUM_NC`

### 4. Stockage
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

Accès à la carte SD en SPI pour les fichiers de firmware et de ressources :
- `sdcard.c` — monte la SD via `esp_vfs_fat_sdspi_mount()` sur `/sdcard` ; conserve le bus SPI entre les cycles de démontage ; montage idempotent (renvoie `ESP_OK` s'il est déjà monté)

### 5. Outils de développement
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

Utilitaires Python pour la fabrication et le développement :
- `flash_all.py` — flashage complet de la carte (modes `--recovery` / `--full` / `--fw`) ; détecte automatiquement le port et l'offset factory depuis le CSV
- `flash_factory.py` — flashage factory d'une seule partition avec détection automatique du CSV
- `generate_font/generate_font.py` — générateur de source C de polices bitmap (basé sur Pillow, TTF → `font8x16.c/.h`)
- `raw2png/snap2png.py` — convertit les fichiers d'instantanés `.raw` RGB565 en PNG pour l'inspection visuelle

---

## Démarrage et flux OTA

```mermaid
sequenceDiagram
    participant MF as Firmware principal
    participant Flash as Mémoire flash
    participant FA as App factory
    participant SD as Carte SD

    MF->>Flash: Écriture de la sauvegarde otadata vers 0xB000
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: L'ESP32-S3 démarre sur la partition factory
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: Lecture des 2 entrées de 32 octets depuis 0xB000,<br/>écriture dans les secteurs otadata à 0x10000,<br/>effacement de la sauvegarde à 0xB000
    FA->>FA: st7796_i80_init() - affichage + réinitialisation tactile partagée
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - détection de esp3dfw.bin + ui_resources.bin
    FA->>FA: draw_menu()

    loop Boucle d'événements
        alt Tactile : bouton virtuel Haut/Bas/OK touché
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else Encodeur tourné
            FA->>FA: menu_move()
        end

        alt Mise à jour SD (firmware) sélectionnée
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write (blocs de 1 Ko) /end
            FA->>Flash: esp_ota_set_boot_partition(app0 ou app1)
            FA->>SD: rename esp3dfw.bin → esp3dfw.ok
            FA->>FA: esp_restart()
        else Mise à jour SD (ressources) sélectionnée
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: rename ui_resources.bin → ui_resources.ok
            FA->>FA: esp_restart()
        else Partition de démarrage sélectionnée
            FA->>Flash: esp_ota_set_boot_partition(app0 ou app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## Disposition de l'écran

L'application d'usine utilise la police bitmap 8×16 intégrée sur un canvas de 480×320 divisé en zones fixes :

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

Les zones de détection des boutons virtuels sont séparées aux points médians entre les trois centres d'icônes (`BTN_HINT_CX1` = centre−100, `BTN_HINT_CX2` = centre, `BTN_HINT_CX3` = centre+100), et non par tiers égaux de la largeur de l'écran.

---

## Cartographie de la mémoire flash (cette carte)

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **Critique** : `OTADATA_BACKUP_OFFSET` (`0xB000`) doit correspondre à la valeur du `esp444.cpp` du firmware principal. L'accès direct à la flash en dessous de la table des partitions (`0x0C000`) nécessite `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` dans le `sdkconfig` de la factory — intentionnel pour cet outil de récupération privilégié.

## Configuration de la compilation

| Option CMake | Par défaut | Effet |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON mappe `FACTORY_LOGD` vers `ESP_LOGI` ; OFF applique `sdkconfig.prod_log` pour supprimer les journaux internes d'ESP-IDF émis avant `app_main()` |
| `ENABLE_SNAPSHOT` | OFF | ON active la capture d'écran brute RGB565 vers la carte SD, déclenchée par GPIO0 (développement / QA uniquement) |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **Reste OFF** — aucun bouton de boot physique sur cette carte |

---

## Décisions de conception clés

| Décision | Justification |
|----------|-----------|
| Pas de LVGL | Conserve une partition d'usine petite et autonome ; évite toute la chaîne d'initialisation de LVGL |
| Couche `gfx` personnalisée | Rendu par tampon de ligne sans allocation dans le tas à chaque image ; même schéma que toutes les autres applications d'usine du BSP |
| Navigation uniquement tactile | `BUTTON_n_PIN`, `ENCODER_A/B_PIN`, `BUZZER_PIN` valent tous `GPIO_NUM_NC` ; trois boutons virtuels dessinés dans la barre inférieure remplacent les commandes physiques |
| Entrée en mode usine logicielle uniquement | Aucun crochet de bootloader personnalisé (`ENABLE_CUSTOM_BOOT_LOADER=OFF`) ; le `esp444.cpp` du firmware principal gère la sauvegarde + le changement de partition |
| Bus SPI conservé entre les démontages | `sdcard_unmount()` ne libère pas le bus SPI afin de ne pas gêner les autres périphériques SPI ; il est réutilisé de manière transparente au montage suivant |
| Coordonnées maximales tactiles fixes | `TOUCH_X_MAX`/`TOUCH_Y_MAX` sont des constantes fixes plutôt que détectées automatiquement ; la détection automatique du FT5x06 renvoie des valeurs aberrantes sur la carte sœur `esp32s3_hmi43v3` |
| Sémaphore pour la synchronisation asynchrone i80 | Le sémaphore binaire démarre déjà donné ; le premier flush s'effectue immédiatement ; chaque flush suivant attend le rappel DMA précédent avant d'écraser le tampon statique `scratch[]` |

---

## Documentation associée

| Document | Relation |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP du firmware principal pour cette carte (LVGL, `board_init`, événements de commande) |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Scripts d'automatisation de compilation de la variante |
| [`display_i80_drivers.md`](display_i80_drivers.md) | Composant matériel partagé `disp_st7796_i80` utilisé par `st7796_i80.c` |
| [`touch_drivers.md`](touch_drivers.md) | Composant matériel partagé `touch_ft5x06` utilisé par `touch.c` |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | Conception de référence dont cette application d'usine est dérivée (SPI ILI9341, boutons/encodeur/buzzer physiques) |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | Carte sœur : même topologie de bus i80, panneau différent (RM68120) et réinitialisation indépendante (extenseur d'E/S TCA9554) |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Disposition similaire : panneau ST7796, tactile GT911 |


## Documents liés (analyse approfondie)

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
