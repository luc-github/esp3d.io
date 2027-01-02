---
title: "Neue Bildschirme hinzufügen"
---

# Neue Bildschirme hinzufügen
Relevante Quelldateien

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

Dieser Leitfaden beschreibt Schritt für Schritt, wie neue Anwendungs-Bildschirme zur PiBot CNC Pendant-Firmware hinzugefügt werden. Er behandelt die technischen Anforderungen, die Code-Struktur und die Integrationsspunkte, die benötigt werden, um einen funktionsfähigen Bildschirm zu erstellen, der in das vorhandene UI-Framework eingebunden ist.

Informationen zur Verwaltung des Bildschirm-Lebenszyklus und zu den Basisklassen finden Sie in **7.2. Verwaltung des Bildschirm-Lebenszyklus** Einzelheiten zu wiederverwendbaren Komponenten, die in Bildschirme eingebunden werden können, finden Sie in **8. Wiederverwendbare UI-Komponenten**

---

## Übersicht

Das Bildschirm-System basiert auf einer hierarchischen Architektur, in der jeder Bildschirm:

1. Über einen Enum-Wert `ESP3DScreenType` identifiziert wird [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. Eine `create()`-Funktion in einem eigenen Namespace implementiert [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. Über einen zentralen `createScreen()`-Dispatcher geleitet wird [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. Von `GenericScreen` erbt, um gemeinsame Funktionen wie Ausrichtung und Gestaltung zu nutzen [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. Sich beim `UIManager` für die Verwaltung des Lebenszyklus registriert [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

Architektur der Registrierungsebene für Bildschirme

```mermaid
flowchart TD
    subgraph subGraph3 ["UIManager-Integration"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["UIManager-Komponenten-Registry"]
        CLEANUP["LV_EVENT_DELETE-Callback"]
    end
    subgraph subGraph2 ["Bildschirmimplementierung"]
        NAMESPACE["yourScreen-Namespace"]
        CREATE_FUNC["yourScreen::create()-Funktion"]
        GENERIC["GenericScreen-Instanz"]
        CONTAINER["lv_obj_t*-Container"]
        UI_ELEMENTS["UI-Elemente (Beschriftungen, Schaltflächen usw.)"]
    end
    subgraph subGraph1 ["Screen-Dispatcher"]
        CREATE["createScreen() (esp3d_screen_type.cpp:122-232)"]
        SWITCH["case-Anweisungen von switch(screen_type)"]
    end
    subgraph subGraph0 ["Registrierungsschicht für Bildschirme"]
        ENUM["ESP3DScreenType enum (esp3d_screen_type.h:26-61)"]
        NAMES["screen_type_names-Array (esp3d_screen_type.h:81-103)"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## Sequenz der Bildschirmerstellung

Das folgende Diagramm zeigt den vollständigen Ablauf von der Anfrage zur Bildschirmerstellung bis zum aktiven Bildschirm und verwendet die tatsächlichen Funktions- und Variablennamen aus der Codebasis:

Sequenz der Bildschirminitialisierung

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as "createScreen(type)"
    participant Namespace as "yourScreen::create()"
    participant GenericScreen as "GenericScreen::GenericScreen()"
    participant UIManager as "ui_manager"
    participant LVGL as "LVGL-Bibliothek"
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: Der Fall leitet zu yourScreen::create() weiter
    Note over Namespace: button_configs[] definieren
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: transition_in_progress_ prüfen
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: VirtualButtonsComponent erstellen
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: Gibt den Zeiger auf die Instanz zurück
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: Gibt container_ zurück
    Note over Namespace: UI-Elemente im Container erstellen
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: Registrieren von Wertaktualisierungen
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## Schritt-für-Schritt-Implementierungsanleitung

### 1. Bildschirmtyp zur Enumeration hinzufügen

Fügen Sie Ihren Bildschirmtyp zur Enumeration `ESP3DScreenType` in [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61) hinzu. Wenn `ESP3D_LOG` aktiviert ist, fügen Sie auch den Stringsamen zum Array `screen_type_names` in [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103) hinzu

### 2. Vorwärtsdeklaration und Dispatcher-Case hinzufügen

Fügen Sie in [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115) innerhalb des Namespaces eine Vorwärtsdeklaration für die `create()`-Funktion Ihres Bildschirms hinzu. Fügen Sie anschließend eine `case`-Anweisung zur Funktion `createScreen()` hinzu [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231)

### 3. Die create()-Funktion implementieren

Die Funktion `create()` ist der Einstiegspunkt für die Instanziierung des Bildschirms. Sie folgt typischerweise diesem Muster:

1. Auf eine vorhandene Instanz prüfen: Verhindern Sie das doppelte Erstellen mithilfe eines statischen Instanzpointers (z. B. `files_screen_obj_instance`) [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. Button-Konfiguration definieren: Verwenden Sie die Struktur `virtual_button_conf_t`, um die virtuellen Buttons am unteren Rand zu definieren.
3. GenericScreen instanziieren: Dies übernimmt die grundlegende Erstellung des LVGL-Bildschirms, die Hintergrundgestaltung und die Registrierung der Komponenten [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. Container abrufen: Greifen Sie über `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) auf den drehbaren Container zu, um Ihre UI-Elemente zu platzieren.
5. UI-Elemente erstellen: Verwenden Sie auf dem Container die Standard-LVGL-Funktionen (`lv_label_create` usw.).
6. Für Werte registrieren: Wenn der Bildschirm Echtzeitdaten benötigt (wie z. B. die Position), registrieren Sie sich bei `esp3dTftValues` mit Callbacks im Stil von `onFileEntryUpdate` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. Bereinigung einrichten: Fügen Sie dem Bildschirmobjekt einen `LV_EVENT_DELETE`-Callback hinzu, um die Zerstörung zu behandeln. Verwenden Sie die Makros `ESP3D_TRANSITION_START` oder `ESP3D_CLEANUP_TIMER_BODY`, wenn Sie das Standard-Übergangsmuster verwenden [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

Sources:[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## Komponentenintegration

Bildschirme nutzen häufig spezialisierte Komponenten. Der Konstruktor von `GenericScreen` registriert sich automatisch als `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| Komponente | Klasse / Typ | Zweck |
| --- | --- | --- |
| Virtuelle Buttons | `VirtualButtonsComponent` | Verwaltet die 3 unteren Navigations-/Aktionsbuttons [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| Listenmenüs | `ListMenuScreen` | Basisklasse für scrollbare Listen wie die Dateidurchsuchung [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| Statusanzeigen | `ConnectionStatusComponent` | Zeigt den Netzwerk-/Kommunikationsstatus an [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### Konfigurieren der virtuellen Buttons

Die Buttons werden während der Initialisierung von `GenericScreen` konfiguriert [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs`: Ein Array aus `virtual_button_conf_t`.
- `hardware_btn_id`: Wird auf physische Tasten abgebildet (0, 1, 2).
- `updateButtonsStyles()`: Aktualisiert die Darstellung der Tasten, wenn sich das Design ändert [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

Sources:[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## Lebenszyklus und Bereinigung

Jede Ansicht muss einen Bereinigungsmechanismus implementieren, der typischerweise durch `LV_EVENT_DELETE` ausgelöst wird.

Bereinigungsprozess der Ansicht

```mermaid
flowchart TD
    EVENT["LV_EVENT_DELETE ausgelöst"]
    UNSUB["Von esp3dTftValues abregistrieren"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["delete screen_instance"]
    RESET["Statische Pointer auf nullptr setzen"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

Die Methode `prepareForDestruction()` in `GenericScreen` ist dafür zuständig, die Komponente vom `UIManager` abzumelden und virtuelle Buttons zu bereinigen [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272) Spezifische Ansichten wie `files_screen` erweitern das, um Timer zu stoppen (z. B. `watchdog_timer`) und Puffer zu leeren [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

Sources:[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## Integration der Übersetzungen

Text darf niemals hart codiert werden. Verwenden Sie den `ESP3DTranslationService` und die `ESP3DLabel`-Enum.

1. Label definieren: Fügen Sie in den `.inc`-Definitionsdateien eine Label-Definition hinzu (z. B. `esp3d_translations_defs.inc`).
2. Enum generieren: Das Makro `ESP3D_TR_DEF` erzeugt den Enum-Wert in `ESP3DLabel`[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. Fallback implementieren: Achten Sie darauf, dass die Zeichenkette in die englische Fallback-Tabelle `kEnglishTexts` aufgenommen wird[main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. Text abrufen: Rufen Sie den Text in Ihrer Ansicht mit `esp3d_translations_english(ESP3DLabel::label_name)` ab[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

Sources:[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
