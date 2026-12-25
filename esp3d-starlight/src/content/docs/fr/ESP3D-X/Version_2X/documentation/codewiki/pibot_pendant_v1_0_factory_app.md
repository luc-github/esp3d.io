---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## Aperçu

Le **PiBot Pendant v1.0 Factory App** est un firmware de récupération autonome qui s'exécute depuis une partition flash `factory` dédiée, complètement indépendant des partitions OTA de l'application principale. Il fournit un menu de récupération navigable au tactile et aux boutons, permettant aux utilisateurs de :

- **Démarrer** sur les partitions OTA `app0` ou `app1`
- **Flasher un firmware** depuis une carte SD (`esp3dfw.bin`) vers une partition OTA via l'API OTA ESP-IDF
- **Flasher les ressources d'interface** depuis une carte SD (`ui_resources.bin`) vers la partition `ui_resources`
- **Restaurer otadata** à partir d'une sauvegarde écrite par le bootloader, afin qu'une coupure d'alimentation pendant la récupération revienne toujours à la partition OTA précédemment active

Ce module est volontairement minimal — il utilise des pilotes C légers et autonomes (pas de LVGL, pas de framework esp3d) et communique directement avec le matériel afin de garder la partition de récupération petite et fiable.

> **Modules associés :**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — le bootloader personnalisé qui détecte un appui long sur le bouton d'entrée en récupération, sauvegarde et efface `otadata`, puis saute vers cette application factory
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — le BSP du firmware principal (basé sur LVGL) ; il partage le même matériel, mais constitue un firmware distinct et complet

---

## Aperçu de l'architecture

```mermaid
flowchart TD
    BL["Bootloader personnalisé\n(pibot_pendant_v1_0_bootloader)"]
    FA["Application factory - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["Couche d'affichage\npibot_pendant_v1_0_factory_app_display"]
    INPUT["Couche d'entrée\npibot_pendant_v1_0_factory_app_input"]
    STOR["Couche de stockage\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Outils Python\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"BTN3 maintenu au démarrage :\nsauvegarde de otadata → saut"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"déploiement via esptool\n(développement / production)"| FA
```

### Contexte de la disposition des partitions

```mermaid
block-beta
    columns 1
    block:FLASH["ESP32 SPI Flash (8 MB)"]:1
        BL2["Bootloader  0x0001000"]
        BK["otadata Backup (raw)  0x000B000"]
        PT["Partition Table  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

La partition `factory` se trouve à l'adresse `0x7A0000` dans le layout 8 Mo. À chaque entrée en récupération, le bootloader personnalisé :
1. Lit les deux entrées `otadata` et les sauvegarde telles quelles à l'adresse `0xB000` (un secteur brut en dehors de toutes les partitions), avec le mot magique `0xAA55AA55`
2. Efface `otadata` pour empêcher le ROM de charger une application OTA avant que l'application factory ne puisse la restaurer
3. Saute vers la partition `factory`

Au démarrage, `app_main` **restaure immédiatement** `otadata` à partir de la sauvegarde avant d'initialiser le moindre matériel, afin qu'une coupure d'alimentation depuis le menu de récupération revienne toujours à la dernière partition OTA connue comme valide.

---

## Structure des sous-modules

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["Module application factory"]
        MAIN["Application principale\nmain.c\n─────────────────\nSystème de menu\nActions de flash OTA\nRestauration d'otadata\nCapture d'instantané"]
        DISP["Affichage\ngfx.c · ili9341.c\n─────────────────\nPilote SPI ILI9341\nCouche GFX logicielle\nCanal d'instantané"]
        INPUT["Pilotes d'entrée\nbuttons.c · encoder.c\ntouch.c\n─────────────────\nBoutons à anti-rebond\nEncodeur PCNT\nTactile FT6336U I²C"]
        STOR["Stockage\nsdcard.c\n─────────────────\nMontage/démontage SD SPI\nÉcriture de partition OTA"]
        TOOLS["Outils Python\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\nFlash · Génération de police\nConversion d'instantané"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| Sous-module | Fichiers source | Documentation |
|---|---|---|
| **Application principale** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **Display** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **Pilots d'entrée** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **Storage** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Outils Python** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## Séquence de démarrage de l'application

```mermaid
sequenceDiagram
    participant BL as Custom Bootloader
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as ILI9341 Display
    participant SD as SD Card

    BL->>FLASH: Read otadata, write backup to 0xB000 + magic 0xAA55AA55
    BL->>FLASH: Erase otadata (both sectors)
    BL->>APP: Jump to factory partition

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: Reads 0xB000, checks magic,<br/>restores entries, erases backup
    APP->>DISP: ili9341_init() → backlight on
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → probe FW + RES files
    APP->>DISP: draw_menu()

    loop Main Event Loop
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## Menu de récupération

Le menu est construit dynamiquement au démarrage en fonction des partitions flash détectées et du contenu de la carte SD :

| Élément de menu | Affiché quand | Action |
|---|---|---|
| **Démarrer app0** | Toujours | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Démarrer app1** | La partition `app1` existe | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | Toujours | Flasher `esp3dfw.bin` depuis la carte SD vers `app0` via l'API OTA |
| **SD → app1** | La partition `app1` existe | Flasher `esp3dfw.bin` depuis la carte SD vers `app1` via l'API OTA |
| **SD → resources** | Toujours | Flasher `ui_resources.bin` depuis la carte SD vers la partition `ui_resources` |

### Modèle de navigation

