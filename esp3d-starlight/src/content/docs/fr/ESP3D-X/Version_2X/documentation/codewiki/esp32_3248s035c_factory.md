---
title: "esp32_3248s035c — Application de récupération d'usine"
---

# esp32_3248s035c — Application de récupération d'usine

## Introduction

Le module `esp32_3248s035c_factory` est le **firmware de récupération autonome** de la carte ESP32-3248S035C — un panneau TFT capacitif 320×480. Il vit entièrement dans `boards/esp32_3248s035c/Factory/` et est compilé comme un projet ESP-IDF séparé, totalement indépendant du firmware principal du boîtier de commande.

Contrairement aux cartes dotées de boutons physiques de récupération (par ex. `pibot_pendant_v1_0`), l'ESP32-3248S035C **n'a aucun bouton physique câblé au niveau des GPIO** (`BUTTON_n_PIN = GPIO_NUM_NC`). On entre en récupération exclusivement via la **commande logicielle `[ESP444]FACTORY`** depuis le firmware principal, qui sauvegarde les données OTA et bascule la partition de démarrage. L'application d'usine restaure ensuite cette sauvegarde au démarrage avant de présenter le menu navigué au tactile.

**Responsabilités principales :**
- Restaurer les données de partition OTA écrites par le firmware principal avant l'entrée
- Présenter un menu de récupération navigué au tactile sur l'affichage ST7796
- Écrire des mises à jour de firmware depuis la carte SD (`esp3dfw.bin` → `app0` / `app1`)
- Écrire des mises à jour de ressources d'interface depuis la carte SD (`ui_resources.bin` → `ui_resources`)
- Redémarrer vers la partition OTA sélectionnée à la demande

---

## Profil matériel

