---
title: "Kompatibilitätsmatrix für Funktionen und Ressourcen"
---

**Zielgruppe:** Firmware-Entwickler  
**Zuletzt aktualisiert:** 21. März 2026  

Dieses Dokument ergänzt [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md), [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) und die CMake-Feature-Flags in `CMakeLists.txt` / `cmake/sanity_check.cmake`. Es zeigt, **welche Funktionen koexistieren können**, welche **zur Build-Zeit gegenseitig ausgeschlossen** sind und welche einander zur Laufzeit **drosseln oder anhalten** sollten, wenn sie Funk, lwIP, Heap oder Flash-Bus teilen.

---

## 1. Legende (Bedeutung der Zellen)

| Symbol | Bedeutung |
|--------|---------|
| **OK** | Zusammen unterstützt; keine besondere Koordination über das normale Task-Design hinaus. |
| **BUILD⊥** | Gegenseitig ausgeschlossene **CMake-Optionen** — eine oder die andere konfigurieren (Sanity-Check schlägt fehl, wenn beide aktiv sind). |
| **RISK** | Grundsätzlich zulässig, aber **Konkurrenz** (CPU, lwIP-Puffer, Heap-Fragmentierung) kann Latenz, `EAGAIN` oder OOM verursachen — siehe Hinweise. |
| **THROTTLE** | Eine Seite sollte **Bandbreite oder CPU abgeben**, während die andere Vorrang hat (Richtlinie, noch nicht immer im Code erzwungen). |
| **PAUSE** | Eine Seite sollte **Arbeit zurückstellen**, bis die andere fertig ist (ähnliche Idee wie FS `accessFS` / `releaseFS`). |
| **NO (runtime)** | In dieser Produktkonfiguration nicht praktikabel (z. B. zu wenig DRAM), selbst wenn Compile-Time-Flags erzwungen werden könnten. |
| **POLICY** | **Ziel-Produktkonfiguration**: Kombination wird nicht empfohlen oder sollte in einer künftigen Build-/Laufzeit-Prüfung deaktiviert werden; kann heute noch kompilieren. |

---

## 2. CNC-Transport vs. WiFi-Rolle (geplantes Produktmodell)

**CNC-Verbindung** (genau ein logischer Pfad zum Maschinencontroller) ist eine der folgenden Varianten:

- **Socket-Client** — TCP über **WiFi** STA zum CNC (FluidNC usw.).
- **WebSocket-Client** — `ws://` über **WiFi** STA zum CNC, wenn `WS_CLIENT_SERVICE` ON ist (`SOCKET_CLIENT_SERVICE` muss OFF sein). Siehe [websocket_client.md](../codewiki/websocket_client.md).
- **Seriell** — UART zum CNC.
- **USB-seriell** — USB CDC zum CNC (wenn aktiviert).
- **Bluetooth** — SPP oder BLE GATT zum CNC (wenn `BT_SERVICE` anstelle von WiFi verwendet wird).

### 2.1 WiFi darf nicht „geteilt“ werden, wenn der CNC den Socket-Client verwendet

**Produktregel:** Wenn der **Socket-Client** der CNC-Transport ist, sollte **WiFi STA dieser TCP-Sitzung vorbehalten sein** — nicht gleichzeitig als allgemeiner **Remote**-Kanal genutzt werden (HTTP-Server, WebUI, WebDAV, Discovery, große Uploads). Andernfalls geraten lwIP, CPU und Heap in Konkurrenz zum Realtime-GCode-Kanal (siehe §4.2 in der Matrix unten).

**Bevorzugte SKU:**

| CNC-Transport | Zweck von WiFi STA | Typische CMake-Konfiguration |
|---------------|------------------|----------------------|
| **Socket-Client** | **nur CNC** (ausgehendes TCP) | `SOCKET_CLIENT_SERVICE=ON`, **`WEB_SERVICES=OFF`** (und abhängige Optionen aus): kein paralleles „Remote über WiFi“ in derselben Firmware. |
| **Seriell oder USB-seriell** | **Remote** (Browser, Tools) | `WIFI_SERVICE=ON`, `WEB_SERVICES=ON`, **`SOCKET_CLIENT_SERVICE=OFF`** (optional **`WS_CLIENT_SERVICE=ON`**, wenn der CNC WebSocket statt rohem TCP spricht — weiterhin **BUILD⊥** mit `SOCKET_CLIENT_SERVICE`). |
| **Bluetooth** | Nicht zutreffend auf diesem Board mit WiFi | **BUILD⊥** mit `WIFI_SERVICE` (kein PSRAM). CNC über BT bedeutet **kein** paralleler WiFi-Stack für Remote im selben Image. |

