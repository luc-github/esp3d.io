---
title: "esp32s3_8048s070c Factory App"
---

# esp32s3_8048s070c Factory App

## Introduction

`esp32s3_8048s070c_factory_app` est l'application de la partition de récupération pour la carte **ESP32-S3 8048S070C** — un écran de boîtier de commande à dalle RGB 800×480 avec tactile capacitif (GT911). Elle s'exécute depuis une partition flash dédiée `factory` et fournit un menu de récupération navigable au tactile pour :

- Sélectionner la partition OTA (`app0` / `app1`) sur laquelle démarrer
- Flasher un firmware mis à jour (`esp3dfw.bin`) depuis la carte SD vers `app0` ou `app1`
- Flasher des ressources d'interface mises à jour (`ui_resources.bin`) depuis la carte SD vers la partition `ui_resources`
- Restaurer les métadonnées de sélection de démarrage OTA (otadata) dont le firmware principal a fait une sauvegarde avant d'entrer en mode récupération

Ce module suit la même architecture source que toutes les autres factory apps de ce dépôt (p. ex. [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md), [`factory_app`](factory_app.md)), mais comporte plusieurs adaptations spécifiques à la carte :

- **Navigation tactile uniquement** : toutes les broches physiques des boutons, de l'encodeur et du buzzer sont `GPIO_NUM_NC` — leurs pilotes sont compilés et sûrs en cas de broche absente, mais sans effet à l'exécution.
- **Pilote d'écran RGB parallèle EK9716** (pas SPI comme `st7796` ou `ili9341` utilisés sur d'autres cartes).
- **Écran tactile capacitif GT911 en I2C** (pas le XPT2046 résistif utilisé sur certaines autres cartes).
- **Aucun hook de bootloader personnalisé** : `ENABLE_CUSTOM_BOOT_LOADER` est désactivé. La récupération est déclenchée exclusivement par la commande `[ESP444]FACTORY` dans le firmware principal, qui écrit la sauvegarde OTA et change la partition de démarrage par programme avant de redémarrer.

---

