---
title: "Referenz der Einstellungen"
---

# Referenz der Einstellungen
Relevante Quelldateien

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

Diese Seite bietet eine vollständige Referenz aller konfigurierbaren Einstellungen in der PiBot CNC Pendant-Firmware. Jede Einstellung wird durch einen Enumerationswert vom Typ `ESP3DSettingIndex` identifiziert, ist im NVS-Flash-Speicher mit einem eindeutigen Schlüssel (max. 15 Zeichen) abgelegt und verfügt über zugehörige Metadaten wie Typ, Größe, Standardwert und eine optionale Zuordnung zu einer INI-Datei.

Informationen zur Architektur der Einstellungen und zum X-Macro-Muster, das zur Erzeugung dieser Daten verwendet wird, finden Sie in **4.1 Architektur der Einstellungen** Zu Validierungsmethoden und zur Behandlung von Standardwerten siehe **4.2 Validierungssystem** Zum Exportieren von Einstellungen über den ESP400-Befehl siehe **4.4 ESP400-Befehl**

---

## Struktur der Einstellungsdefinition

Alle Einstellungen werden mithilfe eines X-Macro-Musters in den folgenden Dateien definiert:

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - Einstellungen für das Kernsystem, das Netzwerk und die Benutzeroberfläche.
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - Zielspezifische Einstellungen für FluidNC.
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - Zielspezifische Einstellungen für grblHAL.

Jede Einstellungsdefinition wird in mehrere Code-Artefakte expandiert:

### Zuordnung von Definition zu Code

Das folgende Diagramm verbindet die Einstellungsdefinitionen in natürlicher Sprache mit den jeweiligen Code-Entitäten.

