# Portfolio — Krystian Wrona

## Stack
- Next.js (App Router)
- React + TypeScript
- Tailwind CSS
- Framer Motion
- Three.js / React Three Fiber (ptak z cząsteczek w hero)
- Lenis (smooth scroll)

## Struktura
- `src/app/page.tsx` — główna strona (hero, projekty, beyond the code, kontakt)
- `src/app/projects/folk-culture-center/page.tsx` — case study Centrum Kultury Ludowej (praca magisterska 2023)
- `src/app/projects/adoptio/page.tsx` — case study Adoptio
- `src/app/projects/legalray/page.tsx` — case study LegalRay
- `src/app/projects/fashionhero/page.tsx` — case study FashionHero
- `src/app/projects/ania-kampania/page.tsx` — case study Ania Kampania
- `src/lib/projects.ts` — single source of truth for brand colors and project order
- `src/components/ui/Navbar.tsx` — nawigacja + WRONA↔CROW toggle
- `src/components/ui/Preloader.tsx` — preloader K.W
- `src/components/ui/CustomCursor.tsx` — custom cursor
- `src/components/SmoothScrollProvider.tsx` — Lenis wrapper
- `src/lib/contact.ts` — logika formularza kontaktowego (walidacja, honeypot, sprawdzanie wyniku Resend); testy w `tests/contact.test.mts` (`npm test`)
- `src/lib/useLightboxDialog.ts` — wspólna obsługa klawiatury/fokusu/blokady przewijania lightboxów case studies
- Rate limit formularza to reguła Vercel WAF, nie kod — instrukcja w README
- `src/context/LanguageContext.tsx` — przełącznik PL/EN
- `src/translations/index.ts` — tłumaczenia

## Design
- Motyw: ciemny brutalizm z jasnymi elementami
- Accent color: żółty #FACC15
- Hero: ptak z cząsteczek (Three.js) + blok tekstowy w lewym dolnym rogu (kicker / headline / meta / CTA)
- Ptak reaguje na kursor + głowa obraca się w stronę widza
- Case study: ciemny hero z brand color + jasny content poniżej

## Brand colors
Defined once in `src/lib/projects.ts` (`PROJECTS[id].brand`) — update there, not per-page.
- Folk Culture Center: no brand color (white on dark / black on light)
- Adoptio: #F97316 (Orange-500)
- LegalRay: #2563EB (Blue-600)
- FashionHero: #E11D48 (Rose-600)
- Ania Kampania: #B25818

## Projects order (homepage + Up Next chain)
1. Folk Culture Center → /projects/folk-culture-center → Up Next: Adoptio
2. Adoptio → /projects/adoptio → Up Next: LegalRay
3. LegalRay → /projects/legalray → Up Next: FashionHero
4. FashionHero → /projects/fashionhero → Up Next: Ania Kampania
5. Ania Kampania → /projects/ania-kampania → Up Next: Folk Culture Center