```mermaid
flowchart LR
    BTN1["BTN1 ▲ Haut"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ Bas"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ Sélection"] --> Execute["execute_selected_action()"]
    ENC_CW["Encodeur sens horaire"] --> MoveUp
    ENC_CCW["Encodeur sens anti-horaire"] --> MoveDown
    TOUCH["Appui tactile sur la barre de boutons virtuelle"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### Cycle de vie des fichiers SD

| Fichier SD | Objectif | En cas de succès | En cas d'échec |
|---|---|---|---|
| `esp3dfw.bin` | Binaire du firmware | Renommé → `esp3dfw.ok` | Renommé → `esp3dfw.bad` |
| `ui_resources.bin` | Pack de ressources de l'interface | Renommé → `ui_resources.ok` | Renommé → `ui_resources.bad` |

L'approche par renommage fournit une piste d'audit claire : après un flash réussi, le fichier d'origine est conservé avec une extension `.ok`, afin que réinsérer la même carte SD ne déclenche pas par erreur un nouveau flash.

---

## Décisions de conception clés

### Pas de LVGL / Pas de framework esp3d
L'application d'usine utilise une couche GFX logicielle autonome (`gfx.c`) qui écrit les lignes de pixels directement dans l'ILI9341 en sondage SPI. Cela maintient la partition d'usine réduite et évite toute dépendance vis-à-vis de l'infrastructure de tâches de LVGL, très gourmande en mémoire tas.

### Protocole de sauvegarde/restauration d'Otadata
Le bootloader sauvegarde `otadata` dans un secteur brut de la flash à l'adresse `0xB000` (entre la fin du bootloader et la table de partitions, en dehors de toutes les entrées de partition) et le marque avec le mot magique `0xAA55AA55`. L'application d'usine lit cette sauvegarde au démarrage et restaure `otadata` avant toute autre opération. Deux invariants sont maintenus :
- **Sécurité en cas de coupure d'alimentation :** une coupure d'alimentation pendant la restauration ramène à la partition OTA correcte, car `otadata` est restaurée dans les premières lignes de `app_main`
- **Restauration unique :** après la restauration, le secteur de sauvegarde est immédiatement effacé afin qu'un démarrage à froid ultérieur de l'application d'usine ne déclenche pas une double restauration

> ⚠️ `OTADATA_BACKUP_OFFSET` (`0xB000`) doit être **identique** dans `main.c` et `hooks.c`. Lors du portage vers une nouvelle carte, recalculez cette valeur en fonction de la taille du nouveau bootloader et mettez à jour les deux fichiers ensemble.

### Drapeau de sécurité de la flash
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` doit être défini dans le `sdkconfig` d'usine. L'application d'usine efface le secteur de sauvegarde `0xB000` — une adresse située sous la première entrée de partition — ce qu'ESP-IDF refuse par défaut. C'est intentionnel : l'application d'usine est un outil de restauration privilégié qui gère la flash directement.

### Capture d'instantané (`ENABLE_SNAPSHOT`)
Lorsqu'il est compilé avec `ENABLE_SNAPSHOT`, appuyer sur GPIO0 (le bouton BOOT physique) capture l'état actuel de l'écran dans un fichier `.raw` sur la carte SD. La couche `gfx.c` écrit tous les appels de dessin à la fois vers l'affichage et vers le fichier de capture ouvert (ligne par ligne au fur et à mesure du dessin), ce qui permet de capturer des écrans en cours d'opération de flash. L'outil Python compagnon `snap2png.py` convertit `.raw` → `.png` pour consultation. Voir [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) pour les détails du format de fichier.

### Programmation du firmware par blocs de 1 KB
La lecture et l'écriture de la flash se font par blocs statiques de 1024 octets (`uint8_t buf[1024]`). Cela limite l'utilisation de la pile, évite d'atteindre les limites de transfert unique du DMA SPI et permet un affichage progressif de l'avancement.

---

## Référence du mappage des broches matérielles

Toutes les affectations de broches sont définies dans `hw_config.h` (spécifique à la carte, référencé par chaque pilote). Affectations principales pour le PiBot Pendant v1.0 :

| Groupe de signaux | Broches | Pilote |
|---|---|---|
| TFT SPI (ILI9341) | `TFT_MOSI`, `TFT_CLK`, `TFT_CS`, `TFT_DC`, `TFT_LED` | `ili9341.c` |
| SD card SPI | `SD_MOSI`, `SD_MISO`, `SD_CLK`, `SD_CS` | `sdcard.c` |
| Encodeur rotatif | `ENCODER_A_PIN`, `ENCODER_B_PIN` | `encoder.c` (PCNT) |
| Boutons-poussoirs | `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | `buttons.c` (actif bas, pull-up) |
| Toucher I²C | `TOUCH_SDA_PIN`, `TOUCH_SCL_PIN` | `touch.c` (FT6336U, interrogation) |
| Buzzer | `BUZZER_PIN` | `buzzer.c` (onde carrée en bit-bang) |
| Déclenchement d'instantané | `GPIO_NUM_0` (bouton BOOT) | `main.c` (`ENABLE_SNAPSHOT` uniquement) |

---

## Graphe de dépendance des composants

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nSPI display driver"]
    GFX["gfx.c\nSoftware GFX + snapshot"]
    BTN["buttons.c\nDebounced GPIO"]
    ENC["encoder.c\nPCNT quadrature"]
    TCH["touch.c\nFT6336U I²C polling"]
    BUZ["buzzer.c\nBit-bang square wave"]
    SDC["sdcard.c\nSPI VFS FAT mount"]
    LOG["factory_log.h\nCompile-time log gate"]
    HW["hw_config.h\nPin definitions"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## Documentation associée

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Points d'accroche du bootloader personnalisé : `is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP du firmware principal : LVGL, système d'événements de contrôle complet, pile de pilotes de production
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — Notes de conception de la factory et détails du layout des partitions