```mermaid
flowchart TD
    subgraph subGraph3 ["Laufzeitobjekte"]
        DESC["ESP3DSettingDescription struct {index, nvs_key, type, size}"]
        CLASS["ESP3DSettings-Klasse esp3dXsettings-Instanz"]
    end
    subgraph subGraph2 ["Generierte Artefakte"]
        ENUM["ESP3DSettingIndex enum esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; Array von ESP3DSettingDescription"]
    end
    subgraph subGraph1 ["X-Macro-Expansion (Raum der Code-Entitäten)"]
        XMACRO["ESP3D_SET_DEF Makro (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["Definitionsdateien (Raum natürlicher Sprache)"]
        CORE_DEF["esp3d_settings_defs.inc 'Serial baud rate'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'X axis jog steps'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

Quellen:[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## Einstellungstypen

Einstellungen sind stark typisiert und verwenden dafür die Enumeration `ESP3DSettingType`:

| Typ | C-Typ | Speicherung | Beschreibung |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 Byte | Boolesche Flags, Enumerationen 0-255 |
| `integer_t` | `uint32_t` | 4 Bytes | Portnummern, Timeouts, Baudraten |
| `string_t` | `const char*` | Variabel | Hostnamen, SSIDs, Passwörter, Skripte |
| `ip_t` | `uint32_t` | 4 Bytes | IPv4-Adressen (gespeichert als gepackter Integer) |
| `float_t` | `const char*` | Max. 15 Zeichen | Gleitkommawerte, gespeichert als Zeichenketten |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## Details zur NVS-Speicherung

Einstellungen werden im NVS-Flash mit bestimmten Präfixregeln gespeichert, um die Eindeutigkeit innerhalb des 15-Zeichen-Schlüssellimits sicherzustellen.

| Präfix | Kategorie | Beispiel-Schlüssel |
| --- | --- | --- |
| `sys_` | System / Version | `sys_baud` |
| `net_` | Netzwerk / Hostname | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | WiFi Access Point | `ap_ssid` |
| `ui_` | Benutzeroberfläche | `ui_lang` |
| `scr_` | Bildschirm / Anzeige | `scr_bright` |
| `tgt_` | Zielspezifisch | `tgt_mpg` |
| `jog_` | Jogging-Konfiguration | `jog_x_steps` |

Quellen:[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## Referenz zu den Kern-Einstellungen

### Systemeinstellungen

Einstellungen, die das Verhalten des Kernsystems und die serielle Kommunikation steuern.

| Einstellung | NVS-Schlüssel | Typ | Größe | Standard | INI-Abschnitt/-Schlüssel | Beschreibung |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | Interne Versionsverfolgung |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | Baudrate der seriellen UART-Schnittstelle |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | SPI-Teiler für SD-Karte |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | Funkmodul beim Booten aktiviert (0=aus, 1=ein) |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### Netzwerk- und WiFi-Einstellungen

Konfiguration für Konnektivität und drahtlose Dienste.

| Einstellung | NVS-Key | Typ | Größe | Standard | Beschreibung |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | Fallback, wenn die STA-Verbindung fehlschlägt |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | Netzwerkname des Geräts |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | SSID des WiFi-Zugangspunkts |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Port des Webservers |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### UI- und Anzeigeeinstellungen

Einstellungen für die auf LVGL basierende Touchscreen-Oberfläche und die Stromverwaltung.

| Einstellung | NVS-Key | Typ | Größe | Standard | Beschreibung |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | Sprachcode für die UI |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | Stufe der aktiven Hintergrundbeleuchtung (0-255) |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | Stufe der abgedunkelten Hintergrundbeleuchtung |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | Sekunden vor dem Dimmen |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | Sekunden vor dem Ruhezustand |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## Zielspezifische Einstellungen (FluidNC / grblHAL)

Diese Einstellungen sind in zielspezifischen `.inc`-Dateien definiert und steuern das Verhalten des CNC-Handbediengeräts.

### Jog-Konfiguration (Schritte und Vorschübe)

Jog-Werte werden als semikolongetrennte Zeichenfolgen gespeichert, damit die Auswahlmenüs der Benutzeroberfläche dynamisch befüllt werden können.

| Einstellung | NVS-Schlüssel | Typ | Größe | Standard | Achse |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

Sources:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### UI-Funktionsflags und Hardware-Anpassungen

| Einstellung | NVS-Schlüssel | Typ | Größe | Standard | Beschreibung |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | Ansicht Probe in der UI anzeigen |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | Ansicht Makros in der UI anzeigen |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | Ansicht Werkzeugwechsel in der UI anzeigen |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | MPG-Token-Modus von grblHAL (nur grblHAL) |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | UART RX/TX-Pins vertauschen |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | Prüfung des Sicherheitsfokus umgehen |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | Einstellungsliste: Jog-Einstellungen der 6 Achsen (1) oder nur der erkannten Achsen (0) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | Jog- und Tastbefehle in der Meldeeinheit mit einem Einheitswort in jeder `$J`-/Tastzeile (1) oder in der modalen G20/G21 (0). Bezeichnung *Commands in position unit*. INI `[pendant] Jog_in_position_unit` |

Quellen:[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## Datenfluss und Zugriff auf Einstellungen

Das folgende Diagramm veranschaulicht den Datenfluss vom NVS-Speicher über die Klasse `ESP3DSettings` zu bestimmten Befehlsprozessoren wie `ESP132` (Socket Address) und `ESP133` (Socket Port).

### Ablauf des Befehlszugriffs

```mermaid
flowchart LR
    subgraph subGraph2 ["Befehle (Code-Entitäten)"]
        ESP132["ESP3DCommands::ESP132 (Socket-Client-Adresse)"]
        ESP133["ESP3DCommands::ESP133 (Socket-Client-Port)"]
    end
    subgraph Management
        CLASS["ESP3DSettings esp3dXsettings"]
        READ_INT["readUint32()"]
        READ_STR["readString()"]
    end
    subgraph Storage
        NVS["NVS-Flash 'ESP3D_X'"]
    end
    NVS --> READ_INT
    NVS --> READ_STR
    READ_INT --> CLASS
    READ_STR --> CLASS
    CLASS --> ESP132
    CLASS --> ESP133
```

Quellen:[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

## Persistenz des Laufzeitstatus

Einige Einstellungen sind nicht für die INI-Konfiguration bestimmt, sondern werden in NVS gespeichert, um den Status der Weboberfläche über Neustarts hinweg zu erhalten. Dafür wird das `NO_INI`-Makro verwendet.

- Jog-Indizes:`esp3d_x_jog_step_idx`, `esp3d_x_jog_feedrate_idx` usw. [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- Zielspezifisches:`esp3d_swap_rx_tx` wird für die Konfiguration des Hardware-UART verwendet. [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

Quellen:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
