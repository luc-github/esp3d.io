---
title: "Neue Einstellungen hinzufügen"
---

# Neue Einstellungen hinzufügen
Relevante Quelldateien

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

Dieser Leitfaden erklärt, wie neue persistente Einstellungen zur Pibot CNC Pendant-Firmware mit Hilfe des X-Macro-basierten Einstellungssystems hinzugefügt werden. Die Einstellungen werden in NVS (Non-Volatile Storage) gespeichert und können optional während der Firmware-Updates über INI-Dateien konfiguriert werden.

---

## Übersicht des Einstellungssystems

Das Einstellungssystem verwendet X-Makros zur Codegenerierung zur Compile-Zeit und erzeugt aus einer einzigen Definition typsichere Enums, Metadatentabellen und Validierungsprüfungen. Die Einstellungen werden unterteilt in:

- Kern-Einstellungen ([main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)) - System, Netzwerk, Dienste, Benutzeroberfläche und Authentifizierung.
- Ziel-Einstellungen ([main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)) - CNC- bzw. firmwarespezifische Einstellungen wie Jog-Schritte, Sondenkonfiguration oder das Verhalten beim Werkzeugwechsel.

Alle Einstellungen werden von der Klasse `ESP3DSettings` ([main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)) verwaltet, mit automatischer NVS-Persistierung und Schema-Versionierung. Die globale Instanz heißt `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

Sources:[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## Architektur des X-Macro-Musters

Das X-Macro-Muster erlaubt es, jede Einstellung einmalig mit dem Makro `ESP3D_SET_DEF` zu definieren, das während der Kompilierung mehrmals expandiert wird, um unterschiedliche Code-Artefakte zu erzeugen.

### Abbildung von natürlicher Sprache auf Code-Entitäten (Architektur)

Titel: Entitätsabbildung des Einstellungssystems

```mermaid
flowchart LR
    subgraph subGraph1 ["Code-Entitätsraum (Implementierung)"]
        ENUM["ESP3DSettingIndex (typsicherer Bezeichner)"]
        DESC["ESP3DSettingDescription (Metadaten-Struct)"]
        TABLE["ESP3DSettingsData#91;#93; (Nachschlagetabelle)"]
        NVS["nvs_handle (Speicher-Engine)"]
    end
    subgraph subGraph0 ["Definitionsebene (natürlichsprachlicher Raum)"]
        DEF["ESP3D_SET_DEF-Makro (die 'wahrste Quelle')"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources:[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## Schritt 1: Die eigene Einstellung definieren

### Syntax zur Definition einer Einstellung

```
ESP3D_SET_DEF(enum_name,        // Identifier used in code (e.g., esp3d_baud_rate)
              "nvs_key",         // NVS storage key (max 15 chars, e.g., "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Max size (bytes for byte/int, string length)
              "default_value",   // Default as string
              ini_info)          // INI_ENTRY("section", "key") or NO_INI
```

### Beispiel: Hinzufügen eines Ziel-Feature-Flags

Fügen Sie in [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc) hinzu:

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources:[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## Schritt 2: Regeln und Validierung der NVS-Schlüssel

### Einschränkungen für NVS-Schlüssel

| Regel | Anforderung | Begründung |
| --- | --- | --- |
| Maximale Länge | 15 Zeichen | Beschränkung der ESP-IDF-NVS-API ([main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)) |
| Eindeutigkeit | Muss global eindeutig sein | Verhindert Kollisionen im Speicher |
| Namenskonvention | Präfixe verwenden | `sys_`, `net_`, `tgt_`, `jog_` ([main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)) |

### Validierung zur Compile-Zeit

Das System validiert die NVS-Schlüssel automatisch zur Compile-Zeit mithilfe von `static_assert` innerhalb eines anonymen Namespace in der Implementierungsdatei ([main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)):

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

Sources:[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## Schritt 3: Einstellungstypen und -größen

### Typübersicht ([main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162))

| Typ | C-Typ | Größenfeld | Anwendungsfall |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | Booleane Flags, kleine Enums |
| `integer_t` | `uint32_t` | 4 | Baudraten, Ports, Intervalle |
| `string_t` | `char[]` | Maximale Länge | SSIDs, Passwörter, Hostnamen |
| `ip_t` | `uint32_t` | 4 | IPv4-Adressen ([main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)) |
| `float_t` | `char[]` | 15 | Gleitkommawerte (als String gespeichert) |

Sources:[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## Schritt 4: Einstellungen lesen und schreiben

Auf die Einstellungen wird über die globale Instanz `esp3dXsettings` zugegriffen ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

### Datenflussdiagramm

Titel: Ablauf des Zugriffs auf Einstellungen

```mermaid
flowchart LR
    subgraph subGraph2 ["Speicher (NVS)"]
        FLASH["NVS-Flash-Partition (ESP3D_X)"]
    end
    subgraph subGraph1 ["Einstellungs-Service (ESP3DSettings)"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["Anwendungslogik"]
        APP["Ansicht/Service"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### Beispiel für die Implementierung

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources:[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## Schritt 5: Bereitstellung im ESP400-Befehl

Der Befehl `[ESP400]` exportiert Einstellungen an externe Clients (WebUI, serielle Schnittstelle) im JSON- oder Textformat ([main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)). So binden Sie Ihre Einstellung ein:

1. Beschriftungen/Werte definieren: Fügen Sie Zeichenketten-Arrays für die UI-Beschriftungen hinzu, wenn es sich um eine Einstellung vom Listentyp handelt ([main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)).
2. Dispatchen: Rufen Sie `dispatchSetting()` in der Funktion `ESP400` auf ([main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)).

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources:[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## Schritt 6: Implementieren manueller Befehls-Handler

Für Einstellungen, die eine sofortige Aktion erfordern (wie das Ändern von Baudraten oder Designs), werden bestimmte `ESP`-Befehle in der Klasse `ESP3DCommands` implementiert ([main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)).

### Ablauf der Befehlsverarbeitung

Titel: Ablauf vom ESP-Befehl zur Aktualisierung der Einstellungen

```mermaid
flowchart TD
    MSG["ESP3DMessage (z. B. #91;ESP281#93;2)"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme() (Sofortige Aktion)"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

Sources:[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## Schritt 7: Versionierung des Schemas

Beim Hinzufügen oder Ändern von Einstellungen müssen Sie das Versionierungssystem aktualisieren, um sicherzustellen, dass NVS korrekt initialisiert wird.

- Hauptversion: Erhöhen Sie `ESP3D_SETTINGS_VERSION_MAJOR`, wenn Sie die Größe oder den Typ einer vorhandenen Einstellung ändern. Dies löst während `checkSchemaVersion()` einen vollständigen Reset aller Einstellungen auf die Standardwerte aus ([main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)).
- Nebenversion: Erhöhen Sie `ESP3D_SETTINGS_VERSION_MINOR`, wenn Sie eine neue Einstellung hinzufügen. Dies behält die vorhandenen Einstellungen bei und initialisiert die neue ([main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)).

Sources:[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
