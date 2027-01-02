# Huishoudboekje

Een gedeeld huishoudboekje voor twee, op de telefoon en de computer.

- **Overzicht**: wat er nu op je betaalrekeningen staat (het saldo dat je invulde, plus en min wat daarna geboekt is), als optelsom wat er na de inkomsten, vaste lasten en vaste overboekingen naar potjes tot het eind van de maand over is, een waarschuwing als het vóór het volgende inkomen krap wordt, wat er deze maand in en uit ging, van wie de inkomsten kwamen, en de laatste zes maanden. Staat iets dat de app vooruit boekte dubbel, of kwam het niet bij je bank binnen, dan meldt de app dat hier. Ontbreekt er nog een bankbestand van een maand, dan staat dat er ook bij en telt die maand niet mee in gemiddelden.
- **Jaaroverzicht** (bij Overzicht): per categorie en per winkel wat je dit jaar uitgaf, naast dezelfde maanden van vorig jaar als die er zijn. Is een categorie in een maand duidelijk hoger dan normaal, dan staat dat bij die maand.
- **Boekingen**: uitgaven en inkomsten toevoegen, zoeken en filteren op categorie of persoon, in één maand of in alle maanden.
- **Rekeningen en potjes**: wat er op elke rekening en in elk potje staat. De saldo's vul je zelf in, in één scherm; die van potjes en spaarrekeningen lopen daarna mee met je overboekingen. Per potje zie je wat erin en eruit ging en wat er daarna waarschijnlijk van betaald is.
- **Doelen**: spaar voor iets met geld dat al in een potje staat. Je zet een deel van het potje opzij en ziet hoeveel er nog vrij is. Het geld blijft bij de bank in dat potje staan. Je ziet ook wanneer het doel met het huidige tempo gehaald is.
- **Voorspelling**: wat er deze en de komende vijf maanden naar verwachting in en uit gaat, op basis van je vaste posten en het gemiddelde van de afgelopen maanden. Daar staat ook of wat je naar potjes wegzet past bij wat er binnenkomt.
- **Verloop van potjes en sparen** (bij Voorspelling): hoe elke spaarrekening en elk potje zich naar verwachting ontwikkelt, per maand, kwartaal of jaar, met rente. De app schat het bedrag per maand uit je overboekingen; je kunt het ook zelf invullen, en eenmalige bedragen aanvinken zodat ze niet meetellen. De rente vul je per spaarrekening in, met schijven als je bank die heeft.
- **Vast**: huur, abonnementen en salaris worden op hun datum vanzelf geboekt (per week, 4 weken, maand, kwartaal, half jaar of jaar). De app herkent ze zelf in je boekingen en stelt ze voor; jij kiest wat erbij komt. Is een bedrag het afgelopen jaar gestegen of gedaald, dan staat dat erbij. Bij **Kosten per jaar** zie je wat al je vaste lasten per jaar kosten, en wat je per maand opzij zet voor kosten die niet elke maand komen.
- **Categorieën** (in het menu rechtsboven): toevoegen, hernoemen en verwijderen.
- **Importeren van je bank**: lees CSV-bestanden van Rabobank en RegioBank (nu ASN Bank) of PDF-afschriften van Rabobank in via het menu.
- Jullie zien elkaars wijzigingen live, en je kunt alles downloaden voor Excel.

De app is een statische webapp (Vite). Inloggen en gegevens lopen via een eigen **Supabase**-database.

## Hoe jullie gegevens beschermd zijn

- In deze repository staan geen gegevens, e-mailadressen of geheime sleutels.
- De database geeft alleen gegevens aan de e-mailadressen in de tabel `members`. Dat dwingt de database zelf af, niet alleen de app. `tests/beveiliging.sql` controleert het bij elke wijziging.
- Je kunt **inloggen in twee stappen** aanzetten (Menu). Daarna geeft de database zonder code niets meer vrij, ook niet aan iemand die je wachtwoord heeft.
- Verkeer gaat over HTTPS, en Supabase versleutelt de opslag. Je kiest zelf een datacentrum in de EU.
- De app laadt niets van andere partijen en mag alleen met jullie eigen database praten.
- Wie bij het Supabase-account kan, kan de gegevens lezen. Zet daar dus ook inloggen in twee stappen aan.

## Online zetten (eenmalig)

### 1. Supabase-project
Maak op <https://supabase.com> een nieuw project met een sterk databasewachtwoord en regio **Central EU (Frankfurt)**. Gebruik een apart project, dus niet dat van een andere app. Een gratis account heeft plaats voor twee actieve projecten.

### 2. Database
Supabase → **SQL Editor** → **New query**:
1. Plak `supabase/schema.sql` en klik **Run**.
2. Plak `supabase/leden.voorbeeld.sql`, vul jullie eigen e-mailadressen en namen in en klik **Run**.

### 3. Accounts
1. **Authentication → Sign In / Providers**: zet **Allow new users to sign up** uit.
2. **Authentication → Users → Add user → Create new user**: maak twee accounts met de e-mailadressen uit stap 2. Vink **Auto Confirm User** aan. Kies voor elk een eigen, lang wachtwoord.