Also: **entweder** überträgt WiFi die CNC-Verbindung **oder** WiFi die Remote-Dienste — **nicht beides** auf Produktebene, auch wenn die Codebasis beide Flags für Inbetriebnahme und Tests weiterhin zulassen kann.

### 2.2 Build vs. Laufzeit

- **`sanity_check.cmake` (erzwungen):** Mit `SOCKET_CLIENT_SERVICE` **ON** müssen **`SSDP_SERVICE`**, **`WEBUI_SERVER`**, **`WS_SERVER_SERVICE`** und **`WS_CLIENT_SERVICE`** (ausgehender WebSocket zum CNC) **OFF** sein (CMake `FATAL_ERROR`, wenn eines davon aktiv ist).
- **Weiterhin zusammen zulässig:** `SOCKET_CLIENT_SERVICE` + `WEB_SERVICES` nur mit leichtgewichtigen HTTP-Pfaden (kein WebUI-Bundle, kein SSDP, kein WS-Datenserver) — unterliegt dem **RISK** aus §4.2; für die strikte CNC-only-SKU ist `WEB_SERVICES OFF` zu bevorzugen.
- **Laufzeit:** optionale künftige „busy“-Antworten auf HTTP, wenn der Socket-CNC-Modus aktiv ist — hier nicht implementiert.
- **Dokumentation / Reviews:** Neue Funktionen, die WiFi-Traffic erzeugen, sollten von **seriellem/USB-CNC + WiFi-Remote** *oder* **WiFi nur für CNC** ausgehen, es sei denn, PSRAM oder ein anderes Produkt teilt die Funks.

---

## 3. Gegenseitiger Ausschluss zur Build-Zeit (sanity_check / Produktregeln)

Diese werden vom Build erzwungen oder vorausgesetzt; die Matrix unten wiederholt nicht jedes Paar.

| Paar | Grund |
|------|--------|
| **WiFi** vs **BT** (`WIFI_SERVICE` vs `BT_SERVICE`) | Kein PSRAM auf dem Zielboard: WiFi- und BT-Stacks können nicht im internen DRAM koexistieren. Außerdem Komplexität durch Funk/Koexistenz. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §1. |
| **Socket-Server** vs **Socket-Client** | Konflikt derselben Produktrolle: eingehender TCP-Server vs. ausgehendes TCP zum CNC. |
| **Datei-Upload über BT** | Zur Laufzeit **NO**: Ein DRAM-Budget von ~10 KB macht große POST-/Multipart-Puffer unsicher; Uploads sind auf BT-Pfaden deaktiviert/vermieden. |
| **Socket-Client** + **SSDP / WEBUI_SERVER / WS_SERVER_SERVICE / WS_CLIENT_SERVICE** | **BUILD⊥** (`sanity_check.cmake`): kann nicht mit `SOCKET_CLIENT_SERVICE` aktiviert werden. |
| **Socket-Client** + **WEB_SERVICES** (nur HTTP, kein WebUI/SSDP/WS-Server) | **POLICY** / **RISK** (§2.1, §4.2): beim Konfigurieren zulässig; konkurriert weiterhin um lwIP/Heap. |

---

## 4. Funktionenübergreifende Matrix (grobe Ebene)

Zeilen und Spalten sind **Hauptsubsysteme**. Lesen Sie die Schnittmenge; die leere Diagonale bedeutet **OK** mit sich selbst.

### 4.1 Funk / Transport (wer kann „an“ sein)

|  | **WiFi STA** | **BT (SPP/BLE)** | **Seriell / USB-seriell** |
|--|:------------:|:----------------:|:-----------------------:|
| **WiFi STA** | — | **BUILD⊥** | **OK** (unabhängige Hardware) |
| **BT (SPP/BLE)** | **BUILD⊥** | — | **OK** |
| **Seriell / USB-seriell** | **OK** | **OK** | — |

### 4.2 WiFi-Stack: gleichzeitige Netzwerk-Nutzer (Laufzeit)

Alle diese teilen **lwIP**, die **CPU** und oft den **Heap** für Puffer. Technisch können sie gemeinsam aktiviert werden; **§2.1** kennzeichnet **Socket-Client + HTTP/WS/WebDAV** als **POLICY** (sollte nicht als Standard-SKU des CNC-Handbediengeräts ausgeliefert werden). Die Matrix verwendet **RISK** für die technische Konkurrenz, wenn beide aktiv bleiben.