## Aperçu de l'architecture

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["Initialisation de l'affichage EK9716\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\nBibliothèque graphique logicielle"]
    MENU["Menu de récupération\nDessin & Boucle d'événements"]
    INPUT["Couche d'entrée"]
    TOUCH["touch.c\nGT911 / I2C (actif)"]
    BTN["buttons.c\nGardes GPIO_NUM_NC - no-op"]
    ENC["encoder.c\nGardes GPIO_NUM_NC - no-op"]
    BUZZ["buzzer.c\nGarde GPIO_NUM_NC - no-op"]
    SDCARD["sdcard.c\nSPI SD Montage / Démontage"]
    ACTIONS["Actions du menu"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\nFlash OTA depuis SD"]
    RES["action_sd_update_res()\nÉcriture de partition depuis SD"]
    OTA["API ESP OTA\nesp_ota_begin / write / end"]
    PART["API esp_partition\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"Bouton virtuel\ntest de collision"| MENU
    BTN -.->|"no-op - broches NC"| MENU
    ENC -.->|"no-op - broches NC"| MENU
    BUZZ -.->|"Bip sur appui tactile\n(no-op - broche NC)"| MENU
```

---

## Structure des modules

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — Recovery menu, OTA logic, input dispatch, main loop
│   ├── gfx.c / gfx.h       — Lightweight software graphics primitives
│   ├── touch.c / touch.h   — GT911 capacitive touch polling driver
│   ├── buttons.c / buttons.h  — GPIO button driver (null-safe for NC pins)
│   ├── buzzer.c / buzzer.h    — Bit-bang buzzer driver (null-safe for NC pin)
│   ├── encoder.c / encoder.h  — PCNT rotary encoder driver (null-safe for NC pins)
│   ├── sdcard.c / sdcard.h    — SPI SD card mount / unmount (FAT over VFS)
│   └── factory_log.h       — Compile-time-gated debug logging macros
└── tools/
    ├── flash_all.py        — Complete board flash (bootloader + partitions + factory ± firmware)
    └── flash_factory.py    — Flash factory partition only
```

---

## Détails des composants

### `main.c` — Point d'entrée de l'application de récupération

`app_main()` est le point d'entrée de l'application FreeRTOS. Sa séquence de démarrage initialise le matériel et le menu de récupération, puis exécute la boucle principale de saisie/dispatch.

#### Séquence de démarrage

```mermaid
sequenceDiagram
    participant PM as Allumage / Redémarrage
    participant FA as app_main()
    participant OTA as Restauration OTA
    participant HW as Init matériel
    participant UI as Boucle du menu

    PM->>FA: FreeRTOS planifie app_main
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: Lit la signature à 0xB000+0x40<br/>Restaure les entrées otadata si valides<br/>Efface le secteur de sauvegarde une fois terminé
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [sortie anticipée, tout NC]
    FA->>HW: encoder_init()  [sortie anticipée, tout NC]
    FA->>HW: touch_init()    [GT911 sur I2C - actif]
    FA->>HW: buzzer_init()   [sortie anticipée, NC]
    FA->>UI: Sonder les partitions SD + probe_sd_files()
    FA->>UI: draw_menu()
    loop Boucle principale d'événements
        UI->>UI: snapshot_check() [si ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [renvoie 0 - NC]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### Système de menu

Le menu de récupération est construit dynamiquement au démarrage en sondant les partitions flash disponibles et le contenu de la carte SD :

| Élément de menu | Action | Condition d'affichage |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + redémarrage | Toujours |
| `Boot app1` | `esp_ota_set_boot_partition` + redémarrage | Seulement si `app1` existe dans la flash |
| `SD -> app0` | Flash de `esp3dfw.bin` vers `app0` via l'API OTA | Toujours |
| `SD -> app1` | Flash de `esp3dfw.bin` vers `app1` via l'API OTA | Seulement si `app1` existe |
| `SD -> resources` | Flash de `ui_resources.bin` vers la partition `ui_resources` | Toujours |

L'élément sélectionné est mis en évidence par un cadre bleu et un texte bleu vif. La navigation s'effectue au moyen de trois icônes de boutons virtuels dessinées dans une barre en bas de l'écran.

#### Disposition de l'écran

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **Note sur l'orientation** : la dalle physique est en 800×480 paysage, mais le boîtier de commande la monte tournée de 90°. Le canvas logique gfx/LVGL est donc traité internement en portrait (conformément à la conception de référence utilisée pour les autres cartes de 480 de large). Les constantes de disposition sont mises à l'échelle ×0,85 par rapport à celles de ces cartes de référence afin de correspondre au canvas physique plus large de cette carte.

---

### `gfx.c` — Bibliothèque graphique

Un moteur de rendu logiciel léger qui écrit directement dans l'écran EK9716 via `ek9716_flush()`. Aucun framebuffer complet n'est conservé en RAM ; chaque appel de dessin pousse immédiatement les pixels vers la dalle. Un unique tampon statique `line_buf[SCREEN_WIDTH]` fournit un tampon de travail par ligne permettant de regrouper les séquences horizontales.

```mermaid
graph LR
    APP["main.c\nAppels de dessin"]
    GFX["gfx.c\nPrimitives\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - enveloppe interne"]
    EK["ek9716_flush()\nRGB565 big-endian vers panneau RGB"]
    SNAP["snap_write()\nRGB565 native-endian vers fichier SD"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"si ENABLE_SNAPSHOT\net s_snap_file != NULL"| SNAP
```

Toutes les données de pixels sont permutées octet par octet, du format natif vers le RGB565 big-endian, avant d'être envoyées à `ek9716_flush()` (le format de transmission de la dalle). `snap_write()` les permute de nouveau vers le format natif pour le format de fichier.

#### Fonctionnalité snapshot (`ENABLE_SNAPSHOT`)

Lorsqu'il est compilé avec `ENABLE_SNAPSHOT`, chaque appel à `gfx_flush()` écrit également dans un fichier snapshot ouvert sur la carte SD :

- `gfx_snapshot_begin(filepath)` — ouvre le fichier, écrit un en-tête de 8 octets (`uint32_t width LE` + `uint32_t height LE`), puis pré-remplit la zone de pixels avec des zéros.
- Tout appel `gfx_flush()` suivant se positionne à l'offset correct dans le fichier et écrit cette région.
- `gfx_snapshot_end()` — ferme et finalise le fichier.
- `gfx_snapshot_is_capturing()` — renvoie `true` tant qu'une capture est en cours.
- Dans la boucle principale, `snapshot_check()` interroge GPIO0 (le bouton BOOT) avec anti-rebond et appelle `snapshot_take()` à l'appui. `snapshot_take()` déclenche un redraw complet de l'écran afin que le fichier de capture contienne une trame complète.
- Les fichiers sont nommés `snap000.raw`, `snap001.raw`, … avec un compteur qui persiste entre les appuis au cours d'un même démarrage.

**Format du fichier snapshot** :
```
Offset  Size    Content
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   RGB565 pixels, native endian, row-major
```

---

### `touch.c` / `touch.h` — Pilote tactile

Enveloppe d'interrogation légère au-dessus du composant partagé `touch_gt911` de [`touch_drivers`](touch_drivers.md), utilisant les mêmes chemins matériels que le `board_init.c` du firmware principal.

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**Mise à l'échelle des coordonnées** : les valeurs `x_max` / `y_max` du GT911 relues depuis les registres du composant ne correspondent pas à la résolution physique de la dalle 800×480 sur ce matériel. Les coordonnées brutes sont remises à l'échelle dans `touch_read()` :

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### Détection des touches virtuelles

`touch_hint_hit_test(x, y)` associe une coordonnée tactile à l'un des trois boutons virtuels de navigation. Les limites de colonnes sont les points médians entre les positions réelles des centres d'icônes (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`) plutôt que des tiers de la largeur de l'écran — les icônes sont groupées autour du centre horizontal du canvas large en paysage, de sorte que des tiers de largeur égale désaligneraient les zones de toucher.

```mermaid
graph LR
    T["touch_read()\nx, y, pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny est au-dessus de BTN_HINT_BASE_Y"]
    B1["BTN_1  flèche vers le haut\nx est à gauche de boundary_1_2"]
    B2["BTN_2  flèche vers le bas\nentre boundary_1_2 et boundary_2_3"]
    B3["BTN_3  coche\nx est à droite de boundary_2_3"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

Lors d'un toucher confirmé dans la barre d'indices :
1. `draw_button_hint_pressed(vbtn)` redessine l'icône en `BTN_PRESSED_COLOR` (violet).
2. `buzzer_beep_short()` est appelée (sans effet sur cette carte).
3. Un délai de 80 ms pour le retour visuel.
4. `draw_button_hints()` redessine la barre avec ses couleurs normales.
5. `dispatch_button(vbtn)` exécute l'action associée.

---

### `buttons.c` — Pilote de boutons

Pilote d'entrée GPIO standard actif à l'état bas avec rebondissement logiciel de 50 ms et détection du relâchement. L'utilitaire `pin_bit()` renvoie `0ULL` pour toute broche `GPIO_NUM_NC`, ce qui empêche la construction d'un masque de bits invalide. `buttons_init()` sort immédiatement lorsque le masque composite des broches est nul (les trois boutons sont NC sur cette carte), aucun GPIO n'est donc mal configuré.

`button_wait_press(timeout_ms)` :
- Interroge par incréments de 20 ms jusqu'à `timeout_ms`.
- Lors d'un appui, attend un rebondissement supplémentaire de 50 ms, revérifie, puis attend le relâchement + 50 ms de rebondissement au relâchement.
- Appelée avec `timeout_ms = 100` dans la boucle principale afin de rester réactive à l'encodeur sans blocage.

---

### `encoder.c` — Pilote d'encodeur rotatif

Utilise le périphérique PCNT (compteur d'impulsions) de l'ESP32 pour un décodage complet en quadrature. `ENCODER_A_PIN` et `ENCODER_B_PIN` sont tous deux `GPIO_NUM_NC` sur cette carte ; `encoder_init()` ignore la configuration du PCNT et `encoder_read()` renvoie `0` sans condition.

Lorsque les broches sont peuplées sur d'autres cartes :
- Les limites PCNT hautes/basses de ±1000 empêchent le débordement du compteur.
- Le filtre anti-glitch de 1000 ns correspond au réglage du firmware principal.
- Décodage en quadrature : fronts du canal A sur la broche A, niveau sur la broche B ; fronts du canal B sur la broche B, niveau sur la broche A.
- 4 impulsions par cran (`PULLES_PER_DETENT`).
- Le compteur est remis à zéro après chaque lecture non nulle ; tout reste inférieur à un cran est rejeté (acceptable à des intervalles d'interrogation d'environ 100 ms).
- Rotation horaire (CW) → `menu_move(-1)` (vers le haut) ; CCW → `menu_move(+1)` (vers le bas).

---

### `buzzer.c` — Pilote du buzzer

Sortie d'onde carrée en bit-banging à 2700 Hz pendant 40 ms à l'aide de `esp_rom_delay_us()`. `BUZZER_PIN` est `GPIO_NUM_NC` sur cette carte ; `buzzer_init()` et `buzzer_beep_short()` sortent tôt sans toucher aux GPIO. Lorsqu'il est peuplé sur d'autres cartes, le buzzer fournit une confirmation audible lors des appuis sur les boutons virtuels.

---

### `sdcard.c` — Pilote de la carte SD

Carte SD basée sur le SPI utilisant `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` d'ESP-IDF. Un drapeau statique `spi_bus_inited` garantit que le bus SPI n'est initialisé qu'une seule fois, y compris au cours de cycles montage / démontage répétés. Le bus SPI est volontairement laissé initialisé après `sdcard_unmount()` afin de ne pas gêner le bus SPI de l'écran TFT.

Points saillants de la configuration de montage :
- `format_if_mount_failed = false` — ne jamais formater une carte non reconnue.
- `max_files = 4` — suffisant pour les opérations de lecture et de renommage du firmware.
- `disk_status_check_enable = true` — détecter le retrait de la carte.

---

### `factory_log.h` — Portail de journalisation de débogage

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD correspond à ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD ne compile à rien"]
    SIL["factory_log_silence_sd_stack()\nesp_log_level_set par tag à NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|activé| ON
    CFG -->|désactivé| OFF
    ON -.->|"appelé dans app_main dans tous les cas"| SIL
    OFF -.->|"appelé dans app_main dans tous les cas"| SIL
```

`ESP_LOGW` / `ESP_LOGE` sont toujours actifs quel que soit `FACTORY_LOG_LEVEL`. Les journaux internes de démarrage d'ESP-IDF (émis avant `app_main()`) sont supprimés par une surcouche distincte `sdkconfig.prod_log` appliquée à la compilation lorsque `ENABLE_FACTORY_DEBUG_LOG` est sur OFF. `factory_log_silence_sd_stack()` met en silence les balises des pilotes SD/FAT à l'exécution ; dans les builds de débogage (`FACTORY_LOG_LEVEL=1`), le plafond sdkconfig est relevé à INFO pour tout, ce qui noierait sinon la sortie avec les détails internes de la pile SD.

---

## Mécanisme de sauvegarde / restauration OTA

Cette carte n'utilise pas de crochet de bootloader personnalisé. Le mode de récupération est lancé lorsque le firmware principal exécute la commande `[ESP444]FACTORY` (`esp444.cpp`), laquelle :

1. Sauvegarde les deux entrées otadata de 32 octets vers `OTADATA_BACKUP_OFFSET` (0xB000).
2. Écrit le mot magique `0xAA55AA55` à l'adresse `OTADATA_BACKUP_OFFSET + 0x40`.
3. Appelle `esp_ota_set_boot_partition(factory)` et redémarre.

À chaque démarrage, l'application factory vérifie et traite cette sauvegarde avant d'agir sur l'affichage :

```mermaid
sequenceDiagram
    participant F as app_main d'usine
    participant BK as Flash à 0xB000 (secteur de sauvegarde)
    participant OD as Flash à 0x10000 (otadata)

    F->>BK: esp_flash_read(magic à l'offset +0x40, 4 octets)
    alt magic == 0xAA55AA55
        BK-->>F: sauvegarde valide présente
        F->>BK: lire entry1 (32 octets à +0x00)
        F->>BK: lire entry2 (32 octets à +0x20)
        alt les deux entrées sont non vides (pas toutes à 0xFF)
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 vers 0x10000)
            F->>OD: esp_flash_write(entry2 vers 0x11000)
        else les entrées sont vides
            Note over F: Écriture ignorée - otadata reste effacée
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) pour effacer le magic
        F-->>F: retourne true
    else aucun magic valide
        F-->>F: restauration ignorée, retourne false
    end
```

> ⚠️ **Contraintes critiques pour `OTADATA_BACKUP_OFFSET` (0xB000)** :
> - Doit se situer après la fin du bootloader.
> - Doit se situer avant la table de partitions (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`).
> - Doit être aligné sur 4 KB.
> - Ne doit pas chevaucher une partition.
>
> Le `sdkconfig` de la factory **doit** définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` car `esp_flash_erase_region(NULL, 0xB000, …)` cible une adresse située sous la première partition de données, ce qu'ESP-IDF refuse par défaut. C'est volontaire : l'application factory est un outil de récupération privilégié.
>
> Lors du portage vers une nouvelle carte, recalculez `OTADATA_BACKUP_OFFSET` et mettez à jour **à la fois** ce fichier et `main/core/commands/esp444.cpp` avec la même valeur.

---

## Déroulement du flashage du firmware / des ressources depuis la carte SD

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen esp3dfw.bin ou ui_resources.bin"]
    SIZE_CHECK["Valider : 0 < size <= taille de la partition"]
    SCREEN["draw_flashing_screen()\nNe pas éteindre l'alimentation !"]
    BEGIN["esp_ota_begin() pour le firmware\nou esp_partition_erase_range() pour les ressources"]
    LOOP["Lecture de blocs de 1024 o\nfread puis esp_ota_write ou esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\nchemin firmware uniquement"]
    RESULT_OK["draw_result succès\nrenommer en .ok\nvTaskDelay 2 s\nesp_restart()"]
    RESULT_FAIL["draw_result échec\nrenommer en .bad\nvTaskDelay 3 s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|échec| RESULT_FAIL
    MOUNT -->|ok| FOPEN
    FOPEN -->|échec| RESULT_FAIL
    FOPEN -->|ok| SIZE_CHECK
    SIZE_CHECK -->|invalide| RESULT_FAIL
    SIZE_CHECK -->|valide| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|échec| RESULT_FAIL
    BEGIN -->|ok| LOOP
    LOOP -->|erreur de lecture ou d'écriture| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|tous les octets écrits| FINISH
    FINISH -->|échec| RESULT_FAIL
    FINISH -->|ok| RESULT_OK
```

**Sondage SD** : `probe_sd_files()` monte la carte SD, vérifie la présence de `esp3dfw.bin` et `ui_resources.bin`, définit les drapeaux `sd_has_fw` / `sd_has_res`, puis la démonte. Ces drapeaux pilotent la ligne d'indicateurs SD (`draw_sd_indicators()`), mais **non** l'apparition des entrées de menu SD — celles-ci sont toujours présentes quel que soit le contenu de la carte.

**Vérification de la variante des ressources** : lors du flashage de `ui_resources.bin`, les 16 premiers octets sont inspectés à la recherche du magic `ESP3`. S'il est présent, la chaîne de variante de 12 octets intégrée est journalisée afin de pouvoir détecter les incompatibilités firmware/ressources avant la fin du flashage.

---

## Déroulement de la distribution des entrées

```mermaid
flowchart TD
    LOOP["Itération de la boucle principale"]
    SNAP["snapshot_check()\nInterrogation anti-rebond GPIO0 - ENABLE_SNAPSHOT uniquement"]
    ENC["encoder_read()\nrenvoie 0 sur cette carte - broches NF"]
    BTN["button_wait_press(100ms)\nrenvoie BTN_NONE sur cette carte - broches NF"]
    TOUCH["touch_read()\nInterrogation GT911 - active sur cette carte"]
    HITTEST["touch_hint_hit_test(x, y)\nMappage des colonnes de boutons virtuels"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() sans effet\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 ou encodeur horaire"]
    DOWN["menu_move(+1)\nBTN_2 ou encodeur antihoraire"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc supérieur à 0| UP
    ENC -->|enc inférieur à 0| DOWN
    ENC -->|enc égal à 0| BTN
    BTN --> TOUCH
    TOUCH -->|non pressé ou hors de la barre d'indices| LOOP
    TOUCH -->|pressé dans la barre d'indices| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## Système de compilation

L'application factory est un projet ESP-IDF indépendant dont la racine est `boards/esp32s3_8048s070c/Factory/`. Elle partage l'infrastructure de scripts de compilation avec les cibles de firmware principal de cette carte ; voir [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) pour la liste complète des variantes et le pipeline de compilation.

### Commandes de compilation

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### Drapeaux CMake de compilation principaux

| Drapeau | Effet |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | Définit `FACTORY_LOG_LEVEL=1` ; active la sortie `FACTORY_LOGD` → `ESP_LOGI` |
| `ENABLE_SNAPSHOT` | Ajoute la capture d'instantané GPIO0 ; nécessite que la carte SD soit accessible pendant l'utilisation |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Toujours OFF** sur cette carte — aucun crochet de bootloader nécessaire |

---

## Outils de flashage

### `tools/flash_all.py` — Flashage complet de la carte

Orchestre un flashage complet ou partiel à l'aide d'`esptool` via `subprocess`. Trois modes mutuellement exclusifs :

| Mode | Commande | Fichiers flashés |
|------|---------|---------------|
| `--recovery` | Installation initiale / de remplacement | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | Image complète incluant le firmware | Tout `--recovery` + firmware sur `app0` |
| `--fw <bin>` | Itération de développement : firmware uniquement | `esp3dfw.bin` à `0x20000` |

Carte des adresses de flashage fixes :

| Décalage | Contenu |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin` (région bootloader de 44 KB — plus grande que le `0x8000` par défaut d'ESP-IDF) |
| `0x20000` | firmware `app0` |
| détecté automatiquement | `factory.bin` (analysé depuis `partitions*.csv` ; `0x7A0000` par défaut pour les agencements 8 MB) |

Le port est détecté automatiquement en recherchant les descriptions USB-UART CP210x, CH340, CH910 et FTDI ; `--port` permet de le forcer.

### `tools/flash_factory.py` — Partition factory uniquement

Utile pour mettre à jour l'application de récupération sans déranger le firmware principal. Lit automatiquement le décalage de la partition factory depuis le CSV de la table de partitions.

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## Relation avec les autres modules

| Module | Relation |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Partage le même matériel physique (panneau EK9716, tactile GT911, définitions de broches `hw_config.h`), mais l'application d'usine pilote les périphériques directement sans LVGL |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Conception de référence principale — architecture de menu et mécanisme de sauvegarde OTA identiques ; diffère par l'écran SPI ILI9341, le tactile résistif XPT2046 et les boutons physiques / encodeur / buzzer |
| [`factory_app`](factory_app.md) | Documentation du schéma inter-cartes — couvre l'organisation des sources partagée par toutes les applications d'usine |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | Scripts de compilation partagés par cette application d'usine et toutes les variantes principales du firmware pour cette carte |
| [`touch_drivers`](touch_drivers.md) | Composant `touch_gt911` réutilisé tel quel depuis `hardware/common/drivers/touch_gt911` |
| [`display_drivers_rgb`](display_drivers_rgb.md) | Pilote de panneau parallèle RGB EK9716 référencé par `gfx.c` via `ek9716_flush()` |

---

## Référence des constantes principales

| Constante | Valeur | Description |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | Adresse flash de la partition de données OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Taille de chaque secteur otadata (4 Ko) |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'une entrée otadata en octets |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse du secteur de sauvegarde (entre le bootloader et la table de partitions) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage dans le secteur de sauvegarde pour le mot magique |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur magique confirmant la présence d'une sauvegarde valide |
| `SCREEN_WIDTH` | `800` | Largeur logique de l'écran en pixels |
| `SCREEN_HEIGHT` | `480` | Hauteur logique de l'écran en pixels |
| `FONT_WIDTH` | `12` | Largeur des glyphes en pixels (font12x24) |
| `FONT_HEIGHT` | `24` | Hauteur des glyphes en pixels (font12x24) |
| `MENU_START_Y` | `94` | Coordonnée Y du premier élément de menu |
| `MENU_ITEM_H` | `34` | Hauteur de chaque ligne d'élément de menu en pixels |
| `BTN_CIRCLE_R` | `30` | Rayon des icônes circulaires des boutons virtuels |
| `BEEP_FREQ_HZ` | `2700` | Fréquence de sortie du buzzer |
| `BEEP_DURATION_MS` | `40` | Durée du bip du buzzer |
| `DEBOUNCE_MS` | `50` | Période d'antirebond appui / relâchement du bouton |
| `PULSES_PER_DETENT` | `4` | Impulsions brutes PCNT par crant de l'encodeur |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binaire firmware attendu sur la carte SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binaire de ressources d'interface attendu sur la carte SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Binaire firmware renommé après un flashage réussi |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Binaire firmware renommé après un flashage échoué |


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