## Ważne
- NIGDY nie zmieniaj logiki ptaka (`CrowBird` w `src/components/CrowScene.tsx`) bez pytania
- Ptak to prawdziwa bryła 3D z cząsteczek (od 12.12.2026). Punkty i normalne pochodzą ze skanu kruka na licencji CC0 (Wirtualne Muzea Małopolski, Sketchfab); `scripts/make_crow_points.py` buduje z niego `public/crow-3d.bin` (układ pliku opisany na końcu skryptu). Pliku .glb nie ma w repo
- Decyzje autora o ptaku, nie zmieniać bez pytania: patrzy w lewo (`HOME_YAW`), bez oczu, gałąź widoczna i wygaszana w dół, głowa podąża za kursorem płynnie i najwyżej o 30 stopni, po przeciągnięciu ptak zostaje tam, gdzie go zostawiono (nie wraca sam), bez przybliżania przy chwycie, odpychanie kursorem minimalne (promień 0,022 szerokości siatki, pchnięcie 0,005)
- Efekty zatwierdzone 14.12.2026, nie usuwać bez pytania: kursor jest lampą (`LIGHT_*`, strona ptaka od kursora rzednie, przeciwna gęstnieje), ptak zostawiony w spokoju kołysze się o 8 stopni w okresie 14 s wokół pozycji, w której go zostawiono (`SWAY*`), kropki bliżej widza są większe, a najdalsze mniejsze i bledsze, kliknięcie (nie przeciągnięcie) puszcza po piórach jedną falę nastroszenia (`uRuffle*`). Pod reduced motion nie ma lampy, kołysania ani fali
- Reakcja na kursor, zatwierdzona 16.12.2026: cały ptak odwraca się lekko w stronę kursora, najwyżej o 14 stopni w poziomie i 7 w pionie, wokół pozycji, w której go zostawiono (`LEAN_*`; powoli, ok. sekundy, szybszy obrót wyglądał nerwowo; w czasie kliknięcia i przeciągania wychylenie stoi w miejscu), a pióra unoszą się pod kursorem, który się porusza, tym mocniej, im szybciej (`STROKE_*`, `uStroke`). Jedno i drugie tylko z kursorem nad hero, więc nie na dotyku, i nie pod reduced motion. To, czy mysz jest nad hero, mówi `isHoveringRef` z page.tsx (wejście i wyjście z sekcji) albo sam ruch myszy nad canvasem (`mouseOver`): samo wejście i wyjście nie widzi kursora, który był nad hero od początku, i wtedy głowa, lampa i reszta nie reagowały, dopóki kursor nie wyszedł i nie wrócił
- Gesty własne ptaka, zatwierdzone 16.12.2026: co 8-16 s (pierwszy po 6-10 s) ptak sam robi jedną z dwóch rzeczy, na zmianę i powoli: napusza pióra na 4 s (`PUFF`, `uPuff`) albo otrzepuje się przez 2 s (`ROUSE`: drżenie o 2,6 stopnia wokół długiej osi ciała, `uShiver`, i fala nastroszenia od środka ciała w tempie 0,45 fali z kliknięcia). Stopy i gałąź stoją przy tym w miejscu (`bodyMove` we wspólnym kawałku GLSL, używa go też niewidoczna bryła od głębi, inaczej przy nogach robią się dziury). Gestów nie ma w czasie przeciągania, zanim ptak się złoży, w czasie scrolla i pod reduced motion. Próbowane i odrzucone, nie wracać bez prośby: ruch skrzydeł i ogona (skan nie ma osobnych skrzydeł, wyglądało nienaturalnie), potrząsanie głową, przekrzywienie głowy, spojrzenie w bok, i w ogóle szybkie tempo
- Gałąź, dziób i nogi są rysowane obrysem: gałąź jest próbkowana 2,5 raza gęściej niż ptak (rodzaj 2), dziób i nogi mają w pliku własną, drugą warstwę punktów (rodzaje 3 i 4). Gęste są tam, gdzie powierzchnia odwraca się od widza, rzadkie tam, gdzie patrzy na niego. Te trzy warstwy drgają cztery razy słabiej niż ciało, inaczej obrys się rozmywa, i nie wchodzą do chmury przy scrollu (gałąź wchodzi)
- Liczba kropek na ciele ptaka jest dobierana przy starcie (`DOTS_DESKTOP` 16 787, czyli 140% tego, co rysował płaski ptak; `DOTS_PHONE` 6 900, podniesione z 5 159 razem z rozmiarem ptaka na telefonie, żeby gęstość kropek została ta sama), zawsze dla światła spoczynkowego. Gałąź i drugie warstwy są ponad tę liczbę. W pliku jest ok. 44 tys. punktów ciała, bo połowa zawsze jest po niewidocznej stronie; chowa je niewidoczna bryła pisząca tylko głębię. Cały plik to ok. 64 tys. punktów i 824 kB
- W układzie z kolumnami ptak zajmuje do 68% szerokości hero i do 78% wysokości (`ROW_W_OF_HERO`, `ROW_H_OF_HERO`). Udział wysokości zostawia pod stałym navbarem (7vh) miejsce na uniesioną głowę: przy 83,5% czubek głowy wchodził na navbar na szerokim, niskim ekranie. Na wąskich ekranach rozmiar nadal ogranicza miejsce obok tekstu
- Układ jednokolumnowy (telefon, tablet pionowo): ptak ma 1,1 szerokości ekranu liczone po szerokości modelu (`STACKED_W_OF_HERO`), czyli sam korpus zajmuje ok. 0,82 ekranu, i jest przesunięty o 2,5% w prawo (`STACKED_SHIFT_X`), żeby dziób nie dotykał lewej krawędzi; niską komórkę dalej ogranicza wysokość. Wybuch przy scrollu liczy się tu w ekranach, nie w ułamku całej strony (`STACKED_EXPLODE_SCREENS` 2,5): strona na telefonie ma 8-10 ekranów i według postępu całej strony hero znikało, zanim ptak zdążył się rozsypać. Układ z kolumnami (desktop) dalej używa postępu całej strony, jak płaski ptak
- Kliknięcie tylko stroszy pióra. Stany "rysunku" po kliknięciu (przekroje, szkic piór, czarny szkic, siatka modelu) były próbowane na prototypie 14-15.12.2026 i odrzucone; nie wracać bez prośby
- Scroll rozsypuje ptaka wzorem płaskiego ptaka: `uScroll^2 * 2.5 * 45` szerokości siatki, promieniowo od środka, przezroczystość `1 - 1.5 * uScroll`. `uScroll` to postęp przewijania całej strony (`scrollRef` z page.tsx). Chmura ma być widoczna, NIE wygaszaj warstwy canvasu
- Canvas ptaka pokrywa całą sekcję hero (`.crow-canvas`, absolute inset-0) i nie przyjmuje zdarzeń wskaźnika. Pusty `.crow-cell` w gridzie to pole, w którym układ jednokolumnowy centruje ptaka, i powierzchnia, którą się go obraca (pointerdown, `touch-action: pan-y`). Maski kolumnowej już nie ma
- Canvas ptaka ma `frameloop="demand"`: rysuje w sposób ciągły tylko, gdy hero jest w widoku (IntersectionObserver na canvasie); pod reduced motion tylko do wyrównania `uScroll` i podczas obracania. Budzą go scroll, powrót karty i wejście hero w widok. Awaria WebGL jest łapana granicą błędów w `CrowScene.tsx`: ptak się nie rysuje, reszta strony działa
- Poprzedni, płaski ptak z tekstury `crow-particles.webp` to wersja z `bc89142`. Wersja preview (trwała scena w layoucie, odlot S1, commit `953bd53`) i wcześniejszy prototyp leżą w `git stash`, nie przywracać bez decyzji autora
- Hero text block: widoczny od razu (fade + 12px translate, 600ms, start 300ms po mount) — NIE może czekać na załadowanie sceny z ptakiem. Kontener ma pointer-events: none, tylko przycisk i link mają auto, żeby ptak dalej reagował na kursor
- prefers-reduced-motion: wyłącz animacje
- Strona musi startować od góry (scrollTo 0,0)
- Blokada przewijania (`body.style.overflow`): zakładaj ją tylko, gdy coś jest otwarte, i zdejmuj w cleanupie. Nigdy nie zapisuj `""` w stanie zamkniętym — taki zapis przy montowaniu zdejmował blokadę preloadera
- Wiersze projektów na homepage to prawdziwe linki (`Link` z href); animowane wyjście przechwytuje tylko zwykłe kliknięcie lewym przyciskiem bez modyfikatorów
- Favicon: `src/app/icon.svg` + `src/app/apple-icon.png` to zwarty znak KW (Inter 900 obrysowane do ścieżek, bez <text>, bez kropki i bez separatora). Odstęp liter to 0.03em nominalnie — dobrany na złączeniu, nie z metryki: ramię K i pierwsza kreska W schodzą się najbliżej na linii wersalików, i przy 16px piksel między nimi trzyma 132/244 dla każdego odstępu do 0.026em, czyli zlewa oba kształty; przy 0.028em spada do 76/244. Nie zacieśniaj poniżej 0.03em bez ponownego sprawdzenia rastra 16px. Nie dodawać z powrotem favicon.ico, bo przejmuje pierwszeństwo

Podczas pracy nad interfejsem, animacjami lub audytem kodu, bezwzględnie stosuj zasady i wytyczne opisane w plikach Markdown znajdujących się w folderze .claude/skills/. Przeczytaj je przed wygenerowaniem komponentu.