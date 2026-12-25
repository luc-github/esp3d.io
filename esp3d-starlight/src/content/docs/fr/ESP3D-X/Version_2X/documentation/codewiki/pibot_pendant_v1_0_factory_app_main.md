---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## Aperçu

Le module `pibot_pendant_v1_0_factory_app_main` est la **couche de logique principale de l'application de récupération d'usine du PiBot Pendant v1.0**. Il s'exécute sous la forme d'une image firmware ESP-IDF indépendante, flashée dans la partition OTA `factory`, et fournit un environnement de récupération autonome et complet qui fonctionne entièrement en dehors du firmware principal du boîtier de commande.

Lorsque l'utilisateur maintient **BTN3** enfoncé au démarrage, le bootloader personnalisé détecte l'appui, sauvegarde la table de partitions OTA (`otadata`) dans un secteur de flash réservé, efface l'`otadata` active (afin que le bootloader ROM ESP-IDF sélectionne la partition d'usine), puis effectue une réinitialisation logicielle. L'application d'usine démarre ensuite, restaure `otadata` depuis la sauvegarde, affiche un menu navigable sur l'écran ILI9341 et permet à l'opérateur de démarrer sur un slot OTA donné ou de flasher un nouveau firmware / de nouvelles ressources d'interface directement depuis une carte microSD.

Ce module est le point d'entrée et l'orchestrateur de cet environnement de récupération. Il gère le flux de contrôle de plus haut niveau, la machine à états du menu, tous les appels de rendu et toutes les séquences d'écriture dans la flash.

