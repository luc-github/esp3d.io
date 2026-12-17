---
title: "Dispatch des actions de mise à jour d'usine"
---

# Dispatch des actions de mise à jour d'usine

## Introduction

Le module `factory_update_actions_dispatch` est le **routeur d'actions central** de
l'application de récupération d'usine. Il se situe à la jonction entre le système
de menu/entrée et les opérations de mise à jour concrètes, traduisant la sélection
de menu de l'utilisateur en une action concrète — soit le changement de la
partition de démarrage OTA active, soit la délégation vers le pipeline de flash par
carte SD.

Il assume trois responsabilités ciblées :

| Responsabilité | Fonctions |
|---|---|
| Bascule OTA de partition de bas niveau | `boot_partition()` |
| Action de démarrage tenant compte de l'interface, avec retour utilisateur | `action_boot_partition()` |
| Switch de dispatch des actions de menu | `execute_selected_action()` |

Le module est présent à l'identique sur chaque variante de carte :
`esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`,
`esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c/050c/070c`,
`esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`,
et `pibot_pendant_v1_0`.

---

## Aperçu de l'architecture

### Position dans l'application d'usine

```mermaid
graph TD
    subgraph Factory_Application["Application d'usine"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / tactile OK"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### Relationship to Sibling Modules

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"runs before dispatch<br/>(at startup)"| dispatch
    dispatch -->|"SD actions"| sd_flash
    dispatch -->|"status messages"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## Composants

### `boot_partition(label)` — Bascule OTA de partition de bas niveau

**Signature:** `static void boot_partition(const char *label)`

La primitive qui définit la cible de démarrage suivante et redémarre immédiatement.
Il s'agit d'une **porte à sens unique** : en cas de succès, elle appelle
`esp_restart()` et ne revient jamais. En cas d'échec (partition introuvable, erreur
de l'API OTA), elle journalise l'erreur et revient à l'appelant afin que l'interface
puisse afficher un message d'échec.

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**Prérequis :** le secteur otadata doit avoir été restauré par
`restore_otadata_from_backup()` (voir [factory_update_actions_otadata.md](factory_update_actions_otadata.md))
avant l'appel de cette fonction. Sans un otadata valide, `esp_ota_set_boot_partition()`
peut marquer silencieusement le mauvais slot ou corrompre la chaîne de démarrage.

**Étiquettes de partition utilisées :**

| Étiquette | Slot | Disponibilité |
|---|---|---|
| `"app0"` | Slot OTA primaire | Toujours présent |
| `"app1"` | Slot OTA secondaire | Cartes 8 Mo uniquement |

---

### `action_boot_partition(label)` — Enveloppe de démarrage tenant compte de l'interface

**Signature:** `static void action_boot_partition(const char *label)`

Enveloppe `boot_partition()` avec un retour visible par l'utilisateur : elle affiche
un message d'état cyan, attend 500 ms afin que l'utilisateur puisse le lire, puis
délègue à `boot_partition()`. Si l'appel revient (chemin d'échec), le menu est
redessiné et un message d'erreur rouge est affiché.

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

C'est la seule action de démarrage exposée à `execute_selected_action()` ; la
primitive `boot_partition()` brute n'est jamais appelée directement depuis la couche
de dispatch.

---

### `execute_selected_action()` — Switch de dispatch central

**Signature:** `static void execute_selected_action(void)`

Lit `menu_items[menu_selected].action` (une valeur d'énumération `menu_action_t`
construite au démarrage par `app_main`) et achemine vers le gestionnaire correct.

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` et `action_sd_update_res()` sont définis dans
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md).

#### Énumération `menu_action_t`

Définie à l'identique dans le `main.c` de chaque carte :

| Valeur | Signification | Traité par |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Redémarrage vers `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | Redémarrage vers `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | Flash de `esp3dfw.bin` → `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flash de `esp3dfw.bin` → `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | Flash de `ui_resources.bin` → partition `ui_resources` | `action_sd_update_res()` |

Les entrées pour `app1` et la mise à jour SD correspondante ne sont ajoutées à
`menu_items[]` que lorsqu'une partition `app1` est détectée au démarrage via
`esp_partition_find_first()`. Sur les cartes 4 Mo, le switch n'atteint jamais ces
deux cas.

---

## Flux de données

### Flux de l'action de démarrage

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as API OTA ESP-IDF
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt Partition trouvée
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: Le système redémarre - aucun retour
    else Partition introuvable ou erreur OTA
        Prim-->>Action: retour (échec)
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### SD Update Action Flow

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>OR action_sd_update_res()
    Note over SdFlash: Full SD flash pipeline<br/>See factory_update_actions_sd_flash.md
