---
title: "Vue d'ensemble du module `factory_core`"
---

# Vue d'ensemble du module `factory_core`

## Objectif

`factory_core` est la couche de logique applicative du firmware de restauration d'usine. Il s'exécute en tant qu'application ESP-IDF autonome depuis la partition flash dédiée `factory` — entièrement séparée du firmware principal et indépendante de LVGL. Ses responsabilités sont :

- Présenter un menu de restauration interactif sur l'affichage immédiatement après la mise sous tension en mode de restauration.
- Flasher un nouveau firmware (`esp3dfw.bin`) ou des ressources d'interface (`ui_resources.bin`) depuis une carte SD vers les partitions OTA.
- Basculer la partition de démarrage active (`app0` / `app1`) et redémarrer.
- Restaurer le secteur de données OTA de l'ESP32 à partir d'une sauvegarde écrite par le firmware principal avant qu'il ne cède la main à la restauration.

Le module est volontairement minimal : aucun framework d'interface basé sur le tas mémoire, aucune tâche d'arrière-plan, une seule tâche FreeRTOS `app_main`, des tampons statiques partout.

---

## Architecture

### Position dans la base de code

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

Modules auxiliaires utilisés par `factory_core` mais situés en dehors de celui-ci :

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### Interaction entre les modules

```mermaid
graph TD
    BSP["BSP de carte\n(pilote LCD, GPIO)"]
    GFX["factory_graphics\n(gfx.c - couche pixels bruts)"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### Startup Sequence

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as Board LCD Driver
    participant HW as Buttons/Encoder/Touch/Buzzer
    participant SD as SD Card / Menu

    RTOS->>E: app_main() invoked
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() + backlight ON
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → has_app1 flag
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: enter infinite event loop
```

### Boucle d'événements principale

```mermaid
flowchart TD
    L([Boucle]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- Oui --> SC[snapshot_check\nanti-rebond GPIO0]
    SNAP -- Non --> ENC
    SC --> ENC[encoder_read]
    ENC -- delta --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- aucun --> TCH
    DB --> TCH
    TCH[touch_read] -- nouvel appui --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms de délai\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- aucun appui --> DONE
    DONE --> L
```

### OTA Data Backup / Restore Flow

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{magic @ 0xB040\n== 0xAA55AA55?}
    B -- No --> Z([return false - skip])
    B -- Yes --> D[Read entries from 0xB000 and 0xB020]
    D --> E{Both all 0xFF?}
    E -- Yes --> I
    E -- No --> G[Erase 0x10000 + 0x11000\nWrite entries back]
    G --> I[Erase backup sector 0xB000]
    I --> J([return true])
```

---

## Sous-modules

| Sous-module | Chemin | Responsabilité |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | Initialisation matérielle, restauration OTA, amorçage du menu, boucle d'événements infinie |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | Afficher le menu de restauration défilable ; gérer la navigation ; afficher l'état |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | Flasher le firmware/les ressources depuis la SD ; basculer la partition de démarrage ; restaurer les données OTA |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | Barre de progression, écran d'avertissement de flashage, bandeau de succès/échec, indicateurs SD |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | Outil de développement : capture RGB565 brute plein écran vers la SD déclenchée par GPIO0 (activation à la compilation) |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | Normaliser l'encodeur / le bouton physique / l'écran tactile en `button_id_t` ; router vers le menu ou les actions de mise à jour |

---

## Variantes de cartes prises en charge

Le module est dupliqué par carte. Toutes les cartes partagent une logique identique ; les différences se limitent au pilote LCD, aux dimensions de l'écran et à l'initialisation de l'expander d'E/S.

| Carte | Affichage | Bus | Particularité |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | Expander d'E/S CH422G pour SD_CS |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | Boutons physiques + encodeur + potentiomètre |

---

## Constantes clés (toutes les cartes, doivent correspondre à `esp444.cpp`)

| Constante | Valeur | Description |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse de la partition de données OTA active |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Secteur de sauvegarde avant la table des partitions |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valide l'existence d'une vraie sauvegarde |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Entrée binaire du firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Entrée binaire des ressources d'interface |

> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` est requis dans le `sdkconfig` de l'usine, car le secteur de sauvegarde à `0xB000` se situe sous la première entrée de la table des partitions.

---

## Références

| Document | Sujet |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | Conception de l'application factory, intégration du bootloader |
| `docs/features/feature_resource_matrix.md` | Disposition des partitions et stratégie de slots OTA |
| `docs/architecture/display_drivers.md` | Architecture des pilotes SPI / I80 / RGB, orientation/rotation |
| `docs/guides/esp32_memory_constraints.md` | Contraintes de mémoire tas à l'origine de l'approche par tampons statiques |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Câblage des boutons physiques et de l'encodeur pour `pibot_pendant_v1_0``
