---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## Introduction

Le module `esp32s3_8048s050c_factory` est l'**application de partition de récupération/factory** pour la carte ESP32S3-8048S050C. Il s'exécute sous forme d'image firmware autonome depuis une partition `factory` dédiée, entièrement séparée de l'application principale du boîtier de commande. Son objectif premier est de fournir un environnement minimal et sûr pour :

- Restaurer les données de démarrage OTA sauvegardées par le firmware principal avant qu'il ne transfère le contrôle à la partition factory
- Flasher un firmware mis à jour (`esp3dfw.bin`) ou des ressources d'interface (`ui_resources.bin`) depuis une carte SD
- Sélectionner la partition de démarrage active (`app0` / `app1`)

Cette carte ne possède **aucun bouton physique, aucun buzzer et aucun encodeur rotatif** dans sa configuration par défaut — les trois sont définis comme `GPIO_NUM_NC`. La navigation est entièrement tactile, grâce à trois boutons virtuels à l'écran. Le code est structurellement identique à l'implémentation de référence dans [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) ; il fonctionne donc à l'identique si cette variante de carte était un jour peuplée avec ces composants physiques.

L'application factory est atteinte exclusivement via le déclencheur logiciel `[ESP444]FACTORY` dans le firmware principal. Contrairement à des cartes comme `pibot_pendant_v1_0`, il n'y a **aucun hook de bootloader personnalisé**, car aucun bouton physique n'est disponible pour être détecté au démarrage. Voir [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) pour le contexte général de conception de la partition factory.

---

## Aperçu du module

| Propriété | Valeur |
|---|---|
| **Carte** | ESP32S3-8048S050C (panneau RGB parallèle de 5,0 pouces, tactile capacitif) |
| **MCU** | ESP32-S3 |
| **Partition** | `factory` (image de récupération dédiée) |
| **Pilote d'affichage** | ST7262, RGB parallèle 16 bits, framebuffer PSRAM |
| **Contrôleur tactile** | GT911, I²C |
| **Boutons physiques** | Aucun (`GPIO_NUM_NC`) |
| **Encodeur rotatif** | Aucun (`GPIO_NUM_NC`) |
| **Buzzer** | Aucun (`GPIO_NUM_NC`) |
| **Carte SD** | Interface SPI |
| **Bootloader personnalisé** | Non utilisé (aucun bouton physique de maintien au démarrage sur cette carte) |
| **Chemin source** | `boards/esp32s3_8048s050c/Factory/main/` |

### Carte des fichiers

