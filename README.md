# Geo-Quiz

Eine Web-App mit Geographie-Quizzes, optimiert fürs Smartphone und gedacht für den Betrieb als Docker-Container (z. B. auf Unraid).

## Spielmodi

**Spezial**
- Zufallsmix: alle Welt-Fragetypen bunt gemischt
- Blitzrunde: 60 Sekunden, so viele Fragen wie möglich, eine falsche Antwort kostet 3 Sekunden

**Welt**
- Flagge → Land
- Land → Flagge
- Hauptstädte (Land → Hauptstadt und Hauptstadt → Land)
- Karte → Land
- Land → Karte (Land auf einer Weltkarte mit Wischen und Zoomen antippen)
- Nachbarländer: Welches Land grenzt an …?
- Einwohner-Duell: Welches von zwei Ländern hat mehr Einwohner?

**Deutschland**
- Ein gemeinsamer Modus mit Bundesland → Landeshauptstadt, Landeshauptstadt → Bundesland, Bundesland auf der Karte, Stadt → Bundesland und Stadt auf der Karte (58 Städte)

Jedes Spiel beginnt mit 3 Leben. Pro Frage gibt es 10 Sekunden (bei „Land → Karte“ 20), eine falsche Antwort kostet ein Leben. Die Fragen werden in vier Stufen schwerer (Leicht, Mittel, Schwer, Sehr schwer), ab und zu kommt zur Abwechslung eine Frage der Stufe darunter.

### Punkte

- Je nach Stufe 10, 15, 20 oder 30 Punkte pro richtiger Antwort, dazu bis zu 5 Punkte fürs schnelle Antworten
- Serien: ab 5 richtigen in Folge ×1,5, ab 10 ×2 … bis ×3
- Alle 10 richtigen in Folge gibt es ein Leben zurück (bei vollen Leben 50 Bonuspunkte)

Pro Modus werden die besten 10 Runs mit Name, Datum, richtigen Antworten, bester Serie und Dauer gespeichert. Bestenlisten aus der alten Version (gezählt wurden nur richtige Antworten) werden beim ersten Start nach `/data/highscores-v1.json` verschoben.

## Installation auf Unraid

Das Image wird von GitHub Actions gebaut und unter `ghcr.io/doxmen966/geography-quiz:latest` veröffentlicht.

In Unraid unter **Docker → Add Container**:

| Feld | Wert |
| --- | --- |
| Repository | `ghcr.io/doxmen966/geography-quiz:latest` |
| Port | Container-Port `3000` → z. B. Host-Port `3000` |
| Path | Container-Pfad `/data` → `/mnt/user/appdata/geography-quiz` |

Die Bestenliste liegt in `/data/highscores.json`. Ist das Repository privat, muss das Paket auf GitHub öffentlich gestellt oder Unraid bei `ghcr.io` angemeldet werden.

Alternativ mit Docker Compose:

```yaml
services:
  geography-quiz:
    image: ghcr.io/doxmen966/geography-quiz:latest
    ports:
      - "3000:3000"
    volumes:
      - /mnt/user/appdata/geography-quiz:/data
    restart: unless-stopped
```

## Daten

Alle Daten stammen aus öffentlichen Quellen und werden mit dem Image ausgeliefert. Zur Laufzeit braucht die App kein Internet.

| Inhalt | Quelle | Lizenz |
| --- | --- | --- |
| Länder, Hauptstädte, deutsche Ländernamen, Nachbarländer | [mledoze/countries](https://github.com/mledoze/countries) | ODbL 1.0 |
| Flaggen | [Wikimedia Commons](https://commons.wikimedia.org/) über Wikidata (P41), offizielles Seitenverhältnis | meist gemeinfrei, Einzelnachweise in `public/data/flags.json` |
| Weltkarte, Bundesländer, Einwohnerzahlen, deutsche Städte | [Natural Earth](https://www.naturalearthdata.com/) | gemeinfrei |
| Bekanntheit für den Schwierigkeitsgrad | Wikipedia-Seitenaufrufe (de) über [Wikimedia Pageviews API](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/) und [Wikidata](https://www.wikidata.org/) | CC0 |

### Schwierigkeitsgrad

`scripts/build-data.mjs` berechnet für jedes Land einen Score aus den Seitenaufrufen der deutschen Wikipedia der letzten 12 Monate (60 %) und der Einwohnerzahl (40 %). Kleine Inselstaaten außerhalb Europas (keine Landgrenze, unter 2 Mio. Einwohner) bekommen einen Abzug und landen so auf *Sehr schwer*. Die Länder werden nach Score in vier Stufen geteilt (ca. 21 % *Leicht*, 23 % *Mittel*, 26 % *Schwer*, 30 % *Sehr schwer*). Bei den Bundesländern zählen Seitenaufrufe und Größe der Landeshauptstadt je zur Hälfte, bei den Städten die Einwohnerzahl (Landeshauptstädte gelten als bekannter); beide werden in Viertel geteilt.

Einzelne Einträge lassen sich in `data/difficulty-overrides.json` von Hand festlegen, z. B.:

```json
{
  "countries": { "AUT": "easy" },
  "bundeslaender": { "DE-SL": "hard" },
  "cities": { "C-heidelberg": "medium" }
}
```

Die Schlüssel sind ISO-3166-Codes (Länder: alpha-3, Bundesländer: `DE-xx`), Städte `C-` plus Name ohne Umlaute und Leerzeichen; Stufen: `easy`, `medium`, `hard`, `expert`.

### Daten neu erzeugen

```bash
npm ci
npm run build-data             # mit Wikipedia-Seitenaufrufen
npm run build-data -- --offline  # ohne Wikimedia: übernimmt die Seitenaufrufe aus public/data, Flaggen bleiben unverändert
```

Die GitHub Action **Daten aktualisieren** führt das Skript bei Änderungen am Skript oder an den Overrides automatisch aus und committet das Ergebnis. Sie lässt sich auch manuell starten.

## Entwicklung

```bash
npm ci
npm start   # http://localhost:3000, Bestenliste in ./storage
```

Umgebungsvariablen: `PORT` (Standard `3000`), `DATA_DIR` (Standard `./storage`, im Container `/data`).
