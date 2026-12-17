---
title: "ESP32S3-BZM-TFT35-GT911 Factory App"
---

# ESP32S3-BZM-TFT35-GT911 Factory App

## Aperçu

`esp32s3_bzm_tft35_gt911_factory_app` est l'**application de la partition de récupération (factory)** pour la carte ESP32-S3 BZM TFT35 GT911 — un écran SPI de 3,5 pouces, 320×480, équipé d'un contrôleur tactile capacitif GT911.

L'application factory occupe une partition flash dédiée, `factory`, et fonctionne comme un **environnement de récupération autonome**, indépendant du firmware principal du boîtier de commande. Ses responsabilités sont :

- **Récupération du firmware** : flasher un nouveau binaire de firmware principal (`esp3dfw.bin`) depuis la carte SD vers `app0` ou `app1`.
- **Récupération des ressources** : flasher un nouveau binaire de ressources d'interface (`ui_resources.bin`) depuis la carte SD vers la partition `ui_resources`.
- **Basculement de la partition de démarrage** : rediriger manuellement le démarrage vers `app0` ou `app1`.
- **Préservation de l'état OTA** : restaurer le pointeur de démarrage OTA de l'ESP32 (`otadata`) à partir d'une sauvegarde écrite par le firmware principal avant le passage en mode factory, afin qu'une coupure d'alimentation pendant la récupération revienne à la partition correcte.

### Caractéristiques spécifiques à la carte