```

---

## Déroulement du processus — Cycle de vie complet du menu de récupération

```mermaid
flowchart TD
    A([app_main démarre]) --> B[restore_otadata_from_backup]
    B --> C[init matériel / LCD / tactile]
    C --> D[détection des partitions / construction de menu_items]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{Boucle d'événements}

    G -->|événement encodeur / bouton / tactile| H{dispatch_button}
    H -->|BTN_1 Haut| I[menu_move -1]
    H -->|BTN_2 Bas| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|succès| R([esp_restart])
    M -->|échec| G
    N -->|succès| R
    N -->|échec| G
    O -->|succès| R
    O -->|échec| G
    P -->|succès| R
    P -->|échec| G
    Q -->|succès| R
    Q -->|échec| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## Variantes de carte

La logique de dispatch et l'énumération `menu_action_t` sont **identiques** sur
toutes les cartes prises en charge. Les différences sont propres à chaque carte et
localisées ailleurs :

| Aspect | Ce qui diffère | Détenu par |
|---|---|---|
| Pilote LCD | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| Calcul des colonnes du test de collision tactile | Les cartes à toile large utilisent les milieux centrés sur les icônes au lieu des tiers d'écran | [factory_input_dispatch](factory_input_dispatch.md) |
| Déclenchement de la récupération | Hook du bootloader (pibot) vs commande logicielle `[ESP444]FACTORY` (toutes les autres) | [custom_bootloader](factory_app.md) |
| Disponibilité de `app1` | Entrées de menu ajoutées conditionnellement au démarrage selon la sonde de partition | `factory_app_entry` (`app_main`) |

Toutes les cartes appliquent les mêmes valeurs `OTADATA_BACKUP_OFFSET = 0xB000` et
`BACKUP_MAGIC = 0xAA55AA55`. Ces valeurs **doivent** correspondre exactement à
celles de `esp444.cpp` du firmware principal.

---

## Dépendances

### Internes (même application d'usine)

| Module | Rôle |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | Restaure l'otadata avant l'exécution de toute action de démarrage |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | Implémente `action_sd_update()` et `action_sd_update_res()` — l'ensemble du pipeline de flash SD |
| [factory_input_dispatch](factory_input_dispatch.md) | Appelle `execute_selected_action()` lorsque BTN_3 / tactile-OK se déclenche |
| [factory_menu_system](factory_menu_system.md) | Fournit `menu_items[]`, `menu_selected`, `draw_menu()`, `show_status()`, `clear_status()` |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen()`, `draw_progress()`, `draw_result()` utilisés par les actions de flash SD |

### Externes (ESP-IDF)

| API | Objectif |
|---|---|
| `esp_partition_find_first()` | Localiser une partition OTA par étiquette |
| `esp_ota_set_boot_partition()` | Écrire la cible de démarrage suivante dans l'otadata |
| `esp_restart()` | Déclencher un redémarrage immédiat du système |
| `esp_ota_get_boot_partition()` | Interroger le slot OTA actuellement actif (utilisé par `get_active_ota_label()` pour l'en-tête du menu) |

## Décisions de conception clés

**`boot_partition()` est une porte à sens unique par conception.**
En cas de succès, il redémarre immédiatement. Le wrapper sensible à l'interface
`action_boot_partition()` gère le chemin d'échec afin que `boot_partition()` reste minimal et
affranchi des préoccupations d'interface. Tout appelant qui a besoin d'un comportement de repli
doit vérifier si `boot_partition()` est bien revenu.

**`execute_selected_action()` ne possède aucun état.**
Il se contente de lire `menu_items[menu_selected].action` et de dispatcher. Tout l'état lié au
flashage SD (poids de fichier, poids OTA, compteurs d'octets, progression) réside dans
`factory_update_actions_sd_flash`. Tout l'état du curseur de menu réside dans
`factory_menu_system`. Cela garde la couche de dispatch mince et facile à vérifier.

**Les éléments `app1` sont omis à l'exécution, et non à la compilation.**
L'indicateur `has_app1` est défini en sondant la table de partitions au démarrage. Un seul
binaire firmware fonctionne correctement sur les deux variantes de flash 4 Mo (app0 seul) et
8 Mo (app0 + app1), sans nécessiter de builds séparés ni de gardes `#ifdef` dans le switch de
dispatch.

**Otadata doit être restaurée avant l'exécution de ce module.**
`restore_otadata_from_backup()` est appelée comme toute première instruction dans `app_main`,
avant l'initialisation du matériel. Si cette étape est ignorée,
`esp_ota_set_boot_partition()` écrirait dans un secteur otadata obsolète ou effacé, empêchant
l'appareil de démarrer correctement une fois la récupération terminée.

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` est requis dans le sdkconfig de la version
factory.**
La sauvegarde otadata à l'adresse `0xB000` se situe sous la première partition. ESP-IDF interrompt
par défaut les écritures flash dans cette plage (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`).
Les écritures dangereuses sont activées volontairement — l'application factory est un outil de
récupération privilégié avec un accès direct au flash, et non une application ordinaire en espace
utilisateur.

---

## Documentation associée

- [factory_update_actions.md](factory_update_actions.md) — module parent : tous les sous-modules
  d'actions de mise à jour réunis
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) — mécanisme de
  sauvegarde/restauration de otadata
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — chaîne de flashage
  OTA depuis la carte SD
- [factory_input_dispatch.md](factory_input_dispatch.md) — acheminement des événements
  bouton/encodeur/tactile qui appelle `execute_selected_action()`
- [factory_menu_system.md](factory_menu_system.md) — rendu du menu, navigation et tableau
  `menu_items[]`
- [factory_visual_feedback.md](factory_visual_feedback.md) — barre de progression, affichage du
  résultat et superposition d'écran pendant le flashage
- [factory_app_entry.md](factory_app_entry.md) — `app_main` : initialisation du matériel,
  détection des partitions et construction du menu
