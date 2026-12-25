---
title: "Ajout de nouveaux paramètres"
---

# Ajout de nouveaux paramètres
Fichiers source pertinents

- [main/core/commands/esp0.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp0.cpp)
- [main/core/commands/esp100.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp)
- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/commands/esp281.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp)
- [main/core/commands/esp400.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp)
- [main/core/commands/esp950.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp950.cpp)
- [main/core/esp3d_commands.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp)
- [main/core/esp3d_settings.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp)
- [main/core/includes/esp3d_commands.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h)
- [main/core/includes/esp3d_settings.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)

Ce guide explique comment ajouter de nouveaux paramètres persistants au firmware du Pibot CNC Pendant à l'aide du système de paramètres basé sur les X-macros. Les paramètres sont stockés dans la NVS (mémoire non volatile) et peuvent éventuellement être configurés via des fichiers INI lors des mises à jour du firmware.

---

## Aperçu du système de paramètres

Le système de paramètres utilise des X-macros pour la génération de code à la compilation, ce qui produit des énumérations sûres par type, des tables de métadonnées et des vérifications de validation à partir d'une seule définition. Les paramètres se répartissent en :

- Paramètres principaux ([main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)) - Système, réseau, services, interface utilisateur et authentification.
- Paramètres cibles ([main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)) - Paramètres propres au CNC/au firmware, tels que les pas de déplacement, la configuration de la sonde ou le comportement de changement d'outil.

Tous les paramètres sont gérés par la classe `ESP3DSettings` ([main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)) avec une persistance automatique dans la NVS et un versionnage du schéma. L'instance globale se nomme `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

Sources :[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## Architecture du patron X-macro

Le patron X-macro permet de définir chaque paramètre une seule fois à l'aide de la macro `ESP3D_SET_DEF`, qui se développe plusieurs fois lors de la compilation afin de générer différents artefacts de code.

### Correspondance entre le langage naturel et les entités de code (Architecture)

Titre : Correspondance des entités du système de paramètres

```mermaid
flowchart LR
    subgraph subGraph1 ["Espace des entités de code (Implémentation)"]
        ENUM["ESP3DSettingIndex (Identifiant sûr par type)"]
        DESC["ESP3DSettingDescription (Structure de métadonnées)"]
        TABLE["ESP3DSettingsData#91;#93; (Table de recherche)"]
        NVS["nvs_handle (Moteur de stockage)"]
    end
    subgraph subGraph0 ["Couche de définition (Espace du langage naturel)"]
        DEF["Macro ESP3D_SET_DEF (La « source de vérité »)"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources :[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## Étape 1 : définir votre paramètre

### Syntaxe de définition d'un paramètre

```
ESP3D_SET_DEF(enum_name,        // Identifiant utilisé dans le code (ex. : esp3d_baud_rate)
              "nvs_key",         // Clé de stockage NVS (15 caractères max, ex. : "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Taille maximale (octets pour byte/int, longueur pour une chaîne)
              "default_value",   // Valeur par défaut sous forme de chaîne
              ini_info)          // INI_ENTRY("section", "key") ou NO_INI
```

### Exemple : ajout d'un drapeau de fonctionnalité cible

Ajoutez à [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc) :

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources :[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## Étape 2 : règles et validation des clés NVS

### Contraintes des clés NVS

| Règle | Exigence | Justification |
| --- | --- | --- |
| Longueur maximale | 15 caractères | Limitation de l'API NVS d'ESP-IDF ([main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)) |
| Unicité | Doit être unique à l'échelle globale | Empêche les collisions de stockage |
| Convention de nommage | Utiliser des préfixes | `sys_`, `net_`, `tgt_`, `jog_` ([main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)) |

### Validation à la compilation

Le système valide automatiquement les clés NVS à la compilation à l'aide de `static_assert` dans un espace de noms anonyme du fichier d'implémentation ([main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)) :

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

Sources :[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## Étape 3 : Types et tailles des paramètres

### Référence des types ([main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162))

| Type | Type C | Champ de taille | Cas d'usage |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | Drapeaux booléens, petites énumérations |
| `integer_t` | `uint32_t` | 4 | Vitesses en bauds, ports, intervalles |
| `string_t` | `char[]` | Longueur maximale | SSID, mots de passe, noms d'hôte |
| `ip_t` | `uint32_t` | 4 | Adresses IPv4 ([main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)) |
| `float_t` | `char[]` | 15 | Valeurs à virgule flottante (stockées sous forme de chaîne) |

Sources :[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## Étape 4 : Lecture et écriture des paramètres

Les paramètres sont accessibles via l'instance globale `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

### Diagramme de flux de données

Titre : Flux d'accès aux paramètres

```mermaid
flowchart LR
    subgraph subGraph2 ["Storage (NVS)"]
        FLASH["NVS Flash Partition (ESP3D_X)"]
    end
    subgraph subGraph1 ["Settings Service (ESP3DSettings)"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["Application Logic"]
        APP["Screen/Service"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### Exemple d'implémentation

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources :[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## Étape 5 : exposition dans la commande ESP400

La commande `[ESP400]` exporte les paramètres vers des clients externes (WebUI, série) au format JSON ou texte ([main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)). Pour inclure votre paramètre :

1. Définir les libellés/les valeurs : ajoutez des tableaux de chaînes pour les libellés de l'interface si le paramètre est de type liste ([main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)).
2. Dispatch : appelez `dispatchSetting()` dans la fonction `ESP400` ([main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)).

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources :[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## Étape 6 : implémentation de gestionnaires de commandes manuels

Pour les paramètres qui nécessitent une action immédiate (comme le changement de débit série ou de thème), des commandes `ESP` spécifiques sont implémentées dans la classe `ESP3DCommands` ([main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)).

### Flux de traitement des commandes

Titre : Flux de la commande ESP vers la mise à jour des paramètres

```mermaid
flowchart TD
    MSG["ESP3DMessage (p. ex. #91;ESP281#93;2)"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme() (action immédiate)"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

Sources :[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## Étape 7 : versioning du schéma

Lorsque vous ajoutez ou modifiez des paramètres, vous devez mettre à jour le système de versioning afin de garantir une initialisation correcte de la NVS.

- Version majeure : incrémentez `ESP3D_SETTINGS_VERSION_MAJOR` si vous modifiez la taille ou le type d'un paramètre existant. Cela déclenche une réinitialisation complète de tous les paramètres vers leurs valeurs par défaut lors de `checkSchemaVersion()` ([main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)).
- Version mineure : incrémentez `ESP3D_SETTINGS_VERSION_MINOR` si vous ajoutez un nouveau paramètre. Cela préserve les paramètres existants tout en initialisant le nouveau ([main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)).

Sources :[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
