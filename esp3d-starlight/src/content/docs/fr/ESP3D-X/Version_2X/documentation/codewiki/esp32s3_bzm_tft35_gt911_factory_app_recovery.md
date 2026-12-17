---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

Application de la partition de secours pour la carte **ESP32-S3 BZM TFT35 GT911** — un écran 320×480 en format portrait doté d'un écran tactile capacitif GT911. Ce module contient la logique de secours principale (`main.c`) et le verrou de journalisation de débogage au moment de la compilation (`factory_log.h`). Il s'agit de l'un des quatre modules enfants de [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md).

L'application de secours présente un menu navigable au tactile qui permet à l'opérateur de :
- Démarrer directement sur **app0** ou **app1**
- Flasher une nouvelle image de firmware (`esp3dfw.bin`) depuis la carte SD vers **app0** ou **app1**
- Flasher de nouvelles ressources d'interface (`ui_resources.bin`) depuis la carte SD vers la partition **ui_resources**

Comme cette carte ne possède aucun bouton physique ni encodeur, la navigation s'effectue exclusivement au moyen de trois grandes **zones tactiles virtuelles** affichées dans la barre inférieure de l'écran (↑ / ↓ / ✓).

---

## Table des matières

1. [Architecture du module](#1-architecture-du-module)
2. [Contexte matériel](#2-contexte-matériel)
3. [Point d'entrée et séquence de démarrage](#3-point-dentrée-et-séquence-de-démarrage)
4. [Mécanisme de sauvegarde et de restauration OTA](#4-mécanisme-de-sauvegarde-et-de-restauration-ota)
5. [Système de menu](#5-système-de-menu)
6. [Mise en page et rendu de l'interface](#6-mise-en-page-et-rendu-de-linterface)
7. [Gestion des entrées](#7-gestion-des-entrées)
8. [Flux de mise à jour par carte SD](#8-flux-de-mise-à-jour-par-carte-sd)
9. [Fonction Snapshot (débogage)](#9-fonctionnalité-de-capture-décran-débogage)
10. [Système de journalisation](#10-système-de-journalisation)
11. [Constantes et configuration clés](#11-constantes-clés-et-configuration)
12. [Carte des dépendances entre composants](#12-carte-des-dépendances-des-composants)

---

## 1. Architecture du module

Ce module de secours est l'orchestrateur au niveau de l'application. Il dépend de trois modules frères ainsi que des API partagées d'ESP-IDF :

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app (parent)"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← CE MODULE"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["API ESP-IDF OTA et Flash"]
    TOOLS -->|"Flash de l'image d'usine\nvia USB/UART"| RECOVERY
```

### Responsabilités des modules enfants

| Module | Fichiers | Responsabilité |
|---|---|---|
| **recovery** (ce module) | `main.c`, `factory_log.h` | Point d'entrée de l'application, logique du menu, sauvegarde/restauration OTA, flash SD, boutons virtuels tactiles |
| **display** | `st7796.c`, `gfx.c` | Initialisation SPI du ST7796, rendu des pixels, capture de snapshot |
| **input** | `buttons.c`, `encoder.c`, `touch.c`, `touch.h` | Boutons physiques (no-op), encodeur quadrature (no-op), tactile capacitif GT911 |
| **flash_tools** | `flash_all.py`, `flash_factory.py` | Scripts côté PC pour flasher la partition d'usine via USB |

> Voir [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) et [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) pour le détail des modules frères.

---

## 2. Contexte matériel

| Caractéristique | Détail |
|---|---|
| SoC | ESP32-S3 |
| Écran | TFT 3.5″, 320×480 px, portrait |
| Contrôleur d'affichage | ST7796 via SPI |
| Contrôleur tactile | GT911 multi-touch capacitif (I2C) |
| Boutons physiques | **Aucun** — tous `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encodeur rotatif | **Aucun** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | Présent à l'initialisation ; la broche peut être NC |
| Carte SD | microSD connectée en SPI via `sdcard.c` |
| Coordonnées de l'écran | Origine en haut à gauche ; rotation via l'octet MADCTL `SCREEN_ROTATION` |

**Implication clé :** tout le chemin d'interaction utilisateur de la carte passe par la couche tactile GT911. `buttons_init()` et `encoder_init()` sont appelés pour la compatibilité du code entre cartes, mais les deux ignorent silencieusement la configuration des GPIO lorsque les broches valent `GPIO_NUM_NC`.

**Mise à l'échelle de l'interface :** la mise en page de l'application d'usine est mise à l'échelle **×4/3** par rapport à la carte de référence 240×320 (pibot_pendant_v1_0 / esp32_2432s028r). Par exemple :
- Taille de police : 8×16 → 11×21 px
- Rayon du cercle de bouton : 20 → 27 px
- Hauteur d'un élément de menu : 30 → 40 px

---

## 3. Point d'entrée et séquence de démarrage

L'application de secours est stockée dans la partition OTA **factory** et est démarrée par le firmware principal au moyen de la commande `[ESP444]FACTORY` (`esp444.cpp`). Contrairement aux autres cartes, cette carte n'a **aucun hook de bootloader personnalisé** (aucun bouton physique à maintenir lors de la mise sous tension). L'indicateur `ENABLE_CUSTOM_BOOT_LOADER` n'est pas défini dans son `CMakeLists.txt`.

```mermaid
sequenceDiagram
    participant MainFW as Firmware principal
    participant ESP444 as esp444.cpp
    participant Boot as ESP-IDF Bootloader
    participant Recovery as app_main()

    MainFW->>ESP444: commande [ESP444]FACTORY
    ESP444->>ESP444: Écrire la sauvegarde otadata à 0xB000
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: Démarrer la partition factory
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [no-op sur cette carte]
    Recovery->>Recovery: encoder_init() [no-op sur cette carte]
    Recovery->>Recovery: touch_init() [GT911 via I2C]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: Détecter les partitions app0 / app1
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: Entrer dans la boucle d'événements principale
```

### `app_main()` étape par étape

1. **Silence du bavardage des journaux SD** — appelle `factory_log_silence_sd_stack()` avant toute opération de montage SD.
2. **Restauration de otadata** — appelle `restore_otadata_from_backup()` pour rétablir les métadonnées de la partition de démarrage d'origine. Cela garantit qu'un cycle d'alimentation depuis l'application de secours ramène au slot OTA correct, et non à la partition factory.
3. **Initialisation de l'affichage** — `st7796_init()` configure le bus SPI, envoie au contrôleur ST7796 la séquence d'initialisation MADCTL / format de pixels / gamma, puis `st7796_backlight(true)` active le rétroéclairage. Arrêt en cas d'échec (retard de 200 ms avant `abort()` pour vider l'UART).
4. **Initialisation GFX** — `gfx_init()` (léger ; l'état du fichier snapshot est traité à la demande).
5. **Initialisation des périphériques** — boutons, encodeur, tactile, buzzer — tous des no-op sûrs si les broches valent `GPIO_NUM_NC`.
6. **Découverte des partitions** — `esp_partition_find_first()` vérifie la présence de `app1` ; définit `has_app1`.
7. **Construction du menu** — construit le tableau `menu_items[]` : toujours `Boot app0`, `SD→app0`, `SD→resources` ; ajoute les variantes `app1` lorsqu'elles sont présentes.
8. **Sondage SD** — `probe_sd_files()` monte/démonte la carte SD pour vérifier la présence de `esp3dfw.bin` et `ui_resources.bin`.
9. **Dessin du menu** — `draw_menu()` affiche l'écran complet.
10. **Boucle principale** — interroge l'encodeur, les boutons (via `button_wait_press(100 ms)`) et le tactile ; transmet à `dispatch_button()`.

---

## 4. Mécanisme de sauvegarde et de restauration OTA

### Contexte

Lorsque le firmware principal exécute `[ESP444]FACTORY`, il :
1. écrit les deux entrées de données OTA actives (32 octets chacune) dans un **secteur de sauvegarde à l'offset flash `0xB000`**.
2. écrit un mot magique `0xAA55AA55` en `backup_offset + 0x40`.
3. appelle `esp_ota_set_boot_partition("factory")` puis redémarre.

L'application de secours restaure cette sauvegarde **au démarrage**, avant toute interaction utilisateur, afin que :
- un **cycle d'alimentation** pendant ou après la restauration redémarre sur la partition OTA d'origine.
- le démarrage explicite de app0/app1 depuis le menu de secours rappelle `esp_ota_set_boot_partition()` avant le redémarrage — il s'agit d'une opération distincte et volontaire.

### Contraintes de la disposition de la flash

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **Avertissement :** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` cible une adresse située sous la première partition. ESP-IDF interrompt cette opération par défaut (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Le `sdkconfig` d'usine **doit** définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. C'est volontaire — l'application d'usine est un outil de secours privilégié qui gère la flash directement.

> **Note de portage :** lors de l'adaptation à une autre carte, recalculez `OTADATA_BACKUP_OFFSET` en fonction de sa disposition de partitions et mettez à jour **les deux** — ce fichier et le `esp444.cpp` du firmware principal — avec la même valeur.

### Déroulement de `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A([Début de restore_otadata_from_backup]) --> B{Lire le mot magique\nà 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\nou erreur de lecture" --> C[Retourner false\naucune sauvegarde présente]
    B -- "== 0xAA55AA55" --> D[Lire les 2 entrées OTA de\n32 octets depuis 0xB000]
    D --> E{Les deux entrées\nsont toutes à 0xFF ?}
    E -- Oui --> F[Ignorer la restauration\naller à clear_backup]
    E -- Non --> G[Effacer les deux secteurs otadata\n0x10000 et 0x11000]
    G --> H[Réécrire les entrées non vides]
    H --> F
    F --> I[Effacer le secteur de sauvegarde 0xB000]
    I --> J([Retourner true])
```

---

## 5. Système de menu

### Structure de données

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

Valeurs de `menu_action_t` :

| Constante | Action déclenchée |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### États et navigation

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1 / encodeur sens horaire\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2 / encodeur sens antihoraire\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3 / tactile OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0 / BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0 / SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : partition introuvable\ndraw_menu() + show_status()

    SDUpdate --> [*] : Flash OK → esp_restart()
    SDUpdate --> MenuIdle : Échec du flash → draw_menu()

    ResUpdate --> [*] : Flash OK → esp_restart()
    ResUpdate --> MenuIdle : Échec du flash → draw_menu()
```

### Fonctions de navigation

| Fonction | Comportement |
|---|---|
| `menu_move(direction)` | Ajuste `menu_selected` avec bouclage ; efface tout message d'état ; redessine les anciens et nouveaux éléments |
| `menu_select(index)` | Définit `menu_selected` ; efface l'état s'il est défini ; redessine uniquement les anciens et nouveaux éléments (mise à jour partielle) |
| `execute_selected_action()` | Transmet à la fonction d'action appropriée au moyen d'un `switch` sur `menu_items[menu_selected].action` |
| `dispatch_button(btn)` | Fait correspondre BTN_1→haut, BTN_2→bas, BTN_3→exécuter ; point d'entrée unifié pour les événements physiques et tactiles |

---

## 6. Mise en page et rendu de l'interface

### Carte des régions de l'écran (320×480)

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### Fonctions de rendu

| Fonction | Dessine |
|---|---|
| `draw_header()` | Efface l'écran, double bordure, chaîne de titre, séparateur à y=40 |
| `draw_menu()` | Plein écran : en-tête + libellé OTA actif + indicateurs SD + tous les éléments du menu + pied de page + indices de boutons |
| `draw_menu_item(index)` | Élément unique : remplit l'arrière-plan, boîte de surbrillance facultative, texte du libellé |
| `draw_sd_indicators()` | « SD: FW RES » avec des couleurs par jeton (FW=vert, RES=cyan) |
| `draw_footer_zone()` | Message d'état actif, ou « Power off to cancel » en gris lorsqu'aucun statut n'est défini |
| `draw_button_hints()` | Ligne de séparation grise + trois boutons virtuels circulaires avec icône |
| `draw_button_hint_at(cx, cy, btn, color)` | Cercle à double contour + flèche directionnelle ou icône de coche |
| `draw_button_hint_pressed(btn)` | Redessine cet indice de bouton en violet pour un retour visuel d'appui transitoire |
| `draw_flashing_screen()` | En-tête + titre « Flashing… » + avertissement « Do NOT power off! » |
| `draw_progress(percent)` | Barre de progression à contour remplie en vert + texte du pourcentage |
| `draw_result(success, msg)` | « Success! Rebooting… » (vert) ou « FAILED! Power cycle. » (rouge) |
| `show_status(msg, color)` | Met à jour `last_status_msg` / `last_status_color` et redessine le pied de page |
| `clear_status()` | Efface `last_status_msg` et redessine le pied de page |

### Dessin des icônes

Les icônes sont dessinées avec des appels bruts à `gfx_hline()` — aucune ressource de police ou d'image n'est utilisée, ce qui rend l'application d'usine entièrement autonome, sans dépendance de la partition `ui_resources` :

| Bouton | Icône | Construction |
|---|---|---|
| BTN_1 (↑) | Flèche vers le haut | Tête triangulaire s'élargissant sur 7 lignes + hampe de 10 lignes et 7 px de large |
| BTN_2 (↓) | Flèche vers le bas | Hampe de 10 lignes + tête triangulaire se rétrécissant sur 7 lignes |
| BTN_3 (✓) | Coche | Bras gauche court jusqu'au sommet + bras droit long, 4 px d'épaisseur |

Le contour du cercle utilise l'algorithme entier du point médian (Bresenham) via `draw_circle()`. Chaque bouton dessine un double contour (rayon `r` et `r-1`) pour renforcer le poids visuel.

### Couleurs

| Symbole | Valeur RGB565 | Utilisation |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Boîte d'arrière-plan de l'élément sélectionné |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | Texte de l'élément sélectionné |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | Contours des cercles des boutons Haut/Bas |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | Contour du cercle du bouton de confirmation |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | Retour visuel d'appui transitoire (violet) |

---

## 7. Gestion des entrées

### Convergence des sources d'entrée

Les trois sources d'entrée convergent vers `dispatch_button()` :

```mermaid
graph LR
    ENC["Encodeur rotatif\nencoder_read()\n[renvoie 0 sur cette carte]"]
    BTN["Boutons physiques\nbutton_wait_press(100ms)\n[renvoie BTN_NONE]"]
    TCH["Touch GT911\ntouch_read()"]

    ENC -- "CW → BTN_1\nCCW → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n(ou BTN_NONE après le délai)" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["Retour visuel + buzzer\n(80 ms)"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### Disposition des zones tactiles

`touch_hint_hit_test(x, y)` divise la barre d'indices pleine largeur en trois zones de toucher égales. La zone de toucher est volontairement plus large que les cercles dessinés pour faciliter le toucher sur le petit panneau :

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

Tout toucher avec `y < BTN_HINT_BASE_Y` renvoie `BTN_NONE`.

### Détection de front montant

Le maintien tactile est empêché en suivant `touch_was_pressed` d'une itération de boucle à l'autre. Seule la **transition de non-appuyé à appuyé** déclenche une action, ce qui évite les déclenchements répétés lorsqu'un doigt reste posé sur l'écran.

### Comportement des boutons physiques et de l'encodeur sur cette carte

`buttons_init()` détecte que tous les `BUTTON_n_PIN = GPIO_NUM_NC` (masque de broches == 0) et ignore complètement la configuration GPIO. `button_wait_press(100 ms)` renvoie donc toujours `BTN_NONE` après le délai, et ne sert que de temporisation d'interrogation de 100 ms qui maintient une vérification de l'encodeur réactive.

`encoder_init()` détecte de même des broches invalides (`!GPIO_IS_VALID_GPIO`) et laisse `s_initialized = false` ; `encoder_read()` renvoie 0 sans condition. La branche encodeur de la boucle a un surcoût matériel nul sur cette carte.

---

## 8. Flux de mise à jour par carte SD

### Conventions de fichiers

| Chemin SD | Objectif | Renommé après le flash |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Image firmware à flasher | → `esp3dfw.ok` (succès) ou `esp3dfw.bad` (échec) |
| `/sdcard/esp3dfw.ok` | Marqueur de la dernière flash de firmware réussie | — |
| `/sdcard/ui_resources.bin` | Image de ressources d'interface à flasher | → `ui_resources.ok` ou `ui_resources.bad` |

### `action_sd_update(target_label)` — Flash de firmware

Utilise l'API OTA d'ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Appelle `esp_ota_abort` si une quelconque étape échoue.

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Rechercher la partition APP\npar libellé}
    B -- introuvable --> ERR1[show_status : Partition introuvable]
    B -- trouvé --> C{sdcard_mount}
    C -- échec --> ERR2[show_status : Aucune carte SD !]
    C -- ok --> D{fopen esp3dfw.bin}
    D -- échec --> ERR3[show_status : Aucun esp3dfw.bin !]
    D -- ok --> E[Obtenir la taille du fichier\nvalider ≤ taille de la partition]
    E -- invalide --> ERR4[show_status : Taille de firmware invalide !]
    E -- valide --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- échec --> ERR5[show_status : Échec du début OTA !]
    G -- ok --> H[Boucle lecture + écriture\nblocs de 1 KB\ndraw_progress par %]
    H --> I{Tout écrit correctement ?}
    I -- non --> J[esp_ota_abort\ndraw_result false]
    I -- oui --> K[esp_ota_end]
    K -- échec --> J
    K -- ok --> L[esp_ota_set_boot_partition]
    L -- échec --> J
    L -- ok --> M[draw_result true\nrenommer .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[renommer .bin → .bad\nsdcard_unmount\ndélai de 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — Flash des ressources

Utilise directement `esp_partition_erase_range()` + `esp_partition_write()` au lieu de l'API OTA, car la partition `ui_resources` est une partition de **données**, et non une partition d'application. La même validation de la taille du fichier, la même boucle par blocs de 1 KB, la barre de progression et le schéma de renommage en cas de succès/échec s'appliquent.

**Vérification de la variante de build :** Les 16 premiers octets de `ui_resources.bin` sont lus avant le flash. Si les 4 premiers octets sont `"ESP3"`, les octets 4 à 15 contiennent la chaîne de variante de build (écrite par `generate_resources.py`). Cela est journalisé via `FACTORY_LOGD` afin de permettre une détection précoce des archives de ressources non correspondantes — une variante incorrecte sera flashée sans erreur, mais peut s'afficher incorrectement dans le firmware principal.

### Suivi de la progression

`draw_progress(percent)` n'est appelée que lorsque le pourcentage entier change (`percent != last_percent`), ce qui minimise le trafic sur le bus SPI pendant la boucle d'écriture. La fonction redessine toujours le contour de la barre de progression afin de prendre en charge les redessins plein écran déclenchés par la fonctionnalité facultative de capture d'écran.

---

## 9. Fonctionnalité de capture d'écran (débogage)

Contrôlée à la compilation par `ENABLE_SNAPSHOT` dans `Factory/CMakeLists.txt`. Lorsqu'elle est activée, GPIO0 (le bouton BOOT sur le module ESP32-S3) sert de déclencheur de capture.

### Mécanisme

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (bouton BOOT)
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as carte SD

    GPIO->>SC: Niveau = 0 (appuyé)
    SC->>SC: Anti-rebond de 50 ms + revérification
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: Écrire un en-tête de 8 octets (largeur, hauteur)
    GFX->>SD: Pré-remplir avec des zéros (trame complète)
    ST->>GFX: Redessin complet (draw_menu ou draw_flashing_screen + draw_progress)
    Note over GFX,SD: Chaque appel à gfx_hline/fill_rect/draw_string\nécrit les pixels à la fois sur l'écran ET dans le fichier ouvert
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: Attendre le relâchement de GPIO0 + anti-rebond de 50 ms
```

### Format des fichiers

Binaire brut, sans compression :

| Décalage | Taille | Contenu |
|---|---|---|
| 0 | 4 octets | Largeur de l'écran (uint32 little-endian) |
| 4 | 4 octets | Hauteur de l'écran (uint32 little-endian) |
| 8 | `width × height × 2` octets | Pixels RGB565, ordre ligne par ligne |

Les fichiers sont nommés `snap000.raw`, `snap001.raw`, … `snap_find_next_number()` recherche le premier index manquant au début de la première capture afin d'éviter d'écraser les captures précédentes.

### Redessin adaptatif au contexte

| État de `s_snap_in_flash` | Ce qui est redessiné |
|---|---|
| `false` (le menu est visible) | `draw_menu()` + message d'état actif (le cas échéant) |
| `true` (flash SD en cours) | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

`snapshot_check()` est non bloquant lorsque GPIO0 est à l'état haut, elle peut donc être appelée librement dans la boucle principale et à l'intérieur de la boucle d'écriture du flash sans affecter le débit lorsque le bouton n'est pas enfoncé.

---

## 10. Système de journalisation

### `factory_log.h` — Verrou à la compilation

Verrou de journalisation à deux niveaux, indépendant du niveau de log sdkconfig :

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` se développe en |
|---|---|
| `0` (production, par défaut) | `do {} while (0)` — aucun surcoût à l'exécution |
| `≠ 0` (débogage) | `ESP_LOGI(tag, ...)` |

`FACTORY_LOG_LEVEL` est injecté par `-DFACTORY_LOG_LEVEL=1` dans `Factory/CMakeLists.txt` lorsque l'option `ENABLE_FACTORY_DEBUG_LOG` est à `ON`.

Les appels à `ESP_LOGW` / `ESP_LOGE` dans tout `main.c` sont **toujours** actifs et jamais soumis au verrou, ce qui garantit que les erreurs inattendues restent toujours visibles quel que soit le mode de build.

### `factory_log_silence_sd_stack()`

Appelé en premier dans `app_main()`, avant toute opération SD. Supprime à l'exécution les tags de log ESP-IDF suivants via `esp_log_level_set(..., ESP_LOG_NONE)` :

`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`

**Pourquoi cela est nécessaire dans les builds de débogage :** Définir `FACTORY_LOG_LEVEL=1` élève le plafond de log à la compilation dans sdkconfig à `INFO` pour tous les tags. Sans cette suppression à l'exécution, chaque montage/démontage SD sature l'UART de messages internes de la pile SD qui masquent la logique propre de l'application de récupération.

**Mécanisme complémentaire :** Les logs internes d'ESP-IDF émis *avant* `app_main()` (analyse de la flash SPI, table des partitions, bandeau de démarrage) ne peuvent pas être supprimés à l'exécution. Ils sont traités séparément dans les builds de production par `sdkconfig.prod_log`, appliqué via `cmake/targets.cmake`.

---

## 11. Constantes clés et configuration

### Constantes de la disposition de la flash

| Constante | Valeur | Description |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse de base des deux secteurs de données OTA de 4 KB |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Taille d'un secteur de données OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'une entrée de données OTA en octets |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Secteur utilisé comme sauvegarde (doit correspondre à `esp444.cpp`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage en octets du mot magique dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur sentinelle confirmant l'existence d'une sauvegarde valide |

> **Important :** `OTADATA_BACKUP_OFFSET` doit rester **synchronisé** avec le `esp444.cpp` du firmware principal. Les deux fichiers doivent utiliser des valeurs identiques.

### Constantes de la disposition de l'interface

| Constante | Valeur | Description |
|---|---|---|
| `MENU_START_Y` | `111` | Coordonnée Y du bord supérieur du premier élément du menu |
| `MENU_ITEM_H` | `40` | Hauteur de chaque emplacement d'élément de menu en pixels |
| `MENU_PAD_X` | `20` | Marge gauche/droite pour les éléments du menu |
| `FONT_WIDTH` | `11` | Pixels par colonne de caractère (police 8×16 mise à l'échelle ×4/3) |
| `FONT_HEIGHT` | `21` | Pixels par ligne de caractère |
| `BTN_CIRCLE_R` | `27` | Rayon du cercle du bouton virtuel en pixels |
| `BTN_HINT_H` | `63` | Hauteur totale de la barre des boutons virtuels (2×27+9) |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | Y supérieur de la barre des boutons virtuels |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | X central du cercle BTN_1 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | X central du cercle BTN_2 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | X central du cercle BTN_3 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Y du texte d'état / de pied de page |

### Constantes de chemins de fichiers SD

| Constante | Valeur |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. Carte des dépendances des composants

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nFACTORY_LOGD macro\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["APIs ESP-IDF"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"appels de draw_*"| GFX
    MAIN -->|"init matériel + rétroéclairage"| ST7796
    GFX -->|"données de pixels via SPI"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### Flux de données : événement tactile → action de récupération

```mermaid
sequenceDiagram
    participant HW as Matériel GT911
    participant T as touch.c
    participant M as main.c (boucle)
    participant D as dispatch_button()
    participant A as Action (boot / flash)
    participant G as gfx.c / st7796.c

    HW->>T: Données tactiles I2C prêtes
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: Vérification du front montant (touch_was_pressed == false)
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3) [violet]
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints() [restaure les couleurs]
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%) [par KB écrit]
    A-->>M: esp_restart() en cas de succès\nou draw_menu() en cas d'échec
```

---

## Documentation associée

| Document | Description |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | Module parent — vue d'ensemble complète de l'application d'usine |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Pilote ST7796 + couche de rendu GFX |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Pilotes tactile GT911, boutons et encodeur |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | Scripts de flash côté PC |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | Board Support Package (contexte du firmware principal) |
| [factory_bootloader.md](factory_bootloader.md) | Hooks bootloader personnalisés (autres cartes — non applicable ici) |