| Fichier | Rôle |
|---|---|
| `main.c` | Point d'entrée de l'application, restauration OTA, système de menu, toutes les actions, boucle principale |
| `gfx.c` | Primitives graphiques logicielles (tampon de ligne statique + acheminement facultatif des instantanés) |
| `st7262.c` | Enveloppe légère au-dessus du pilote partagé de panneau RGB parallèle |
| `touch.c` | Enveloppe du pilote tactile capacitif GT911 avec remise à l'échelle des coordonnées |
| `touch.h` | Structure `touch_point_t` et API |
| `sdcard.c` | Montage/démontage de la carte SD via le VFS SPI |
| `buttons.c` | Pilote de boutons GPIO (no-op inoffensive lorsque toutes les broches valent `GPIO_NUM_NC`) |
| `buzzer.c` | Pilote de buzzer bit-bang (no-op inoffensive lorsque `BUZZER_PIN` vaut `GPIO_NUM_NC`) |
| `encoder.c` | Encodeur rotatif basé sur PCNT (no-op inoffensive lorsque les broches valent `GPIO_NUM_NC`) |
| `factory_log.h` | Verrou de log à la compilation (`FACTORY_LOGD`) et silencieux de la pile SD |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Factory_App["Application usine  ·  partition usine"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · primitives graphiques"]
        MENU["Système de menu\ndraw_menu / dispatch_button"]
        OTA["Gestionnaire OTA\nrestore_otadata / action_boot_partition"]
        SD_ACT["Actions SD\naction_sd_update / action_sd_update_res"]
        SNAP["Système d'instantané\nENABLE_SNAPSHOT  (facultatif)"]
    end

    subgraph Board_Drivers["Pilotes de niveau carte"]
        ST7262["st7262.c · écran RGB parallèle"]
        TOUCH["touch.c · tactile GT911 I²C"]
        SDCARD["sdcard.c · carte SD SPI"]
        BTN["buttons.c · (GPIO_NUM_NC sur cette carte)"]
        BUZ["buzzer.c · (GPIO_NUM_NC sur cette carte)"]
        ENC["encoder.c · (GPIO_NUM_NC sur cette carte)"]
    end

    subgraph Shared_HW["Composants matériels partagés"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / couche Flash"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n(lecture/écriture directe des secteurs)"]
        VFS_FAT["esp_vfs_fat\ncouche VFS SD"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## Séquence de démarrage

L'ordre de démarrage est volontaire : les données OTA sont restaurées **avant** l'initialisation de l'affichage, afin que même une défaillance de l'affichage laisse la chaîne de démarrage intacte.

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF Bootloader
    participant APP as app_main()
    participant OTA as OTA / Flash
    participant DISP as Écran ST7262
    participant GFX as gfx.c
    participant HW as Tactile / Boutons / Encodeur / Buzzer
    participant SD as Carte SD (sondage)
    participant MENU as Système de menus

    ROM->>APP: Transfert du contrôle vers la partition d'usine
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Lecture de la signature à OTADATA_BACKUP_OFFSET+0x40<br/>Si valide : recopier les entrées vers 0x10000<br/>Effacer le secteur de sauvegarde dans tous les cas
    OTA-->>APP: true (restauré) / false (aucune sauvegarde)

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK  (abort() en cas d'échec)
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()  [sans effet - GPIO_NUM_NC]
    APP->>HW: encoder_init()  [sans effet - GPIO_NUM_NC]
    APP->>HW: touch_init()    [GT911 via I²C]
    APP->>HW: buzzer_init()   [sans effet - GPIO_NUM_NC]

    APP->>APP: Détection de la présence de la partition app1
    APP->>SD: probe_sd_files()
    Note over SD: montage → fopen esp3dfw.bin / ui_resources.bin → démontage
    APP->>MENU: draw_menu()
    APP->>APP: Entrée dans la boucle d'événements principale
```

---

## Détails des composants

### `app_main()` — Point d'entrée et boucle principale

`app_main()` est le seul point d'entrée. Après l'initialisation du matériel, elle entre dans un simple `while(1)` qui interroge les trois sources d'entrée et appelle la fonction unifiée `dispatch_button(button_id_t)` :

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` associe les identifiants de boutons aux actions du menu :

| Bouton | Action |
|---|---|
| `BTN_1` | `menu_move(-1)` — défiler vers le haut |
| `BTN_2` | `menu_move(+1)` — défiler vers le bas |
| `BTN_3` | `execute_selected_action()` — confirmer |

---

### Gestion OTA / démarrage

#### `restore_otadata_from_backup()`

Avant d'afficher quoi que ce soit, l'application vérifie la présence d'une sauvegarde écrite par le `esp444.cpp` du firmware principal. La sauvegarde utilise une sentinelle magique de 4 octets (`0xAA55AA55`) à `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`.

```mermaid
flowchart TD
    A["Lire le magic en 0xB040"] --> B{"magic == 0xAA55AA55 ?"}
    B -- Non --> Z["Retourne faux - aucune sauvegarde"]
    B -- Oui --> C["Lire entry1 depuis 0xB000\nLire entry2 depuis 0xB020"]
    C --> E{"Les deux entrées valent 0xFF ?"}
    E -- Oui --> F["Ignorer l'écriture → aller à l'effacement"]
    E -- Non --> G["Effacer 0x10000  (4 KB)"]
    G --> H["Effacer 0x11000  (4 KB)"]
    H --> I{"entry1 non vide ?"}
    I -- Oui --> J["Écrire entry1 vers 0x10000"]
    I -- Non --> K
    J --> K{"entry2 non vide ?"}
    K -- Oui --> L["Écrire entry2 vers 0x11000"]
    K -- Non --> F
    L --> F["Effacer le secteur de sauvegarde en 0xB000"]
    F --> M["Retourne vrai - restauré"]
```

**Table des offsets flash** — doit correspondre exactement au `esp444.cpp` du firmware principal :

| Symbole | Offset | Contrainte |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partition de données OTA standard d'ESP-IDF |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 Ko par emplacement d'entrée OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Après la fin du bootloader ; avant la table de partitions (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Stockée à `OTADATA_BACKUP_OFFSET + 0x40` |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur sentinelle |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** est requis dans le `sdkconfig` de la factory. `esp_flash_erase_region()` cible `0xB000`, qui se situe sous la première partition. ESP-IDF interrompt par défaut de tels appels (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). L'application factory est volontairement un outil de récupération privilégié.

#### `boot_partition(label)` et `action_boot_partition(label)`

`boot_partition()` appelle `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()`. `action_boot_partition()` l'encapsule avec un affichage d'état et gère le cas d'erreur « partition introuvable ».

---

### Système d'affichage

#### `st7262.c` — Pilote d'affichage RGB parallèle

`st7262.c` est une enveloppe légère au-dessus du composant partagé `hardware/drivers_video_rgb/disp_st7262` (voir [display_rgb_drivers.md](display_rgb_drivers.md)). Propriétés clés de cette intégration :

- **Bus RGB parallèle 16 bits** — 16 lignes GPIO de données + HSYNC / VSYNC / DE / PCLK / rétroéclairage
- **Framebuffer PSRAM obligatoire** (`fb_in_psram = true`) — le contrôleur du panneau RGB récupère les pixels depuis la PSRAM en continu par DMA ; `esp_lcd_panel_draw_bitmap()` copie les données dans ce tampon
- **Orientation paysage native** — `DISP_ST7262_ORIENTATION_LANDSCAPE` est un pur passage, sans `swap_xy` / `mirror`. Cela contraste avec `esp32s3_4827s043c`, où le panneau est physiquement monté tourné de 90° et nécessite une correction d'orientation dans le pilote
- **Échange d'octets dans `st7262_flush()`** — `gfx.c` stocke les pixels en RGB565 big-endian SPI (convention partagée par toutes les cartes). Le bus RGB parallèle exige du RGB565 natif. `st7262_flush()` échange chaque pixel dans un tampon local `scratch[SCREEN_WIDTH]` avant d'appeler `esp_lcd_panel_draw_bitmap()`. L'utilisation d'un tampon temporaire — plutôt qu'un échange en place — évite la corruption lors des opérations de remplissage multi-lignes où `gfx_hline()` / `gfx_fill_rect()` réutilisent le même tampon de ligne sur plusieurs appels successifs à `st7262_flush()`

```mermaid
sequenceDiagram
    participant GFX as gfx.c (appelant)
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as Framebuffer PSRAM

    GFX->>FLUSH: data[] big-endian RGB565, nombre de pixels
    FLUSH->>SCRATCH: convertir chaque pixel en RGB565 natif
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: copier les pixels vers la région du framebuffer
    Note over PSRAM: Le DMA du panneau RGB lit en continu → affichage
```

#### `gfx.c` — Couche graphique logicielle

`gfx.c` fournit toutes les primitives de dessin au-dessus du pilote de panneau. Un unique `line_buf[SCREEN_WIDTH]` statique est réutilisé pour toutes les opérations de remplissage horizontal afin d'éviter une allocation par ligne.

| Fonction | Description |
|---|---|
| `gfx_init()` | No-op (l'instantané est purement à la demande) |
| `gfx_clear(color)` | Remplissage de l'écran entier par balayage horizontal du tampon de ligne |
| `gfx_draw_char(x,y,c,fg,bg)` | Caractère de police bitmap 12×24 (recadré aux limites de l'écran) |
| `gfx_draw_string(x,y,str,fg,bg)` | Chaîne terminée par un octet nul via des appels répétés à `gfx_draw_char()` |
| `gfx_hline(x,y,w,color)` | Ligne horizontale — un seul appel à `gfx_flush()` |
| `gfx_vline(x,y,h,color)` | Ligne verticale — un `gfx_flush()` par ligne |
| `gfx_rect(x,y,w,h,color)` | Contour de rectangle via quatre appels de ligne |
| `gfx_fill_rect(x,y,w,h,color)` | Rectangle rempli par balayage horizontal de lignes |
| `gfx_snapshot_begin(path)` | Ouvre le fichier d'instantané, écrit un en-tête de 8 octets, pré-remplit avec des zéros |
| `gfx_snapshot_end()` | Ferme le fichier d'instantané |
| `snap_write(...)` | Achemine les données de pixels vers le bon offset d'octet dans le fichier d'instantané |

Tous les appels de dessin passent par le wrapper interne `gfx_flush()`, qui appelle `st7262_flush()` et, lorsqu'une capture est active, appelle aussi `snap_write()`.

---

### Système d'entrée

Les trois sources d'entrée convergent vers un unique appel à `dispatch_button(button_id_t)` :

```mermaid
flowchart LR
    ENC["Encodeur rotatif\nencoder_read()"]
    PHY["Boutons physiques\nbutton_wait_press(100 ms)"]
    TCH["Toucher\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"clics > 0 → BTN_1"| DISP
    ENC -->|"clics < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — Toucher capacitif GT911

Encapsule le composant partagé `touch_gt911` (voir [touch_drivers.md](touch_drivers.md)) et `bus_i2c`. Le GT911 indique ses propres `x_max` / `y_max` provenant de registres de configuration internes. Sur cette carte, ces valeurs ne correspondent **pas** à la résolution physique du panneau (mesurée à environ 468×253 sur du matériel réel). Les coordonnées brutes sont remises à l'échelle dans `touch_read()` :

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — Zones tactiles des boutons virtuels

Trois boutons virtuels sont dessinés en `BTN_HINT_CX1`, `BTN_HINT_CX2` et `BTN_HINT_CX3` (regroupés autour du centre horizontal de l'écran). Les zones de détection couvrent toute la hauteur de la barre d'indices. Les limites de colonnes utilisent les **points médians entre les centres de boutons adjacents** — et non des tiers égaux de la largeur de l'écran — car des tiers égaux attribueraient la mauvaise colonne tactile à chaque bouton sur un canevas paysage large où toutes les icônes sont regroupées près du centre :

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — Pilote des boutons physiques

Calcule à l'exécution un masque combiné des broches GPIO avec `GPIO_IS_VALID_GPIO()`. Si les trois broches des boutons valent `GPIO_NUM_NC`, le masque vaut `0` et `buttons_init()` retourne immédiatement sans configurer aucun GPIO. `button_wait_press()` part alors en timeout à chaque cycle d'interrogation, n'ajoutant à la boucle principale que la latence de timeout configurée.

#### `encoder.c` — Encodeur rotatif PCNT

Se protège contre `GPIO_NUM_NC` sur les deux broches de l'encodeur avant de créer une unité PCNT. Lorsqu'elles sont renseignées, il utilise un décodage complet en quadrature avec `PULSES_PER_DETENT = 4` et remet le compteur matériel à zéro après chaque lecture. Le timeout de 100 ms de `button_wait_press()` dans la boucle principale définit l'intervalle d'interrogation effectif de l'encodeur.

#### `buzzer.c` — Buzzer en bit-bang

Se protège contre `GPIO_NUM_NC` dans `buzzer_init()` et `buzzer_beep_short()`. Lorsqu'il est renseigné, il génère un signal carré à 2700 Hz pendant 40 ms avec `esp_rom_delay_us()` — aucun périphérique LEDC/PWM n'est nécessaire.

---

### Gestion de la carte SD

#### `sdcard.c` — Carte SD en SPI

Monte sur `/sdcard` via `esp_vfs_fat_sdspi_mount()`. Le bus SPI est initialisé une seule fois et reste actif entre les cycles de montage/démontage — le libérer et le réinitialiser peut gêner le bus SPI de l'écran sur les cartes à bus partagé. Le pointeur `card` est mis à `NULL` au démontage afin de permettre un remontage propre après un changement de carte.

**Fichiers gérés par l'application d'usine :**

| Chemin | Rôle |
|---|---|
| `/sdcard/esp3dfw.bin` | Image firmware principale à flasher |
| `/sdcard/esp3dfw.ok` | Renommé depuis `.bin` après un flash du firmware réussi |
| `/sdcard/esp3dfw.bad` | Renommé depuis `.bin` après un flash du firmware échoué |
| `/sdcard/ui_resources.bin` | Image de la partition de ressources UI |
| `/sdcard/ui_resources.ok` | Renommé depuis `.bin` après un flash des ressources réussi |
| `/sdcard/ui_resources.bad` | Renommé depuis `.bin` après un flash des ressources échoué |
| `/sdcard/snap###.raw` | Captures d'écran (facultatif, `ENABLE_SNAPSHOT`) |

`probe_sd_files()` monte, vérifie la présence des deux fichiers, puis démonte. Les drapeaux `sd_has_fw` et `sd_has_res` qui en résultent pilotent la ligne d'indication SD dans l'en-tête du menu.

---

### Système de menu

Le menu est une liste plate d'éléments `menu_item_t` avec un curseur surligné en mode immédiat. Aucun état de widget n'est conservé.

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### Disposition de l'écran (canevas logique, orientation portrait dans le boîtier de commande)

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

Les éléments du menu sont construits dynamiquement à partir des résultats de détection des partitions :

| Libellé de l'élément | Condition |
|---|---|
| `Boot app0` | Toujours présent |
| `Boot app1` | Uniquement si la partition `app1` existe dans la flash |
| `SD -> app0` | Toujours présent |
| `SD -> app1` | Uniquement si la partition `app1` existe dans la flash |
| `SD -> resources` | Toujours présent |

---

### Actions de mise à jour depuis la SD

#### `action_sd_update(target_label)` — Séquence de flash du firmware

```mermaid
flowchart TD
    A["Rechercher la partition par libellé"] --> B{"Partition trouvée ?"}
    B -- Non --> ERR1["show_status: Partition introuvable"]
    B -- Oui --> C["sdcard_mount()"]
    C --> D{"Montée ?"}
    D -- Non --> ERR2["show_status: Aucune carte SD !"]
    D -- Oui --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"Le fichier existe ?"}
    F -- Non --> ERR3["show_status: Aucun esp3dfw.bin sur la SD !"]
    F -- Oui --> G["fseek → obtenir la taille du fichier"]
    G --> H{"Taille valide\n> 0 et ≤ taille de la partition ?"}
    H -- Non --> ERR4["show_status: Taille de firmware invalide !"]
    H -- Oui --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"OTA begin OK ?"}
    K -- Non --> ERR5["show_status: Échec de OTA begin !"]
    K -- Oui --> L["Boucle lecture/écriture : blocs de 1 KB\ndraw_progress(percent)"]
    L --> M{"Tous les octets écrits ?"}
    M -- Non --> L
    M -- Oui --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"Tout OK ?"}
    P -- Non --> FAIL["rename → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- Oui --> OK["rename → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — Flash des ressources

Suit la même structure, mais cible la partition de données `ui_resources` en utilisant `esp_partition_erase_range()` + `esp_partition_write()` au lieu de l'API OTA. Avant l'effacement, il lit et journalise un en-tête de build optionnel de 16 octets (magic `ESP3` + une chaîne de 12 caractères indiquant la variante, écrite par `generate_resources.py`) afin de détecter précocement les incompatibilités de variante, sans effet destructeur.

---

### Système de capture d'écran (facultatif — `ENABLE_SNAPSHOT`)

Lorsqu'il est activé, **GPIO0 (le bouton BOOT)** sert de déclencheur de capture. Cette broche est toujours disponible sur les modules ESP32-S3, quelle que soit la présence des périphériques sur la carte.

**Format de fichier brut :**

| Octets | Contenu |
|---|---|
| 0–3 | `SCREEN_WIDTH` en `uint32_t` little-endian |
| 4–7 | `SCREEN_HEIGHT` en `uint32_t` little-endian |
| 8 … fin | Pixels RGB565 bruts, ordre des octets natif, ligne par ligne |

**Mécanisme de capture :** `gfx_snapshot_begin()` ouvre le fichier de sortie, écrit l'en-tête de 8 octets et pré-remplit la zone de pixels avec des zéros. L'appelant effectue ensuite un **redessin complet de l'écran** — chaque appel à `gfx_flush()` achemine les données de pixels simultanément vers l'écran et vers `snap_write()`. `snap_write()` annule la convention d'octets big-endian utilisée en interne par `gfx.c` pour revenir au RGB565 natif avant d'écrire à l'offset de fichier correct pour chaque ligne.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (bouton BOOT)
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as Carte SD
    participant GFX as gfx.c (tous les appels de dessin)
    participant DISP as Afficheur

    GPIO0->>CHECK: level == 0 (appuyé)
    CHECK->>CHECK: 50 ms d'anti-rebond
    CHECK->>SNAP: appeler snapshot_take()
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Fichier ouvert, en-tête de 8 octets écrit, zéros pré-remplis
    SNAP->>GFX: Redessin complet (draw_menu ou draw_flashing_screen + draw_progress)
    GFX->>DISP: st7262_flush() par région
    GFX->>SD: snap_write() par région (inversion des octets, fseek vers l'offset de la ligne, fwrite)
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: Fichier fermé - s_snapshot_count++
    CHECK->>CHECK: Attente du relâchement de GPIO0 + 50 ms d'anti-rebond
```

Les captures peuvent être converties en PNG avec `snap2png.py`, fourni par une carte qui embarque l'outil (par ex. `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`).

---

### Système de journalisation

`factory_log.h` fournit une double porte de journalisation, indépendante des niveaux de log de `sdkconfig` :

| Macro / Appel | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → `do {} while(0)` vide |
| `ESP_LOGE` / `ESP_LOGW` | Toujours actif | Toujours actif |
| `factory_log_silence_sd_stack()` | Silencie 8 balises SD/FAT à l'exécution | Silencie 8 balises SD/FAT à l'exécution |

`FACTORY_LOG_LEVEL` est défini à la compilation par `ENABLE_FACTORY_DEBUG_LOG` dans `Factory/CMakeLists.txt`. Les logs internes d'ESP-IDF émis avant `app_main()` (bandeau de démarrage, analyse des partitions, init du pilote de flash) sont mis en silence séparément via `sdkconfig.prod_log`, appliqué par `cmake/targets.cmake` lorsque la journalisation de débogage est désactivée — ils ne peuvent pas être filtrés à l'exécution, car ils se produisent avant l'exécution de `app_main()`.

Voir [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) pour les schémas de journalisation du firmware principal.

---

## Diagrammes de flux de données

### Chemin de données du flash du firmware

```mermaid
flowchart LR
    subgraph SD_Card["Carte SD  (SPI VFS)"]
        BIN["/sdcard/esp3dfw.bin\nlecture binaire · blocs de 1 KB"]
    end
    subgraph CPU_Buf["CPU  (tampon de pile)"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["Flash interne"]
        OTA_PART["app0 / app1\npartition OTA"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### Chemin de données des pixels de l'écran

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\nstatique · RGB565 big-endian"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\nRGB565 natif après échange d'octets"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["Framebuffer du panneau RGB\nDMA continu vers le LCD"]
    end
    LB -->|"gfx_flush() transmet le pointeur"| SCR
    SCR -->|"(v >> 8) | (v << 8) par pixel"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### Mappage des coordonnées tactiles

```mermaid
flowchart LR
    subgraph GT911_HW["Matériel GT911"]
        RAW["x / y bruts\n0..x_max / 0..y_max\n(~468 × 253 signalés par le périphérique)"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## Build et configuration

### Drapeaux de fonctionnalités CMake (`Factory/CMakeLists.txt`)

| Drapeau | Effet |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` ; élève la limite de log sdkconfig à `INFO` |
| `ENABLE_SNAPSHOT` | Ajoute la capture d'écran déclenchée par GPIO0 vers la SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non utilisé** sur cette carte |

### Exigences `sdkconfig`

| Clé | Valeur requise | Raison |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` cible une adresse située sous la première partition (`0xB000`) |
| `CONFIG_SPIRAM` | `y` | Le panneau RGB ST7262 impose un framebuffer en PSRAM (`fb_in_psram = true`) |

---

## Relations avec les autres modules

| Module | Relation |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **Similaire** — BSP du firmware principal sur la même carte ; il partage `hw_config.h`, `disp_st7262` et `touch_gt911`, mais occupe une partition flash différente |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **Similaire quasi identique** — même architecture factory (ST7262 + GT911, paysage natif) pour la variante 4,3 pouces |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **Implémentation de référence** — structurellement identique ; elle ne diffère que par le pilote de panneau (ILI9341 vs ST7262), le contrôleur tactile (XPT2046 vs GT911) et le peuplement des périphériques |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **Similaire** — même modèle factory pour la variante 7 pouces |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **Dépendance** — composant `disp_st7262` encapsulé par `st7262.c` |
| [touch_drivers.md](touch_drivers.md) | **Dépendance** — composants `touch_gt911` et `bus_i2c` encapsulés par `touch.c` |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **Similaire** — scripts de build Python pour les variantes de firmware de cette carte |

---

## Décisions de conception clés

### Pas de bootloader personnalisé

Les cartes dotées d'un bouton physique BOOT/RESET (p. ex. `pibot_pendant_v1_0`) détectent un appui long dans un hook de bootloader personnalisé afin de basculer de manière autonome vers la partition factory. L'ESP32S3-8048S050C n'a pas un tel bouton, la partition factory n'est donc atteinte **que** par la commande `[ESP444]FACTORY` du firmware principal, qui :

1. Sauvegarde les données OTA actuelles dans `OTADATA_BACKUP_OFFSET`
2. Appelle `esp_ota_set_boot_partition("factory")` + `esp_restart()`

La logique de `restore_otadata_from_backup()` est identique sur toutes les cartes, quelle que soit la façon dont elles accèdent à la partition factory.

### Double échange d'octets entre `gfx.c` et `st7262.c`

`gfx.c` est partagé par toutes les applications factory de ce projet. Il applique une seule fois l'échange d'octets big-endian SPI, en accord avec l'attente native des pixels de tous les panneaux connectés en SPI (ILI9341, ST7796, …). Le bus parallèle RGB du ST7262 est le seul type de panneau exigeant du RGB565 little-endian natif, si bien que `st7262.c` annule l'échange localement dans `st7262_flush()` — ce qui laisse `gfx.c` inchangé pour toutes les variantes de carte.

### Les entrées de menu SD sont toujours présentes

Les entrées de menu de mise à jour SD sont toujours compilées, que `probe_sd_files()` ait trouvé les fichiers au démarrage ou non. La sonde SD est une vérification « au mieux » ; l'utilisateur peut insérer la carte SD après le démarrage. Lorsqu'un fichier est absent au moment de l'action, `action_sd_update()` et `action_sd_update_res()` affichent un état d'erreur explicite et se terminent sans aucun effet destructeur.
