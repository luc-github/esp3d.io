---
title: "Verbindungsstatus-Ansicht"
---

# Verbindungsstatus-Ansicht

## Einführung

Die **Verbindungsstatus-Ansicht** ist eine LVGL-Komponente für die Benutzeroberfläche, die den gesamten Bildschirm einnimmt und in Echtzeit eine interaktive Übersicht über den aktiven CNC-Transportlink liefert — ob WiFi (STA), Bluetooth Classic (SPP), Bluetooth BLE (GATT), Serial/UART, USB Serial, TCP Socket oder WebSocket. Sie ist die Diagnosezentrale, zu der der Benutzer wechselt, wenn eine Verbindung ausfällt, blockiert oder manuell gesteuert werden muss.

Anders als das kompakte `ConnectionStatusComponent`-Widget, das in die Betriebsansichten eingebettet ist, handelt es sich hier um eine *eigene* modale Ansicht, die den gesamten Verbindungslebenszyklus offenlegt: einen farbcodierten Kopfbereich, Protokolldetails, Geräteinformationen und kontextbezogene Aktionsschaltflächen, die sich an den genauen Verbindungsstatus-Charakter anpassen, den die Transportschicht meldet.

**Quelldateien:**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "UI-Ebene - LVGL / Core 1"
        CSS["connectionStatusScreen\n(Namespace)"]
        GS["GenericScreen\n(Basis)"]
        VBC["VirtualButtonsComponent\n(3 Schaltflächen)"]
        IS["inputScreen\n(PIN / Passworteingabe)"]
    end

    subgraph "Wertsystem"
        EV["ESP3DValues\n(beobachtbarer Store)"]
        CS_IDX["connection_status\n(Transport-Zeichen)"]
        SS_IDX["server_status\n(Server-Zeichen)"]
        SOC_IDX["socket_server_status\n(optional)"]
    end

    subgraph "Transport-Clients - Hintergrundaufgaben"
        WiFi["ESP3DWifiClient\n(WiFi STA)"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n(Registry der Bildschirme)"]
    end

    CSS -->|"besitzt"| GS
    GS -->|"besitzt"| VBC
    CSS -->|"registriert"| CS_IDX
    CSS -->|"registriert"| SS_IDX
    CSS -->|"registriert (optional)"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"Callbacks\n(LVGL-Task)"| CSS
    CSS -->|"registriert"| UM
    CSS -->|"leitet weiter an"| WiFi
    CSS -->|"leitet weiter an"| BTS
    CSS -->|"leitet weiter an"| BTLE
    CSS -->|"leitet weiter an"| SER
    CSS -->|"leitet weiter an"| SOC
    CSS -->|"leitet weiter an"| WSC
    CSS -->|"navigiert zu\n(bei Authentifizierungsfehler)"| IS
```

Der Bildschirm folgt denselben Lifecycle-Mustern wie `firmware_status_screen` — statischer Zustand auf Modulebene, timerbasierte Übergänge, `prepareForDestruction()`-Absicherung und UIManager-Registrierung — sodass Entwickler, die mit diesem Bildschirm bereits vertraut sind, sich sofort hier zurechtfinden. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für die allgemeine Beschreibung des Bildschirmsystems.

---

## Protokoll der Status-Zeichen

Das Verbindungsmodell verwendet pro logischer Schicht genau ein `char`, das über `ESP3DValues` veröffentlicht wird. Siehe [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für die vollständige Protokolldefinition.

| Zeichen | Bedeutung | Farb-Token der Titelleiste |
|------|---------|-----------------------|
| `C`  | Verbunden (Transport oder Server vollständig ongerichtet) | `ESP3D_ACCENT_SELECT_COLOR` (grün) |
| `R`  | Schreibgeschützt / Passiv (verbunden, aber CNC-Steuerung eingeschränkt) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `T`  | Verbindungsaufbau (läuft, Spinner wird angezeigt) | `ESP3D_ACCENT_ACTIVE_COLOR` (blau) |
| `A`  | Authentifizierung fehlgeschlagen (falsche PIN / falsches Passwort) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `.`  | Funk/Transport aus (kein Verbindungsversuch) | `ESP3D_DISABLED_COLOR` (grau) |
| `?`  | Getrennt / unbekannt | `ESP3D_ACCENT_ALERT_COLOR` (rot) |

Zwei unabhängige Statusindizes werden gleichzeitig verfolgt:

- **`connection_status`** → `transport_char_`: Zustand der *Transportschicht* (WiFi-Assoziierung, BT-Verbindung, Bereitschaft der seriellen Schnittstelle).
- **`server_status`** → `server_char_`: Zustand der Verbindung zum *CNC-Server* auf diesem Transport (TCP-Socket-Peer, WebSocket-Handshake). Nur sinnvoll, wenn der ausgehende Client ein Socket- oder WebSocket-Client ist.

Das **angezeigte** Status-Zeichen wird von `computeDisplayChar()` berechnet, das dieselbe Logik widerspiegelt wie die eingebettete `ConnectionStatusComponent::compute_display_state()`:

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi up, CNC connecting"]
    C -- "andere" --> E["display = server_char_"]
```

Dies stellt sicher, dass die Anzeige korrekt "Connecting" (blau, Spinner) anzeigt, wenn WiFi verbunden ist, der TCP/WS-Peer aber noch nicht geantwortet hat, und nicht das irreführende "Connected", das allein von der Transportschicht stammt.

---

## Layout der Komponenten

```mermaid
graph TD
    Screen["lv_screen\n(Vollbildschirm)"]
    Container["GenericScreen-Container\n(drehbar)"]
    TitleSection["Titelleiste\n(Farbe: getStatusColor())"]
    Icon["status_s-Icon\n(links neben dem Titel)"]
    TitleLabel["Status-Textlabel\n(Connected / Connecting / ...)"]
    ContentBox["Inhaltsbereich\n(Spalten-Flex)"]
    TransportLabel["Transportlabel\n(Socket-TCP / Bluetooth / Serial)"]
    NetworkLabel["WiFi: SSID-Label\n(nur im WiFi-Modus, farbcodiert)"]
    DetailLabel["Geräteinfo-Label\n(Host:Port / BT-Name+MAC / Baudrate)"]
    SocketLabel["Socket-Server-Status\n(nur ESP3D_SOCKET_SERVER_FEATURE)"]
    Spinner["LVGL-Spinner\n(wird angezeigt, wenn display == 'T')"]
    VButtons["VirtualButtonsComponent\n(3 Buttons)"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

Der Inhaltsbereich verwendet LVGL `LV_FLEX_FLOW_COLUMN` mit zentrierter Ausrichtung. Der Spinner wird in der Spalte immer erstellt, ist aber über `LV_OBJ_FLAG_HIDDEN` ausgeblendet, solange kein Verbindungsaufbau läuft; so wird der Aufwand für das Erstellen und Löschen von Objekten innerhalb von Callbacks vermieden.

---

## Button-Layout und Zustandsmaschine

Die drei virtuellen Buttons sind **links / mittig / rechts** positioniert; ihr Symbol und ihr Aktivierungszustand werden bei jedem Callback der Registrierung über `updateButtonsForStatus()` neu berechnet.

### Button 0 — Transportaktion (links)

Steuert die *Transportschicht*: WiFi-Assoziierung, BT-Verbindung, Öffnen/Schließen der seriellen Schnittstelle.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : Drücken → connect()
    Connected --> Disconnected : Drücken → disconnect()
    AuthFailed --> InputScreen : Drücken → Eingabe für Passwort oder PIN öffnen
    Connecting --> Connecting : Schaltfläche deaktiviert - kein Abbruch
```

**Icon-Zuordnung nach Transporttyp:**

| Transport | `?`-Status | `C`-Status | `T`-Status | `A`-Status |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s` (aktiviert) | `no_wifi_s` | `wifi_s` (deaktiviert) | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (deaktiviert) | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (deaktiviert) | `unlock_b` |
| Seriell / UART | `serial_m` | `disconnect_serial_m` | `serial_m` (deaktiviert) | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m` (deaktiviert) | — |

### Taste 1 — Serveraktion (Mitte)

Nur in bestimmten Build-Konfigurationen vorhanden. Das Verhalten hängt von den aktiven Feature-Flags ab:

- **WiFi + Socket Client oder WebSocket Client** (`ESP3D_SOCKET_CLIENT_FEATURE` oder `ESP3D_WS_CLIENT_SERVICE_FEATURE`): steuert die TCP/WS-Verbindung zum CNC-Host. Wird ausgeblendet, wenn der aktive Ausgabeclient kein IP-basierter CNC-Client ist.
- **Seriell / UART (kein BT, kein WiFi-Socket)**: zeigt eine Schaltfläche "Init-Befehle aktualisieren", die nur sichtbar ist, wenn der Transport verbunden ist.
- **BT-Builds**: immer ausgeblendet (BT-Host = Server, einzige Verbindungsschicht, keine separate Serversteuerung).
- **grblHAL, serieller / USB-Ausgang + MPG-Modus** (`isMpgTokenControlAvailable()`, jeder Build, hat Vorrang vor der Aktualisierungsschaltfläche): manuelle MPG-Token-Steuerung (2026-12-02). `give_token_b`, solange das Handbediengerät das Token hält (`server_char_ == 'C'`): Drücken → `releaseMpgToken()` sendet `0x8B`, grblHAL meldet `|MPG:0`, das Handbediengerät geht in den Nur-Lese-Modus (`R`, `read_only_s`) und fordert das Token **nicht** erneut an, sodass andere Sender (WebUI) die Kontrolle erhalten. `take_token_b` im Nur-Lese-Modus oder nach der Rückgabe: Drücken → `takeMpgToken()`, die PASSIVE-Zustandsmaschine sendet `0x8B`. Ausgeblendet, solange der Transport nicht verbunden ist; deaktiviertes `take_token_b`, solange der Server nicht bereit ist. Die linke Taste (serielle Trennung) gibt das Token ebenfalls zurück, wenn das Handbediengerät es hält (`onUserDisconnect()` + `writeRawNow(0x8B)` vor `disconnect()`). Die Rückgabe wird abgelehnt (Fehlerpiepton), es sei denn, das Handbediengerät ist ACTIVE und die Maschine ist `Idle` oder `Alarm`. Nicht persistiert: Beim Booten nimmt das Handbediengerät das Token wie gewohnt an. Siehe [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5.
- **grblHAL automatischer Token-Fluss** (2026-12-02): Das Token wird auch nach `esp3d_mpg_idle_release` Sekunden ohne Handbediengerät-Befehl zurückgegeben (Standard 30, 0 = nie) und vom nächsten normalen Handbediengerät-Befehl zurückerlangt, der stillschweigend verworfen wird (`wasDiscardedForToken()`); die Taste bleibt für die manuelle Steuerung erhalten. `give_token_b` ist deaktiviert, solange `firmware_status` nicht Idle / Alarm ist (`machineAllowsTokenRelease()`, die Ansicht registriert sich zusätzlich für `firmware_status`). Siehe `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.
- **grblHAL-Nur-Lese-Anzeige**: Titel-Icon `read_only_s`, wenn das Anzeigezeichen `R` ist (gesetzt bei der Erstellung und in `updateDisplayForStatus()`); Detailbeschriftung für seriell / BT (Baudrate, BT-Adresse) farbig nach `linkDetailColor()`: deaktiviert, solange der Transport nicht verbunden ist, Warnung, solange er verbunden ist, aber nicht `C`, normal, sobald `C`.

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : connect_telnet_b wird angezeigt, ist aber deaktiviert
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' or 'R' or 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : Drücken → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : Drücken → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : Drücken → Zugangsdaten eingeben
```

**a14-Änderungen (IP-CNC-Client-Builds):**

- **Kein Server gespeichert:** Wenn die Server-Taste gedrückt wird (oder WiFi während des WiFi-Einrichtungsablaufs verbindet, `open_server_scan_when_connected`), wird die [Server-Scan-Ansicht](network_scan_screens.md) geöffnet, statt zu versuchen, eine Verbindung zu nichts aufzubauen.
- **Client läuft vs. gestoppt:** `server_status` allein kann nicht unterscheiden, ob "wiederholt wird" oder "vom Benutzer gestoppt wurde" (beide melden `?`, bis die TCP-Verbindung steht), deshalb prüft die Ansicht zusätzlich, ob die Aufgabe des IP-CNC-Clients aktiv ist. "Läuft" umfasst verbunden, schreibgeschützt und Wiederholung; ein vom Benutzer gestoppter Client wird als nicht verbunden angezeigt, nicht als "wird verbunden". Nach dem Drücken wird der Zustand der Taste aus dem Client-Zustand aktualisiert, da `server_status` sich möglicherweise nicht ändert.
- **Fallback auf den Server-Scan:** Solange die Ansicht anzeigt, dass der Client versucht, seinen Server zu erreichen, wird ein Einmal-Timer (`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 s: ein TCP-Versuch kann 10 s + 5 s Wiederholungsverzögerung dauern) aktiviert; er wird deaktiviert, sobald der Server verbunden ist oder der Client gestoppt wurde. Bei Ablauf wird die Server-Scan-Ansicht geöffnet, damit der Benutzer bestätigen oder einen anderen Server auswählen kann (der Client versucht im Hintergrund weiterhin, eine Verbindung herzustellen).
- **WiFi-Einrichtungsablauf:** Wenn WiFi nach einer SSID-Änderung verbindet (was den automatischen CNC-Reconnect blockiert hatte), öffnet die Ansicht die Server-Scan-Ansicht, falls kein Server gespeichert ist, andernfalls wird mit demselben Fallback eine Verbindung zum gespeicherten Server hergestellt.

### Button 2 — Zurück (rechts)

Immer vorhanden und immer aktiviert. Löst die Standard-Kette `cleanup_timer → transition_timer` aus, die diesen Bildschirm sicher zerstört und zu `config.return_screen` navigiert (typischerweise `ESP3DScreenType::main`).

### Was der Bildschirm anzeigt (a14)

Der Bildschirm betrifft nur die **CNC-Verbindung**:

- Die WiFi-Zeile wird nur angezeigt und aktualisiert, wenn WiFi die CNC-Verbindung trägt (Socket-/WebSocket-Client-Ausgabe), unabhängig vom Funkmodus (im Fallback `wifi_ap_config` muss der Benutzer den WiFi-Zustand weiterhin sehen, um ihn zu korrigieren). Bei einer seriellen / UART-Ext-Ausgabe bleibt WiFi (Remote-/Debug-Telnet) unsichtbar.
- Die Statusbeschriftung des Socket-(Telnet-)Servers wird nur in WiFi STA mit einer WiFi-CNC-Client-Ausgabe angezeigt.
- UART Ext verwendet die Einstellung für die serielle Baudrate, wenn `UART_EXT_SAME_AS_SERIAL` gesetzt ist.
- Das Öffnen des BT-Scan-Bildschirms ist in `try` / `catch` eingebettet; der Bildschirm registriert sich mit `registerScreen(type, screen, prepareForDestruction)`.

---

## Datenfluss der Registrierung

```mermaid
sequenceDiagram
    participant Transport as Transport-Task (Core 0)
    participant Values as ESP3DValues
    participant LVGL as LVGL-Task (Core 1)
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: Aktualisierung einreihen
    LVGL->>Values: handle() - wird bei jedem LVGL-Tick aufgerufen
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connected")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **Threadsicherheit**: Alle `lv_obj_*`-Aufrufe erfolgen im LVGL-Task (Core 1), denn `ESP3DValues::handle()` wird vom LVGL-Tick-Timer aufgerufen und die Registrierungs-Callbacks werden synchron aus `handle()` aufgerufen. Die Transport-Tasks auf Core 0 rufen nur `set_value()` auf, welches die Aktualisierung in einen threadsicheren Ringpuffer einreiht, ohne LVGL-Objekte zu berühren.

---

## Lebenszyklus der Ansicht

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["Reset transition state\nESP3D_TRANSITION_RESET macro"]
    B --> C["Read initial transport_char_ and server_char_\nfrom ESP3DValues::get_value()"]
    C --> D["3 Einträge vom Typ virtual_button_conf_t konfigurieren"]
    D --> E["new GenericScreen - nothrow"]
    E --> F["Build LVGL widget tree\ntitle bar, content box, labels, spinner"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - optional"]
    H --> I["UIManager::registerScreen()"]
    I --> J["LV_EVENT_DELETE an onScreenDestroy anhängen"]
    J --> K["Ansicht aktiv - empfängt Live-Updates"]

    K --> L{Benutzer drückt Back}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\nalle abregistrieren\nscreen_instance_->prepareForDestruction()\nalle UI-Pointer auf null setzen"]
    O --> P["transition_timer_cb wird ausgelöst nach\nESP3D_TRANSITION_SCREEN_DELAY_MS"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

Die Absicherung `prepareForDestruction()` (`is_prepared_for_destruction_` + `cleanup_executed_`) verhindert eine doppelte Abmeldung, wenn sowohl ein Timer-Callback als auch `onScreenDestroy` in schneller Folge ausgelöst werden — ein reales Risiko im LVGL-Ereignismodell bei schnellen Übergängen. Dieses Muster wird in [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) ausführlich beschrieben.

---

## Authentifizierungsabläufe

### Fehlgeschlagene WiFi-Authentifizierung (`transport_char_ == 'A'`)

Der Benutzer hat Btn 0 gedrückt, während der Transportstatus `'A'` ist. Die Ansicht öffnet `inputScreen` im alphanumerischen Modus (Passwort) und kehrt nach Abschluss zu `wifi_scan` zurück.

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (Passwort)
    participant Network as ESP3DNetwork

    User->>Screen: Btn 0 drücken (Symbol unlock_b)
    Screen->>Screen: on_transport_release()
    Screen->>Screen: gespeicherten sta_password aus NVS lesen
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: neues Passwort eingeben → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T' dann 'C' oder 'A'
```

### Fehler bei Bluetooth-PIN / BLE-Passkey (`transport_char_ == 'A'`)

Der Helper `openBTPinInput()` wählt die richtige PIN-Länge (4 Ziffern für BT Classic HC-06, 6 Ziffern für BLE-Passkey) und den NVS-Einstellungsindex anhand des aktiven Ausgabeclients aus. Wenn `allow_empty=true` übergeben wird, ist eine leere PIN zulässig, was ohne Authentifizierung bedeutet (SEC_NONE).

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (PIN)
    participant BT as BTSerialClient oder BTBleClient

    User->>Screen: Btn 0 drücken (Symbol unlock_b)
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true for no-auth mode
    User->>IS: PIN oder Passkey eingeben → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 'T', dann 'C' oder 'A'
```

Siehe [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) für Details zu den PIN- und alphanumerischen Tastaturmodi.

---

## Beziehung zum ConnectionStatusComponent

Das kompakte `ConnectionStatusComponent` (separat für jede CNC-Firmware-Variante definiert in `main/display/cnc/fluidnc/components/`, `main/display/cnc/grbl/components/` und `main/display/cnc/grblhal/components/`) ist ein **leichtgewichtiges einbettbares Widget**, das in den Betriebsansichten (Statusansicht, Jog-Ansicht, Sondenansicht) angezeigt wird.

| Aspekt | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| Typ | Inline-Widget (Symbol + Spinner) | Modal im Vollbild |
| Zweck | Passiver Statusindikator | Interaktives Diagnose- und Aktionszentrum |
| Buttons | Keine — Tippen öffnet diese Ansicht | 3 adaptive Aktionstasten |
| Navigation | Tippen → öffnet die Ansicht `connection_status` | Zurück-Taste → kehrt zu `return_screen` zurück |
| Verfolgter Status | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| Anzeigelogik | `compute_display_state()` | `computeDisplayChar()` (identische Logik) |
| Erneuter Authentifizierungsversuch | Nicht verfügbar | Vollständiger erneuter PIN-/Passworteingabevorgang |

Wenn der Benutzer auf das Symbol des `ConnectionStatusComponent` tippt, löst ein Timer `createScreen(ESP3DScreenType::connection_status)` aus, wobei die übergeordnete Ansicht als `return_screen` gesetzt wird und diese Vollbildansicht geöffnet wird.

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(eingebettetes Widget)"] -- "Tippen → Timer" --> SCREEN["connectionStatusScreen\n(dieses Modul)"]
    SCREEN -- "Zurück-Schaltfläche" --> PARENT["übergeordnete CNC-Ansicht\nmain / status / jog"]
```

---

## Feature-Guards zur Build-Zeit

Die Ansicht wird abhängig von den aktiven Transportfunktionen bedingt kompiliert. Nur aktivierte Funktionen tragen Code bei:

| Präprozessor-Symbol | Auswirkung auf diese Ansicht |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | Aktiviert die WiFi-Transport-Schaltfläche, die Netzwerkbeschriftung (`WiFi: SSID`), `esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | Aktiviert den Ablauf für Verbinden / Trennen / PIN bei BT Classic |
| `ESP3D_BT_BLE_FEATURE` | Aktiviert den Ablauf für Verbinden / Trennen / Passkey bei BLE |
| `ESP3D_SOCKET_CLIENT_FEATURE` | Aktiviert die mittlere Schaltfläche für die TCP-Socket-CNC-Verbindung |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Aktiviert die mittlere Schaltfläche für die WebSocket-CNC-Verbindung |
| `ESP3D_UART_EXT_FEATURE` | Aktiviert Verbinden / Trennen des externen UART-Moduls |
| `ESP3D_SOCKET_SERVER_FEATURE` | Fügt `socket_label_` hinzu, das den Zustand des lokalen Socket-Servers anzeigt (nur WiFi STA) |

> **Gegenseitiger Ausschluss**: `ESP3D_SOCKET_CLIENT_FEATURE` und `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` sind auf Build-Ebene gegenseitig ausgeschlossen, was durch `cmake/sanity_check.cmake` durchgesetzt wird. Die Logik der mittleren Schaltfläche spiegelt das wider: BT-Builds verbergen Btn 1 immer; WiFi- und Socket-Builds zeigen sie nur an, wenn der aktive Ausgabe-Client ein IP-Client ist. Siehe [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für die vollständige Kompatibilitätsmatrix.

---

## Wichtige Designentscheidungen und Einschränkungen

### Kein LVGL-Objektzugriff aus Hintergrundaufgaben

Alle `lv_obj_*`-Aufrufe (Beschriftungstext, Farbe, Sichtbarkeit, Spinner) erfolgen ausschließlich innerhalb der Registrierungs-Callbacks und der Callbacks für das Loslassen von Schaltflächen, die beide auf dem **LVGL-Task (Core 1)** ausgeführt werden. Transport-Tasks auf Core 0 rufen nur `ESP3DValues::set_value()` auf, welches die Aktualisierung in einen threadsicheren Ringpuffer einreiht, ohne LVGL-Objekte zu berühren. Dies ist das vorgeschriebene Muster für alle UI-Aktualisierungen in diesem Projekt — siehe den Abschnitt über die LVGL-Einschränkungen in `CLAUDE.md`.

### `prepareForDestruction()` vor der Navigation

Jeder Codepfad, der eine neue Ansicht erstellt (Drücken von Back, PIN-Eingabemaske, Weiterleitung nach einem WiFi-Scan), muss zuerst `prepareForDestruction()` aufrufen oder es als Callback `prepare_current_screen_destruction` übergeben. Dadurch werden alle Wert-Callbacks abgemeldet, bevor der LVGL-Objektbaum abgebaut wird; so wird verhindert, dass Callbacks während der Übergangsverzögerung auf einem teilweise zerstörten Widget-Baum ausgelöst werden.

### Allokierung mit `std::nothrow`

`GenericScreen` wird mit `new (std::nothrow)` alloziert, um nicht abgefangene Ausnahmen im LVGL-Kontext zu verhindern. Eine nicht abgefangene Ausnahme in einem LVGL-Callback würde das Board zurücksetzen. Eine fehlgeschlagene Allokierung wird mit Heap-Diagnoseinformationen protokolliert, und die Funktion kehrt frühzeitig zurück, sodass der vorhandene Bildschirm unverändert bleibt.

### I4-Icon-Bilder — keine Umfärbung

Das Symbol `status_s` in der Titelleiste verwendet das I4-Bildformat (4-Bit-Index) von LVGL 9.2. Wendet man `image_recolor` mit `LV_OPA_COVER` auf indizierte Bilder an, geht der Pixel-Alpha-Wert stillschweigend verloren, und das Symbol wird unsichtbar. Die Palette ist bereits auf fast weiße Pixel vorgerendert, die auf allen Hintergrundfarben der Titelleiste korrekt dargestellt werden, ohne dass eine Umfärbung zur Laufzeit nötig ist.

### Spinner dauerhaft in der Flex-Spalte

Der Spinner wird einmalig beim Erstellen der Ansicht erzeugt und in die Flex-Spalte des Inhalts eingefügt. Er wird anhand von `computeDisplayChar() == 'T'` mit `LV_OBJ_FLAG_HIDDEN` ein- oder ausgeblendet. So werden die Kosten für das Erstellen und Löschen von LVGL-Objekten vermieden, die in einem Registrierungs-Callback entstehen würden, der bei jeder Statusänderung ausgelöst wird.

### Farblich kodierte Beschriftungen (WiFi- und Socket-Modus)

In WiFi- und Socket-/WebSocket-Builds verwenden die Netzwerkbeschriftung und die Beschriftung der Geräteinformationen eine dreistufige Farbcodierung, die bei jedem Status-Callback aktualisiert wird:

- **Grau** (`ESP3D_DISABLED_COLOR`): WiFi ist nicht verbunden — der CNC-Host ist nicht erreichbar.
- **Orange** (`ESP3D_INDICATOR_WARNING_COLOR`): WiFi ist aktiv, aber CNC ist nicht verbunden.
- **Normaler Text** (`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`): beide Ebenen sind verbunden.

---

## Verwandte Dokumentation

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Übersicht des Bildschirmssystems, Basisklasse `GenericScreen`, Bildschirm-Registry des UIManager
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Timer-basierte Übergangsmuster: `cleanup_timer`, `transition_timer`, `prepareForDestruction()`-Guard
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Vollständiges Protokoll des Verbindungsstatus (`U`, `T`, `C`, `?`, `A`), gemeinsame Initialisierungssequenz über alle Transports
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Modale PIN-/Passworteingabe `inputScreen` für Wiederholungsabläufe der Authentifizierung
- [ui_components.md](ui_components.md) — `VirtualButtonsComponent`, `GenericScreen` und andere gemeinsame UI-Bausteine
- [values.md](values.md) — Observabler Store `ESP3DValues`, Registrierungs-API, Modell für Threadsicherheit
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Regeln zum gegenseitigen Ausschluss von WiFi / BT / Socket-Client, Ressourcen-Budgets
