---
title: "Factory — Actions de mise à jour par flash SD"
---

# Factory — Actions de mise à jour par flash SD

## Introduction

`factory_update_actions_sd_flash` est le sous-module de l'application de récupération
d'usine chargé du **flash du firmware et des ressources d'UI depuis une carte SD vers
la flash interne**. Il fournit trois fonctions qui constituent le cœur du chemin de
mise à jour basé sur la SD :

| Fonction | Objectif |
|---|---|
| `probe_sd_files` | Analyse SD non destructive — détecte les fichiers de mise à jour présents |
| `action_sd_update` | Flashe `esp3dfw.bin` depuis la SD vers une partition d'application OTA nommée |
| `action_sd_update_res` | Flashe `ui_resources.bin` depuis la SD vers la partition de données `ui_resources` |

Ces fonctions sont communes à toutes les cartes : la même logique est répliquée dans le
`Factory/main/main.c` de chaque carte, à la différence près de l'inclusion du pilote
d'affichage et de quelques constantes de mise en page propres à chaque variante.

---

## Contexte dans l'application Factory

L'application de récupération d'usine est une application ESP-IDF autonome stockée dans
une partition `factory` dédiée. On y accède soit depuis le bootloader personnalisé (cartes
dotées d'un bouton de récupération physique), soit via le déclencheur logiciel
`[ESP444]FACTORY` du firmware principal. Voir [factory_app_entry.md](factory_app_entry.md)
pour le point d'entrée complet de l'application Factory et
[factory_update_actions_otadata.md](factory_update_actions_otadata.md) pour l'étape de
restauration des données OTA qui s'exécute avant l'affichage du menu.

```mermaid
graph TD
    subgraph "Application Factory"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{L'utilisateur choisit une action}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph "factory_update_actions_sd_flash - ce module"
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### Position du module dans la hiérarchie d'usine

```mermaid
graph TD
    FA["Factory_Application_&_Bootloader"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ this module"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

Modules frères :

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  restaure la sauvegarde des données OTA au démarrage, afin qu'une coupure
  d'alimentation depuis le mode de récupération ramène à la partition
  d'application correcte.
- [`factory_update_actions.md`](factory_update_actions.md) — aperçu du module
  parent, couvrant les trois sous-modules d'actions de mise à jour ensemble.

---

## Aperçu des composants

### `probe_sd_files`

Monte la carte SD, tente d'ouvrir chaque fichier de mise à jour attendu, et définit les
drapeaux globaux `sd_has_fw` / `sd_has_res`. Ces drapeaux sont lus par
`draw_sd_indicators()` (partie de [factory_visual_feedback](factory_menu_system.md)
) pour afficher ou masquer les libellés « FW » et « RES » dans l'en-tête du menu.

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- échec --> Z([return - les drapeaux restent faux])
    B -- ok --> C{fopen esp3dfw.bin}
    C -- trouvé --> D[sd_has_fw = true\nfclose]
    C -- non trouvé --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- trouvé --> G[sd_has_res = true\nfclose]
    F -- non trouvé --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**Call sites:**
- `app_main` — appelé une seule fois lors de l'initialisation, avant le premier `draw_menu`.
- `action_sd_update` (chemin d'échec) — appelé après une tentative de flash échouée, afin que le menu redessiné reflète l'état actuel de la carte SD (le renommage en `.bad` aura supprimé le `.bin` d'origine).
- `action_sd_update_res` (chemin d'échec) — même raison.

---

### `action_sd_update`

Flash un binaire de firmware depuis la carte SD vers une partition d'application OTA nommée à l'aide de l'API OTA ESP-IDF. Le libellé de la partition cible est transmis par l'appelant (`"app0"` ou `"app1"`), ce qui permet à la même fonction de servir les deux entrées de menu.

#### Flash du firmware — chemin nominal

```mermaid
sequenceDiagram
    participant M as Menu dispatch
    participant U as action_sd_update
    participant SD as SD Card
    participant OTA as ESP-IDF OTA API
    participant DISP as Display (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - get fw_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop Each 1024-byte chunk until written == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len bytes
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent) [on percent change]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "Success! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: rename esp3dfw.bin → esp3dfw.ok
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### Flash du firmware — chemins d'échec

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Partition trouvée ?}
    B -- Non --> ERR1[show_status\nPartition introuvable !]
    B -- Oui --> C{sdcard_mount OK ?}
    C -- Non --> ERR2[show_status\nAucune carte SD !]
    C -- Oui --> D{fopen esp3dfw.bin OK ?}
    D -- Non --> ERR3[show_status\nesp3dfw.bin absent de la SD !]
    D -- Oui --> E{0 < fw_size ≤ taille de la partition ?}
    E -- Non --> ERR4[show_status\nTaille de firmware invalide !]
    E -- Oui --> F{esp_ota_begin OK ?}
    F -- Non --> ERR5[show_status\nÉchec du début OTA !]
    F -- Oui --> G[Boucle de blocs]
    G --> H{Tous les blocs écrits ?}
    H -- erreur de lecture --> FAIL
    H -- erreur d'écriture --> FAIL
    H -- Oui --> I{esp_ota_end OK ?}
    I -- Non --> FAIL
    I -- Oui --> J{set_boot_partition OK ?}
    J -- Non --> FAIL
    J -- Oui --> K["renommage → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["renommage → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

Flash un binaire de ressources d'interface depuis la carte SD vers la partition DATA `ui_resources`. Ce chemin utilise l'API bas niveau des partitions (`esp_partition_erase_range` + `esp_partition_write`) car `ui_resources` est une partition DATA, et non une partition d'application OTA, et ne comporte aucune métadonnée d'intégrité OTA.

#### Flash des ressources — chemin nominal

```mermaid
sequenceDiagram
    participant M as Menu dispatch
    participant U as action_sd_update_res
    participant SD as SD Card
    participant PART as ESP-IDF Partition API
    participant DISP as Display (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - read build header
    Note over U: Validate 'ESP3' magic + log variant string<br/>(warning only, does not abort on mismatch)
    U->>SD: fseek(0, SEEK_END) / ftell - get res_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Each 1024-byte chunk until written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len bytes
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent) [on percent change]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "Done! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: rename ui_resources.bin → ui_resources.ok
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## Protocole des fichiers SD

Le module définit un protocole de renommage déterministe qui sert de marqueur persistant
du résultat, survivant à tout redémarrage ultérieur :

```mermaid
stateDiagram-v2
    [*] --> Present : Fichier placé sur la carte SD

    state "esp3dfw.bin présent" as Present
    state "Flash en cours" as InProgress
    state "esp3dfw.ok - succès" as OK
    state "esp3dfw.bad - échec" as BAD

    Present --> InProgress : action_sd_update appelé
    InProgress --> OK : Flash réussi\nrenommage .bin → .ok
    InProgress --> BAD : Flash échoué\nrenommage .bin → .bad

    OK --> Present : L'utilisateur renomme .ok → .bin\n(nouvelle tentative manuelle)
    BAD --> Present : L'utilisateur renomme .bad → .bin\n(nouvelle tentative manuelle)
```

La même machine à états s'applique à `ui_resources.bin / .ok / .bad`.

### Noms de fichiers définis

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### Justification du protocole

| Propriété | Bénéfice |
|---|---|
| **Sécurité de re-entrée** | Après un redémarrage vers l'application Factory, le fichier `.bin` est absent, donc aucun re-flash automatique n'a lieu |
| **Visibilité après coup** | Un technicien peut consulter la carte SD pour déterminer le résultat du dernier flash sans les journaux UART |
| **Nouvelle tentative manuelle** | Renommer `.bad` → `.bin` sur un hôte met en file une nouvelle tentative sans recopier le binaire d'origine |

---

## Validation de l'en-tête de compilation (ressources uniquement)

`action_sd_update_res` lit les 16 premiers octets de `ui_resources.bin` avant tout
effacement :

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

La chaîne de variante (écrite par `generate_resources.py` depuis l'introduction de
l'en-tête) encode la combinaison du type de firmware et du transport. Une divergence
entre la variante du binaire et la configuration de la carte cible est journalisée comme
un avertissement mais n'interrompt **pas** le flash — cela préserve la compatibilité avec
les anciens binaires antérieurs à l'en-tête.

> Voir [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) pour la
> spécification complète du format binaire et le pipeline `generate_resources.py`.

---

## Décisions de conception clés

### Tampon de pile fixe de 1024 octets — aucune allocation sur le tas

```c
uint8_t buf[1024];
```

Les deux fonctions de flash utilisent un tampon de blocs fixe de 1024 octets alloué sur
la pile. C'est volontaire :

- L'application de récupération d'usine s'exécute sans les piles LVGL, WiFi ou BT — le
  tas est plus grand que dans le firmware de production, mais reste contraint et
  potentiellement fragmenté après le montage de la SD.
- Un échec de `malloc` en pleine session de flash laisserait la partition dans un état
  d'écriture partielle, sans voie de récupération élégante.
- 1024 octets reste dans la limite globale de tampon de pile sûre du projet (voir
  [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

### API OTA contre écriture brute de la partition

| Partition cible | API utilisée | Raison |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | Les partitions d'application nécessitent des métadonnées d'intégrité OTA pour le suivi du rollback ESP-IDF |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | Partition DATA — aucune métadonnée OTA, l'écriture brute est correcte et plus simple |

### Intégration des instantanés

Lorsqu'il est compilé avec `ENABLE_SNAPSHOT`, les deux fonctions de flash appellent
`snapshot_check()` à trois points :

1. Immédiatement après `draw_flashing_screen()` — capture l'état initial de l'écran.
2. Dans la boucle de blocs, une fois par point de pourcentage modifié
   (`s_flash_last_percent` conserve la dernière valeur, afin qu'un redessin complet après
   un instantané reste cohérent avec la progression réelle au moment de l'instantané).
3. Après `draw_result()` — capture l'écran final de succès ou d'échec.

L'indicateur `s_snap_in_flash` indique au sous-système d'instantanés quelle
disposition d'écran redessiner pendant une capture (`draw_flashing_screen` +
`draw_progress` contre `draw_menu`).

> Voir [factory_snapshot.md](factory_snapshot.md) pour la description complète du
> mécanisme d'instantané.

---

## Dépendances

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["factory_snapshot (ENABLE_SNAPSHOT)"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## Notes spécifiques aux cartes

Les trois fonctions ont une **logique identique** sur toutes les cartes. Les
différences entre cartes se limitent à :

- L'`#include` du pilote d'affichage (`st7796.h`, `st7262.h`, `ili9341.h`, etc.)
- Les constantes de mise en page (`MENU_START_Y`, `FONT_WIDTH`, `BTN_CIRCLE_R`,
  etc.) qui ne contrôlent que les fonctions utilitaires de retour visuel, et non
  la logique de flash.

Une précondition spécifique à une carte existe en dehors de ce module : sur
**`esp32s3_8048_touch_lcd_7`**, l'extenseur d'E/S CH422G doit être initialisé et
sa ligne SD_CS (`EXIO3`) activée **avant** tout appel à `sdcard_mount()`. Cela
est pris en charge dans `app_main` par `io_ch422g_configure()`, qui s'exécute
après que `touch_init()` a initialisé le bus I2C partagé. Les fonctions de ce
module appellent `sdcard_mount()` directement et supposent que cette
initialisation a déjà eu lieu.

### Cartes prises en charge

| Carte | Flash du firmware | Flash des ressources |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## Contraintes de sécurité du flash

### Autorisation d'écriture dangereuse

Le `sdkconfig` de l'application factory doit définir
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. `action_sd_update_res` appelle
`esp_partition_erase_range`, qui peut cibler des adresses flash que la politique
par défaut d'ESP-IDF, `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`, refuserait.
C'est intentionnel — l'application factory est un outil de récupération
privilégié, doté d'une autorisation explicite de gestion de la flash.

### `OTADATA_BACKUP_OFFSET` et limites de partition

Le secteur de sauvegarde des données OTA (écrit par `esp444.cpp` du firmware
principal) se situe dans la région située sous la table de partitions. Le chemin
de flash du firmware ne doit pas chevaucher cette région. `OTADATA_BACKUP_OFFSET`
(0xB000) et `OTADATA_OFFSET` (0x10000) sont définis bien en dessous de la
première partition applicative et sont maintenus synchronisés entre cette
application factory et le firmware principal. Lors du portage vers une nouvelle
carte, vérifiez que les deux valeurs restent valides pour la disposition flash
cible.

### Journalisation pendant le flash

La journalisation de l'application factory utilise la macro `FACTORY_LOGD` de
`factory_log.h`. La pile SD (FatFS/SDMMC) est mise en silence via
`factory_log_silence_sd_stack()`, appelée dans `app_main`, afin de réduire le
bruit UART pendant l'affichage de la progression du flash. Les valeurs du tas de
débogage sont journalisées à l'entrée dans le flash et après le montage de la SD
via `esp_get_free_heap_size()`, à des fins de diagnostic.

> Voir [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
> pour la convention générale de journalisation. `FACTORY_LOGD` est une
> adaptation en C pur du même motif utilisé dans le firmware principal.

---

## Documentation associée

| Document | Sujet |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | Point d'entrée de l'application factory (`app_main`) — initialisation matérielle et amorçage du menu |
| [factory_update_actions.md](factory_update_actions.md) | Module parent — toutes les actions de mise à jour réunies |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Restauration de la sauvegarde des données OTA avant le menu |
| [factory_menu_system.md](factory_menu_system.md) | Dessin du menu, navigation, indicateurs SD |
| [factory_sdcard.md](factory_sdcard.md) | Implémentation du montage / démontage de la carte SD |
| [factory_snapshot.md](factory_snapshot.md) | Capture d'un instantané de l'écran vers la SD (fonctionnalité de débogage) |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format binaire `ui_resources` et chaîne de compilation |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Utilitaires de flash côté hôte (`flash_factory.py`, `flash_all.py`) |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contraintes de tas et de fragmentation |