|  | **mDNS** | **SSDP** | **HTTP-Server** | **WebSocket-Server** | **WebDAV** | **Socket-Client (CNC)** | **NTP / Benachrichtigungen** |
|--|:--------:|:--------:|:---------------:|:--------------------:|:----------:|:----------------------:|:------------------------:|
| **mDNS** | — | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** |
| **SSDP** | **OK** | — | **OK** | **OK** | **OK** | **OK** | **OK** |
| **HTTP-Server** | **OK** | **OK** | — | **RISK** | **RISK** | **RISK** | **OK** |
| **WebSocket-Server** | **OK** | **OK** | **RISK** | — | **RISK** | **RISK** | **OK** |
| **WebDAV** | **OK** | **OK** | **RISK** | **RISK** | — | **RISK** | **OK** |
| **Socket-Client (CNC)** | **OK** | **OK** | **RISK** | **RISK** | **RISK** | — | **OK** |
| **NTP / Benachrichtigungen** | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** | — |

**RISK** bedeutet hier: intensive **Uploads** (HTTP-POST-Multipart, WebDAV PUT) plus **binärer WebSocket**-Traffic plus **Socket-Client-TX** können lange **`EAGAIN`**-Phasen, verworfenes Pacing oder Fragmentierung unter Last erzeugen — kein Compile-Fehler, sondern ein Problem von **Planung und Puffern**.

### 4.3 Speicher und Bus

|  | **Flash-FS (LittleFS)** | **SD-Karte** | **HTTP-Dateiauslieferung** | **Firmware-Upload / OTA** |
|--|:----------------------:|:-------------:|:---------------------:|:--------------------------:|
| **Flash-FS** | — | **OK** (unterschiedliche Busse auf typischen Boards) | **RISK** (Flash-Bus + Cache) | **PAUSE** andere Flash-Schreiber |
| **SD-Karte** | **OK** | — | **OK** / **RISK** | **OK** |
| **HTTP-Dateiauslieferung** | **RISK** | **OK** / **RISK** | — | **THROTTLE** |
| **Firmware-Upload** | **PAUSE** | variiert | **THROTTLE** | — |

Details zur Flash-Konkurrenz: [ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).  
**Single-Writer**-Stil auf Anwendungsebene für Flash: `ESP3DFlash::accessFS` / `releaseFS` in `main/modules/filesystem/esp3d_flash.cpp` (Verschachtelungszähler + optionaler BSP-Hook).

---

## 5. „Tickets“ — Zuteilungsrichtlinie (Design-Ziel)

Dieser Abschnitt beschreibt das **geplante** Verhalten, damit künftige Codeänderungen konsistent bleiben. Er entspricht der Idee des **FS-Zugriffs**: ein logischer **Lease** auf eine gemeinsame Ressource, nicht unbedingt ein einziger globaler Mutex für alles.

### 5.1 Ressourcenklassen

1. **NET_BULK_IN** — große eingehende Übertragungen (HTTP-POST-Upload, WebDAV PUT, binärer WebSocket-Bulk vom Client).  
2. **NET_BULK_OUT** — große ausgehende Übertragungen (Datei-Download, WebUI-Chunk-Stream).  
3. **NET_REALTIME** — Stream des CNC-Socket-Clients, zeitkritischer GCode / Status (wenn das Produkt im Modus „Streaming“ oder „Job aktiv“ ist).  
4. **FS_FLASH** — bereits durch `accessFS` / `releaseFS` für flash-basierte FS abgedeckt.

### 5.2 Vorrang, wenn *keine* CNC-Daten gestreamt werden

Wenn **kein aktiver Realtime-Stream mit hoher Priorität** vom/zum CNC über den Socket-Client läuft:

| Inhaber | Andere |
|--------|--------|
| **NET_BULK_IN** (Upload) | Der Socket-Client darf **THROTTLE** (kleinere Scheiben, längeres Backoff bei `EAGAIN`); WebSocket-**Broadcasts** dürfen **THROTTLE** oder zusammengefasst werden. |
| **NET_BULK_OUT** (Download) | Gleiche Klasse von **RISK** wie bei Uploads; nach Möglichkeit immer nur **einen großen Bulk** auf einmal. |

Begründung: Wartungs-Uploads (WebUI, Makros) sollten **abschließen**; der Socket-Client kann etwas geringeren Durchsatz tolerieren, wenn nicht gestreamt wird.

