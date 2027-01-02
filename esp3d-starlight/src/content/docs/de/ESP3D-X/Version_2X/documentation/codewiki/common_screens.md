---
title: "`common_screens` Modulübersicht"
---

# `common_screens` Modulübersicht

**Pfad:** `main/display/screens`

## Zweck

Das Modul `common_screens` stellt die vollständige Bibliothek aus wiederverwendbaren, firmwareunabhängigen LVGL-Ansichten für das Pibot CNC Pendant bereit. Es ist in sechs Sub-Module aufgeteilt, die zusammen alle Ansichten abdecken, die die Anwendung außerhalb CNC-Firmware-spezifischer Abläufe benötigt (FluidNC, grbl, grblHAL). Jedes Sub-Module baut auf der in diesem selben Modul definierten Basisinfrastruktur auf und folgt einem gemeinsamen Lebenszyklus-Muster, das durch Makros (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`, `ESP3D_PREPARE_DESTRUCTION_GUARD`) erzwungen wird.

Alle Ansichten laufen ausschließlich auf **Core 1** (der LVGL-Task) und verwenden eine timerbasierte zweiphasige Zerstörung, um das Löschen von LVGL-Objekten innerhalb von Event-Callbacks zu vermeiden.

---

## Übersicht der Sub-Module

| Sub-Modul | Pfad | Wichtige Ansichten |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h` | Basisklassen für alle Ansichten |
| `modal_dialog_screens` | `input_screen.h/cpp`, `message_box_screen.h/cpp` | Tastatureingabe, Bestätigungs-/Info-Dialoge |
| `network_scan_screens` | `wifi_scan_screen.cpp`, `scan_bt_screen.cpp`, `server_scan_screen.cpp` | Asynchrones Scannen und Auswählen für WiFi-APs, BT-Geräte und mDNS-Server |
| `settings_selection_screens` | `baudrate_screen.cpp`, `polling_screen.cpp`, `screen_timeout_screen.cpp`, `output_selection_screen.cpp`, `languages_screen.cpp` | Auswahlen aus vordefinierten Listen, die in NVS gespeichert werden |
| `connection_status_screen` | `connection_status_screen.h/cpp` | Interaktive Diagnose-Zentrale für Transport-/CNC-Verbindungen |
| `system_lifecycle_screens` | `splash_screen.cpp`, `update_screen.cpp` | Boot-Splashscreen und Firmware-/Ressourcen-Update über SD-Karte |

---

## Architektur

### Position im UI-Framework

```mermaid
graph TD
    LVGL[LVGL - Kern 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← dieses Modul]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### Abhängigkeitsdiagramm der internen Sub-Module

```mermaid
graph TD
    SBI[Bildschirm-Grundinfrastruktur\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[Modal-Dialog-Bildschirme\ninputScreen · messageBoxScreen]
    NSS[Netzwerk-Scan-Bildschirme\nwifi · bt · server]
    SSS[Einstellungsauswahl-Bildschirme\nbaudrate · polling · timeout · output · language]
    CSS[Verbindungsstatus-Bildschirm]
    SLS[Systemlebenszyklus-Bildschirme\nsplash · update]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|verwendet von| NSS
    MDS -.->|verwendet von| SSS
    MDS -.->|verwendet von| CSS
```

### Klassenhierarchie

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : erzeugt
    GenericScreen <.. messageBoxScreen : erzeugt
    GenericScreen <.. connectionStatusScreen : erzeugt
    GenericScreen <.. splashScreen : nur lv_obj (kein GenericScreen)
    GenericScreen <.. updateScreen : erzeugt
    ListMenuScreen <.. baudrateScreen : erzeugt
    ListMenuScreen <.. wifiScanScreen : erzeugt
    ListMenuScreen <.. scanBTScreen : erzeugt
    ListMenuScreen <.. serverScanScreen : erzeugt
    ListMenuScreen <.. languagesScreen : erzeugt
    CircularMenuScreen <.. mainScreen : erzeugt (cnc_shared)
```

---

## Gemeinsames Lifecycle-Muster

Jeder Bildschirm in diesem Modul folgt demselben zweiphasigen, timerbasierten Zerstörungsmuster, um die Single-Thread-Einschränkung von LVGL einzuhalten.

```mermaid
sequenceDiagram
    participant CB as Ereignis-Callback (Core 1)
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: Guards gesetzt - Ereignisse blockiert
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → new GenericScreen
    Note over LVGL: lv_screen_load(next) (keine Animation),<br/>dann lv_obj_del(old) synchron
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

Es gibt keine Ladeanimation (entfernt) und keine verzögerte Löschung: siehe
`docs/architecture/screen_transitions_flow.md` § *Old screen deletion*.

Zentrale Schutzvariablen, die von allen Bildschirmen gemeinsam genutzt werden:

| Variable | Rolle |
|---|---|
| `is_prepared_for_destruction_` | Verhindert einen Wiedereintritt, nachdem der Abbau begonnen hat |
| `cleanup_executed_` | Macht `prepareForDestruction()` idempotent |
| `transition_in_progress_` (statisch) | Verhindert wiedereintrittsfähige Bildschirmübergänge |

---

## Details der Sub-Module

### `screen_base_infrastructure`

Die Basisschicht. Stellt drei Basisklassen bereit, die von jedem anderen Bildschirm im Projekt verwendet werden:

- **`GenericScreen`** (`generic_screen.h`) — besitzt das LVGL-Bildschirmobjekt, einen drehbaren Inhaltscontainer und eine `VirtualButtonsComponent`-Schaltflächenleiste. Registriert bei `UIManager`.
- **`CircularMenuScreen`** (`circular_menu_screen.h`) — erweitert `GenericScreen` um einen radialen Abschnitts-Auswähler (`CircularMenuComponent`). Wird von `main_screen` und `settings_screen` verwendet.
- **`ListMenuScreen`** (`list_menu_screen.h`) — erweitert `GenericScreen` um eine Liste mit virtuellem Scrollen (`ListMenuComponent`). Wird von allen listenbasierten Bildschirmen verwendet.

### `modal_dialog_screens`

Zwei Overlay-Dialoge über den gesamten Bildschirm, die von jedem Bildschirm in der Anwendung aufgerufen werden:

- **`inputScreen`** — konfigurierbare Tastatureingabe (numerisch, alphanumerisch, PIN, semikolongetrennte Liste). Überprüft Bereich, Dezimalstellen, Länge und optionale führende Nullen.
- **`messageBoxScreen`** — typisierte Dialoge (`Information`, `Confirmation`, `Error`, `InformationWithAction`) mit bis zu drei Aktionsschaltflächen.

Beide verwenden eine **Timer-Kette zur Erstellung** (um den Abbau des Aufrufers zu ermöglichen, bevor der Dialog erscheint) und eine **Timer-Kette zum Schließen** (um sicher zu zerstören und weiterznavigieren).

### `network_scan_screens`

Drei asynchrone Scan-und-Auswahl-Bildschirme mit identischem Muster: eine `ListMenuScreen`-Basis, eine FreeRTOS-Scan-Aufgabe (außerhalb des LVGL-Threads), ein 250-ms-Poll-Timer und ein Ladeindikator.

- **`wifiScanScreen`** — scannt 802.11-APs, behandelt drei WiFi-Treiberzustände, fragt Passwörter über `inputScreen` ab und navigiert zu `connectionStatusScreen`.
- **`scanBTScreen`** — scannt BT-Classic-/BLE-Geräte, unterstützt die PIN-Eingabe, Countdown-Timer mit der verbleibenden Scan-Dauer.
- **`serverScanScreen`** — findet CNC-Server über mDNS (`_telnet._tcp` oder `_ws._tcp`) und schützt vor einer bekannten TLSF/lwIP-Race-Bedingung beim erneuten Verbinden.

### `settings_selection_screens`

Fünf Listenauswähler mit einem einzigen Zweck, die sofort in NVS schreiben und die Änderung live anwenden:

| Bildschirm | Geschriebener NVS-Schlüssel | Live-Wirkung |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`, `esp3d_radio_mode` | Live-Wechsel oder Neustart |
| `languagesScreen` | aktiver Sprachcode | `ui_manager.setLanguage()` — kein Neustart |

### `connection_status_screen`

Ein Diagnosezentrum über den gesamten Bildschirm, das den Übertragungs- und den CNC-Serverstatus nebeneinander anzeigt, mit adaptiven Aktionsschaltflächen, die sich anhand des aktuellen Verbindungsstatuszeichens (`C`, `T`, `A`, `?`, `.`) ändern. Registriert sich für die Werte `connection_status` und `server_status` von `ESP3DValues`. Stellt Abläufe zur erneuten PIN-/Passworteingabe bei Authentifizierungsfehlern bereit.

### `system_lifecycle_screens`

Zwei Bildschirme, die den Betriebszyklus des Geräts einrahmen:

- **`splashScreen`** — wird beim Booten angezeigt; lädt Makros, zeigt das Logo an und wechselt automatisch nach 1 500 ms weiter. Verwendet direktes LVGL (kein `GenericScreen`), um den Heap-Druck beim Start zu minimieren.
- **`updateScreen`** — wird angezeigt, wenn der SD-Karten-Aktualisierungsdienst ausstehende Firmware, Ressourcen oder Konfigurationsdateien erkennt. Verwendet in der Firmware eingebettete Schriftarten (nicht XIP), da die Partition `ui_resources` gelöscht werden kann, während der Bildschirm aktiv ist. Der Fortschritt wird über `ESP3DValues` geleitet, um threadsicher zu bleiben (Aktualisierung läuft auf Core 0, LVGL auf Core 1).

---

## Wichtige Abhängigkeiten

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

---

## Dokumentation der Kernkomponenten

| Dokument | Inhalt |
|---|---|
| `docs/architecture/screens_architecture.md` | Vollständiges Bildschirm-System: `UIManager`, `ESP3DScreenType`, Registrierung, Ausrichtung, vollständiger Lebenszyklus |
| `docs/architecture/screen_transitions_flow.md` | Timer-basiertes Muster für sichere Übergänge; Makros `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` |
| `docs/architecture/Input_system.md` | Weiterleitung von physischem Encoder, Tasten, Schalter und Potentiometer zu virtuellen Tasten |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles`-Architektur, `apply*`-Funktionen, Stilübersicht pro Bildschirm |
| `docs/ui_resources/theme_palette.md` | 26 semantische Farb-Tokens (`ESP3D_*`-Konstanten), RGBA-Format, Werte pro Design |
| `docs/guides/esp32_memory_constraints.md` | Vorgehensweise bei Heap-Fragmentierung; Allokationsregeln für eingeschränkte Builds |
| `docs/features/feature_resource_matrix.md` | Gegenseitiger Ausschluss von WiFi/BT/Socket-Client; RAM-Budgets |
| `docs/features/mdns.md` | Über mDNS registrierte Dienste (relevant für `serverScanScreen`) |
| `docs/ui_resources/development.md` | Binärformat der Partition `ui_resources`; Update-Mechanismen für die SD-Karte (relevant für `updateScreen` und `languagesScreen`) |
| `docs/architecture/connection_management.md` | Lebenszyklus des Transports und Zeichenprotokoll für den Verbindungsstatus |

## Verwandte Module

- [network_scan_screens](network_scan_screens.md)


## Design-Dokumente (Repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