### 4. GitHub Pages
Dit werkt gratis bij een openbare repository. Voor een privérepository is GitHub Pro nodig, of een andere host (zie hieronder).
1. **Settings → Pages → Source**: **GitHub Actions**.
2. **Settings → Secrets and variables → Actions → Variables**, twee keer **New repository variable**:
   - `SUPABASE_URL`: de Project URL, zoals `https://abc.supabase.co`
   - `SUPABASE_KEY`: de **publishable key** (`sb_publishable_…`). Die mag openbaar zijn. Gebruik nooit de *secret* key.
3. **Actions → Testen en publiceren → Run workflow**.

**Andere host** (Netlify, Cloudflare Pages): koppel de repository, met bouwopdracht `npm run build`, map `dist` en de variabelen `VITE_SUPABASE_URL` en `VITE_SUPABASE_KEY`.

### 5. Op de telefoon
- **Android**: open de link in Chrome → drie puntjes → **Toevoegen aan startscherm**.
- **iPhone**: open de link in Safari → deel-icoon → **Zet op beginscherm**.

Log in en zet via het menu **Inloggen in twee stappen** aan, allebei op je eigen telefoon.

## Importeren van je bank
1. Download op de computer je transacties als **CSV**. Bij Rabobank via **Transacties downloaden**, bij RegioBank/ASN Bank via **Zelf regelen → Rekeningen → Bij- en afschrijvingen downloaden**.
   Heb je alleen de Rabo App, dan kun je ook de **PDF** van je rekeningafschrift gebruiken.
2. Kies in de app **Menu → Importeren van je bank** en selecteer de bestanden van al je rekeningen tegelijk.
3. Controleer de categorieën en tik op **Importeren**.

**Sneller op Android**: staat de app op je startscherm, dan kun je een gedownload bestand direct delen: houd het bestand ingedrukt → **Delen** → **Huishoudboekje**. De app opent dan met het bestand klaar, en je controleert het zoals altijd. Staat Huishoudboekje niet in de lijst, haal de app dan van je startscherm en voeg hem opnieuw toe via Chrome.

Heb je in een nieuwe maand nog niets ingelezen, dan staat er een herinnering op **Overzicht**.

- Een gedeeld bestand staat alleen even in het werkgeheugen van je telefoon. Het wordt niet opgeslagen en niet verstuurd.
- Een PDF wordt alleen geaccepteerd als alle bedragen precies optellen tot de totalen die Rabobank erboven zet. Klopt dat niet, dan wordt er niets geïmporteerd.
- Geld tussen eigen rekeningen en potjes komt als overboeking bij **Saldo** te staan en telt niet als inkomst of uitgave. Daarvoor moet het rekeningnummer bij je rekeningen ingevuld zijn. Staat de naam van het potje in de omschrijving, dan kiest de app het potje zelf.
- Een incasso die is teruggeboekt staat standaard op **Niet importeren**.
- Bestaat een passende categorie nog niet, dan maakt de app die bij het importeren aan. In de controle staat er dan (nieuw) achter.
- De keuzelijst bevat ook veelgebruikte categorieën die je nog niet hebt. Ze worden pas aangemaakt als je ze kiest.
- Verkeerd bestand gekozen? Via **Menu → Import ongedaan maken** draai je één import in zijn geheel terug. Vooraf waarschuwt de app bij een onbekende rekening, een oude periode of een saldo dat niet doorloopt.
- Perioden mogen overlappen: elke bankregel wordt maar één keer geboekt. Gooi je een geïmporteerde boeking weg, dan komt die bij een volgende import met dezelfde periode wel weer als nieuw in beeld.
- Een regel met hetzelfde bedrag als een vaste post (hooguit 5 dagen verschil) of een eigen boeking (hooguit 3 dagen) wordt daaraan gekoppeld in plaats van dubbel geboekt. Dat kun je per regel uitzetten.
- Is het bedrag van een vaste post anders dan verwacht (hooguit het dubbele), dan wordt de regel ook gekoppeld en nemen de boeking en de vaste post het bedrag van de bank over.
- Na het importeren laat de app zien welke **vaste posten** ze herkent: betalingen met een vast ritme, en bij een eerste import ook bijvoorbeeld huur, verzekeringen en salaris. Wat je uitvinkt, stelt dit apparaat niet meer voor.
- Het bestand zelf wordt niet verstuurd of bewaard. Rekeningnummers uit het bestand worden niet opgeslagen, wel een onleesbaar kenmerk (hash) per regel. Alleen de rekeningnummers die je zelf bij je rekeningen invult, staan in je database.
- Bestond je database al voordat deze functie er was, voer dan `supabase/schema.sql` nog eens uit.

## Goed om te weten
- **Reservekopie**: gratis Supabase-projecten hebben geen automatische back-ups. Gebruik af en toe **Alles downloaden voor Excel** in het menu. Daar staan je boekingen in, niet de saldo's van rekeningen en potjes en ook niet je doelen.
- **Pauze**: een gratis project wordt gepauzeerd als het een week nauwelijks gebruikt is. In het Supabase-dashboard zet je het met één klik weer aan.
- **Telefoon met codes kwijt**: verwijder in Supabase → SQL Editor de koppeling met `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'jij@voorbeeld.nl');` en stel het opnieuw in.

## Ontwikkelen
```bash
npm install
cp .env.example .env.local   # vul je Supabase-gegevens in
npm run dev
npm test                     # rekenwerk
npm run test:db              # schema en beveiliging, op een lokale PostgreSQL (PGHOST, PGUSER, PGPASSWORD)
```
