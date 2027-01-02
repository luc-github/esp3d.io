---
title: "grblHAL-Modul — Bildschirm-Router"
---

# grblHAL-Modul — Bildschirm-Router

Der **grblHAL-Bildschirm-Router** ist der einzige Einstiegspunkt zum Erstellen aller UI-Bildschirme in der grblHAL-Firmware-Variante. Er implementiert das *Factory*-Muster: Aufrufer übergeben einen Enum-Wert `ESP3DScreenType`, und der Router delegiert an die `create()`-Funktion des richtigen Bildschirm-Namespaces. Alle Guards der bedingten Kompilierung, die die Bildschirme für optionale Funktionen steuern (Bluetooth, Wi-Fi, Server-Scan, Helligkeit, OTA-Update), befinden sich hier — kein anderer Code muss wissen, welche Bildschirmtypen tatsächlich kompiliert sind.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Architekturposition](#2-architekturposition)
3. [Komponentenreferenz](#3-komponentenreferenz)
4. [Verzeichnis der Bildschirmtypen](#4-katalog-der-bildschirmtypen)
5. [Weiterleitungsablauf](#5-ablauf-der-weiterleitung)
6. [Funktionsabhängige Bildschirme](#6-feature-gesteuerte-ansichten)
7. [Beziehung zum grbl-Bildschirm-Router](#7-beziehung-zum-grbl-screen-router)
8. [Datenflussdiagramm](#8-datenflussdiagramm)
9. [Abhängigkeiten](#9-abhängigkeiten)
10. [Designregeln und Einschränkungen](#10-designregeln--einschränkungen)

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Quelldatei** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **Headerdatei** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **Öffentliche API** | `void createScreen(ESP3DScreenType screen_type)` |
| **CNC-Ziel** | grblHAL |
| **LVGL-Thread** | Kern 1 — darf nur aus dem LVGL-Task aufgerufen werden |

Das gesamte Laufzeitverhalten des Routers besteht aus einer `switch`-Anweisung über den `ESP3DScreenType`-Enum. Jeder `case` ruft die `create()`-Funktion des entsprechenden Namespaces auf und kehrt zurück. Der Router selbst speichert keinen Bildschirmzustand.

---

## 2. Architekturposition

Der Router liegt an der Grenze zwischen dem **UI-Framework** (UIManager, Lebenszyklus des Bildschirms) und den **grblHAL-spezifischen Bildschirmimplementierungen**.

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[grblHAL-Ansichten-Router\nesp3d_screen_type.cpp]

    B --> C[Gemeinsame Ansichten\nscreens/]
    B --> D[Gemeinsame CNC-Ansichten\ncnc/screens/]
    B --> E[grblHAL-spezifische Ansichten\ncnc/grblhal/screens/]

    C --> C1[splash / main / settings\nlanguages / baudrate\npolling / update …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **Siehe auch**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — `connection_status`-Bildschirmkomponente, die hier eingebunden ist
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — `change_tool`-Bildschirm
> - [grblhal_module_files.md](grblhal_module_files.md) — `files`-Bildschirm
> - [grblhal_module_probe.md](grblhal_module_probe.md) — `probe`-Bildschirm
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — grbl-Gegenstück (strukturell identisch)

---

## 3. Komponentenreferenz

### `ESP3DScreenType` enum (`esp3d_screen_type.h`)

Eine auf `uint8_t` basierende enum class, die jeden möglichen Bildschirm im System benennt. Sowohl der grblHAL- als auch der grbl-Router verwenden dieselbe enum; jeder Router kompiliert nur die `case`-Zweige, deren Feature-Flags aktiv sind.

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### `ComponentType` enum (`esp3d_screen_type.h`)

Listet die wiederverwendbaren Sub-Komponenten auf, die in `UIManager` registriert sind. Wird im gesamten Bildschirm-System verwendet, aber **nicht** vom Router selbst weitergeleitet.

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)` (`esp3d_screen_type.cpp`)

Die einzige öffentliche Funktion dieses Moduls.

| Aspekt | Detail |
|---|---|
| **Signatur** | `void createScreen(ESP3DScreenType screen_type)` |
| **Thread** | Muss im LVGL-Task-Thread (Core 1) aufgerufen werden |
| **Nebeneffekte** | Ruft `create()` eines Bildschirm-Namespaces auf, das LVGL-Objekte allokiert |
| **Fehlerpfad** | Unbekannter Enum-Wert → `esp3d_log_e()` + Fallback auf `mainScreen::create()` |
| **Protokollierung** | Beim Aufruf: `esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**Sonderfall `connection_status`** — dies ist der einzige `case`, der eine Konfigurationsstruktur an `create()` übergibt:

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

Das Rückgabeziel ist für diese Firmware-Variante fest auf `settings` gesetzt.

### Makro `SCREEN_STR(index)` (`esp3d_screen_type.h`)

Helfer zur Compile-Zeit, der einen `ESP3DScreenType`-Wert in eine für Logging lesbare Zeichenkette umwandelt. Nur definiert, wenn `ESP3D_LOG` aktiviert ist.

---

## 4. Katalog der Bildschirmtypen

Die folgende Tabelle listet jeden `case` auf, der vom grblHAL-Router weitergeleitet wird, den dabei aufgerufenen Namespace und das Quellmodul, das die Implementierung des Bildschirms besitzt.

| `ESP3DScreenType` | Aufgerufener Namespace | Zuständiges Modul / Doku |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *(optional)* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *(optional)* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *(optional)* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *(optional)* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *(optional)* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *(optional)* | `updateScreen` | [common_screens](grblhal_module.md) |

> **Nicht hier weitergeleitet:** `none`, `message_box`, `input`, `firmware_status`, `empty`
> Diese Bildschirmtypen werden direkt von ihren zuständigen Bildschirmen verwaltet (modale Overlays, Inline-Komponenten) und niemals über `createScreen()` angefordert.

---

## 5. Ablauf der Weiterleitung

```mermaid
flowchart TD
    CALLER["Caller\n(UIManager / screen transition)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|Baudrate| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|Abfrage| S_POLL["pollingScreen::create()"]
    SWITCH -->|Status| S_STAT["statusScreen::create()"]
    SWITCH -->|Jog| S_JOG["jogScreen::create()"]
    SWITCH -->|Makros| S_MAC["macrosScreen::create()"]
    SWITCH -->|change_tool| S_CT["changeToolScreen::create()"]
    SWITCH -->|Probe| S_PRB["probeScreen::create()"]
    SWITCH -->|Dateien| S_FIL["filesScreen::create()"]
    SWITCH -->|Startbildschirm| S_SPL["splashScreen::create()"]
    SWITCH -->|connection_status| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"optional screens\n(BT/WiFi/IP/OTA/Brightness)"| S_OPT["optionale Ansicht::create()"]
    SWITCH -->|Standard| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. Feature-gesteuerte Ansichten

Mehrere Ansichten werden bedingt kompiliert, abhängig von Feature-Flags zur Build-Zeit. Der Router verwendet dieselben Flags, um die entsprechenden `case`-Zweige einzuschließen oder auszuschließen.

```mermaid
flowchart LR
    subgraph "Immer kompiliert"
        A1[main / settings / status]
        A2[jog / probe / files]
        A3[macros / change_tool]
        A4[splash / information / languages]
        A5[baudrate / polling / settings_list]
        A6[connection_status]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[scan_bt]
    end

    subgraph "BT or WiFi or UART_EXT"
        B2[output_selection]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[wifi_scan]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[server_scan]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[screen_timeout]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[update]
    end
```

Die Ansicht `output_selection` wird eingeschlossen, wenn **eines** der folgenden Flags gesetzt ist:
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **Hinweis zum Speicher:** Auf ESP32 mit aktiviertem Bluetooth kann der verfügbare Heap auf ~10 KB sinken. Feature-Flags, die ungenutzte Dienste deaktivieren, reduzieren sowohl die Binärgröße als auch den Heap-Verbrauch zur Laufzeit. Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## 7. Beziehung zum grbl Screen Router

Die grblHAL- und grbl-Router sind strukturell identisch. Gemeinsam haben sie:
- Dieselbe `ESP3DScreenType`-Enum und dieselbe `ComponentType`-Enum (definiert in `esp3d_screen_type.h`)
- Dieselbe Liste der weitergeleiteten Ansichtstypen
- Dieselben Feature-Compiler-Guards

Sie unterscheiden sich nur darin, welche **Namensräume der Ansichtimplementierungen** sie vorwärts deklarieren und aufrufen:

| Ansicht | grbl-Router ruft auf | grblHAL-Router ruft auf |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

Alle anderen Ansichten (gemeinsame + mit CNC geteilte) lösen für beide Router auf dieselben physischen `.cpp`-Übersetzungseinheiten auf.

Siehe [grbl_module_screen_router.md](grbl_module_screen_router.md) für die grbl-Variante.

---

## 8. Datenflussdiagramm

Dieses Diagramm zeigt den Lebenszyklus einer Ansichtswechsel-Anfrage vom Moment, in dem ein UI-Ereignis ausgelöst wird, bis zur Erstellung des LVGL-Objekts.

```mermaid
sequenceDiagram
    participant Screen as Aktive Ansicht<br/>(z. B. mainScreen)
    participant UIManager
    participant Router as createScreen()<br/>grblHAL router
    participant Target as Zielansicht<br/>namespace::create()
    participant LVGL as LVGL<br/>(Core 1)

    Screen->>UIManager: Übergang anfordern (ESP3DScreenType)
    UIManager->>UIManager: timerbasierten Übergang einplanen
    note over UIManager: Sicheres Timer-Muster - niemals<br/>Objekte im Event-Callback zerstören
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: loggen + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + Layout
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: Objekt-Handle
    Target-->>Router: (Rückgabewerte)
    Router-->>UIManager: (Rückgabewerte)
```

> **LVGL-Threadbeschränkung:** `createScreen()` **muss** aus dem LVGL-Task (Core 1) aufgerufen werden. Screen-Objekte dürfen niemals aus ISR, aus FreeRTOS-Tasks auf Core 0 oder innerhalb von LVGL-Event-Callbacks erstellt oder zerstört werden. Verwenden Sie `lv_timer_create()` für verzögerte Übergänge.
> Siehe [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) für das Muster des Übergangs-Timers.

---

## 9. Abhängigkeiten

### Direkte Includes

| Header | Zweck |
|---|---|
| `esp3d_screen_type.h` | `ESP3DScreenType`-Enum, `SCREEN_STR`-Makro, Deklaration von `createScreen` |
| `esp3d_log.h` | Logging-Makros `esp3d_log()` / `esp3d_log_e()` |
| `screens/connection_status_screen.h` | Struct `ConnectionStatusScreenConfig` (der einzige direkte Header-Include außer dem eigenen Header des Moduls) |

### Vorwärts deklarierte Namespaces

Der Router verwendet vorwärts deklarierte C++-Namespaces — keine zusätzlichen Header-Einbindungen —, um die Kopplung minimal zu halten. Jeder Namespace wird zur Linkzeit der `.cpp`-Translationsdatei des zugehörigen Screens aufgelöst.

```mermaid
graph LR
    R[grblHAL Screen Router] -- "Vorwärtsdeklaration" --> NS1[mainScreen]
    R -- "Vorwärtsdeklaration" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "Vorwärtsdeklaration" --> NS3[statusScreen]
    R -- "Vorwärtsdeklaration" --> NS4[jogScreen]
    R -- "Vorwärtsdeklaration" --> NS5["changeToolScreen\n★ grblHAL-spezifisch"]
    R -- "Vorwärtsdeklaration" --> NS6["probeScreen\n★ grblHAL-spezifisch"]
    R -- "Vorwärtsdeklaration" --> NS7["filesScreen\n★ grblHAL-spezifisch"]
    R -- "Vorwärtsdeklaration" --> NS8[macrosScreen]
    R -- "Vorwärtsdeklaration" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### Laufzeitabhängigkeiten (über UIManager)

Der Router selbst interagiert nicht direkt mit `UIManager`. Die von ihm aufgerufenen `create()`-Funktionen rufen intern `UIManager::registerScreen()` auf. Siehe [ui_core-Modul](grblhal_module.md) für die Dokumentation von `UIManager`.

---

## 10. Designregeln & Einschränkungen

### Hinzufügen eines neuen Bildschirms zum grblHAL-Router

1. **Den Enum-Wert** in `ESP3DScreenType` in `esp3d_screen_type.h` definieren. Die Änderung im Debug-Array `screen_type_names[]` spiegeln (gleiche Datei, innerhalb von `#if ESP3D_LOG`).
2. **Eine Vorwärtsdeklaration** in `esp3d_screen_type.cpp` hinzufügen:
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **Ein `case`** in `createScreen()` hinzufügen:
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. **Mit einem Feature-Guard umschließen**, wenn der Bildschirm optional ist:
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **`myNewScreen::create()` implementieren** gemäß den Mustern für Transition-Timer und LVGL-Lebenszyklus, die in [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) dokumentiert sind.

### Invarianten

| Regel | Begründung |
|---|---|
| `createScreen()` ruft nur auf und gibt zurück | Der Router hält keinen Zustand; der gesamte Bildschirmzustand liegt in der Übersetzungseinheit des Bildschirms selbst |
| Jedes `case` muss ein `break` haben | Ein Fall-through würde zwei `create()`-Funktionen nacheinander aufrufen und doppelte LVGL-Objekte erzeugen |
| Unbekannte Typen greifen mit einem Fehler-Log auf `main` zurück | Verhindert eine leere Anzeige bei unerwarteten Enum-Werten |
| `connection_status` kehrt immer zu `settings` zurück | Richtlinie der grblHAL-Varianten, auf Router-Ebene erzwungen; der grbl-Router hat denselben Hardcode |
| Alle `create()`-Aufrufe erfolgen auf Core 1 | LVGL ist single-threaded; Zugriff auf Core 0 verursacht Datenrennen und fehlgeschlagene Assertionen |
| Alle Bedingungen verwenden geschweifte Klammern `{}` | Logging-Makros (`esp3d_log`) expandieren in der Produktion zu nichts; ein nacktes `if (cond) esp3d_log(...)` wird zu `if (cond) ;` — defekter Kontrollfluss |

### Zusammenfassung der LVGL-Einschränkungen

- `createScreen()` niemals direkt aus einem LVGL-Event-Callback aufrufen.
- Navigation immer mit `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)` einplanen.
- `lv_obj_del_async()` verwenden (nicht `lv_obj_del()`), wenn ein Bildschirm aus einem Event-Kontext heraus gelöscht wird.
- Änderungserkennung vor `lv_obj_*`-Aufrufen anwenden, um unnötige Neuzeichnungen zu vermeiden.

> Vollständige Transition-Regeln: [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> Übersicht der Bildschirmarchitektur: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> Leitfaden zum Logging: [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