> **Modules associés :**
> - Abstraction matérielle de l'afficheur → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - Périphériques d'entrée (boutons, encodeur, tactile, buzzer) → [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - Stockage sur carte SD → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - Hooks du bootloader qui déclenchent la récupération → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - Package de support de la carte (firmware principal) → [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## Architecture

### Limite du module

L'application de récupération d'usine est une **image firmware totalement distincte** du firmware principal du boîtier de commande. Elle se trouve dans l'arborescence `boards/pibot_pendant_v1_0/Factory/` et est compilée indépendamment. Aucun chemin de code n'est partagé avec le firmware principal à l'exécution.

```mermaid
graph TD
    subgraph "Disposition de la flash"
        BL["Bootloader\n0x0000"]
        PT["Table de partitions\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["partition factory\n(App d'usine)"]
        APP0["app0 / ota_0\n(Firmware principal)"]
        APP1["app1 / ota_1\n(Firmware principal - 8MB uniquement)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Secteur de sauvegarde\n0xB000 (avant la partition)"]
        UIRES["ui_resources\n(Partition de données personnalisée)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### Structure interne du module

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main, menu FSM, OTA actions"]

    subgraph "Display Layer - pibot_pendant_v1_0_factory_app_display"
        GFX["gfx.c\n- framebuffer, drawing primitives,\nsnapshot capture"]
        ILI["ili9341.c\n- SPI panel driver,\nILI9341 init sequence, flush"]
    end

    subgraph "Input Layer - pibot_pendant_v1_0_factory_app_input"
        BTN["buttons.c\n- GPIO polling, debounce"]
        ENC["encoder.c\n- PCNT quadrature decode"]
        TCH["touch.c\n- FT6336U I2C polling"]
        BUZ["buzzer.c\n- GPIO tone generation"]
    end

    subgraph "Storage Layer - pibot_pendant_v1_0_factory_app_storage"
        SDC["sdcard.c\n- SPI+FAT VFS mount/unmount"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## Séquence de démarrage et de récupération

Le cycle de vie de la récupération d'usine comprend trois phases distinctes réparties entre le bootloader et l'application d'usine. Il est essentiel de comprendre cette séquence avant de modifier l'un ou l'autre côté.

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as Bootloader personnalisé<br/>(hooks.c)
    participant ROM as Bootloader ROM
    participant Factory as App d'usine<br/>(main.c)
    participant Flash as Flash SPI

    User->>Bootloader: Maintien de BTN3 au démarrage
    Bootloader->>Bootloader: Détection de l'appui sur BTN3 (anti-rebond sur 5 échantillons)
    Bootloader->>Bootloader: beep_short() - accusé de réception
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• Lecture des secteurs otadata → 0xB000<br/>• Écriture de la valeur magique 0xAA55AA55 en 0xB040<br/>• Effacement de l'otadata active (0x10000)
    Bootloader->>Bootloader: beep_confirm() - succès
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: Démarrage sur la partition factory<br/>(otadata vide → factory sélectionnée)
    Factory->>Flash: restore_otadata_from_backup()<br/>• Vérification de la valeur magique en 0xB040<br/>• Lecture des entrées depuis 0xB000<br/>• Réécriture en 0x10000<br/>• Effacement du secteur de sauvegarde
    Factory->>User: Affichage du menu de récupération
    Note over Factory,User: Une coupure d'alimentation à tout moment<br/>ramène maintenant sur le bon slot OTA
```

> **Garantie de sécurité :** `restore_otadata_from_backup()` s'exécute comme toute première action dans `app_main()`, avant toute initialisation matérielle. Cela garantit qu'une coupure immédiate de l'alimentation après l'entrée en mode de récupération ramène l'appareil vers le slot OTA précédemment actif.

---

## Référence des composants

### `app_main` — Point d'entrée et boucle principale

**File:** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` est le point d'entrée de plus haut niveau appelé par la tâche de démarrage de l'ESP-IDF. Il exécute une séquence d'initialisation strictement ordonnée, construit le menu, puis pilote une boucle d'événements.

#### Ordre d'initialisation

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["Detect partitions\n(app0 always, app1 if present)"]
    I --> J["Probe SD card files\nprobe_sd_files()"]
    J --> K["Build menu_items[]"]
    K --> L["draw_menu()"]
    L --> M["Main event loop"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

Si `ili9341_init()` échoue, `app_main()` appelle `abort()` après un délai de vidage UART de 200 ms — l'afficheur est une dépendance forte ; il n'existe aucun chemin de rendu de secours.

#### Boucle d'événements principale

La boucle interroge toutes les sources d'entrée sans blocage RTOS entre elles (court timeout de 100 ms sur `button_wait_press`) :

```mermaid
flowchart LR
    LOOP(["Boucle à l'infini"]) --> SNAP["snapshot_check()\nENABLE_SNAPSHOT uniquement"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\nDétection de contact → dispatch_button()"]
    TCH --> LOOP
```

Les événements tactiles incluent une séquence de **retour visuel et sonore** avant l'appel de `dispatch_button()` :
1. `draw_button_hint_pressed(vbtn)` — repeint le cercle en violet
2. `buzzer_beep_short()` — short tone
3. 80 ms delay
4. `draw_button_hints()` — rétablit les couleurs normales
5. `dispatch_button(vbtn)` — exécute l'action

---

### Gestion des données OTA

#### `restore_otadata_from_backup`

Lit la sauvegarde du bootloader écrite en `0xB000`, valide le mot magique `0xAA55AA55` au décalage `0x40`, réécrit les deux entrées `otadata` en `0x10000` / `0x11000`, puis efface le secteur de sauvegarde afin que la restauration ne se reproduise pas lors des prochains démarrages depuis cette partition d'usine.

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **Note de portage :** `OTADATA_BACKUP_OFFSET` doit satisfaire simultanément trois contraintes :
> 1. Après la fin du bootloader (~0x5980 pour cette carte)
> 2. Avant la table de partitions (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`)
> 3. Aligné sur 4 Ko
>
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` doit être défini dans le `sdkconfig` de l'application d'usine, car `esp_flash_erase_region()` cible une adresse située sous la première partition.

#### `boot_partition`

Recherche le libellé de la partition demandée avec `esp_partition_find_first()`, la définit comme partition de démarrage via `esp_ota_set_boot_partition()`, puis appelle `esp_restart()`. En cas d'échec, le menu est redessiné avec un statut d'erreur.

---

### Système de menu

#### Modèle de données

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

Les entrées de menu sont toujours construites à partir du même ensemble ; les entrées `app1` n'apparaissent que si la partition est détectée :

| Libellé de l'entrée | Enum de l'action | Affichée quand |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Toujours |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Toujours |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Toujours |

#### Fonctions de navigation dans le menu

| Fonction | Description |
|---|---|
| `menu_move(direction)` | Déplace la sélection de `±1`, avec bouclage aux limites |
| `menu_select(index)` | Définit `menu_selected`, efface le statut et ne redessine que les entrées ancienne et nouvelle |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`, BTN2 → `menu_move(+1)`, BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | Selon `menu_items[menu_selected].action`, appelle l'action correspondante |

---

### Système de rendu

Le système de rendu utilise une approche de **push direct par ligne de balayage** : les primitives calculent les données de pixels dans de petits tampons de pile et les écrivent immédiatement dans l'ILI9341 via SPI. Il n'y a ni scène LVGL conservée ni framebuffer plein écran en RAM.

#### Disposition de l'écran

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### Fonctions de dessin

| Fonction | Ce qu'elle dessine |
|---|---|
| `draw_header()` | Efface l'écran en noir, bordure blanche, chaîne de titre, premier séparateur |
| `draw_menu()` | Redessin plein écran : en-tête + infos OTA + indicateurs SD + toutes les entrées + pied de page + barre d'indices |
| `draw_menu_item(index)` | Une seule entrée : efface la zone, boîte de surbrillance si elle est sélectionnée, libellé dans la couleur correcte |
| `draw_sd_indicators()` | Libellé `SD:` + `FW` (vert) et/ou `RES` (cyan) si des fichiers sont détectés sur la carte SD |
| `draw_footer_zone()` | Message de statut ou texte par défaut "Power off to cancel", centré |
| `draw_flashing_screen()` | En-tête + titre "Flashing…" + avertissement "Do NOT power off!" |
| `draw_progress(percent)` | Contour de la barre de progression centrée + remplissage proportionnel + texte du pourcentage |
| `draw_result(success, msg)` | Succès (`msg` en vert) ou échec ("FAILED! Power cycle." en rouge) dans la zone inférieure |
| `draw_button_hints()` | Ligne de séparation + trois boutons à icône circulaire dans la barre d'indices |
| `draw_button_hint_at(cx, cy, btn, color)` | Un cercle à double contour + une icône centrée à la position en pixels donnée |
| `draw_button_hint_pressed(btn)` | Recolore un bouton en `BTN_PRESSED_COLOR` (violet) pour le retour visuel de l'appui |

#### Dessin des icônes primitives

Les icônes sont dessinées avec des appels directs à `gfx_hline()` (aucune recherche de police ni de bitmap). Toutes les fonctions d'icônes prennent `(cx, cy)` comme centre de l'icône et sont conçues pour tenir dans un cercle de rayon 20 :

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\nAlgorithme du point milieu\nContour double trait"]
    UP["draw_up_arrow(cx,cy,color)\nPointe de flèche sur 7 lignes + fût sur 10 lignes"]
    DOWN["draw_down_arrow(cx,cy,color)\nFût sur 10 lignes + pointe de flèche sur 7 lignes"]
    CHECK["draw_check_mark(cx,cy,color)\nÉchelle ×2, épaisseur 3 px, ligne de jonction"]
    HINT["draw_button_hint_at()\ncercle + icône composite"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### Gestion de la barre d'état / du pied de page

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — stocke le message et ne redessine que la zone de pied de page
- `clear_status()` — efface le message et rétablit la valeur par défaut « Power off to cancel »
- `draw_footer_zone()` — redessin idempotent piloté par `last_status_msg`

---

### Détection des fichiers SD

`probe_sd_files()` monte la carte SD, vérifie la présence de `esp3dfw.bin` et `ui_resources.bin`, puis la démonte. Les résultats (`sd_has_fw`, `sd_has_res`) sont des booléens de niveau module utilisés par `draw_sd_indicators()`.

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

Les entrées de menu de mise à jour SD sont **toujours affichées**, indépendamment de la détection des fichiers. La détection ne contrôle que la ligne d'indicateur en `y=61`. L'opérateur peut insérer une carte SD après être entré en mode recovery et utiliser les entrées immédiatement.

---

### Action de flashage du firmware — `action_sd_update`

Flash `esp3dfw.bin` depuis la carte SD vers la partition OTA cible à l'aide de l'API OTA d'ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`).

```mermaid
flowchart TD
    A["Rechercher la partition cible\nesp_partition_find_first()"] --> B["Monter la carte SD\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["Valider la taille\n0 < size <= taille de la partition"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"Lire un bloc de 1 KB\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|plus de données| G
    I -->|tout écrit| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, 'Success! Rebooting...')"]
    L --> M["rename → esp3dfw.ok\nsdcard_unmount()\ndélai de 2 s\nesp_restart()"]

    B -->|échec| ERR["show_status error\nreturn"]
    C -->|échec| ERR
    D -->|échec| ERR
    F -->|échec| ERR2["show_status error\nreturn"]
    H -->|échec| FAIL_FLAG["ok = false\nbreak"]
    J -->|échec| FAIL_FLAG
    K -->|échec| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\nrename → esp3dfw.bad\ndélai de 3 s\ndraw_menu()"]
```

Le bloc de lecture/écriture de 1 Ko est un tampon de pile — aucune allocation sur le tas n'est nécessaire dans le chemin critique.

---

### Action de flashage des ressources — `action_sd_update_res`

Flash `ui_resources.bin` depuis la carte SD vers la partition de données personnalisée `ui_resources` à l'aide de l'API partition directe (`esp_partition_erase_range` + `esp_partition_write`). L'API OTA n'est pas utilisée car il ne s'agit pas d'une partition d'application.

Différences clés avec `action_sd_update` :
- Lit un en-tête de build de 16 octets (magie `ESP3` + chaîne de variante de 12 caractères) à l'offset 0 du fichier et le journalise avant le flashage, ce qui permet de détecter précocement les incompatibilités de variante.
- Utilise `esp_partition_erase_range()` (effacement complet de la partition) avant l'écriture.
- La partition cible est recherchée par nom `"ui_resources"` et par type `ESP_PARTITION_TYPE_DATA`.

```mermaid
flowchart TD
    A["Find 'ui_resources' data partition"] --> B["Mount SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["Read 16-byte header\nLog variant string if 'ESP3' magic present"]
    C --> D["Validate size\n0 < size <= partition size"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"Read 1KB chunk"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|more data| G
    I -->|all written| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|success| K["rename → ui_resources.ok\nesp_restart()"]
    J -->|fail| L["rename → ui_resources.bad\n3s delay\ndraw_menu()"]
```

---

### Détection tactile (hit-testing)

La barre de boutons virtuels occupe les `BTN_HINT_H` derniers pixels de l'écran. La zone de détection est volontairement plus grande que les cercles dessinés : la largeur totale de l'écran est divisée en trois colonnes égales, afin que n'importe quel appui dans le tiers inférieur soit correctement enregistré.

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` renvoie `BTN_NONE` lorsque `y < BTN_HINT_BASE_Y` (les appuis situés au-dessus de la barre d'indices sont ignorés par cette fonction et retournent au menu, en vue d'une future prise en charge de la sélection par appui).

---

### Système de captures d'écran — `ENABLE_SNAPSHOT` (facultatif)

Lors de la compilation avec `ENABLE_SNAPSHOT`, appuyer sur le **bouton BOOT (GPIO0)** capture une image brute sur la carte SD à n'importe quel moment de l'exécution.

```mermaid
flowchart TD
    POLL["snapshot_check()\nappelé depuis la boucle principale et à l'intérieur des actions de flashage"] --> CHK{"GPIO0 == 0?"}
    CHK -->|Non| DONE["return (non-bloquant)"]
    CHK -->|Oui| DEB["Anti-rebond de 50 ms\nrevérifier GPIO0"]
    DEB -->|relâché| DONE
    DEB -->|toujours 0| MOUNT["sdcard_mount()\nTrouver le prochain snap###.raw\n(parcourir les fichiers existants au premier appel)"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• Écrire un en-tête de 8 octets : largeur + hauteur\n• Préremplir le corps du fichier avec des zéros"]
    BEGIN --> REDRAW["Redessin complet de l'écran\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose, s_snap_file = NULL"]
    END --> WAIT["Attendre le relâchement de GPIO0 + anti-rebond de 50 ms"]
    WAIT --> DONE
```

Le pipeline d'instantané est transparent : `gfx_flush()` réplique chaque écriture de pixel SPI vers le fichier d'instantané ouvert via `snap_write()`, qui se positionne à l'offset de fichier correct pour chaque région rectangulaire (`x0,y0` → `x1,y1`) et écrit des pixels RGB565 en boutisme natif.

**Format de fichier brut :**
- Octets 0–3 : largeur de l'écran (`uint32_t` en little-endian)
- Octets 4–7 : hauteur de l'écran (`uint32_t` en little-endian)
- Octets 8+ : pixels RGB565 en ordre ligne (endianness natif), `width × height × 2` octets au total

Utilisez `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` pour convertir les fichiers `.raw` en PNG afin de les inspecter.

---

### Logging — `factory_log.h`

La macro `FACTORY_LOGD` est une porte d'activation à la compilation contrôlée par l'option CMake `ENABLE_FACTORY_DEBUG_LOG` :

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` est appelée comme **première instruction** de `app_main()`. Elle met en silence à l'exécution huit balises internes de pilotes ESP-IDF (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) afin d'empêcher la verbosité de la pile SD de polluer la sortie série, en particulier dans les builds de debug où la limite de log de sdkconfig est relevée à INFO.

`ESP_LOGW` et `ESP_LOGE` ne sont **jamais filtrées** — elles sont toujours émises, quel que soit `FACTORY_LOG_LEVEL`.

---

## Résumé du flux de données

```mermaid
flowchart LR
    subgraph Inputs
        BTN_HW["Boutons physiques\nBTN1 / BTN2 / BTN3\nGPIO, actif à l'état bas"]
        ENC_HW["Encodeur rotatif\nQuadrature PCNT"]
        TCH_HW["Toucher capacitif\nFT6336U sur I2C"]
        SD_HW["Carte SD\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0 (BOOT)\nDéclencheur de capture"]
    end

    subgraph "Factory App Main (ce module)"
        RESTORE["restore_otadata_from_backup()\nPremière action de app_main"]
        DISPATCH["dispatch_button()\nGestionnaire d'entrées unifié"]
        MENU_FSM["Machine à états du menu\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["Actions de flashage OTA\naction_sd_update()\naction_sd_update_res()"]
        RENDER["Rendu\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Outputs
        DISPLAY["Écran ILI9341\n240×320 RGB565 via SPI"]
        FLASH_OUT["Flash SPI\npartitions OTA\npartition ui_resources\nsecteur otadata"]
        BUZZER_OUT["Buzzer\nTon de retour lors d'un appui"]
        SNAP_FILE["SD : snap###.raw\nFichiers de capture d'écran"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## Référence des constantes clés

| Constante | Valeur | Rôle |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse flash des données OTA actives (secteur 1) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse du secteur de sauvegarde du bootloader |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle validant la présence d'une sauvegarde |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Fichier source de mise à jour du firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Fichier source de mise à jour des ressources |
| `MENU_START_Y` | `83` | Coordonnée Y du premier élément de menu |
| `MENU_ITEM_H` | `30` | Hauteur d'un élément de menu en pixels |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | Position Y du message d'état en pied de page |
| `BTN_CIRCLE_R` | `20` | Rayon des cercles d'indication des boutons |
| `BTN_HINT_H` | `49` | Hauteur totale de la barre d'indication des boutons en pixels |
| `MENU_MAX_ITEMS` | `8` | Nombre maximum d'entrées de menu |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | Centres X des cercles pour BTN1 / BTN2 / BTN3 |

---

## Compilation et flashage

L'application d'usine est compilée séparément du firmware principal. Les outils de flashage se trouvent dans [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md).

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**Drapeaux de fonctionnalités CMake** (définis dans `Factory/CMakeLists.txt`) :

| Drapeau | Effet |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Active la sortie `FACTORY_LOGD` → `ESP_LOGI` (`FACTORY_LOG_LEVEL=1`) |
| `ENABLE_SNAPSHOT` | Compile la capture d'écran via GPIO0 avec `snapshot_check()` |

---

## Décisions de conception et contraintes

| Décision | Justification |
|---|---|
| `restore_otadata_from_backup()` s'exécute avant toute initialisation matérielle | Garantit un état d'extinction sûr même si l'écran ne parvient pas à s'initialiser |
| Tampon de pile de 1 KB pour les blocs de lecture/écriture flash | Aucune allocation sur le tas ; sûr dans le pire cas d'un tas ESP32 fragmenté, dans le contexte de l'app d'usine |
| Les entrées SD restent toujours visibles, indépendamment de la détection des fichiers | L'opérateur peut insérer une carte SD après être entré en mode recovery sans relancer la détection |
| La zone de contact tactile correspond à toute la largeur de la colonne (80 px), et non au cercle dessiné (40 px) | Plus facile à toucher avec précision en situation de stress ou sans placement exact du doigt |
| Timeout non bloquant `button_wait_press(100ms)` | Maintient une interrogation de l'encodeur réactive — un blocage plus long ferait perdre des impulsions de l'encodeur |
| Renommer le fichier source en `.ok` / `.bad` après le flashage | Permet à l'opérateur de distinguer un fichier de mise à jour déjà utilisé d'un fichier neuf, sans PC |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` requis | L'app d'usine écrit volontairement dans la région pré-partition ; il s'agit d'un outil de récupération privilégié |
| Verbosité de la pile SD mise en silence à l'exécution via `factory_log_silence_sd_stack()` | Les builds de debug relèvent la limite de log de sdkconfig à INFO, ce qui rend la pile SD verbose — le silence permet de concentrer la sortie de log de l'app d'usine sur la logique de récupération |