| Fonctionnalité | Détail |
|---|---|
| Affichage | 3,5" 320×480 SPI (contrôleur ST7796), portrait |
| Tactile | GT911 capacitif, I2C — **seul dispositif d'entrée** |
| Boutons physiques | Aucun — tous en `GPIO_NUM_NC` |
| Encodeur rotatif | Non peuplé — `GPIO_NUM_NC` |
| Buzzer | Non peuplé — `GPIO_NUM_NC` |
| Carte SD | Interface SPI (bus distinct de l'affichage) |
| Police | Bitmap 11×21 (mise à l'échelle pour 320×480) |
| Bootloader personnalisé | **Non utilisé** — la récupération est déclenchée par logiciel (`[ESP444]FACTORY`) |

Aucun bouton physique, encodeur ni buzzer n'étant peuplé, l'interaction avec l'utilisateur se fait **uniquement par le tactile**, au moyen de trois boutons virtuels dessinés en bas de l'écran. Toutes les gardes d'abstraction matérielle (`GPIO_IS_VALID_GPIO`) garantissent que le code compile et s'exécute correctement même lorsque ces GPIO optionnels sont absents.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Flash["Partitions de flash"]
        FACTORY["factory (cette application)"]
        APP0["app0 (firmware principal)"]
        APP1["app1 (firmware principal)"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["secteur de sauvegarde 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n(main.c)"]
        RESTORE["restore_otadata_from_backup"]
        MENU["Menu de récupération\n(draw_menu / menu_move / dispatch_button)"]
        FLASH_FW["action_sd_update\n(flash OTA du firmware)"]
        FLASH_RES["action_sd_update_res\n(écriture brute des ressources)"]
        BOOT["action_boot_partition\n(esp_ota_set_boot_partition)"]

        subgraph Display["Sous-système d'affichage"]
            GFX["gfx.c - couche GFX"]
            ST7796["st7796.c - pilote SPI"]
            SNAP["Moteur d'instantanés"]
        end

        subgraph InputSS["Sous-système d'entrée"]
            TOUCH["touch.c (GT911 I2C)"]
            BTN["buttons.c (tout NC)"]
            ENC["encoder.c (NC)"]
            BUZ["buzzer.c (NC)"]
        end

        SD["sdcard.c (SPI)"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### Séquence de démarrage

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as app_main d'usine
    participant OTAB as secteur de sauvegarde otadata
    participant DISP as Écran ST7796
    participant IN as Tactile (GT911)
    participant SD as Carte SD

    BL->>FA: Lance la partition d'usine
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: Restaure le pointeur OTA du firmware principal pour que<br/>l'extinction revienne à la bonne partition

    FA->>DISP: st7796_init() + rétroéclairage activé
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - GT911 via I2C
    FA->>SD: probe_sd_files() - détection de esp3dfw.bin / ui_resources.bin
    FA->>FA: Création des éléments de menu (app0 / app1 / SD→app0 / SD→res)
    FA->>DISP: draw_menu()

    loop Boucle d'événements principale
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - aucune action sur cette carte
        FA->>FA: button_wait_press() - aucune action sur cette carte
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## Structure des fichiers

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## Description des sous-modules

### Logique de l'application principale
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

Le cœur de l'application factory. Il contient :

- **`app_main`** — point d'entrée : restaure l'état OTA, initialise tous les périphériques, construit le menu et exécute la boucle d'événements principale.
- **Gestion de l'état OTA** — `restore_otadata_from_backup()` lit la sauvegarde de l'otadata depuis un secteur flash réservé (écrite par `esp444.cpp` du firmware principal avant le passage en mode factory) et la réécrit. Cela garantit que la partition d'application correcte est restaurée même si l'utilisateur coupe l'alimentation pendant la récupération.
- **Menu de récupération** — liste `menu_item_t` avec sélection par boîte de surbrillance, `menu_move()`, `menu_select()`, rendue par `draw_menu()` et sa famille de fonctions auxiliaires `draw_*` (en-tête, pied de page, indicateurs SD, indices de boutons, barre de progression, résultat).
- **Barre de boutons virtuels** — comme aucun bouton physique n'existe, trois cibles tactiles (▲ ▼ ✓) sont dessinées en bas de l'écran. `touch_hint_hit_test()` convertit une coordonnée de toucher en `BTN_1`/`BTN_2`/`BTN_3`. `dispatch_button()` traduit cela en navigation dans le menu ou en exécution d'une action.
- **Flash du firmware depuis la SD** (`action_sd_update`) — écriture par blocs basée sur l'API OTA, avec une barre de progression et un renommage automatique en `.ok` / `.bad` une fois terminée.
- **Flash des ressources depuis la SD** (`action_sd_update_res`) — écriture brute via `esp_partition_write` dans la partition `ui_resources`, avec suivi de la progression et journalisation de la variante d'en-tête de compilation.
- **Sous-système de capture** (conditionné par `ENABLE_SNAPSHOT`) — le bouton GPIO0 / BOOT déclenche une capture plein écran dans un fichier `.raw` de la carte SD ; `snapshot_check()` est appelé tout au long de la boucle d'événements et pendant les opérations de flash.
- **`factory_log.h`** — fournit `FACTORY_LOGD` (mis en silence à la compilation lorsque `ENABLE_FACTORY_DEBUG_LOG` est désactivé) et `factory_log_silence_sd_stack()` (met en silence à l'exécution les balises des pilotes SD/FAT pour éviter le bruit dans les journaux des builds de débogage).

---

### Sous-système d'affichage
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

Une pile d'affichage à deux couches située sous les appels graphiques de l'application factory, sans dépendance à LVGL ni au BSP :

**`st7796.c`** — pilote SPI autonome pour l'écran à contrôleur ST7796, réimplémenté directement au-dessus du pilote `spi_master` d'ESP-IDF (même approche que `ili9341.c` dans `pibot_pendant_v1_0`). Il gère la réinitialisation matérielle, la séquence de commandes d'initialisation (sleep-out, rotation MADCTL, format de pixels, tables gamma) et la transmission de pixels par blocs.

**`gfx.c`** — bibliothèque graphique 2D légère, sans frame buffer, construite au-dessus de `st7796_flush` :

| Fonction | Rôle |
|---|---|
| `gfx_init()` | Initialiseur de remplacement |
| `gfx_clear(color)` | Remplit tout l'écran ligne par ligne à l'aide d'un tampon de ligne statique |
| `gfx_draw_char(x,y,c,fg,bg)` | Affiche un caractère à partir du bitmap `font11x21` intégré |
| `gfx_draw_string(x,y,str,fg,bg)` | Affiche une chaîne terminée par un caractère nul via `gfx_draw_char` |
| `gfx_hline / gfx_vline` | Lignes horizontales / verticales |
| `gfx_rect / gfx_fill_rect` | Rectangle en contour / rempli |
| `gfx_flush(x0,y0,x1,y1,data,n)` | Interne — envoie les pixels à `st7796_flush` et, facultativement, au fichier de capture |

**Moteur de capture** (conditionné par `ENABLE_SNAPSHOT`) : lorsque `gfx_snapshot_begin(filepath)` est appelé, chaque `gfx_flush` suivant écrit simultanément ses pixels dans le fichier `.raw` ouvert, au décalage d'octets correct. Un redessin plein écran remplit complètement le fichier ; `gfx_snapshot_end()` le ferme. Format : en-tête de 8 octets (largeur + hauteur en `uint32_t LE`) suivi de pixels RGB565 bruts, en boutisme natif (permutation d'octets annulée par rapport au grand endian du SPI).

---

### Sous-système d'entrée
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

Quatre pilotes d'entrée matérielle, tous protégés par `GPIO_IS_VALID_GPIO`, de sorte qu'ils n'ont aucun effet lorsque les broches sont en `GPIO_NUM_NC` :

| Pilote | Puce / Méthode | État sur cette carte |
|---|---|---|
| `buttons.c` | GPIO actif à l'état bas, rebond 50 ms | Tous NC — aucune action |
| `encoder.c` | PCNT ESP-IDF, quadrature, 4 impulsions/crémallière | NC — aucune action |
| `touch.c` | GT911 I2C via le composant partagé `touch_gt911` | **Actif — entrée principale** |
| `buzzer.c` | Onde carrée en bit-banging à 2700 Hz, 40 ms | NC — aucune action |

Contrairement au pilote tactile de la carte 8048s070c, le `touch_read()` de cette carte ne **rescale pas** les coordonnées — le GT911 détecte automatiquement la résolution native de son panneau et renvoie directement des coordonnées de pixels calibrées (configuré via `x_max = 0` / `y_max = 0` dans `touch_gt911_config_t`). Les transformations d'orientation (swap_xy, invert_x/y) sont configurées par des drapeaux de `hw_config.h` transmis au pilote.

---

### Sous-système de stockage
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

Un pilote minimal pour carte SD en SPI, utilisant `esp_vfs_fat_sdspi_mount` pour l'accès au système de fichiers FAT. Il expose `sdcard_mount()` et `sdcard_unmount()`. Le bus SPI est initialisé une seule fois lors du premier montage, puis réutilisé au cours des cycles de montage/démontage suivants, ce qui évite toute interférence avec l'écran TFT (qui utilise un hôte SPI distinct). Point de montage : `/sdcard`.

---

### Outils de développement
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

Quatre scripts utilitaires Python pour le déploiement et le développement :

| Script | Rôle |
|---|---|
| `flash_all.py` | Enveloppe `esptool` — flash du bootloader + des partitions + de la factory ± firmware ; modes : `--recovery`, `--full`, `--fw` |
| `flash_factory.py` | Ne flash que la partition factory ; détecte automatiquement l'offset à partir du CSV de la table de partitions |
| `generate_font/generate_font.py` | Convertit une police TTF en un couple de fichiers bitmap `font_WxH.c/.h` à intégrer dans l'application factory (utilise Pillow) |
| `raw2png/snap2png.py` | Convertit les fichiers de capture `.raw` RGB565 en images PNG (utilise Pillow) |

---

## Flux de données principaux

### Flash du firmware depuis la carte SD

```mermaid
flowchart TD
    A([L'utilisateur appuie sur la coche SD vers app0]) --> B[sdcard_mount]
    B --> C{esp3dfw.bin existe ?}
    C -- Non --> D[show_status : Aucun esp3dfw.bin sur la SD]
    C -- Oui --> E[esp_ota_begin sur la partition cible]
    E --> F[draw_flashing_screen]
    F --> G[Boucle fread par blocs vers esp_ota_write\navec mises à jour de draw_progress]
    G --> H{Écriture OK ?}
    H -- Non --> I[esp_ota_abort\nrenomme .bin en .bad\ndraw_result FAILED\nvTaskDelay 3s puis draw_menu]
    H -- Oui --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[renomme .bin en .ok\nsdcard_unmount]
    K --> L[draw_result Success\nvTaskDelay 2s\nesp_restart]
```

### Restauration de la sauvegarde OTA

```mermaid
flowchart TD
    A([app_main démarre]) --> B[esp_flash_read à OTADATA_BACKUP_OFFSET + 0x40]
    B --> C{magic == 0xAA55AA55 ?}
    C -- Non --> D[Ignorer la restauration - aucune sauvegarde présente]
    C -- Oui --> E[Lire deux entrées OTA de 32 octets depuis le secteur de sauvegarde]
    E --> F{Les deux entrées sont toutes à 0xFF ?}
    F -- Oui --> G[Ignorer l'écriture - passer à l'effacement de la sauvegarde]
    F -- Non --> H[esp_flash_erase_region : deux secteurs otadata]
    H --> I[esp_flash_write réécrit les entrées valides dans otadata]
    I --> G
    G --> J[esp_flash_erase_region du secteur de sauvegarde\nempêcher une double restauration au prochain démarrage]
```

---

## Constantes et adresses clés

| Constante | Valeur | Rôle |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Début de la partition de données OTA de l'ESP32 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Secteur de sauvegarde réservé (sous la table de partitions) |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle permettant de détecter une sauvegarde valide |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Source binaire du firmware sur la carte SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Source binaire des ressources sur la carte SD |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Couleur de fond de la boîte de sélection |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | Centres X des boutons virtuels |
| `BTN_CIRCLE_R` | `27` | Rayon du cercle des boutons virtuels (px) |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | Taille de cellule de la police bitmap intégrée |
| `PULSES_PER_DETENT` | `4` | Fronts quadratures de l'encodeur par clic de crant |
| `BEEP_FREQ_HZ` | `2700` | Fréquence de l'onde carrée du buzzer |
| `BEEP_DURATION_MS` | `40` | Durée du bip du buzzer |

> **⚠ Exigence de configuration** : le `sdkconfig` de l'application d'usine doit définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`, car `esp_flash_erase_region` cible des adresses situées sous la première partition déclarée (le secteur de sauvegarde otadata à `0xB000`). C'est volontaire — l'application d'usine est un outil de récupération privilégié.

> **⚠ Note de portage** : `OTADATA_BACKUP_OFFSET` (0xB000) et les offsets exacts des entrées OTA doivent correspondre **exactement** à ceux de `esp444.cpp` dans le firmware principal. Lors du portage vers une carte dont la taille du bootloader ou l'offset de la table de partitions diffère, recalculez et mettez à jour les deux fichiers ensemble.

---

## Relation avec les autres modules

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** — Le BSP est utilisé uniquement par le **firmware principal**. L'application d'usine pilote l'affichage directement grâce à son propre pilote autonome `st7796.c`, sans LVGL ni la couche d'abstraction du BSP, mais réutilise les composants pilotes matériels partagés `touch_gt911` et `bus_i2c`.
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** — L'application d'usine réutilise les pilotes partagés `touch_gt911` et `bus_i2c` de la bibliothèque de pilotes matériels, ce qui évite de réimplémenter le protocole I2C du GT911. Ce n'est pas le cas de l'affichage, qui est réimplémenté de manière autonome.
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** — Les `build_scripts/` au niveau de la carte (`build_one.py`, `common.py`, `variants.py`) orchestrent la compilation du binaire d'usine à travers les variantes de firmware.
- **Applications d'usine sœurs** — Architecturalement identiques à [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) et [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Différences clés par rapport à pibot_pendant_v1_0 : affichage SPI ST7796 (contre ILI9341 SPI), tactile capacitif GT911 en I2C (contre XPT2046 SPI résistif), aucun bouton physique, pas de bootloader personnalisé, panneau plus grand de 320×480 avec une police de 11×21. Différences clés par rapport à 8048s070c : affichage SPI (contre EK9716 RGB parallèle), 320×480 en portrait (contre 800×480), aucun recalage de coordonnées nécessaire pour le GT911.


## Documents liés (analyse approfondie)

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
