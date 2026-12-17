---
title: "esp32s3_8048s043c — Application d'usine / de récupération"
---

# esp32s3_8048s043c — Application d'usine / de récupération

## Introduction

Le module `esp32s3_8048s043c_factory` est le firmware de récupération autonome destiné à la carte **ESP32-S3 8048S043C** : une carte LCD tactile capacitive 800 × 480 pilotée par un panneau RGB parallèle ST7262 et un contrôleur tactile GT911 en I2C.

Contrairement aux cartes qui entrent en récupération en maintenant un bouton physique lors de la mise sous tension (par ex. `pibot_pendant_v1_0`), **cette carte ne comporte aucun bouton physique, aucun encodeur ni aucun buzzer peuplés** — les trois périphériques sont câblés vers `GPIO_NUM_NC`. On entre en récupération exclusivement via la commande logicielle `[ESP444]FACTORY` émise depuis le firmware principal, qui sauvegarde la partition de données OTA avant de basculer la partition de démarrage vers `factory`. L'application d'usine restaure ensuite cette sauvegarde au démarrage, de sorte qu'une coupure d'alimentation ultérieure ramène vers la partition d'application correcte.

L'application d'usine est entièrement autonome : elle implémente sa propre pile graphique légère (pas de LVGL), son propre pilote tactile et son propre pilote d'affichage — le tout sans aucune dépendance vis-à-vis de l'infrastructure du firmware principal.

> **Différence clé de cette carte par rapport aux applications d'usine similaires :** Le ST7262 est un panneau RGB parallèle qui nécessite un framebuffer en PSRAM. Toutes les autres cartes portées jusqu'à présent utilisent des panneaux SPI (ST7796, ILI9341, ILI9485). Cela signifie que `st7262_flush()` doit inverser l'ordre des octets avant d'appeler `esp_lcd_panel_draw_bitmap()`, tandis que les panneaux SPI consomment directement des données big-endian sur le bus.

---

## Emplacement du module

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **Aucun répertoire de bootloader personnalisé :** Cette carte n'a aucun bouton physique à détecter au démarrage, donc `ENABLE_CUSTOM_BOOT_LOADER` n'est pas défini et il n'existe ni dossier `custom_bootloader/` ni dossier `bootloader_components/`. Le contrat de sauvegarde/restauration des données OTA est entièrement respecté en logiciel.

---

## Aperçu de l'architecture

