---
title: "Netzwerk-Scan-Ansichten"
---

# Netzwerk-Scan-Ansichten

## Einführung

Das Modul **Netzwerk-Scan-Ansichten** stellt drei asynchrone Scan-und-Auswahl-Ansichten bereit, mit denen der Benutzer Netzwerk-Endpunkte direkt über den Touchscreen des CNC-Handbediengeräts finden und konfigurieren kann. Jede Ansicht scannt nach einer anderen Art von Netzwerkziel, zeigt die Ergebnisse in einer scrollbaren Liste an und speichert die Auswahl des Benutzers in NVS, bevor eine Verbindung aufgebaut wird.

| Ansicht | Datei | Build-Bedingung | Ziel |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | WiFi-Zugangspunkte (802.11) |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | Bluetooth-Classic-/BLE-Geräte |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | CNC-Server, die über mDNS gefunden wurden |

Alle drei Ansichten folgen dem gleichen strukturellen Muster: eine Basisklasse `ListMenuScreen`, ein FreeRTOS-Scan-Task, der außerhalb des LVGL-Threads läuft, ein periodisch abgefragter Abschluss-Timer, eine Ladeanzeige und drei virtuelle Schaltflächen (**Select / Refresh / Back**). Die folgenden Abschnitte beschreiben die gemeinsame Architektur und dokumentieren anschließend die Besonderheiten der einzelnen Ansichten.

---

## Architekturübersicht

```mermaid
graph TB
    subgraph UI_Framework["UI-Framework (LVGL - Kern 1)"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens (aktuelles Modul)"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["Externe Abhängigkeiten"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|erbt von| GS
    LMS -->|besitzt| LMC
    GS -->|besitzt| VBC
    GS -->|registriert sich bei| UM

    WSS -->|instantiiert| LMS
    BTS -->|instantiiert| LMS
    SSS -->|instantiiert| LMS

    WSS -->|scannt über| WIFI
    WSS -->|prüft Modus| NET
    WSS -->|Passwort über| INP
    WSS -->|verbindet über| SOCK
    WSS -->|verbindet über| WS
    WSS -->|navigiert zu| CONN

    BTS -->|scannt über| BT_S
    BTS -->|scannt über| BT_B
    BTS -->|prüft Modus| NET
    BTS -->|PIN über| INP

    SSS -->|ermittelt über| mDNS
    SSS -->|prüft Modus| NET
    SSS -->|verbindet über| SOCK
    SSS -->|verbindet über| WS

    WSS -->|liest/schreibt| SETT
    BTS -->|liest/schreibt| SETT
    SSS -->|liest/schreibt| SETT

    WSS -->|Fehler über| MSG
    BTS -->|Fehler über| MSG
    SSS -->|Fehler über| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## Gemeinsames Lebenszyklus-Muster

Alle drei Ansichten folgen demselben Lebenszyklus, der von LVGL-Timern und FreeRTOS-Tasks gesteuert wird.

```mermaid
sequenceDiagram
    participant Caller as Aufrufer (z. B. settings_list_screen)
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as FreeRTOS-Scan-Task
    participant Timer as scan_check_timer (250 ms)
    participant User as Benutzer

    Caller->>create_X: create()
    create_X->>create_X: Funkmodus validieren
    create_X->>LVGL: neues ListMenuScreen(Anfangselement "loading")
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + onScreenDestroy-Callback
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 ms → start_xxx_scan()

    note over LVGL: Ansicht sichtbar, Spinner angezeigt, Buttons ausgeblendet

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: blockierender Scan (WiFi / BT / mDNS)
    Task-->>LVGL: scan_completed = true, vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb wird ausgelöst
    LVGL->>LVGL: destroy_loading_spinner(), Buttons wieder aktivieren
    LVGL->>LVGL: updateItemList(results), move_to_index(current)

    User->>LVGL: Touch/Encoder → Element auswählen ODER Taste drücken

    alt Element bestätigt (Select / Touch)
        LVGL->>LVGL: In NVS speichern
        LVGL->>LVGL: Verbindung aufbauen
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else Refresh
        LVGL->>LVGL: start_xxx_scan() (zuerst Cache leeren)
    else Back
        LVGL->>LVGL: Cache leeren, ESP3D_TRANSITION_START → Einstellungen
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: ListMenuScreen-Instanz löschen
```

---

## Ansichtswechsel und Zerstörungsschutz

Alle drei Ansichten verwenden einen einheitlichen Satz von Makros, um Double-free und Race Conditions zwischen LVGL-Callbacks und Navigationsübergängen zu vermeiden.

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : Benutzer wählt Element aus
    Confirming --> Destroying : "cleanup_timer_cb wird ausgelöst - prepareForDestruction()"
    Displaying --> Destroying : "Back-Schaltfläche - prepareForDestruction()"
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : Benutzer bestätigt

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - ListMenuScreen löschen"
```