| Caractéristique | Détail |
|---|---|
| SoC | ESP32 (PCNT mono-cœur, sans PSRAM) |
| Affichage | ST7796 SPI TFT — 320 × 480 px, portrait |
| Tactile | GT911 capacitif (I2C) — coordonnées pré-calibrées par le CI |
| Boutons physiques | **Aucun** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| Encodeur rotatif | **Aucun** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | **Aucun** — `BUZZER_PIN = GPIO_NUM_NC` |
| Carte SD | SPI (hôte distinct du SPI de l'affichage) |
| Police | Bitmap 11 × 21 px (`font11x21`) |
| Bootloader personnalisé | **Non** — l'entrée en boot est logicielle uniquement via `[ESP444]` |

> **Patron de stubs périphériques :** Les pilotes des boutons, de l'encodeur et du buzzer sont initialisés et interrogés dans `app_main` exactement comme sur les cartes _qui_ possèdent ces composants. Chaque pilote se protège contre `GPIO_NUM_NC` et devient une opération nulle sans danger. Cela permet de garder l'arborescence source de Factory identique entre les variantes de carte avec un minimum de surcoût en `#ifdef`.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Factory["Application Factory - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · système de menu\nActions OTA · dessin de l'interface"]
        GFX["gfx.c\nRendu des pixels\nCapture d'instantané"]
        ST7796["st7796.c\nPilote d'affichage SPI"]
        TOUCH["touch.c\nEnveloppe de polling GT911"]
        SDCARD["sdcard.c\nMontage VFS SD SPI"]
        BUTTONS["buttons.c\nStubs GPIO (NC)"]
        ENCODER["encoder.c\nStubs PCNT (NC)"]
        BUZZER["buzzer.c\nStubs GPIO (NC)"]
        FACTLOG["factory_log.h\nVerrou du journal de débogage"]
    end

    subgraph Shared["Pilotes matériels partagés"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["Pilote maître SPI"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## Relations entre les composants

```mermaid
graph LR
    subgraph "Chaîne de rendu"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["line_buf[320] statique\n(évite une allocation dans le tas)"]
        GFX_FLUSH["gfx_flush()\n(interne)"]
        ST7796_FLUSH["st7796_flush()\nÉcriture SPI par morceaux"]
        SNAP_WRITE["snap_write()\nMiroir des pixels vers le fichier"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph "Chaîne d'entrée"
        LOOP["Boucle principale"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## Séquence de démarrage et d'initialisation

La fonction `app_main` suit un ordre strict. Les données OTA doivent être restaurées **avant** toute initialisation de l'affichage ou des périphériques afin de garantir un état correct des partitions, même si l'appareil est mis hors puis sous tension pendant la session de récupération.

```mermaid
sequenceDiagram
    participant FW as Firmware principal<br/>(esp444.cpp)
    participant BL as Bootloader
    participant APP as app_main

    FW->>FW: Sauvegarde otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: Démarrage de la partition factory

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: Lecture du magic @ 0xB040<br/>Restauration → 0x10000<br/>Effacement du secteur de sauvegarde

    APP->>APP: st7796_init() + rétroéclairage ON
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 via I2C]
    APP->>APP: buzzer_init()

    APP->>APP: Détection des partitions app0/app1
    APP->>APP: probe_sd_files()
    note over APP: Montage SD, vérification<br/>esp3dfw.bin & ui_resources.bin<br/>Démontage SD

    APP->>APP: Construction de menu_items[]
    APP->>APP: draw_menu()
    APP->>APP: Entrée dans la boucle d'événements principale
```

---

## Mécanisme de sauvegarde / restauration OTA

Ce mécanisme garantit que la carte peut revenir à l'application OTA correcte même après une coupure d'alimentation pendant la récupération. Le firmware principal écrit la sauvegarde ; l'application d'usine la lit et la restaure.

```mermaid
flowchart TD
    A["Le firmware principal reçoit\n[ESP444]FACTORY"] --> B["esp444.cpp :\nLire otadata → 0x10000\nÉcrire la sauvegarde → 0xB000\nÉcrire la valeur magique 0xAA55AA55 @ 0xB040"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["app_main() de factory :\nrestore_otadata_from_backup()"]
    D --> E{Valeur magique @ 0xB040\n== 0xAA55AA55 ?}
    E -- Non --> F["Ignorer la restauration\n(aucune sauvegarde présente)"]
    E -- Oui --> G["Lire les entrées depuis 0xB000"]
    G --> H{Les deux entrées\nsont toutes à 0xFF ?}
    H -- Oui --> I["Ignorer l'écriture\n(la sauvegarde était vide)"]
    H -- Non --> J["Effacer 0x10000 (2 secteurs)\nRéécrire les entrées"]
    J --> K["Effacer le secteur de sauvegarde 0xB000\n(éviter une double restauration)"]
    I --> K
    F --> L["Poursuivre l'initialisation"]
    K --> L
```

> **Contraintes d'adresses de flash (ne pas modifier sans recalculer) :**
>
> | Symbole | Valeur | Rôle |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | Emplacement de la sauvegarde |
> | `OTADATA_OFFSET` | `0x10000` | Emplacement réel des données OTA |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage du mot magique dans le secteur de sauvegarde |
> | `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle permettant de détecter une sauvegarde valide |
>
> Le secteur de sauvegarde se situe entre la fin du bootloader et la table de partitions (`0xC000`). Le `sdkconfig` de Factory doit définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`, car l'effacement sous la première partition est normalement bloqué par ESP-IDF. Ces valeurs doivent correspondre exactement à celles de `esp444.cpp` dans le firmware principal.

---

## Système de menu

### Structure

Le menu est une liste indexée simple d'entrées `menu_item_t`, construite dynamiquement au démarrage en fonction des partitions détectées et du contenu de la carte SD.

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### Éléments construits à l'exécution

| Condition | Élément ajouté |
|---|---|
| Toujours | `Boot app0` |
| La partition `app1` existe | `Boot app1` |
| Toujours | `SD -> app0` |
| La partition `app1` existe | `SD -> app1` |
| Toujours | `SD -> resources` |

### Disposition de l'écran (320 × 480 px)

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### Navigation tactile

Comme cette carte n'a pas de boutons physiques, trois zones de boutons virtuels occupent toute la barre inférieure (`y ≥ 417`). Les colonnes tactiles sont bien plus larges que les cercles dessinés afin de garantir une visée tactile fiable.

```mermaid
flowchart LR
    subgraph "Barre inférieure (y ≥ 417)"
        Z1["Colonne 0..106\nBTN_1 = HAUT ↑"]
        Z2["Colonne 107..213\nBTN_2 = BAS ↓"]
        Z3["Colonne 214..320\nBTN_3 = OK ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**Séquence de retour tactile :**
1. Redessiner le cercle enfoncé en `BTN_PRESSED_COLOR` (violet)
2. Appeler `buzzer_beep_short()` — silencieux sur cette carte (buzzer NC)
3. Delay de 80 ms pour une confirmation perceptible
4. Restaurer la barre d'indices aux couleurs normales
5. Appeler `dispatch_button(vbtn)`

---

## Opérations d'écriture depuis la carte SD

Les deux opérations suivent le même schéma : montage → vérification → écriture par blocs de 1 KB → renommage du fichier de résultat → redémarrage.

```mermaid
flowchart TD
    subgraph "Flash du firmware - action_sd_update(label)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\nexiste ?}
        B1 -- Non --> ERR1["show_status : Aucun esp3dfw.bin"]
        B1 -- Oui --> C1["Valider la taille ≤ taille de la partition"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["Boucle : fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["rename → esp3dfw.ok\nesp_restart()"]
        G1 -- échec --> J1["esp_ota_abort()\nrename → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "Flash des ressources - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\nexiste ?}
        B2 -- Non --> ERR2["show_status : Aucun ui_resources.bin"]
        B2 -- Oui --> B2H["Lire et journaliser l'en-tête\n de build de 16 octets\n('ESP3' + chaîne de variante)"]
        B2H --> C2["Valider la taille ≤ taille de la partition"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n(partition ui_resources entière)"]
        E2 --> F2["Boucle : fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["rename → ui_resources.ok\nesp_restart()"]
        F2 -- échec --> J2["rename → ui_resources.bad\ndraw_menu()"]
    end
```

**Cycle de vie du fichier SD :**

| Fichier SD | En cas de succès | En cas d'échec |
|---|---|---|
| `esp3dfw.bin` | Renommé → `esp3dfw.ok` | Renommé → `esp3dfw.bad` |
| `ui_resources.bin` | Renommé → `ui_resources.ok` | Renommé → `ui_resources.bad` |

Le schéma de renommage selon le résultat évite une réécriture accidentelle lors de la session de récupération suivante, tout en conservant le binaire pour une inspection a posteriori.

**En-tête de build de `ui_resources.bin` :** L'action d'écriture des ressources lit les 16 premiers octets du fichier avant l'écriture. Si le fichier commence par `ESP3`, les 12 octets suivants sont journalisés comme chaîne de variante (`FACTORY_LOGD`). Cela permet de détecter tôt un binaire de mauvaise variante (mauvais type de firmware CNC ou mauvais transport) sans interrompre l'écriture — il s'agit pour l'instant d'un simple avertissement dans les journaux.

---

## Sous-système graphique

### Modèle de rendu

Tout le dessin est effectué via un seul tampon statique `line_buf[320]` — aucune allocation dynamique. Chaque primitive de dessin remplit le tampon puis appelle `gfx_flush()`, qui sérialise les données vers le ST7796 via SPI et, en option, les copie dans le fichier de capture.

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\nRGB565 big-endian"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI DMA par fragments"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\nun-swap par pixel"]
```

**Note sur l'inversion des octets :** les pixels RGB565 sont stockés en big-endian pour la ligne SPI (`(color >> 8) | (color << 8)`). `snap_write` annule cet échange avant d'écrire dans le fichier, afin que le fichier brut contienne des pixels RGB565 en little-endian natif.

### Système de capture d'écran (`ENABLE_SNAPSHOT`)

La fonctionnalité de capture d'écran est une option de build réservée au debug. Lorsqu'elle est activée, appuyer sur **GPIO0** (le bouton BOOT physique, distinct des boutons virtuels à l'écran) déclenche une capture plein écran sur la carte SD.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (bouton BOOT)
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as Redessin complet
    participant SD as Fichier carte SD

    GPIO0->>snap: Niveau LOW détecté
    snap->>snap: Antirebond de 50 ms
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: Écrire l'en-tête : [largeur:u32][hauteur:u32]
    gfx->>SD: Pré-remplir SCREEN_W×SCREEN_H×2 octets avec 0x00
    snap->>draw: draw_menu() OU draw_flashing_screen()+draw_progress()
    draw-->>gfx: Tous les appels à gfx_flush() invoquent aussi snap_write()
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: Attente du relâchement + antirebond de 50 ms
```

**Format du fichier brut :**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> Les fichiers peuvent être convertis en PNG avec l'utilitaire `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` (partagé entre les cartes).

Pendant une opération de flash, `s_snap_in_flash = true` et `s_flash_last_percent` suivent l'état courant, de sorte qu'une capture prise en cours de flash enregistre une vue de progression significative plutôt qu'une frame de menu obsolète.

---

## Pilote d'affichage ST7796

Le pilote dans `st7796.c` est réimplémenté de manière autonome — sans dépendance à `esp_lcd` ni à `esp3d_log` — pour une empreinte minimale de l'application factory. La séquence d'init reproduit celle du composant partagé `hardware/common/drivers/disp_st7796` utilisé par le firmware principal. Voir [display_spi_drivers](display_spi_drivers.md) pour l'équivalent dans le firmware principal.

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as ESP-IDF maître SPI
    participant LCD as panneau ST7796

    APP->>SPI: spi_bus_free() [efface l'état précédent du fw principal]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST est un GPIO valide
        APP->>LCD: RST LOW 10ms → HIGH 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01 (réinitialisation logicielle) + 150ms
    end

    APP->>LCD: CMD 0x11 (sortie veille) + 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48 (portrait, BGR)
    APP->>LCD: CMD 0x3A format de pixels = 0x55 (RGB565)
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1 (réglage du gamma)
    APP->>LCD: CMD 0x29 (affichage activé) + 50ms
```

**Écriture de pixels (st7796_flush) :**
- Définit la plage d'adresses de colonnes (0x2A) et la plage d'adresses de lignes (0x2B)
- Envoie la commande d'écriture mémoire (0x2C)
- Transmet les données de pixels en blocs de polling SPI de ≤ 4096 octets

**Gestion de la réinitialisation :** sur cette variante de carte, `TFT_RST` peut valoir `GPIO_NUM_NC`. Le pilote le détecte à l'exécution via `GPIO_IS_VALID_GPIO()` et bascule sur la commande de réinitialisation logicielle du ST7796 (0x01), comme le fait le pilote partagé du firmware principal.

---

## Pilote tactile GT911

`touch.c` est une enveloppe de polling légère au-dessus du composant partagé `hardware/common/drivers/touch_gt911`. Contrairement à la carte sœur résistive (`esp32_3248s035r`), qui exige une calibration à l'exécution via `calibrate()` et des lectures brutes via `read_reg12()`, le GT911 fournit directement des coordonnées pré-calibrées et exactes au pixel. Voir [touch_drivers](touch_drivers.md) pour l'API complète du pilote.

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

`touch_gt911_config_t` transmet `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG` et `TOUCH_MIRROR_Y_FLAG` depuis `hw_config.h` directement au pilote partagé — aucun remapping de coordonnées au niveau de l'application factory n'est nécessaire.

---

## Stubs périphériques

L'ESP32-3248S035C est livré sans boutons physiques, ni encodeur, ni buzzer. Les trois pilotes se protègent contre `GPIO_NUM_NC` avec le même motif de garde `pin_bit()` utilisé dans toute la base de code :

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Cela évite un avertissement de décalage négatif à la compilation sur `GPIO_NUM_NC` (= -1) lorsque la valeur est utilisée dans des expressions `1ULL << pin`. Les pilotes restent pleinement fonctionnels si des broches venaient à être soudées.

| Comportement | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| Masque de broche = 0 | Retour anticipé, pas de `gpio_config` | Retour anticipé (`!GPIO_IS_VALID_GPIO`) | Retour anticipé |
| Appel de lecture | `button_wait_press()` → `BTN_NONE` après le délai d'attente | `encoder_read()` → `0` | `buzzer_beep_short()` → retour immédiat |

---

## Système de log factory

`factory_log.h` fournit un verrou de debug à la compilation, indépendant des niveaux de log de `sdkconfig`, contrôlé par l'option CMake `ENABLE_FACTORY_DEBUG_LOG`.

| Mode de build | `FACTORY_LOG_LEVEL` | Comportement de `FACTORY_LOGD` |
|---|---|---|
| Production (`OFF`) | `0` | Exclu de la compilation (aucune surcharge) |
| Debug (`ON`) | `1` | Se développe en `ESP_LOGI` |

`factory_log_silence_sd_stack()` est le tout premier appel dans `app_main`. Il met en silence à l'exécution les balises bavardes des sous-systèmes SD d'ESP-IDF, les empêchant de polluer la sortie UART même lorsque `FACTORY_LOG_LEVEL=1` remonte globalement le plafond de log de sdkconfig à INFO.

| Balise désactivée | Sous-système |
|---|---|
| `sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common` | Pilote hôte SD |
| `sdspi`, `sd_diskio` | Interface SD SPI |
| `vfs_fat_sdmmc`, `fatfs` | Couche FAT VFS |

---

## Boucle d'événements principale

```mermaid
flowchart TD
    START["Entrer dans la boucle principale"]
    SNAP{"ENABLE_SNAPSHOT :\nGPIO0 pressé ?"}
    ENC["encoder_read()\nrenvoie ±1 cran"]
    BTN["button_wait_press(100ms)\nrenvoie BTN_NONE sur cette carte"]
    TCH["touch_read() - non bloquant"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["Dessiner le cercle pressé\nbuzzer_beep_short()\nAttente 80ms\nRestaurer les indices"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- Oui --> snapshot_take --> ENC
    SNAP -- Non --> ENC
    ENC -- enc gt 0 --> MENU_UP --> BTN
    ENC -- enc lt 0 --> MENU_DN --> BTN
    ENC -- enc eq 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 ou BTN_2 ou BTN_3 --> DISPATCH
    TCH -- pressé et nouvel appui --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 ou BTN_2 ou BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- non pressé ou maintenu --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

Le délai d'attente de 100 ms de `button_wait_press` sur une carte sans boutons physiques est intentionnel : il fournit un intervalle de polling non bloquant qui garde l'encodeur réactif, tandis que le pilote de boutons renvoie `BTN_NONE` immédiatement à chaque appel.

---

## Comparaison avec les cartes sœurs

| Fonctionnalité | `esp32_3248s035c` (cette carte) | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| Affichage | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| Tactile | GT911 capacitif (sans calibration) | XPT2046 résistif + `calibrate()` | FT5x06 capacitif |
| Boutons physiques | Aucun (NC) | Aucun (NC) | GPIO physiques |
| Encodeur rotatif | Aucun (NC) | Aucun (NC) | PCNT physique |
| Buzzer | Aucun (NC) | Aucun (NC) | GPIO physique |
| Bootloader personnalisé | **Non** | **Non** | **Oui** |
| Entrée en récupération | `[ESP444]` logiciel uniquement | `[ESP444]` logiciel uniquement | Bouton maintenu au démarrage OU `[ESP444]` |
| Taille de police | 11 × 21 px | 11 × 21 px | 8 × 16 px (échelle de référence) |
| Déclenchement de la capture | GPIO0 (bouton BOOT) | GPIO0 (bouton BOOT) | GPIO0 (bouton BOOT) |

---

## Référence des fichiers

| Fichier | Rôle |
|---|---|
| `Factory/main/main.c` | Point d'entrée, système de menu, actions OTA, tout le dessin de l'interface |
| `Factory/main/gfx.c` | Primitives graphiques, rendu des polices, capture d'écran |
| `Factory/main/st7796.c` | Pilote SPI ST7796 autonome (init, flush, rétroéclairage) |
| `Factory/main/touch.c` | Enveloppe de polling I2C pour GT911 |
| `Factory/main/touch.h` | Définition du type `touch_point_t` |
| `Factory/main/sdcard.c` | Montage/démontage de la carte SD en SPI via VFS FAT |
| `Factory/main/buttons.c` | Pilote de boutons GPIO (stub sans effet sur cette carte) |
| `Factory/main/buzzer.c` | Pilote de buzzer en bit-banging (stub sans effet sur cette carte) |
| `Factory/main/encoder.c` | Décodeur quadrature PCNT (stub sans effet sur cette carte) |
| `Factory/main/factory_log.h` | Verrou de debug à la compilation + silencieux de la pile SD |
| `Factory/main/hw_config.h` | Définitions des broches GPIO/SPI/I2C spécifiques à la carte |
| `Factory/main/version.h` | Chaîne de version du firmware |

---

## Documentation associée

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — BSP du firmware principal du boîtier de commande sur cette carte (LVGL, tactile GT911, événements de commande)
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — Scripts de variantes de build pour cette carte
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — Carte sœur à tactile résistif avec calibration XPT2046
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — Implémentation de référence avec bootloader personnalisé, ILI9341 et boutons physiques
- [display_spi_drivers](display_spi_drivers.md) — Pilotes ST7796 / ILI9341 partagés utilisés par le firmware principal
- [touch_drivers](touch_drivers.md) — Composants de pilotes partagés GT911 / XPT2046
- `docs/Factory/` — Notes de conception de l'application Factory et du bootloader
- `docs/guides/board_build_guidelines.md` — Procédures de build et de flash des cartes
- `docs/guides/ui_resources_guide.md` — Comment builder et flasher `ui_resources.bin`