### 5.3 Vorrang beim *Streaming* (jobartiger Realtime)

Wenn **NET_REALTIME** aktiv ist (kontinuierlicher oder hochfrequent CNC-Traffic):

| Regel | Detail |
|------|--------|
| **PAUSE** | **NET_BULK_IN** (HTTP/WS/WebDAV-Uploads) sollte nicht parallel **laufen** — Ablehnung mit 503 / busy oder Warteschlange bis der Stream endet. |
| **THROTTLE** | **NET_BULK_OUT** (große Downloads) sollte **sich verlangsamen** (kleinere TCP-Fenster, verzögerte Lesevorgänge, weniger parallele Chunks), damit lwIP und CPU Spielraum für Socket-Client und UI lassen. |
| **OK** | Kleine Kontroll-Ebene (REST-Befehle, Status-JSON) darf aktiviert bleiben, wenn sie sich als leichtgewichtig erwiesen hat. |

Das entspricht der Erwartung des Benutzers: **Streaming blockiert Uploads**; **Downloads werden degradiert**, sind aber nicht zwangsläufig verboten.

### 5.4 API-Skizze (Implementation optional)

Solange es kein zentrales Modul gibt, sollte man dies als **Checkliste** für Handler behandeln:

- `acquireNetTicket(NetTicketClass c)` / `releaseNetTicket(NetTicketClass c)` — Refcount oder Prioritäts-Enum; **kein** Busy-Wait im LVGL-Kontext.  
- HTTP-Multipart-Handler: beim Start POST → `acquire(NET_BULK_IN)`; bei Abschluss/Fehler → `release`.  
- WebSocket-Bulk-Pfad: ebenso.  
- Socket-Client: vor der dauerhaften TX-Schleife `acquire(NET_REALTIME)` aufrufen oder den Ticket-Zustand abfragen, um Chunk-Größe und `EAGAIN`-Backoff anzupassen.  
- **Zusammenspiel mit FS:** Ein Upload **auf Flash** benötigt weiterhin `accessFS` auf dem Filesystem-Objekt; **Netzwerk-Ticket** und **FS-Ticket** sind orthogonal, aber für „Upload nach LittleFS“ können beide nötig sein.

### 5.5 Beziehung zu `accessFS` / `releaseFS`

| Mechanismus | Geltungsbereich |
|-----------|--------|
| `ESP3DFlash::accessFS` / `releaseFS` | **Serialisiert Flash-FS-Operationen** und signalisiert den Zustand „FS busy“. |
| **Netzwerk-Tickets** (Vorschlag) | **Serialisiert oder priorisiert lwIP-lastige Arbeit**, damit CNC-Realtime und Uploads einander nicht Nahrung entziehen. |

**Beides** verwenden, wenn ein Upload auf Flash schreibt: Der Netzwerk-Lease vermeidet konkurrierende TCP-Streams; der FS-Lease vermeidet, dass gleichzeitige LittleFS-Schreiber/Leser mit UI oder anderen Dateioperationen in Konflikt geraten.

---

## 6. Wartung

Wenn eine neue CMake-`OPTION()` oder ein neuer Netzwerkdienst hinzugefügt wird:

1. **§3** aktualisieren, wenn sie mit einer vorhandenen Funktion gegenseitig ausgeschlossen ist.  
2. **§2** überarbeiten, wenn sich das Verantwortlichkeitsmodell CNC-Transport vs. WiFi ändert.  
3. Eine **Zeile/Spalte** in **§4** ergänzen, wenn sie auf neue Weise Funk, lwIP, Heap oder Flash teilt.  
4. Wenn das Verhalten **Policy** ist (Streaming vs. Idle), sollte es in **§5** dokumentiert werden, bevor der Handler-Code geändert wird.

## Siehe auch

- [features.md](features-matrix.md) — Hardware-/Services-SKU-Matrix im Vergleich zur `CMakeLists.txt` im Hauptverzeichnis; **§9** = Umsetzungs-Backlog (TLS, Zeit, Lua, …).  
- [features_ui.md](ui-features-matrix.md) — TFT-/LVGL-Benutzeroberfläche × SKU; UI-Anteil des Backlogs aus §9.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Heap, BT vs. WiFi, Fragmentierung.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Transportwege und Statusmodell.  
- http_service_refactoring.md — HTTP-Architektur.  
- `cmake/sanity_check.cmake` — erzwungene Ausschlüsse.