Wichtige Schutzmechanismen des Lebenszyklus:

| Variable | Zweck |
|---|---|
| `is_prepared_for_destruction_` | Wird von `prepareForDestruction()` gesetzt; verhindert einen erneuten Aufruf über `ESP3D_PREPARE_DESTRUCTION_GUARD` |
| `cleanup_executed_` | Verhindert, dass der Cleanup-Code mehr als einmal ausgeführt wird |
| `transition_timer` | Verzögerter Ansichtswechsel; wird von `cleanup_timer_cb` zerstört, bevor die nächste Ansicht erstellt wird |
| `cleanup_timer` | Überbrückt die Zeitspanne zwischen dem Loslassen der Taste und der Zerstörung; wird von `ESP3D_TRANSITION_START` erstellt |

---

## Abhängigkeiten der Komponenten

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["wifiScanScreen"]
        BTS["scanBTScreen"]
        SSS["serverScanScreen"]
    end

    subgraph screen_base_infrastructure
        LMS["ListMenuScreen"]
        GS["GenericScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph modal_dialog_screens
        INP["inputScreen"]
        MSG["messageBoxScreen"]
    end

    subgraph connection_status_screen
        CONN["connectionStatusScreen"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> Siehe [screen_base_infrastructure](screen_base_infrastructure.md) für `ListMenuScreen`, `GenericScreen`, `ListMenuComponent` und `VirtualButtonsComponent`.
>
> Siehe [modal_dialog_screens](modal_dialog_screens.md) für `inputScreen` und `messageBoxScreen`.
>
> Siehe [connection_status_screen](connection_status_screen.md) für die Statusansicht nach der Verbindung, die nach der Bestätigung der WiFi-Zugangsdaten verwendet wird.

---

## Datenstrukturen

Jede Ansicht definiert ein privates `struct`, das die Daten pro Element enthält. Das Struct wird generisch über die `void*`-basierte Element-API von `ListMenuComponent` weitergereicht; der Anzeige-Callback wandelt es zurück in den konkreten Typ.

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found` (a14) ist `false` für den gespeicherten Server, der zur Liste hinzugefügt wurde, obwohl er nicht auf den mDNS-Scan geantwortet hat.

---

## Gemeinsame asynchrone Scan-Infrastruktur

Der folgende Datenfluss ist in allen drei Ansichten identisch. Nur der blockierende API-Aufruf und der Ergebnistyp unterscheiden sich.

```mermaid
flowchart TD
    subgraph LVGL_Thread["LVGL-Thread (Kern 1)"]
        A["start_xxx_scan()"] --> B["Liste leeren\nTitel auf Scanning aktualisieren"]
        B --> C["create_loading_spinner\nAlle 3 Buttons ausblenden"]
        C --> D["esp3d_task_create_unpinned\n(xxx_scan_task, 4096 B Stack)"]
        D --> E["lv_timer_create\n(scan_check_timer_cb, 250 ms)"]
        E --> F{scan_completed?}
        F -->|Nein - nächster Tick| F
        F -->|Ja| G["stop_xxx_scan\ndestroy_loading_spinner\nAlle 3 Buttons anzeigen"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["FreeRTOS-Task (nicht an einen Kern gebunden)"]
        T["Blockierende Scan-API\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["Lokalen Ergebnisvektor erstellen\nIn statischen Speicher verschieben"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|erstellt| T
    S -.->|Flag, das von| F
```

### Speichersicherheit

Alle Scan-Aufgaben schützen das Wachstum des Ergebnisvektors gegen `std::bad_alloc`. Bei einem Allokationsfehler wird die Schleife abgebrochen, und alle bisher gesammelten Einträge werden angezeigt. Der `ListMenuScreen` wird mit `new (std::nothrow)` erstellt und vor der Registrierung bei `UIManager` überprüft; ein Nullergebnis lässt den vorherigen Bildschirm unverändert.

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## Anordnung der Schaltflächen

Alle drei Ansichten verwenden die gleiche Konfiguration mit drei Schaltflächen.

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| Schaltfläche | Sound beim Drücken | Aktion beim Loslassen |
|---|---|---|
| 0 – Select | `ESP3D_SELECTION_BEEP` | Ruft `onXxxItemClick` für das fokussierte Element auf |
| 1 – Refresh | `ESP3D_SELECTION_BEEP` | Cache leeren, Scan erneut ausführen |
| 2 – Back | `ESP3D_BACK_BEEP` | Cache leeren, Wechsel zu `settings` |

Alle drei Schaltflächen werden während des laufenden Scans über `show_button(N, false)` ausgeblendet und in `destroy_loading_spinner()` wiederhergestellt.

---

## WiFi-Scan-Ansicht (`wifiScanScreen`)

### Zweck

Scannt sichtbare 802.11-Zugriffspunkte, zeigt sie nach Signalstärke sortiert (absteigend) an und lässt den Benutzer durch die Auswahl eines APs verbinden. Geschützte Netzwerke lösen eine Passwortabfrage über `inputScreen` aus.

### Unterstützung des Funkmodus

Die Ansicht schützt die Erstellung mit einer Prüfung des Funkmodus. Sie behandelt drei unterschiedliche Zustände des WiFi-Treibers zum Zeitpunkt des Scans:

| Funkmodus | Treiberzustand beim Scan | Verhalten |
|---|---|---|
| `wifi_sta` | STA läuft | `esp_wifi_scan_start()` wird direkt ausgeführt |
| `wifi_ap_config` | Nur AP (`WIFI_MODE_AP`) | Wechselt vorübergehend zu `WIFI_MODE_APSTA`; stellt `WIFI_MODE_AP` nach dem Scan wieder her |
| Beliebig (SSID leer / nicht initialisiert) | Gestoppt oder nicht initialisiert | Vollständiges `esp_wifi_init()` + `set_mode(STA)` + `start()`; nach dem Scan wieder abgebaut |

### Anordnung der Listenelemente

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **Aktive SSID** (stimmt mit dem NVS-Wert `esp3d_sta_ssid` überein): wird mit `LV_SYMBOL_OK` in `ESP3D_INDICATOR_SUCCESS_COLOR` angezeigt
- **Schlosssymbol** (`ESP3D_SYMBOL_LOCK`): wird angezeigt, wenn `authmode != WIFI_AUTH_OPEN`
- Lange SSIDs werden mit `LV_LABEL_LONG_DOT` abgeschnitten; die Breite der Beschriftung wird dynamisch reduziert, wenn der Signalprozentsatz und/oder das Schlosssymbol vorhanden sind

### Auswahl und Zugangsdatenablauf

```mermaid
flowchart TD
    A[Benutzer wählt AP aus] --> B{Geschützt?}
    B -->|Nein| C[SSID in NVS schreiben\nPasswort in NVS löschen]
    B -->|Ja| D[Index der Listenauswahl speichern\nAktuelles Passwort aus NVS lesen]
    D --> E["inputScreen::show_text_input\n(Abbrechen kehrt zu wifi_scan zurück)"]
    E -->|onPasswordOK| F[SSID + Passwort in NVS schreiben]
    C --> G["esp3d_radio_mode = wifi_sta schreiben\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["Zu connectionStatusScreen navigieren\n(return_screen = settings,\nopen_server_scan_when_connected = true)"]
```

`open_server_scan_when_connected` (a14): Sobald WiFi verbunden ist, springt die Ansicht des Verbindungsstatus zur Server-Scan-Ansicht, wenn die Ausgabe ein WiFi-IP-CNC-Client ist und noch keine Serveradresse gespeichert ist, sodass die WiFi-Einrichtung mit der Serverauswahl fortfährt.

**Enter manually (a14).** Die erste Zeile der Liste ist immer ein Eintrag "Enter manually" (`APInfo::is_manual`), für eine versteckte SSID oder einen Access Point, den der Scan nicht sieht. OK öffnet eine Texteingabe, die mit der gespeicherten SSID vorbefüllt ist; `onManualSsidOK()` speichert die SSID so, wie es eine Listenauswahl tut, danach öffnet `scheduleManualPasswordInput()` die Passworteingabe über einen kurzen Timer, sobald die Ansicht wieder da ist (ein leeres Passwort wird akzeptiert: die Sicherheit einer eingegebenen SSID ist unbekannt). Das Ende des Ablaufs ist dasselbe wie bei einem gelisteten AP. Cancel in jedem Schritt kehrt zu den Scan-Ergebnissen zurück, ohne zu speichern.

> `setModeAsync()` wird anstelle des synchronen `setMode()` verwendet, um zu vermeiden, dass der LVGL-Task für die Dauer der WiFi-Wiederverbindung blockiert wird (`xEventGroupWaitBits(portMAX_DELAY)`, bis zu 10 Wiederholungen).

### Cache der Scan-Ergebnisse

`scanned_aps_` wird über den Übergang zu `inputScreen` hinweg **beibehalten**, damit die Liste bei Cancel sofort wiederhergestellt wird. Der Index `saved_selection_` stellt die Markierung auf das zuvor fokussierte Element wieder her. Der Cache wird nur bei **Refresh** oder **Back** geleert.

### Geschriebene NVS-Schlüssel

| Einstellungsindex | Geschriebener Wert |
|---|---|
| `esp3d_sta_ssid` | Ausgewählte AP-SSID |
| `esp3d_sta_password` | Passwort (leer für offene Netzwerke) |
| `esp3d_radio_mode` | `wifi_sta` (stellt sicher, dass `begin()` beim nächsten Start automatisch verbindet) |

### Scan-Task

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS, ohne Kernzuordnung)"] --> S["esp_wifi_scan_start\n(blockierend, max. 15 APs)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["Filter: getSignal > 0\nSortierung: absteigend nach numerischem RSSI"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["WIFI_MODE_AP wiederherstellen, wenn scan_was_ap_config\nTreiber stoppen/deinitialisieren, wenn scan_started_driver"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

---

## Bluetooth-Scan-Ansicht (`scanBTScreen`)

### Zweck

Durchsucht die Umgebung nach Bluetooth Classic (SPP) oder BLE (GATT)-Geräten in der Nähe und lässt den Benutzer eines davon als CNC-Host auswählen. BT Classic erfordert eine PIN-Bestätigung (leer = `SEC_NONE`); BLE verbindet sich direkt über den Pairing-Mechanismus des Stacks.

Die Rückkehr von der BT-Scan-Ansicht zu den Einstellungen ist in `try` / `catch` gekapselt (a14): Eine Ausnahme in `createScreen()` wird protokolliert, anstatt das Programm zu beenden. Jeder Eintrag protokolliert seine `signal_strength`.

### Countdown-Timer

Da das BT-Scannen eine bekannte maximale Dauer hat (zurückgegeben von `getScanMaxDuration()`), zeigt das Label des Spinners einen laufenden Countdown an. Jeder Tick von `scan_check_timer_cb` berechnet die verbleibenden Sekunden aus `(scan_max_duration - elapsed_ms) / 1000` neu und aktualisiert das Label.

### Layout der Listeneinträge

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **None** (MAC `00:00:00:00:00:00`): immer an erster Position; wählt keinen Host aus
- **Aktuell verbundenes Gerät**: wenn es in den Scanergebnissen fehlt, wird es an Position 1 ohne Signalprozentsatz eingefügt
- Geräte, deren Name nach `str_trim` leer ist, werden aus der Ergebnismenge verworfen

### BT Classic PIN-Ablauf

```mermaid
flowchart TD
    A[Benutzer wählt BT Classic-Gerät aus] --> B[selected_index_ speichern\npending_address_ und pending_name_ speichern]
    B --> C["Aktuelle PIN aus NVS lesen\ninputScreen::show_pin_input\n(allow_empty=true bedeutet SEC_NONE)"]
    C -->|onBtPinOK| D[PIN in NVS schreiben\nMAC-Adresse in NVS schreiben]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["Zu den Einstellungen navigieren\nüber lv_timer 100 ms"]
    C -->|Abbrechen| G[saved_selection_ wiederherstellen\nZurück zur scan_bt-Liste]
```

### BLE-Ablauf

Die BLE-Auswahl speichert die Adresse sofort und ruft `btBleClient.connect()` auf. Es wird keine Unteransicht angezeigt. `refresh_visible_items()` aktualisiert den Marker des aktiven Geräts an Ort und Stelle in der vorhandenen Liste.

### Manuell eingeben (a14)

Unmittelbar nach "None" enthält die Liste einen Eintrag "Enter manually" (Adress-Sentinel `MANUAL_ENTRY_ADDRESS = "manual"`, niemals eine gültige BT-Adresse) für einen Host, den der Scan nicht findet. `openManualAddressInput()` öffnet eine Texteingabe, die mit dem gespeicherten Host vorbefüllt ist; `validateBTAddress` akzeptiert `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` oder `AABBCCDDEEFF` (unabhängig von der Groß-/Kleinschreibung) und lehnt alles andere ab (Fehlerpiepton). `onManualAddressOK()` behält den gespeicherten Namen bei, wenn die Adresse der gespeicherten entspricht (`manualHostName()`), und führt dann aus: **BLE** speichert die Adresse und verbindet sich, wie bei einem gelisteten Gerät; **BT Serial** setzt `manual_pin_pending_` und öffnet die PIN-Eingabe, danach werden Adresse + PIN gespeichert und die Verbindung hergestellt. Abbrechen in einem beliebigen Schritt kehrt zum Scan zurück, ohne zu speichern. Die gespeicherte Host-Adresse kann auch in der Einstellungsliste bearbeitet werden ("BT Host Address").

### Geschriebene NVS-Schlüssel

| Modus | Einstellungsindex | Wert |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | MAC-Adress-String |
| BT Serial | `esp3d_btserial_pin` | PIN-String (leer = `SEC_NONE`) |
| BT BLE | `esp3d_btble_address` | MAC-Adress-String |

### Scan-Aufgabe

```mermaid
flowchart LR
    T["bt_scan_task\n(FreeRTOS, nicht angepinnt)"] --> S["btSerialClient.scan\noder btBleClient.scan\n(blockierend)"]
    S --> F["Filter: getrimmter Name nicht leer\nSortierung: RSSI absteigend"]
    F --> A["None voranstellen\nVerbundenes Gerät an Position 1 einfügen, falls nicht in den Ergebnissen enthalten"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## Server-Scan-Ansicht (`serverScanScreen`)

### Zweck

Findet CNC-Server im LAN mithilfe der mDNS-Dienstsuche. Der mDNS-Diensttyp wird zur Build-Zeit ausgewählt:

- `ESP3D_SOCKET_CLIENT_FEATURE` → fragt `_telnet._tcp` ab
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → fragt `_ws._tcp` ab

Der Benutzer wählt einen gefundenen Server aus; seine aufgelöste IPv4-Adresse und der Port werden in NVS gespeichert und eine Verbindung wird aufgebaut.

### Layout der Listeneinträge

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **Aktiver Server**: `LV_SYMBOL_OK`, wenn sowohl die IP als auch der Port mit `esp3d_socket_client_address` / `esp3d_socket_client_port` übereinstimmen
- **Gespeicherter Server, der nicht antwortet (a14)**: Wenn ein Server gespeichert ist, aber nicht in den Scanergebnissen enthalten ist, wird er trotzdem zuerst in die Liste eingefügt, mit seiner IP als Name, damit der Benutzer erkennt, was konfiguriert ist, und es bestätigen oder ersetzen kann. Seine Zeile zeigt `LV_SYMBOL_WARNING` (Warnfarbe) anstelle des Häkchens, und die Beschriftung ist mit `LV_OPA_50` abgedunkelt (Deckkraft statt Farbe, da der Auswahlstil der Liste die Textfarben der untergeordneten Elemente überschreibt, nicht die Deckkraft)
- Der Port ist rechtsbündig; der Hostname wird bei Bedarf mit `LV_LABEL_LONG_DOT` abgeschnitten

### Ablauf der Auswahl

```mermaid
flowchart TD
    A[Benutzer wählt Server] --> B["ip_addr in\nesp3d_socket_client_address schreiben"]
    B --> C["port_num in\nesp3d_socket_client_port schreiben"]
    C --> D{Bereits mit\nidentischer IP:Port verbunden?}
    D -->|Ja| E["connect() überspringen,\nRace-Bedingung zwischen TLSF/lwIP vermeiden"]
    D -->|Nein| F["esp3dSocketClient.connect()\noder esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\nzu den Einstellungen navigieren"]
    F --> G
```

**Enter manually (a14).** Die erste Zeile ist immer ein Eintrag "Enter manually" (`is_manual`), für einen Server ohne mDNS (z. B. einen reinen Telnet-Server). Er öffnet die Adresseingabe (vorgefüllt mit der gespeicherten Adresse), dann — `manual_port_pending_`, die Adresse bleibt in `manual_address_` gespeichert — die Porteingabe (1–65535, vorgefüllt mit dem gespeicherten Port). Beide werden gespeichert und das Handbediengerät verbindet sich wie bei einem gelisteten Server, danach kehrt die Ansicht zu Settings zurück. Abbrechen in einem beliebigen Schritt kehrt ohne Speichern zu den Scanergebnissen zurück.

> Die Prüfung auf eine bereits bestehende Verbindung verhindert einen bekannten Absturz: Der Aufruf von `connect()` auf einem aktiven Socket löst `closeSocket()` aus, während lwIP möglicherweise noch Pakete zustellt. Dies beschädigt die Pointer der freien Blöcke in TLSF und verursacht einige Sekunden später eine `StoreProhibited`-Exception.

### Geschriebene NVS-Keys

| Einstellungsindex | Wert |
|---|---|
| `esp3d_socket_client_address` | Aufgelöster IPv4-String |
| `esp3d_socket_client_port` | Portnummer (uint32) |

### Scan-Aufgabe

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS, nicht an einen Kern gebunden)"] --> M["esp3dmDNS.servicesScan\n(_telnet oder _ws, _tcp)\nblockiert ~3 s"]
    M --> I["Datensätze durchlaufen\nErste IPv4 aus mdns_ip_addr_t extrahieren\nip4addr_ntoa und sofort kopieren"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` gibt einen Zeiger in einen statischen Puffer zurück. Der String muss sofort in einen `std::string` kopiert werden, um Fehler durch veraltete Zeiger zu vermeiden.

---

## Vollständiger Datenfluss des Verbindungsaufbaus

```mermaid
flowchart TD
    Start([Einstellungsansicht\nBenutzer tippt auf Netzwerkeintrag]) --> Open["Scanansicht öffnen\ncreate()"]
    Open --> Scan["Asynchrone Scan-Aufgabe startet\n(500 ms Verzögerung)"]
    Scan --> List["Ergebnisse werden\nin scrollbarer Liste angezeigt"]
    List --> Select[Benutzer wählt Eintrag aus]
    Select --> Sub{Zugangsdaten erforderlich?}
    Sub -->|WiFi geschützt| PW["inputScreen: WiFi-Passwort\n(Texteingabe)"]
    Sub -->|BT Classic| PIN["inputScreen: PIN\n(numerisch, allow_empty)"]
    Sub -->|WiFi offen / BLE / Server| NVS[Direkt in NVS schreiben]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["Verbindung aufbauen\nsetModeAsync / btClient.connect\noder socketClient.connect"]
    Connect --> Nav{Navigieren zu}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT-seriell| SettingsScreen[Einstellungsansicht]
    Nav -->|BT BLE| ScanRefresh["Liste an Ort und Stelle aktualisieren\nauf scan_bt bleiben"]
    Nav -->|Server| SettingsScreen
```

---

## Integration in das System der Ansichten

```mermaid
graph TB
    subgraph common_screens
        SBI["Grundinfrastruktur der Screens\nListMenuScreen, GenericScreen"]
        MDS["Modale Dialog-Screens\ninputScreen, messageBoxScreen"]
        CSS["Screen für Verbindungsstatus"]
        SLS["Auswahlscreens für Einstellungen"]
        NSS["Netzwerk-Scan-Screens\naktuelles Modul"]
        SYS["Screens des Systemlebenszyklus"]
    end

    CNC["Gemeinsame CNC-Screens\nEinstellungen-Listen-Screen"] -->|öffnet| NSS
    NSS -->|kehrt zurück zu| CNC
    NSS -->|verwendet| SBI
    NSS -->|verwendet| MDS
    NSS -->|verwendet| CSS
```

**Einstiegspunkte** aus `settings_list_screen.cpp`:

| Handler | Geöffnete Ansicht |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| BT-Host-Auswahl / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## ESP32-Einschränkungen

| Aspekt | Gegenmaßnahme |
|---|---|
| **LVGL-Single-Thread-Regel** | Alle blockierenden Scan-Aufrufe laufen in dedizierten FreeRTOS-Tasks; LVGL-Objekte werden nur aus dem 250-ms-Prüftimer-Callback berührt, der auf Core 1 läuft |
| **RAM-Fragmentierung** | Ergebnisvektoren verwenden `emplace_back` mit `try/catch`; `shrink_to_fit()` nach dem Leeren; `ListMenuScreen` verwendet `new (std::nothrow)` |
| **Heap-Diagnose** | Jedes `create()`, `prepareForDestruction()` und `onScreenDestroy()` protokolliert `esp_get_free_heap_size()` |
| **Stackgröße** | Alle drei Scan-Tasks verwenden 4096 Byte Stack über `esp3d_task_create_unpinned` |
| **Zustand des WiFi-Treibers** | `wifiScanScreen` behandelt drei Treiberzustände: laufendes STA, nur AP (APSTA-Workaround während des Scans) und nicht initialisiert (vollständige Init + Start, nach dem Scan wieder abgebaut) |
| **Absturz bei doppeltem Verbindungsaufbau** | `serverScanScreen` prüft `isConnected() && gleiche IP:Port`, bevor `connect()` aufgerufen wird, um eine bekannte Race Condition im TLSF/lwIP-Allocator zu vermeiden |
| **Gegenseitiger Ausschluss von WiFi / BT** | Beide können auf diesem Board nicht gleichzeitig aktiv sein; die Prüfung des Funkmodus in `create()` verhindert, dass die falsche Scan-Ansicht geöffnet wird |

## Verwandte Dokumentation

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`, `GenericScreen`, `ListMenuComponent`, `VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen` (Passwort-/PIN-Eingabe) und `messageBoxScreen` (Fehlerdialoge)
- [connection_status_screen](connection_status_screen.md) — Statusansicht nach dem WiFi-Verbindungsaufbau mit Verbindungs-Spinner und Wiederholungsversuch bei Authentifizierungsfehler
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Gesamtdesign des Bildschirmssystems und `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Sicheres, timerbasiertes Übergangsmuster (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`)
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Transportlebenszyklus, Funkmodi und Verbindungszustände
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Build-Ausschlüsse bei WiFi vs. BT und RAM-Budgets
- [`docs/features/mdns.md`](mdns.md) — Über mDNS registrierte Dienste (relevant für `serverScanScreen`)
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Heap-Fragmentierung, RAM-Zuteilung bei WiFi vs. BT
