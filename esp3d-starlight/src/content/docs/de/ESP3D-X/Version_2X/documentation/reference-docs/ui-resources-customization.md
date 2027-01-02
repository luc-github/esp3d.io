---
title: "Anpassen der Bildschirm-Symbole und Schriftarten"
---

Diese Anleitung erklärt, wie Sie Logo, Symbole oder Schriftarten auf dem Bildschirm des CNC-Handbediengeräts ändern — **ohne die Firmware neu zu installieren** — allein mit einer SD-Karte.

> ⚠️ Diese Methode mit der SD-Karte erfordert ein Handbediengerät mit SD-Kartensteckplatz. Modelle ohne einen solchen (z. B. **DLC32 MAX LCD**) unterstützen diesen Arbeitsablauf für Endbenutzer nicht — das Anpassen von Symbolen/Schriftarten bei diesen erfordert das erneute Flashen der Partition `ui_resources` von einem PC aus, siehe `docs/guides/ui_resources_guide.md`.

---

## Was benötige ich?

- Das **Anpassungs-Kit**, das mit Ihrer Firmware ausgeliefert wird: ein Ordner `ui_resources_kit/` mit einer Datei `ui_resources_manifest_*_{transport}_{fw}.json`, Python-Skripten und einem Ordner `defaults/`. Ein Kit funktioniert nur für **eine Firmware-Variante und eine Firmware-Version** (beide im `README.md` des Kits angegeben): Das Handbediengerät lehnt eine Datei ab, die mit einem anderen Kit erstellt wurde. Nach einem Firmware-Update verwenden Sie das Kit, das mit der neuen Firmware ausgeliefert wird.
- [Python 3](https://www.python.org/downloads/), installiert auf Ihrem Computer.
- Die erforderlichen Python-Pakete, aufgeführt in `requirements.txt` im Kit:
  ```bash
  pip install -r requirements.txt
  ```
- Ihre eigenen Bilder im PNG-Format (und bei Bedarf eigene Schriftarten — siehe [Anpassen einer Schrift](#eine-schriftart-anpassen-fortgeschritten), weiter fortgeschritten).
- Eine SD-Karte, die mit Ihrem Handbediengerät kompatibel ist.

Sie benötigen kein anderes Werkzeug und müssen den Quellcode der Firmware nicht klonen: Das Kit enthält alles Erforderliche.

---

## Schritt 1 — Eigene Bilder vorbereiten

Öffnen Sie den Ordner `ui_resources_kit/defaults/`: Er enthält jedes Bild und jede Schrift, die von Ihrer Firmware verwendet werden, mit dem exakten Dateinamen (zum Beispiel `logo.png`, `ok_b.png`, ...).

So passen Sie ein Bild an:

1. Erstellen Sie einen neuen Ordner, zum Beispiel `my_images/`.
2. Kopieren Sie Ihr eigenes Bild hinein und geben Sie ihm **genau denselben Namen** wie dem Originalbild, das Sie ersetzen möchten (z. B. `logo.png`).
3. Ihr Bild muss **genau dieselben Abmessungen** (Breite × Höhe) wie das Original haben. Sie können diese Abmessungen prüfen, indem Sie das Originalbild in `defaults/` mit einem beliebigen Bildbetrachter öffnen.

Sie können ein einzelnes Bild anpassen (zum Beispiel nur das Logo) oder mehrere — Sie müssen nicht alles ersetzen. Alles, was Sie nicht bereitstellen, bleibt unverändert (Standardwert).

---

## Schritt 2 — Aktualisierungsdatei erstellen

Öffnen Sie ein Terminal im Ordner `ui_resources_kit/` und führen Sie aus (ersetzen Sie `XXXXX` durch den exakten Manifest-Dateinamen, der im Ordner vorhanden ist — es gibt nur einen):

```bash
python build_ui_resources_from_manifest.py --manifest ui_resources_manifest_XXXXX.json --defaults defaults/ --overrides my_images/ --out ui_resources.bin
```

Das Skript prüft automatisch, ob jedes von Ihnen bereitgestellte Bild den Erwartungen entspricht (Abmessungen, Format). Wenn etwas nicht übereinstimmt, meldet es dies deutlich und **erzeugt nichts** — keine Gefahr, eine Datei zu erstellen, die auf dem Bildschirm unbrauchbare Inhalte anzeigt.

Bei Erfolg erhalten Sie eine Datei `ui_resources.bin` im Ordner.

> 💡 Um zu prüfen, ob alles korrekt ist, ohne etwas zu erzeugen, hängen Sie `--dry-run` an den Befehl an.
> 💡 Um zu den Originalbildern zurückzukehren, führen Sie den Befehl erneut ohne `--overrides` aus.

---

## Schritt 3 — Bereitstellen auf der SD-Karte

1. Kopieren Sie die im vorherigen Schritt erzeugte Datei `ui_resources.bin`.
2. Sie sie im **Hauptverzeichnis** (nicht in einem Unterordner) Ihrer SD-Karte ein.
3. Der Dateiname muss exakt `ui_resources.bin` lauten.

---

## Schritt 4 — Aktualisierung anwenden

1. Schalten Sie das CNC-Handbediengerät aus.
2. Legen Sie die SD-Karte ein.
3. Schalten Sie das CNC-Handbediengerät ein.

Beim Start zeigt der Bildschirm "Resources Update" mit einem Fortschrittsbalken. Die Aktualisierung wird automatisch angewendet, danach startet das Gerät neu — Ihre neuen Bilder/Schriften sind jetzt aktiv.

Die Datei auf der SD-Karte wird anschließend automatisch umbenannt in:
- `ui_resources.ok`, wenn alles gut lief,
- `ui_resources.bad`, wenn ein Problem auftrat (Sie können es anschließend erneut versuchen, indem Sie die Originaldatei umbenennen oder eine neue `ui_resources.bin` erzeugen).

Diese Umbenennung verhindert, dass die Aktualisierung bei jedem Neustart erneut ausgeführt wird.

---

## Eine Schriftart anpassen (fortgeschritten)

Schriften werden genauso angepasst wie Bilder — legen Ihre eigene Schriftdatei (gleicher Name) in Ihren Ordner für eigene Dateien.

Die Firmware verwendet drei Schriftdateien, eine pro in der Benutzeroberfläche verwendeter Schriftgröße:

| Größenrolle | Zu ersetzende Datei | Verwendung |
|---|---|---|
| Klein | `orbitron_10.c` | Kleiner Text |
| Mittel | `orbitron_14.c` | Menütext |
| Groß | `orbitron_22.c` | Status-Text (Positionen). Nur Ziffern, einige Buchstaben und `°`: Eine eigene große Schriftart muss mindestens `-`, `.`, `0`-`9` und `°` (U+00B0) beibehalten |

Sie können eine, zwei oder alle drei anpassen — was Sie nicht bereitstellen, bleibt unverändert. Ihre eigene Schriftart muss **nicht** dieselbe Byte-Größe wie das Original haben: Jede Schriftart hat in der Partition einen großzügig reservierten Platz (~46 KB pro Datei, gegenüber ~5–11 KB für die mitgelieferten Schriftarten), sodass eine andere Schrift, eine andere Größe oder ein anderer Zeichenumfang problemlos passt.

Um eine kompatible Schriftdatei zu erzeugen, benötigen Sie das Tool [lv_font_conv](https://github.com/lvgl/lv_font_conv) (erfordert Node.js). Dies ist ein technischerer Schritt, der für Benutzer geeignet ist, die mit der Kommandozeile vertraut sind — orientieren Sie sich an den bereits verwendeten Optionen (als Kommentar am Anfang jeder `.c`-Datei im Ordner `defaults/` angegeben), um dieselben Einstellungen (Größe, Farbformat) zu übernehmen.

**Alternative, ohne Node.js:** Dieses Kit enthält auch `ttf_to_fnt.py`, einen reinen Python-Converter, der von einer `.ttf`/`.woff`-Schriftdatei zu einem `.fnt`-Schrift-Blob konvertiert — ohne Installation von `lv_font_conv`/Node.js. Installieren Sie seine Abhängigkeiten einmalig (`pip install -r requirements_font_tools.txt`) und führen Sie es dann mit den `--size`/`--bpp`/`--range`-Optionen Ihrer Wahl aus (die für die mitgelieferten Schriftarten verwendeten Optionen stehen im Kommentar der vorhandenen `.c`-Datei), z. B.:

```bash
python ttf_to_fnt.py --font MyFont-Bold.ttf --size 14 --bpp 4 \
    --range "32-126,176,192-253" --out orbitron_14.fnt
```

Benennen Sie die Ausgabe nach der `.c`-Datei, die sie ersetzt (z. B. `orbitron_14.fnt` für die mittlere Schriftart), und legen Sie sie in Ihren Ordner für eigene Dateien: Der Neuerzeugungs-Schritt ("Schritt 2") nimmt sie genau wie eine `.c`-Ersetzung auf. Um sie anstelle eines vollständigen Neuerzeugens als **Einzel-Schrift-Patch** bereitzustellen, wickeln Sie sie zuerst mit `generate_single_resource.py font --name medium_font --font orbitron_14.fnt --manifest ...` ein (die reine Ausgabe von `ttf_to_fnt.py` ist allein kein bereitgestellbarer Patch — ihr fehlt der Patch-Header), und fahren Sie dann mit ["Aktualisieren eines einzelnen Symbols oder einer Schriftart" Schritt 2](#2-auf-die-sd-karte-bereitstellen) unten fort.

Ebenfalls enthalten: `font_c_to_fnt.py`/`image_c_to_bin.py`, die eine vorhandene `.c`-Datei (Schriftart oder Bild) direkt in `.fnt`/`.bin` umwandeln — nützlich, um eine Konvertierung zu überprüfen, oder wenn nur der `.c`-Quelltext und nicht die ursprüngliche `.ttf`/`.png` vorhanden ist.

---

## Sprachpakete

Die Bildschirme des Handbediengeräts werden **standardmäßig in Englisch** angezeigt — dies ist immer verfügbar, in der Firmware integriert und kann nicht entfernt werden. Über dieselbe Art von SD-Karten-Update wie die oben genannten Icons/Schriftarten/Designfarben können bis zu 3 zusätzliche Sprachen gleichzeitig installiert werden (Französisch, Spanisch und Italienisch sind standardmäßig enthalten).

Siehe **[`language_packs.md`](language-packs.md)** für die vollständige Anleitung: den Sprachwechsel auf dem Gerät, das Installieren/Ersetzen eines Sprachpakets von der SD-Karte, das Schreiben der eigenen Übersetzung (Einschränkungen des Zeichensatzes, Platzhalter) und die Fehlerbehebung.

## Anpassen der Designfarben

Das Handbediengerät hat 4 Designs ("Theme 1" bis "Theme 4"), und **jedes davon ist anpassbar** — die Farbpaletten werden zusammen mit den Bildern und Schriftarten gespeichert.

**Einfachster Weg — ohne PC-Tools:** eine einfache Textdatei mit dem Namen `esp3dtheme.ini` erstellen, sie in das **Wurzelverzeichnis der SD-Karte** kopieren, die Karte einlegen und das Gerät einschalten. Die Firmware wendet die Farben an und startet neu (die Datei wird in `esp3dtheme.ok` umbenannt, bei einem Fehler in `.bad`).

Die Datei enthält einen Abschnitt pro Design, das Sie ändern möchten, und nur die Farben, die Sie ändern möchten — alles, was Sie nicht erwähnen, behält seinen aktuellen Wert:

```ini
[theme2]
accent_active = 0x00FF88
text_primary  = 0xDDDDDD

[theme4]
bg_main = 0x101020
```

Die vollständige Liste der 26 Farbnamen mit dem Standardwert jedes Designs finden Sie in `defaults/themes_default.ini` in diesem Kit — kopieren Sie einen Abschnitt von dort als Ausgangspunkt. Fertige Voreinstellungen der 4 ursprünglichen Paletten gibt es ebenfalls (`theme-1.ini` … `theme-4.ini` im Firmware-Repository, `docs/ui_resources/`), z. B. um die Standardfarben eines Designs wiederherzustellen.

**Über das Kit:** legen Sie Ihre `esp3dtheme.ini` in Ihren Ordner für benutzerdefinierte Dateien — der Schritt "Step 2" bettet die Farben zusammen mit Ihren benutzerdefinierten Bildern und Schriften in `ui_resources.bin` ein.

> Tipp: `text_on_*` (Text, der auf einer farbigen Schaltfläche gezeichnet wird, z. B. `text_on_select`) ist eine ganz normale Farbe wie jede andere — setzen Sie sie explizit für einen guten Kontrast zum passenden `accent_*`-Hintergrund.

> Erweitert: Farben akzeptieren eine optionale Deckkraft als **letztes zusätzliches Byte** (`0xRRGGBBAA`, z. B. `0x00FF004C` = Grün mit 30 %). Ein reiner `0xRRGGBB`-Wert bedeutet vollständig deckend. Die Deckkraft gilt überall dort, wo die Farbe gezeichnet wird (Halos, Verschleierungen, Füllungen, Rahmen, Text).

---

## Anpassen von Klängen

Auf CNC-Handbediengeräten mit Summer lässt sich jeder Ton (Tastendruck, Encoder-Klicks, Fehler, Sperre, Startmelodie, ...) einzeln ändern oder stummschalten. Die globale Ein-/Aus-Schalt-Einstellung für Klänge auf dem Gerät gilt weiterhin zusätzlich.

**Einfachster Weg — ohne PC-Tools:** erstellen Sie eine einfache Textdatei mit dem Namen `esp3dsound.ini`, kopieren Sie sie in die **Wurzel der SD-Karte**, legen Sie die Karte ein und schalten Sie das Gerät ein. Die Firmware wendet die Klänge an und startet neu (die Datei wird in `esp3dsound.ok` umbenannt, bei einem Fehler in `esp3dsound.bad` — in diesem Fall wird nichts geändert).

Die Datei enthält einen Abschnitt pro Ton, den Sie ändern möchten — jeder Ton, den Sie nicht nennen, behält seinen aktuellen Wert:

```ini
# Triple beep on error
[error]
notes = 200:100, 0:50, 200:100, 0:50, 200:100

# Silent encoder in one direction
[forward]
notes = off

# New startup melody
[startup]
notes = C5:100, E5:100, G5:100, C6:300
```

How to write `notes`:

- Eine Liste von `frequency:duration`-Paaren, getrennt durch Kommas; die Dauer ist in Millisekunden.
- Die Frequenz ist in Hz (100 bis 5000) oder ein Notename von `C3` bis `B8`, mit `#` für Kreuze (`C#5`). `0` steht für eine Pause.
- `notes = off` schaltet diesen Ton stumm.
- Eine Zeile fasst höchstens 127 Zeichen. Für eine lange Melodie fügen Sie weitere `notes =`-Zeilen im selben Abschnitt hinzu: sie werden an die erste angehängt.
- Kommentare stehen nur in einer eigenen Zeile (`#` ist auch das Kreuzzeichen).

Die Töne und ihre Grenzen (alles Längere wird von der Firmware abgeschnitten):

| Abschnitt | Wann er abgespielt wird | Max. |
|---|---|---|
| `forward`, `backward` | Encoder-Schritt, jede Richtung | 1 Note, 40 ms |
| `selection` | Tastendruck / Bestätigung | 2 Töne, 150 ms |
| `back` | Verlassen einer Ansicht | 2 Töne, 150 ms |
| `active_item` | In einer Liste gewählter Wert | 2 Töne, 150 ms |
| `response_no` | "No" / Abbrechen in einem Dialog | 2 Töne, 150 ms |
| `error` | Fehler (Befehl abgelehnt, Alarm, Störung) | 5 Töne, 800 ms |
| `lock`, `unlock` | Sperre aktiviert oder Aktion blockiert / Sperre aufgehoben | 5 Töne, 800 ms |
| `wakeup` | Aufwachen des Bildschirms | 5 Töne, 1 s |
| `success` | Aktualisierung abgeschlossen | 5 Töne, 1 s |
| `startup` | Melodie beim Einschalten | 16 Töne, 3 s |

Der Standardwert jedes Tons steht in `defaults/sounds_default.ini` in diesem Kit — kopieren Sie von dort einen Abschnitt als Ausgangspunkt oder, um einen Ton wiederherzustellen. Um eine Frequenz auszuprobieren, bevor Sie sie aufschreiben, senden Sie `[ESP250]F=<Hz> D=<ms>` an das Handbediengerät (eine Note nach der anderen).

**Über das Kit:** legen Sie Ihre `esp3dsound.ini` in Ihren Ordner für eigene Dateien ab — der Neuaufbau-Schritt bettet die Töne zusammen mit Ihren eigenen Bildern/Schriften/Farben in `ui_resources.bin` ein.

---

## Referenz zu anpassbaren Bildern

Die folgende Tabelle listet jedes Bild auf, das Sie ersetzen können, seine Pixelgröße für jede Bildschirmauflösung und einen kurzen Hinweis darauf, wo es verwendet wird. Sie ist nicht vollständig — wenn Sie unsicher sind, sehen Sie in die entsprechende Dokumentation zur Ansicht in `docs/` nach oder öffnen Sie einfach das Originalbild in `defaults/`, um die tatsächlichen Abmessungen zu sehen.

> Die Pixelgrößen hängen von der **Bildschirmauflösung** Ihres Handbediengerät-Modells ab: 320×240 oder 480×320. Ihr `ui_resources_kit/` enthält nur die `defaults/` für Ihre eigene Auflösung — verwenden Sie unten die passende Spalte.

| Bild | 320×240 | 480×320 | Beschreibung |
|---|---|---|---|
| `logo.png` | 220×220 | 293×293 | Splash-/Logo-Ansicht |
| `read_only_s.png` | 24×24 | 32×32 | Anzeige des Nur-Lesen-Modus (grblHAL) — nur weiß + transparent: Die Firmware färbt sie in der Statusleiste und in der Informationsansicht um (orange) |
| `take_token_b.png` | 24×24 | 32×32 | Verbindungsansicht: Die MPG-Steuerung zurückholen (grblHAL, seriell + MPG-Modus) |
| `give_token_b.png` | 24×24 | 32×32 | Verbindungsansicht: Die MPG-Steuerung an andere Sender geben (grblHAL, seriell + MPG-Modus) |
| `M3_b.png` | 40×20 | 53×27 | Taste Spindel im Uhrzeigersinn (M3) |
| `M4_b.png` | 40×20 | 53×27 | Taste Spindel gegen den Uhrzeigersinn (M4) |
| `M5_b.png` | 40×20 | 53×27 | Taste Spindel aus (M5) |
| `M7_b.png` | 40×20 | 53×27 | Taste Kühlschnebel (M7) |
| `M8_b.png` | 40×20 | 53×27 | Taste Kühlmittel (M8) |
| `M9_b.png` | 40×20 | 53×27 | Taste Kühlmittel aus (M9) |
| `alarm_s.png` | 24×24 | 32×32 | Statusansicht: Alarmzustand |
| `home_s.png` | 24×24 | 32×32 | Statusansicht: Zustand der Referenzfahrt |
| `jog_s.png` | 24×24 | 32×32 | Statusansicht: Jog-Zustand |
| `macros_m.png` | 24×24 | 32×32 | Hauptmenü: Makros |
| `remove_macro_b.png` | 24×24 | 32×32 | Dateien/Makros-Ansicht: Makro löschen |
| `changetool_m.png` | 24×24 | 32×32 | Hauptmenü: Werkzeug wechseln |
| `change_b.png` | 24×24 | 32×32 | Status-/Werkzeugwechsel-Ansicht: Werkzeugwechsel auslösen |
| `check_s.png` | 24×24 | 32×32 | Statusansicht: Zustand des Prüfmodus |
| `door_s.png` | 24×24 | 32×32 | Statusansicht: Zustand der offenen Tür |
| `hold_s.png` | 24×24 | 32×32 | Statusansicht: Zustand Vorschub-Halt |
| `idle_s.png` | 24×24 | 32×32 | Statusansicht: Leerlaufzustand |
| `run_s.png` | 24×24 | 32×32 | Statusansicht: Laufzustand |
| `sleep_s.png` | 24×24 | 32×32 | Statusansicht: Ruhezustand |
| `tools_s.png` | 24×24 | 32×32 | Statusansicht: Werkzeugwechselzustand |
| `alarm_off_b.png` | 24×24 | 32×32 | Statusansicht: Taste zum Zurücksetzen des Alarms |
| `stop_jog_b.png` | 24×24 | 32×32 | Statusansicht: Taste Jog stoppen |
| `hold_feed_b.png` | 24×24 | 32×32 | Statusansicht: Taste Vorschub-Halt |
| `soft_reset_b.png` | 24×24 | 32×32 | Firmware-Statusansicht: Taste für Soft-Reset |
| `status_query_b.png` | 24×24 | 32×32 | Firmware-Statusansicht: Taste für Statusabfrage (`?`) — nur lesend, wirkt nicht auf die Maschine |
| `home_b.png` | 24×24 | 32×32 | Jog-Ansicht: eine Achse referenzieren |
| `home_all_b.png` | 24×24 | 32×32 | Jog-Ansicht: alle Achsen referenzieren |
| `zero_b.png` | 24×24 | 32×32 | Jog/Probe-Ansicht: Achse nullsetzen |
| `error_s.png` | 24×24 | 32×32 | Statusansicht: Fehlerzustand |
| `status_s.png` | 24×24 | 32×32 | Allgemeine Statusanzeige |
| `settings_m.png` | 24×24 | 32×32 | Hauptmenü: Einstellungen |
| `files_m.png` | 24×24 | 32×32 | Hauptmenü: Dateien |
| `jog_m.png` | 24×24 | 32×32 | Hauptmenü: Jog |
| `probe_m.png` | 24×24 | 32×32 | Hauptmenü: Probe |
| `refresh_b.png` | 24×24 | 32×32 | Taste Aktualisieren / Init-Befehle erneut senden |
| `information_m.png` | 24×24 | 32×32 | Hauptmenü: Informationen |
| `positions_m.png` | 24×24 | 32×32 | Hauptmenü: Positionen |
| `back_b.png` | 24×24 | 32×32 | Taste Zurück (in mehreren Ansichten) |
| `close_b.png` | 24×24 | 32×32 | Taste zum Schließen eines Dialogs |
| `lock_b.png` | 24×24 | 32×32 | Taste zum Sperren der Benutzeroberfläche |
| `lock_s.png` | 24×24 | 32×32 | Anzeige des Sperrzustands |
| `unlock_b.png` | 24×24 | 32×32 | Taste zum Entsperren der Benutzeroberfläche |
| `ok_b.png` | 24×24 | 32×32 | Taste Bestätigen/OK |
| `rotation_m.png` | 24×24 | 32×32 | Einstellungsansicht: Bildschirmdrehung |
| `palette_m.png` | 24×24 | 32×32 | Einstellungsansicht: Design/Palette |
| `baud_m.png` | 24×24 | 32×32 | Einstellungsansicht: Baudrate |
| `lock_disabled_m.png` | 24×24 | 32×32 | Einstellungsansicht: Einstellung zum Sperren der Benutzeroberfläche |
| `scan_m.png` | 24×24 | 32×32 | Einstellungsansicht: Bluetooth-Suchlauf |
| `edit_b.png` | 24×24 | 32×32 | Taste Bearbeiten/Ändern (in mehreren Ansichten) |
| `disconnect_serial_m.png` | 24×24 | 32×32 | Verbindungsansicht: serielle Schnittstelle trennen |
| `serial_m.png` | 24×24 | 32×32 | Verbindungsansicht: serieller Transport |
| `disconnect_ext_module_m.png` | 24×24 | 32×32 | Verbindungsansicht: externes Modul trennen |
| `ext_module_m.png` | 24×24 | 32×32 | Verbindungsansicht: externes Modul |
| `language_m.png` | 24×24 | 32×32 | Einstellungsansicht: Sprache |
| `go_up.png` | 18×18 | 24×24 | Jog-Ansicht: nach oben bewegen |
| `go_down.png` | 18×18 | 24×24 | Jog-Ansicht: nach unten bewegen |
| `go_right.png` | 24×24 | 32×32 | Jog-Ansicht: nach rechts bewegen |
| `go_left.png` | 24×24 | 32×32 | Jog-Ansicht: nach links bewegen |
| `go_right_cont.png` | 24×24 | 32×32 | Jog-Ansicht: kontinuierliche Bewegung nach rechts |
| `go_left_cont.png` | 24×24 | 32×32 | Jog-Ansicht: kontinuierliche Bewegung nach links |
| `reset_b.png` | 24×24 | 32×32 | Einstellungsansicht: Einstellungen zurücksetzen |
| `factory_b.png` | 24×24 | 32×32 | Einstellungsansicht: Neustart in die Factory-App |
| `generic_img.png` | 24×24 | 32×32 | Platzhalterbild (legt auch die Standardgröße der Symbole fest) |
| `play_b.png` | 24×24 | 32×32 | Statusansicht: Fortsetzen/Programmbeginn |
| `pause_b.png` | 24×24 | 32×32 | Statusansicht: Vorschub-Halt/Pause |
| `stop_b.png` | 24×24 | 32×32 | Statusansicht: Stopp |
| `up_down_b.png` | 24×24 | 32×32 | Taste zum Umschalten des Modus |
| `connect_telnet_b.png` | 24×24 | 32×32 | Verbindungsansicht: Telnet/Server verbinden (WiFi) |
| `disconnect_telnet_b.png` | 24×24 | 32×32 | Verbindungsansicht: Telnet/Server trennen (WiFi) |
| `wifi_s.png` | 24×24 | 32×32 | Verbindungsansicht: WiFi verbunden |
| `no_wifi_s.png` | 24×24 | 32×32 | Verbindungsansicht: WiFi getrennt |
| `scan_wifi_b.png` | 24×24 | 32×32 | Einstellungsansicht: WiFi-Netzwerke suchen |
| `scan_server_b.png` | 24×24 | 32×32 | Einstellungsansicht: Telnet/Server suchen |
| `bluetooth_m.png` | 24×24 | 32×32 | Verbindungsansicht: Bluetooth-Transport |
| `bluetooth_ble_m.png` | 24×24 | 32×32 | Verbindungsansicht: Bluetooth-BLE-Transport |
| `connect_bt_b.png` | 24×24 | 32×32 | Verbindungsansicht: Bluetooth verbinden |
| `disconnect_bt_b.png` | 24×24 | 32×32 | Verbindungsansicht: Bluetooth trennen |
| `sound_m.png` | 24×24 | 32×32 | Einstellungsansicht: Ton/Pieper |
| `no_sound_m.png` | 24×24 | 32×32 | Einstellungsansicht: Ton aus |
| `light_m.png` | 24×24 | 32×32 | Einstellungsansicht: Hintergrundbeleuchtung/LED |
| `arrow_up_b.png` | 24×24 | 32×32 | Firmware-Statusansicht: nach oben scrollen |
| `arrow_down_b.png` | 24×24 | 32×32 | Firmware-Statusansicht: nach unten scrollen |
| `snowflake_mini_b.png` | 18×18 | 24×24 | Statusansicht: Ansicht für Spindel-/Kühlmittel-Overrides |
| `bar_progress_mini_b.png` | 18×18 | 24×24 | Statusansicht: Ansicht für den Auftragsfortschritt |
| `code_mini_b.png` | 18×18 | 24×24 | Statusansicht: Ansicht für G-Code/Parser |
| `gauge_high_mini_b.png` | 18×18 | 24×24 | Statusansicht: Ansicht für Rapid-Override |
| `sliders_mini_b.png` | 18×18 | 24×24 | Statusansicht: Ansicht für Vorschub-/Spindel-Overrides |

Einige Bilder existieren nur für eine bestimmte Firmware-/Transportkombination (z. B. unterscheidet sich `logo.png` zwischen grblHAL- und FluidNC-Builds, die Bilder `bluetooth_*`/`connect_bt_b`/`disconnect_bt_b`/`scan_m` existieren nur in Bluetooth-Builds, `wifi_s`/`no_wifi_s`/`scan_wifi_b`/`connect_telnet_b` nur in WiFi-Builds). Ihr `defaults/`-Ordner enthält nur die Bilder, die tatsächlich zu Ihrem Firmware-Build passen.

---

## Einzelnes Symbol oder Schriftart aktualisieren (schneller individueller Patch)

Wenn Sie nur **ein Bild** ändern müssen (z. B. nur das Logo), ohne die gesamte `ui_resources.bin` neu zu erstellen, können Sie stattdessen einen individuellen Patch verwenden.

### 1. Patch-Datei erstellen

Aus dem Ordner `ui_resources_kit/`:

```bash
# For an image (e.g. logo.png → logo.bin)
python generate_single_resource.py image \
    --name logo \
    --png my_logo.png \
    --manifest ui_resources_manifest_*.json \
    --out logo.bin

# For a font (e.g. small font → small_font.fnt)
python generate_single_resource.py font \
    --name small_font \
    --c my_font.c \
    --manifest ui_resources_manifest_*.json \
    --out small_font.fnt
```

Um die Liste der verfügbaren Ressourcennamen anzuzeigen: `python generate_single_resource.py list --manifest ui_resources_manifest_*.json`

### 2. Auf die SD-Karte bereitstellen

Erstellen Sie im **Wurzelverzeichnis** der SD-Karte einen Ordner mit dem Namen `esp3dres` und kopieren Sie die Datei(en) hinein:

```
SD card:
└── esp3dres/
    └── logo.bin
```

Mehrere Dateien können gleichzeitig abgelegt werden — sie werden alle im gleichen Boot-Vorgang angewendet.

### 3. Karte einsetzen und einschalten

Das Handbediengerät erkennt die Patch-Dateien und zeigt den Fortschrittsbildschirm an, genau wie bei einem vollständigen Ressourcen-Update. Nach dem Anwenden wird jede Datei in `.ok` (Erfolg) oder `.bad` (Fehler) umbenannt. Das Handbediengerät startet automatisch neu.

> ⚠️ Einzelne Patches haben eine **niedrigere Priorität** als ein vollständiges `ui_resources.bin`-Update: Wenn beide vorhanden sind, wird das vollständige Update zuerst ausgeführt (es dauert einen kompletten Neustart pro Update-Typ).

---

## Fehlerbehebung

| Symptom | Wahrscheinliche Ursache | Lösung |
|---|---|---|
| Das Script verweigert das Erzeugen der Datei, Meldung "dimension mismatch" | Ihr Bild hat nicht die gleichen Abmessungen wie das Original | Ändern Sie die Größe Ihres Bildes, sodass es exakt übereinstimmt |
| Das Script verweigert, Meldung "bpp mismatch" | Ihre benutzerdefinierte Schrift hat nicht das richtige Farbformat | Erzeugen Sie die Schrift mit den gleichen Optionen wie das Original neu |
| Nach dem Neustart wurde die Datei zu `ui_resources.bad` | Beim Schreiben ist ein Fehler aufgetreten (fehlerhafte SD-Karte, beschädigte Datei) | Kopieren Sie die Datei `ui_resources.bin` erneut auf die Karte und versuchen Sie es noch einmal |
| Icons/Schriften ändern sich überhaupt nicht | Die Datei `ui_resources.bin` befindet sich nicht im Wurzelverzeichnis der SD-Karte oder ist falsch benannt | Überprüfen Sie den Speicherort und den genauen Namen der Datei |
| Die Datei wurde zu `ui_resources.bad` und auf dem Bildschirm hat sich nichts geändert | Die Datei wurde mit einem Kit für eine andere Firmware-Variante oder -Version erstellt | Verwenden Sie das Kit, das mit **Ihrer** aktuell installierten Firmware ausgeliefert wird (Variante und Version befinden sich in der `README.md` des Kits) |
