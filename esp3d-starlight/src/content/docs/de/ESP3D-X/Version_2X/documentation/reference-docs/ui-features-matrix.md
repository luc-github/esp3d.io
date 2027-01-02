---
title: "UI-Funktionen × SKU"
---

> Zuletzt aktualisiert: 2026-03-22  
> Begleitdokument zu **[features.md](features-matrix.md)** (Silizium, Peripherie, Konnektivität, Netzwerk, Speicher).

Dieses Dokument behandelt **LVGL**: Wie sich Ansichten und Navigation an **verfügbare Eingaben** und an die **Zielmaschine** (CNC vs. 3D) **anpassen**. Das Verhalten von **Serial / Bluetooth / WiFi** ist in `features.md` beschrieben; die **G-code-Pipeline** ist gemeinsam genutzt — nur Darstellung und einige Abläufe unterscheiden sich.

**Firmware-Roadmap (HTTPS, WSS, Zeit, Lua, …):** Die **einzige Backlog-Tabelle** befindet sich in **[features.md §9 Implementierungs-Backlog](features-matrix.md#9-implementation-backlog)**. Wenn ein Punkt **neue Einstellungsansichten**, **Toasts** oder **Wizards** benötigt, ergänzen Sie einen Punkt unter **§4** unten oder erweitern Sie **§10 TODO** in `features.md`.

---

## CNC vs. 3D: gleiche Hardware, andere UI

**Die Unterscheidung betrifft überwiegend die UI**, nicht die Notwendigkeit unterschiedlicher ESP32-Boards:

| Auswahl | CMake / Code | Wirkung |
|--------|--------------|--------|
| Auf CNC ausgerichtetes Handbediengerät | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBL`, `TARGET_FW_GRBLHAL`, … | UI unter **`main/display/cnc/…`** (z. B. FluidNC-Jog, Sonde, Makros, die auf CNC-Steuerungen abgestimmt sind). |
| Auf 3D-Drucker ausgerichtetes Handbediengerät | `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE` | UI unter **`main/display/3dprinter/…`** (Temperaturen, Bett, auf Filament ausgerichtete Abläufe). |

Dieselbe **Platine** (TFT + Touch, mit oder ohne Encoder/Tasten) kann **jedes der beiden Profile** annehmen, indem mit einem anderen **`TARGET_FW_*`** neu gebaut wird. Die Hardware-Matrizen in [features.md](features-matrix.md) bleiben gültig; diese Datei beschreibt, **was der Bediener sieht**.

---

## Eingabehardware und UI-Navigation

**Konnektivität** (UART / BT / WiFi zur Maschine) und **Eingabegeräte** (Encoder, Tasten, Summer) stehen **orthogonal** zueinander:

- Zwei Handbediengeräte können beide **Serial + optionales WiFi IP CNC** verwenden, während das eine **nur Touch** hat und das andere **Encoder + 3 Tasten + Summer**.
- Der Code aktiviert die physischen Treiber über die Flags **`board_config.cmake`** des Boards: `HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER` → `ESP3D_HARDWARE_*_FEATURE` in `cmake/features.cmake`.
- Wenn einige Eingaben **fehlen**, wird **`ESP3D_EMULATE_HARDWARE`** definiert, wenn Encoder / Schalter / Potentiometer deaktiviert sind — die UI kann **virtuelle** Bedienelemente anbieten (z. B. Bildschirmspiegel physischer Tasten, Jog nur per Touch).

| Eingabeprofil (Beispiel) | Primäre Navigation | Typischer Jog / Verstellen | Audio-Feedback |
|-------------------------|-------------------|----------------------|----------------|
| **Vollständiges Handbediengerät** (Ref. PiBot V1) | Encoder + Tasten + Schalter + Potentiometer + Touch | Encoder + hold-to-run | Summer |
| **Minimal** (nur TFT + Touch) | Touch-Listen / Pads | Touch-Schritt + kontinuierlich | Optionaler Summer, falls verdrahtet |

**Produktregel:** Liefern Sie ein **Board-File**, das zur Stückliste passt; nehmen Sie nicht ohne aktivierte Emulation oder ohne vereinfachte Ansichten an, dass ein nur mit Touch ausgestattetes Produkt das vollständige Tastenfeld von PiBot hat.

---

## SKU-Spalten (Konnektivität)

| Spalte | Bedeutung |
|--------|---------|
| **PiBot-WiFi** | `WIFI_SERVICE=ON`, `BT_SERVICE=OFF` (Standard-Image des Handbediengeräts). |
| **PiBot-BT** | `WIFI_SERVICE=OFF`, `BT_SERVICE=ON` (gleiche Platine, Bluetooth-CNC). |
| **S3-PSRAM** | Platzhalter für ein zukünftiges Board; UI-Stack unverändert, sofern das BSP nicht abweicht. |

## Legende

| Zelle | Bedeutung |
|:----:|---------|
| **✓** | Ansicht oder Verhalten für diese SKU verfügbar. |
| **N/A** | Nicht zutreffend (Stack fehlt, z. B. kein WiFi → kein WiFi-Scan). |
| **opt** | Optionales Build (`TFT_UI_SERVICE`, Ziel-Firmware usw.). |
| **—** | Nicht implementiert. |
| **🚧** | Teilweise / in Arbeit. |

---

## 1. UI-Funktionspakete (Matrix)

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Benötigt / hängt ab von |
|------------|:----------:|:--------:|:--------:|-----------------|
| Vollständiges Handbediengerät-Shell (`TFT_UI_SERVICE`): Menüs, Status, Jog, Dateien, Einstellungen | ✓ | ✓ | opt | **`TARGET_FW_*`** wählt den Teilbaum **CNC vs. 3D** |
| **Auswahl der Ausgabe** — Serial, BT¹, **IP CNC** (TCP / WebSocket) | ✓ | ✓² | opt | ¹**PiBot-WiFi:** BT-Ausgaben **N/A**. ²**PiBot-BT:** IP CNC **N/A** (kein WiFi) |
| **WiFi-Scan**-Ansicht (+ *Enter manually*: versteckte SSID) | ✓ | N/A | opt | WiFi-Stack |
| **Bluetooth-Scan**-Ansicht (+ *Enter manually*: Host-Adresse) | N/A | ✓ | opt | BT-Stack |
| **Server-Scan** (mDNS-CNC-Erkennung, + *Enter manually*: Server ohne mDNS) | ✓ | N/A | opt | WiFi + IP-Client-Funktion |
| Einstellung **WebSocket-Pfad** (CNC-WS-Client) | ✓ | N/A | opt | `WS_CLIENT_SERVICE` |
| **UI-Sperre**, Designs, Sprachpakete (SD), Backlight-Timeout, Ausrichtung | ✓ | ✓ | opt | Einstellungen in NVS / SD |
| LVGL-**Änderungserkennung** und **timerbasierte** Ansichtsübergänge | ✓ | ✓ | opt | `CLAUDE.md` |
| **Virtuelle** Buttons im Bildschirm (spiegeln physische oder ersetzen sie) | ✓ | ✓ | opt | Wichtiger bei **minimalen** Eingabeprofilen |

---

## 2. Ansichten und gemeinsame Komponenten (Detail)

Implementierung: **`main/display/`** — **`cnc/`** vs. **`3dprinter/`** gemäß **`TARGET_FW_*`**. Die folgende Tabelle listet die **auf CNC ausgerichteten** Namen; 3D-Builds stellen einen entsprechenden Satz mit anderen Layouts bereit.

| Ansicht / Komponente | PiBot-WiFi | PiBot-BT | Hinweise |
|--------------------|:----------:|:--------:|-------|
| Splash | ✓ | ✓ | |
| SD-basierte Update-Ansicht (Boot) | ✓ | ✓ | |
| Hauptansicht (kreisförmiges Menü) | ✓ | ✓ | Baumstruktur unterscheidet sich CNC vs. 3D |
| Verbindungsstatus | ✓ | ✓ | Spiegelt die verfügbaren Transports wider |
| Firmware- / Maschinenstatus | ✓ | ✓ | |
| Informationen (Version, Build) | ✓ | ✓ | |
| Live-Status (Position, Overrides, Job) | ✓ | ✓ | Felder unterscheiden sich CNC vs. 3D |
| Jog | ✓ | ✓ | Encoder vs. touchlastig |
| SD-Datei-Browser | ✓ | ✓ | |
| Makros | ✓ | ✓ | CNC-zentrierte Benennung bei FluidNC |
| Sonde / Werkzeugwechsel | ✓ | ✓ | Typische CNC-SKU |
| Einstellungen (Hub) | ✓ | ✓ | |
| Sprachen | ✓ | ✓ | Pakete auf SD |
| Design | ✓ | ✓ | |
| Backlight-Stufe | ✓ | ✓ | |
| Bildschirmausrichtung | ✓ | ✓ | |
| Sound (Stumm / aktiv) | ✓ | ✓ | |
| Sichtbarkeit der Sperrtaste | ✓ | ✓ | |
| Auswahl der Ausgabe | ✓ | ✓ | IP-Einträge **N/A** bei PiBot-BT |
| Baudrate (UART) | ✓ | ✓ | |
| WiFi-Scan | ✓ | N/A | |
| Bluetooth-Scan | N/A | ✓ | |
| Server-Scan (CNC über IP) | ✓ | N/A | `_telnet._tcp` / `_ws._tcp` je nach Build |
| Einstellungsliste (erweitert) | ✓ | ✓ | |
| Abfrageintervall | ✓ | ✓ | |
| Bildschirm-Timeout | ✓ | ✓ | |
| Filter für Dateiendungen | ✓ | ✓ | |
| Editoren für Jog-Schritte / Vorschub | ✓ | ✓ | |
| Makros, Sonde, Werkzeugwechsel ein-/ausblenden | ✓ | ✓ | |
| Umgehung des Sicherheitsfokus | ✓ | ✓ | |
| RX/TX-Tausch | ✓ | ✓ | |
| WebSocket-CNC-Pfad | ✓ | N/A | Nur `WS_CLIENT_SERVICE` |
| Einstellungen zurücksetzen | ✓ | ✓ | |
| Meldungsbox (gemeinsam) | ✓ | ✓ | |
| Eingabeeditor (numerisch, Fließkomma, Liste, PIN, Text) | ✓ | ✓ | |

---

## 3. Verwandte Dokumente

- [features.md](features-matrix.md) — Hardware-Profile, Konnektivitätsmatrix, `HARDWARE_*`.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — LVGL / Heap.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Status-Strings für Transports.  
- `CLAUDE.md` (Repo-Root) — Regeln für LVGL-Thread und Neuzeichnen.

---

## 4. UI-Arbeiten, die mit dem Firmware-Backlog verknüpft sind

Diese Liste dient den reinen **LVGL**-Nacharbeiten; das Epic gehört weiterhin zu [features.md §9](features-matrix.md#9-implementation-backlog).

| Backlog-Epic (siehe `features.md` §9) | Typische UI-Arbeiten |
|-------------------------------------|-----------------|
| HTTPS / WSS | UI zum Hochladen von Zertifikaten, Schloss-Symbole, Anzeige von Fehlern |
| Zeit / NTP / RTC | UI für Zeitzone, manuelle Einstellung, “Jetzt synchronisieren”, RTC-Anzeige, falls Hardware vorhanden |
| WebSocket-Authentifizierung | Login-/Sitzungs-UX — siehe [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) und den `esp3d-v2`-Entwurf [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| Lua / Skripte | Optionale Skript-Editor-Ansicht — **hohes RAM-Risiko**; bleibt möglicherweise nur auf dem Host |

---

## TODO (UI-Dokumentation)

- [ ] **§2** neu aus `main/display` erstellen, falls die Ordnerstruktur umgestellt wird.  
- [ ] Wenn **TFT_UI_SERVICE** in einem headless-Build OFF sein kann, eine Zeile für die **headless**-SKU ergänzen.  
- [ ] Einen einseitigen **Nebeneinander**-Screenshot oder eine Verdrahtungsliste ergänzen: FluidNC-Hauptansicht vs. Marlin-Hauptansicht (optional).  
- [ ] Wenn ein Punkt aus §9 **ausgeliefert wird**, die Ansichten in **§2** aktualisieren und veraltete Zeilen aus **§4** entfernen.
