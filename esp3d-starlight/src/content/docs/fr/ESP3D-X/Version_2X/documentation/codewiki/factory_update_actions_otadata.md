---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## Vue d'ensemble

Le module `factory_update_actions_otadata` implémente le **mécanisme de sauvegarde-restauration de la partition de données OTA** utilisé par l'application de récupération factory. Son unique point d'entrée, `restore_otadata_from_backup()`, s'exécute comme **toute première opération** dans `app_main()` — avant l'initialisation de l'affichage, avant tout pilote matériel, avant toute autre logique de récupération — afin de garantir que la sélection de la partition de démarrage de l'ESP32 soit restaurée en toute sécurité, même si l'utilisateur coupe l'alimentation immédiatement après être entré dans l'environnement de récupération.

Ce module est le côté récepteur d'un protocole en deux parties dont le côté émetteur se trouve dans le gestionnaire de commandes `esp444.cpp` du firmware principal. Les deux côtés doivent utiliser **des adresses de flash identiques et la même valeur magique** ; le moindre désaccord ignore silencieusement la restauration et laisse l'appareil bloqué sur la partition factory.

> **Documentation associée**
> - Module parent : [factory_update_actions.md](factory_update_actions.md) — actions de flashage SD et de démarrage de partition qui dépendent d'un otadata valide avant de s'exécuter
> - Module frère : [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — opérations de flashage du firmware/ressources sur SD
> - Module frère : [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) — répartition des actions du menu
> - Équivalent côté bootloader : [custom_bootloader.md](factory_app.md) — hook bootloader du boîtier de commande pibot qui effectue une sauvegarde équivalente à une étape encore plus précoce
> - Point d'entrée de l'app factory : [factory_app_entry.md](factory_app_entry.md) — cycle de vie complet de `app_main()` et ordre d'initialisation
> - Menu factory : [factory_menu_system.md](factory_menu_system.md) — menu de récupération exécuté après cette restauration
> - Documentation factory du projet : `docs/Factory/`

---

## Position dans l'architecture

```mermaid
graph TD
    FW["Firmware principal\nesp444.cpp - commande ESP444 FACTORY"]
    BACKUP["Sauvegarde otadata → 0xB000\nEfface otadata → démarrage factory"]
    FACTORY_BOOT["Lancement de l'app factory\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["Menu de récupération\nfactory_menu_system"]
    SD["Actions de flashage SD\nfactory_update_actions_sd_flash"]
    BOOT_ACT["Action de partition de démarrage\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

La restauration s'exécute **de manière synchrone et inconditionnelle** au démarrage. Si aucune sauvegarde n'est trouvée (magie non conforme ou entrées toutes à 0xFF), la fonction renvoie `false` et l'application de récupération se poursuit normalement. Si une sauvegarde est trouvée, la cible de démarrage OTA d'origine est rétablie avant toute interaction avec l'utilisateur.

---

## Disposition de la flash

Comprendre ce module suppose de comprendre l'espace d'adressage flash sur lequel il opère :

```mermaid
block-beta
    columns 1
    A["0x0000 - Second-stage bootloader"]
    B["~0x8000 - Bootloader end (typical)"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  (backup sector - 4 KB)"]
    D["0xC000 - Partition table  (CONFIG_PARTITION_TABLE_OFFSET)"]
    E["0xD000 - NVS partition  (first user partition)"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  (OTA data - 2 × 4 KB sectors)"]
    H["0x12000 - app0 / main firmware OTA slot"]
```

| Constante | Valeur | Rôle |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partition de données OTA ESP-IDF standard (deux secteurs de 4 Ko) |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Un secteur de flash = 4 Ko |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'une entrée d'état OTA (octets) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Secteur de sauvegarde — entre la fin du bootloader et la table de partitions |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage du mot magique dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle confirmant la présence d'une sauvegarde valide |

### Contraintes de placement

Le secteur de sauvegarde situé à `0xB000` satisfait les quatre exigences impératives :

1. **Après la fin du bootloader** — le bootloader de second étage tient dans `0x0000–0x8000` sur toutes les cartes prises en charge.
2. **Avant la table de partitions** — `CONFIG_PARTITION_TABLE_OFFSET = 0xC000` sur tous les sdkconfigs factory.
3. **Aucun chevauchement avec une partition** — la première partition (NVS) commence à `0xD000`.
4. **Aligné sur 4 Ko** — `0xB000 % 0x1000 == 0` ✓

> ⚠️ **Lors du portage vers une nouvelle carte :** recalculez `OTADATA_BACKUP_OFFSET` pour la disposition de flash cible. Mettez à jour **les deux** fichiers `boards/<board>/Factory/main/main.c` et `esp444.cpp` du firmware principal avec la même valeur. Les deux copies doivent être identiques.

---

## Configuration de build requise

Le secteur de sauvegarde `0xB000` se trouve **sous la première partition enregistrée**. Par défaut, le pilote de flash d'ESP-IDF interrompt les écritures vers de telles adresses (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Le sdkconfig factory doit l'autoriser explicitement :

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

C'est volontaire : l'application factory est un **outil de récupération privilégié** qui gère la flash directement, en dehors des contraintes normales de la table de partitions. Aucune application de firmware principal de production ne doit reproduire ce schéma.

---

## Fonction principale

### `restore_otadata_from_backup()`

**Signature** (identique sur toutes les cartes) :
```c
static bool restore_otadata_from_backup(void);
```

**Retourne :** `true` si une sauvegarde valide a été trouvée et restaurée ; `false` si aucune sauvegarde n'était présente ou si les entrées étaient vides.

**Appelée depuis :** `app_main()` — la toute première instruction, avant l'affichage, les pilotes matériels ou toute autre initialisation.

### Flux de données étape par étape

```mermaid
flowchart TD
    START([app_main démarre]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read : mot magique\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\nET lecture OK ?}

    MAGIC_CHECK -- "Non" --> NO_BACKUP["Log : aucune sauvegarde trouvée\nreturn false"]
    MAGIC_CHECK -- "Oui" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read : entry1 (32 octets @ 0xB000)\nesp_flash_read : entry2 (32 octets @ 0xB020)"]
    READ_ENTRIES --> EMPTY_CHECK{Les deux entrées\nà 0xFF ?}

    EMPTY_CHECK -- "Oui (sauvegarde vide)" --> SKIP_WRITE["Log : sauvegarde vide\nécriture ignorée\ngoto clear_backup"]
    EMPTY_CHECK -- "Non (données valides)" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region : secteur 0 @ 0x10000\nesp_flash_erase_region : secteur 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty: esp_flash_write entry1 → 0x10000\nif !entry2_empty: esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region : secteur de sauvegarde @ 0xB000\n(garde d'idempotence - empêche une double restauration)"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main continue\nflux de récupération normal"])
    DONE --> CONTINUE
```

### Notes d'implémentation

| Propriété | Détail |
|---|---|
| **Garde d'idempotence** | Le secteur de sauvegarde est **toujours effacé** après une tentative de restauration, que des données aient été écrites ou non. Cela empêche une seconde restauration si l'application d'usine est de nouveau lancée sans qu'une nouvelle sauvegarde ait été écrite au préalable. |
| **Restauration partielle** | Chaque entrée OTA est écrite individuellement seulement si elle contient des données différentes de 0xFF. Les cartes qui ne possèdent qu'un seul slot OTA (uniquement `app0`, pas `app1`) auront `entry2` vide — elle est ignorée sans erreur. |
| **Aucune allocation sur le tas** | Tous les tampons (`entry1[32]`, `entry2[32]`) sont alloués sur la pile, conformément aux règles de contrainte mémoire du projet pour les cibles embarquées ESP32. |
| **API flash bas niveau** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` utilisent `NULL` comme identifiant de puce (puce par défaut) et opèrent sur des adresses absolues. Cela contourne délibérément l'API de partitionnement car `0xB000` se situe en dehors de toutes les partitions enregistrées. |
| **Aucune propagation d'erreur à l'écriture** | Les valeurs de retour d'effacement et d'écriture après la vérification de la magie ne sont pas contrôlées. À ce stade, aucun affichage n'est initialisé, les erreurs ne peuvent donc pas être affichées. Un échec d'écriture est extrêmement improbable sur une flash saine et serait détecté implicitement (l'appareil ne démarrerait pas sur la partition attendue). |

---

## Protocole de sauvegarde — Séquence à deux firmwares

```mermaid
sequenceDiagram
    participant User
    participant MainFW as Main Firmware (esp444.cpp)
    participant Flash
    participant FactoryApp as Factory App (restore_otadata_from_backup)

    User->>MainFW: [ESP444]FACTORY command received
    MainFW->>Flash: Read otadata entry1 @ 0x10000 (32 bytes)
    MainFW->>Flash: Read otadata entry2 @ 0x11000 (32 bytes)
    MainFW->>Flash: Write entry1 → 0xB000
    MainFW->>Flash: Write entry2 → 0xB020
    MainFW->>Flash: Write BACKUP_MAGIC (0xAA55AA55) → 0xB040
    MainFW->>Flash: Erase otadata sectors (0x10000, 0x11000)
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: Device reboots into factory partition

    FactoryApp->>Flash: Read magic @ 0xB040
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: Read entry1 @ 0xB000, entry2 @ 0xB020
    FactoryApp->>Flash: Erase original otadata (0x10000, 0x11000)
    FactoryApp->>Flash: Write entry1 → 0x10000
    FactoryApp->>Flash: Write entry2 → 0x11000
    FactoryApp->>Flash: Erase backup sector @ 0xB000
    Note over FactoryApp: otadata restored to pre-factory state
    FactoryApp->>FactoryApp: Continue → display init → recovery menu
```

**Justification de la conception :** restaurer otadata tôt signifie que si l'utilisateur coupe l'alimentation à n'importe quel moment de la session factory (avant toute opération de flashage SD ou sélection explicite de la partition de démarrage), l'appareil redémarrera sur la partition OTA précédemment active. Sans cette restauration, l'appareil bouclerait indéfiniment dans l'application factory après chaque coupure d'alimentation.

---

## Relation avec le bootloader personnalisé

Sur la carte **pibot_pendant_v1_0**, une couche supplémentaire existe. Le bootloader personnalisé effectue une sauvegarde équivalente lorsque le bouton BOOT physique est maintenu enfoncé à la mise sous tension, même avant que la moindre application n'ait la possibilité de s'exécuter :

```mermaid
graph LR
    BL["Bootloader personnalisé\nhooks.c - backup_and_erase_otadata\nExécuté si le bouton BOOT est maintenu à la mise sous tension"]
    FA["App factory\nrestore_otadata_from_backup\nExécutée sans condition au démarrage de app_main"]

    BL -- "écrit la sauvegarde en 0xB000\n(mêmes constantes, même protocole)" --> FA
    FA -- "restaure depuis la sauvegarde\nefface le secteur de sauvegarde" --> DONE["otadata restaurée"]
```

- Le chemin du bootloader personnalisé gère le cas où le **firmware principal est impossible à démarrer** (p. ex. après une écriture OTA échouée) : la sauvegarde est écrite au stade du bootloader, avant l'exécution de toute application.
- La restauration de l'application d'usine est toujours appelée et trouve la sauvegarde écrite par le bootloader — le protocole est identique dans les deux cas.
- Sur toutes les autres cartes (pas de bouton physique / pas de bootloader personnalisé), le seul point d'entrée est la commande logicielle `[ESP444]FACTORY`, et le firmware principal écrit la sauvegarde.

Voir [custom_bootloader.md](factory_app.md) pour les détails complets sur les hooks du bootloader.

---

## Intégration avec `app_main()`

L'ordre des appels dans `app_main()` est fixé par conception. `restore_otadata_from_backup()` doit rester le **premier appel** :

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

Si la restauration était reportée après l'initialisation de l'affichage ou de la carte SD, une coupure d'alimentation pendant ces phases laisserait otadata dans un état effacé (démarrage sur factory à chaque mise sous tension ultérieure).

---

## Prise en charge des cartes

La même implémentation de `restore_otadata_from_backup()` (identique au niveau du source entre les cartes) est compilée dans la partition factory de chaque carte prise en charge. Les constantes de disposition de flash sont actuellement partagées par toutes les cartes :

| Carte | Puce | Écran d'origine | Bootloader personnalisé |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | Non |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | Non |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | Non |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | Non |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | Non |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | Non |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | Non |
| `esp32s3_8048s070c` | ESP32-S3 | Panneau RGB | Non |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | Non |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | Non |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | Non |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **Oui** |

---

## Résumé de la gestion des erreurs

| Condition | Comportement |
|---|---|
| `esp_flash_read` échoue pour le mot magique | Journalise un avertissement, retourne `false`, continue l'application normalement |
| Mot magique non conforme (pas de sauvegarde) | Journalise un message de débogage, retourne `false`, continue l'application normalement |
| Les deux entrées à 0xFF (sauvegarde vide) | Journalise un avertissement, saute la phase d'écriture, efface quand même le secteur de sauvegarde, `goto clear_backup` |
| Une entrée à 0xFF, une valide | Écrit uniquement l'entrée non vide ; saute l'autre |
| `esp_flash_erase_region` / `esp_flash_write` échouent | Valeurs de retour non vérifiées (affichage pas encore disponible pour montrer les erreurs) |

---

## Liste de vérification du portage

Lors de l'ajout d'une nouvelle carte ou de la modification de la disposition de la flash :

- [ ] Recalculez `OTADATA_BACKUP_OFFSET` — vérifiez les quatre contraintes de placement (après le bootloader, avant la table de partitions, aucun chevauchement de partition, alignement sur 4 Ko).
- [ ] Mettez à jour `boards/<board>/Factory/main/main.c` avec le nouvel offset.
- [ ] Mettez à jour `main/core/commands/esp444.cpp` dans le firmware principal avec le **même** offset.
- [ ] Confirmez `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` dans le `sdkconfig` factory de la carte.
- [ ] Si la carte possède un bootloader personnalisé, mettez à jour `boards/<board>/Factory/custom_bootloader/hooks.c` avec le même offset.
- [ ] Testez le cycle complet : firmware principal → `[ESP444]FACTORY` → coupure d'alimentation en milieu de session → l'appareil redémarre sur la partition OTA active à l'origine (et non la partition factory).