```mermaid
block-beta
  columns 3

  block:hardware["Matériel"]:1
    ST7262["ST7262\nPanneau parallèle RGB\n800×480 paysage natif"]
    GT911["GT911\nToucher capacitif I2C"]
    SDCARD["Carte SD\nSPI / FAT-VFS"]
    NOPHY["Boutons / Encodeur / Buzzer\n(GPIO_NUM_NC - non peuplé)"]
  end

  block:drivers["Encapsulations de pilotes"]:1
    st7262c["st7262.c\nInit + vidage du panneau RGB\n(framebuffer PSRAM)"]
    touchc["touch.c\nConfig + lecture GT911\n+ mise à l'échelle des coordonnées"]
    sdcardc["sdcard.c\nBus SPI + montage FAT"]
    buttonsc["buttons.c\n(protège contre GPIO_NUM_NC)"]
    buzzerc["buzzer.c\n(protège contre GPIO_NUM_NC)"]
    encoderc["encoder.c\n(protège contre GPIO_NUM_NC)"]
  end

  block:app["Application"]:1
    gfxc["gfx.c\nRendu des pixels\n+ capture vers SD"]
    mainc["main.c\nMenu de récupération\nOTA + flash SD\nNavigation tactile"]
    factorylog["factory_log.h\nPortail de log conditionnel"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## Flux de démarrage et d'initialisation

```mermaid
flowchart TD
    A([Mise sous tension\nvia déclenchement logiciel ESP444]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\nSilence les tags SD/FAT ESP-IDF]
    C --> D[restore_otadata_from_backup\nvérifie 0xB000 pour la valeur magique 0xAA55AA55]

    D --> E{Sauvegarde trouvée ?}
    E -- Non --> F[Restauration ignorée]
    E -- Oui --> G[Lit deux entrées OTA\ndepuis la sauvegarde @ 0xB000]
    G --> H{Les deux entrées\nsont à 0xFF ?}
    H -- Oui --> I[Écriture ignorée]
    H -- Non --> J[Efface otadata\n@ 0x10000 + 0x11000]
    J --> K[Réécrit les entrées\ndans les secteurs otadata]
    K --> I
    I --> L[Efface le secteur de sauvegarde\n@ 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO rétroéclairage + panneau RGB + FB PSRAM]
    M --> N{Init OK ?}
    N -- Non --> O[abandon après 200 ms de vidage UART]
    N -- Oui --> P[st7262_backlight ON\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[Détecte la partition app1]
    R --> S[Construit le tableau menu_items]
    S --> T[probe_sd_files\ndétecte esp3dfw.bin + ui_resources.bin]
    T --> U[draw_menu]
    U --> V([Boucle d'événements principale])
```

---

## Boucle d'événements principale — Répartition des entrées

Toutes les sources d'entrée sont unifiées via `dispatch_button(button_id_t)` : les boutons physiques, les tours d'encodeur et les boutons tactiles virtuels produisent donc des résultats identiques. Sur cette carte, les boutons physiques et l'encodeur renvoient toujours `BTN_NONE` / 0.

```mermaid
flowchart LR
    LOOP([Tick de boucle]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT (facultatif)"]
        SNAP[snapshot_check\nanti-rebond GPIO0]
    end

    SNAP --> ENC[encoder_read\nimpulsions PCNT ÷ 4]
    ENC --> |CW → menu_move −1\nCCW → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\ndélai d'attente 100 ms]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\ninterrogation GT911]
    TCH --> |non pressé| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → BTN_1/2/3 virtuels]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\ndélai 80 ms\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← Haut]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← Bas]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## Système de menu

### Type d'élément de menu

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### Actions de menu disponibles

| Action | Affiché quand | Description |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Toujours | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | la partition `app1` existe | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | Toujours | Flasher `/sdcard/esp3dfw.bin` vers `app0` via l'API OTA |
| `MENU_ACTION_SD_UPDATE_APP1` | `app1` existe | Flasher `/sdcard/esp3dfw.bin` vers `app1` via l'API OTA |
| `MENU_ACTION_SD_UPDATE_RES` | Toujours | Flasher `/sdcard/ui_resources.bin` vers la partition `ui_resources` |

> Cette carte est livrée avec `app0` uniquement; la branche `app1` est compilée, mais les éléments de menu correspondants sont supprimés à l'exécution si la partition est absente.

---

## Sauvegarde et restauration des données OTA

Cette carte n'utilise aucun bootloader personnalisé. Le `esp444.cpp` du firmware principal écrit la sauvegarde de l'otadata avant de basculer vers la partition d'usine; `restore_otadata_from_backup()` s'exécute comme toute première opération dans `app_main()`.

Voir [factory_update_actions_otadata.md](factory_update_actions_otadata.md) pour la conception générale de la sauvegarde/restauration. Les constantes propres à cette carte sont :

| Constante | Valeur | Contrainte |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Emplacement otadata standard de l'ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Deux secteurs (un par slot OTA) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Après la fin du bootloader, avant la table de partitions (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur sentinelle correspondant exactement à `esp444.cpp` |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` est requis.** L'application d'usine écrit en `0xB000`, qui se situe sous la première partition. Le `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` par défaut d'ESP-IDF interromprait cette écriture. Le sdkconfig de l'application d'usine doit activer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. C'est volontaire — l'application d'usine est un outil de récupération privilégié.

```mermaid
sequenceDiagram
    participant MF as Firmware principal\nesp444.cpp
    participant Flash as SPI Flash
    participant FA as Application usine\nmain.c

    MF->>Flash: Lire les entrées otadata @ 0x10000
    MF->>Flash: Écrire les entrées dans la sauvegarde @ 0xB000
    MF->>Flash: Écrire la valeur magique 0xAA55AA55 @ 0xB040
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: L'application usine démarre (app_main)

    FA->>Flash: Lire la valeur magique @ 0xB040
    alt Valeur magique valide (0xAA55AA55)
        FA->>Flash: Lire entry1, entry2 depuis 0xB000
        FA->>Flash: Effacer otadata @ 0x10000 et 0x11000
        FA->>Flash: Réécrire les entrées dans les secteurs otadata
        FA->>Flash: Effacer le secteur de sauvegarde @ 0xB000
    else Aucune sauvegarde valide
        FA->>FA: Ignorer la restauration - continuer normalement
    end
    FA->>FA: Poursuivre vers l'init de l'affichage et le menu
```

---

## Flux de mise à jour du firmware par SD

Voir aussi [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) pour la description de ce schéma commun à plusieurs cartes.

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\nAPP par label]
    FIND --> |Non trouvé| E1[show_status : Partition introuvable]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Échec| E2[show_status : Aucune carte SD]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |Échec| E3[show_status : Aucun esp3dfw.bin sur la carte SD]
    OPEN --> SIZE[fseek SEEK_END\nvérifier taille ≤ taille de la partition]
    SIZE --> |Invalide| E4[show_status : Taille du firmware invalide]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["Boucle : fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |Erreur de lecture/écriture| FAIL
    LOOP --> |Tous les octets écrits| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |Échec| FAIL
    OTAEND --> OK[draw_result : Succès\nrenommage → esp3dfw.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result : ÉCHEC\nrenommage → esp3dfw.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Flux de mise à jour des ressources par SD

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATA: ui_resources]
    FIND --> |Non trouvé| E1[show_status: Aucune partition ui_resources]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Échec| E2[show_status: Aucune carte SD]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |Échec| E3[show_status: Aucun ui_resources.bin]
    OPEN --> HDR["Lire l'en-tête de build de 16 octets\njournaliser la chaîne de variante si magic == 'ESP3'"]
    HDR --> SIZE[Vérifier la taille du fichier ≤ taille de la partition]
    SIZE --> |Invalide| E4[show_status: Taille res invalide]
    SIZE --> ERASE[esp_partition_erase_range\npartition ui_resources complète]
    ERASE --> |Échec| FAIL
    ERASE --> LOOP["Boucle : fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |Erreur| FAIL
    LOOP --> |Terminé| OK[draw_result: Terminé\nrename → ui_resources.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: ÉCHEC\nrename → ui_resources.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Pilote d'affichage — `st7262.c`

Enveloppe légère au-dessus du composant partagé `hardware/drivers_video_rgb/disp_st7262`. Voir [display_drivers_rgb.md](display_drivers_rgb.md) pour la référence du pilote partagé.

### En quoi cette carte diffère des cartes à panneau SPI

| Aspect | Cartes SPI (ST7796 / ILI9341 / ILI9485) | Cette carte — ST7262 RGB |
|---|---|---|
| Framebuffer | Aucun (pixels transmis via le DMA SPI) | PSRAM obligatoire (`fb_in_psram=true`) |
| API de dessin | `lcd_panel_draw_bitmap` → transaction SPI | `esp_lcd_panel_draw_bitmap` → copie dans la PSRAM |
| Ordre des octets | Big-endian sur le fil (convention SPI) | Endian natif dans la PSRAM |
| Rétroéclairage | Souvent PWM / LEDC | Simple basculement GPIO (`TFT_LED`) |
| Orientation | Souvent tournée de 90° (boîtiers en portrait) | Paysage natif — `DISP_ST7262_ORIENTATION_LANDSCAPE` (transmission directe, sans `swap_xy/mirror`) |

### Inversion des octets dans `st7262_flush()`

`gfx.c` écrit les pixels en **RGB565 big-endian** (convention partagée par toutes les cartes). `st7262_flush()` doit annuler cette inversion pour retrouver l'ordre natif du framebuffer en PSRAM :

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

Un tampon local `scratch[SCREEN_WIDTH]` est utilisé au lieu d'un échange sur place, car `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` remplissent `line_buf` **une seule fois** et appellent `gfx_flush()` une fois par ligne avec le **pointeur identique** — un échange sur place produirait des lignes aux couleurs erronées en alternance à chaque appel sur deux.

---

## Couche graphique — `gfx.c`

Un moteur de rendu de pixels minimal, sans LVGL. Voir [factory_graphics.md](factory_graphics.md) pour la description de la conception commune aux cartes.

### Pipeline de rendu

```mermaid
flowchart LR
    APP["Application\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\nInversion des octets couleur → big-endian\nRemplit line_buf[SCREEN_WIDTH] statique"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\nInversion → endian natif\ndans scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek vers le décalage pixel\nfwrite RGB565 natif"]
    ST7262 --> PANEL["Panneau ST7262\nFramebuffer PSRAM\n→ affichage"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### Format du fichier de capture (`ENABLE_SNAPSHOT`)

| Décalage | Taille | Contenu |
|---|---|---|
| 0 | 4 B | Largeur en pixels (`uint32` little-endian) |
| 4 | 4 B | Hauteur en pixels (`uint32` little-endian) |
| 8 | W × H × 2 B | Pixels RGB565 bruts, endian natif, ordre ligne par ligne |

Convertir en PNG avec `tools/images_converter/raw2png.py`. Voir [factory_snapshot.md](factory_snapshot.md) pour la conception complète des captures.

---

## Pilote tactile — `touch.c`

Enveloppe au-dessus du composant partagé `hardware/common/drivers/touch_gt911`. Voir [factory_touch.md](factory_touch.md) pour le modèle de pilote tactile commun aux cartes et [touch_controllers.md](touch_controllers.md) pour le pilote matériel GT911 partagé.

### Mise à l'échelle des coordonnées GT911

Les registres internes `x_max` / `y_max` du GT911 ne correspondent **pas** à la résolution physique de 800 × 480 du panneau sur cette carte (mesurée à environ 468 × 253 sur du matériel réel). Les coordonnées brutes doivent être remises à l'échelle :

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

C'est identique à la manière dont le `board_init.c` du firmware principal gère le même contrôleur (voir [esp32s3_8048s043c.md](esp32s3_8048s043c.md)).

### Détection des appuis sur les boutons virtuels

Trois icônes de boutons virtuels (flèche vers le haut / flèche vers le bas / coche) sont dessinées dans la zone de la barre inférieure. `touch_hint_hit_test()` associe une coordonnée tactile brute à un `button_id_t` en utilisant les milieux de colonne situés entre les centres réels des icônes — **et non** une simple division de la largeur de l'écran par 3, ce qui produirait de mauvaises associations pour des icônes regroupées sur un canevas large de 800 px :

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## Disposition de l'écran

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### Constantes de disposition

| Constante | Valeur | Dérivation |
|---|---|---|
| `MENU_START_Y` | `94` | Mise à l'échelle ×0,85 par rapport aux cartes de référence 320×480 en portrait |
| `MENU_ITEM_H` | `34` | Hauteur de la ligne d'élément (inclut 2 px d'espace) |
| `MENU_PAD_X` | `20` | Marge horizontale |
| `FONT_WIDTH` | `12` | Largeur de colonne de la police monospace (`font12x24`) |
| `FONT_HEIGHT` | `24` | Hauteur de ligne de la police monospace |
| `BTN_CIRCLE_R` | `30` | Rayon du cercle du bouton virtuel |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | Centres des icônes (regroupés autour de `SCREEN_WIDTH/2 = 400`) |

---

## Pilote de carte SD — `sdcard.c`

La carte SD utilise le SPI (et non le SDIO) avec la couche FAT-VFS d'ESP-IDF, montée sur `/sdcard`. Voir [factory_sdcard.md](factory_sdcard.md) pour le modèle commun aux cartes.

### Cycle de vie des fichiers SD

| Fichier | État après un flashage réussi | État après un flashage échoué |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Renommé en `esp3dfw.ok` | Renommé en `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | Renommé en `ui_resources.ok` | Renommé en `ui_resources.bad` |
| `/sdcard/snap###.raw` | Créé par la fonctionnalité de capture | — |

> Le bus SPI est initialisé une seule fois et n'est jamais libéré entre les cycles de montage/démontage afin d'éviter toute interférence avec d'autres périphériques SPI (modèle partagé par tous les pilotes SD des cartes factory).

---

## Pilotes des périphériques physiques

Les trois pilotes de périphériques suivent le même modèle de garde — ils vérifient `GPIO_NUM_NC` et deviennent des no-op sur cette carte. Le code est identique à celui des autres cartes, il fonctionne donc sans modification si ces composants sont un jour soudés.

Voir [factory_buttons.md](factory_buttons.md), [factory_encoder.md](factory_encoder.md) et [factory_buzzer.md](factory_buzzer.md) pour les conceptions des pilotes communs aux cartes.

| Pilote | Broche | Comportement sur cette carte |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → retour anticipé ; `button_wait_press()` renvoie toujours `BTN_NONE` après le délai d'attente |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → PCNT ignoré ; `encoder_read()` renvoie toujours `0` |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → retour anticipé |

---

## Fonctionnalité de capture (`ENABLE_SNAPSHOT`)

Un mécanisme facultatif de capture d'écran déclenché par l'appui sur le bouton BOOT (`GPIO_NUM_0`). Voir [factory_snapshot.md](factory_snapshot.md) pour la conception complète.

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- Non --> RET([return])
    G0 -- Oui --> DEB1[Anti-rebond 50 ms]
    DEB1 --> G0B{Toujours enfoncé ?}
    G0B -- Non --> RET
    G0B -- Oui --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\npremier snap###.raw absent de la carte SD]
    NUM --> BEGIN[gfx_snapshot_begin\ncréer le fichier, écrire l'en-tête,\npré-remplir de zéros]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- Oui --> FP[draw_flashing_screen\ndraw_progress dernier %]
    RDR -- Non --> MP[draw_menu\nafficher show_status si en attente]
    FP --> END[gfx_snapshot_end\nfermer le fichier]
    MP --> END
    END --> WAIT[Attente du relâchement de GPIO0 + 50 ms]
    WAIT --> RET
```

`snapshot_check()` est appelé :
- À chaque itération de la boucle principale
- Au début de `action_sd_update()` (avant le lancement de l'OTA)
- À chaque mise à jour de progression pendant le flashage du firmware / des ressources
- Une fois `draw_result()` terminé

---

## Journalisation — `factory_log.h`

Voir [factory_logging.md](factory_logging.md) pour la conception de la journalisation commune aux cartes. Cette carte suit le modèle standard.

| Macro | Active quand | Correspond à |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | Toujours | Erreur / avertissement ESP-IDF |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | No-op |

`factory_log_silence_sd_stack()` met en silence les balises ESP-IDF suivantes à l'exécution : `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`.

---

## Configuration de la compilation

| Option CMake | Effet |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` active ; plafond de journalisation sdkconfig relevé à INFO |
| `ENABLE_SNAPSHOT` | Compile le déclencheur de capture GPIO0 ainsi que `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non définie** sur cette carte — aucun crochet de bootloader |

Lorsque `ENABLE_FACTORY_DEBUG_LOG` est désactivé, `sdkconfig.prod_log` est appliqué par-dessus le `sdkconfig` de base, ce qui met en silence les journaux de démarrage d'ESP-IDF émis avant `app_main()`.

---

## Séquence d'interaction entre les composants

```mermaid
sequenceDiagram
    participant ML as Boucle principale
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0 (pas d'encodeur)
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop par bloc de 1 KB
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(pixels de la barre de progression)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "Succès ! Redémarrage...")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

---

## Référence matérielle de la carte

| Propriété | Valeur |
|---|---|
| MCU | ESP32-S3 |
| Contrôleur d'affichage | ST7262 RGB parallèle |
| Résolution du panneau | 800 × 480 (paysage physique, sans rotation) |
| Bus de données | RGB parallèle 16 bits |
| Framebuffer | PSRAM, 1 trame (`fb_in_psram=true`) |
| Paramètre d'orientation | `DISP_ST7262_ORIENTATION_LANDSCAPE` (passthrough) |
| Contrôleur tactile | GT911 |
| Bus tactile | I2C |
| Mise à l'échelle des coordonnées tactiles | Requise (GT911 renvoie ~468 × 253, et non 800 × 480) |
| Boutons physiques | Aucun — `GPIO_NUM_NC` |
| Encodeur rotatif | Aucun — `GPIO_NUM_NC` |
| Buzzer | Aucun — `GPIO_NUM_NC` |
| Interface carte SD | SPI |
| Accès au mode de récupération | Logiciel uniquement (ESP444 depuis le firmware principal) |
| Bootloader personnalisé | Non utilisé |
| Déclencheur de snapshot | GPIO0 (bouton BOOT) lorsque `ENABLE_SNAPSHOT` |

---

## Documentation associée

| Document | Relation |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Vue d'ensemble de la carte ; BSP du firmware principal pour cette carte |
| [Factory_Application_&_Bootloader.md](factory_app.md) | Vue d'ensemble de l'application factory de haut niveau pour toutes les cartes |
| [factory_app_core.md](factory_app.md) | Conception de l'application factory principale (menu, OTA, modèles partagés) |
| [factory_graphics.md](factory_graphics.md) | Conception de la couche graphique `gfx.c` commune aux cartes |
| [factory_touch.md](factory_touch.md) | Modèle de pilote tactile commun aux cartes |
| [factory_sdcard.md](factory_sdcard.md) | Modèle de pilote de carte SD commun aux cartes |
| [factory_buttons.md](factory_buttons.md) | Modèle de pilote de bouton commun aux cartes |
| [factory_encoder.md](factory_encoder.md) | Modèle de pilote d'encodeur commun aux cartes |
| [factory_buzzer.md](factory_buzzer.md) | Modèle de pilote de buzzer commun aux cartes |
| [factory_snapshot.md](factory_snapshot.md) | Conception de la fonctionnalité snapshot |
| [factory_logging.md](factory_logging.md) | Journalisation conditionnelle `factory_log.h` |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Conception de la sauvegarde/restauration des données OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Conception du flux de flashage du firmware SD |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Pilote matériel `disp_st7262` partagé |
| [touch_controllers.md](touch_controllers.md) | Pilote matériel `touch_gt911` partagé |
| [bus_drivers.md](bus_drivers.md) | Bus `bus_i2c` partagé utilisé dans `touch.c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | Application factory ESP32-S3 similaire (panneau RGB, GT911) |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | Application factory ESP32-S3 similaire (panneau RGB, GT911, 7 pouces) |
