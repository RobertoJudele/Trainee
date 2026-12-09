---
name: scrie-content
description: Use when writing, rewriting or brainstorming short-form content for Salvio or @salviofit, such as Instagram Reels, TikTok or Shorts scripts, video hooks, carousel copy, post ideas, or an episode of the "Meseria de antrenor" series. Triggers include "scrie-mi un script", "script pentru reel", "hook", "idei de postări", "EP. 5", and "content pentru antrenori".
---

# Scrie content pentru Salvio

Conținutul Salvio are un singur public: antrenorii personali. Utilizatorul are 4 reguli de scriere și alege de fiecare dată pe care le folosește. **Întreabă-l înainte să scrii.** Pentru conținutul Salvio, skill-ul ăsta are prioritate față de `social`.

## Pasul 1: întreabă ce reguli folosești

Alege cazul după ce scrie în mesajul utilizatorului:

| Ce scrie utilizatorul | Ce faci |
|---|---|
| Nu numește nicio regulă | Pui întrebarea de mai jos și aștepți răspunsul |
| Numește regulile („serie + before/after”) | Le folosești direct, fără întrebare |
| „alege tu” / „toate” | Alegi tu și spui ce ai ales și de ce, într-un rând |

Cere mai multe scripturi deodată (de exemplu EP. 2, 3, 4)? Pui o singură întrebare pentru toate.

Folosește AskUserQuestion cu exact aceste date:

```json
{"questions": [{
  "question": "Ce reguli folosesc pentru scriptul ăsta? Poți alege mai multe. La Other poți scrie „alege tu” sau „niciuna”.",
  "header": "Reguli",
  "multiSelect": true,
  "options": [
    {"label": "Curiosity gap", "description": "Hook-ul deschide o întrebare, apoi arăți conținutul și abia la final răspunzi"},
    {"label": "Serie", "description": "Episod dintr-o serie, ca oamenii să revină (ex: MESERIA DE ANTRENOR · EP. X)"},
    {"label": "Reacție viscerală", "description": "Furie, bucurie, tristețe sau uimire, apoi ce să țină minte despre Salvio"},
    {"label": "Before/after", "description": "Arăți de la început valoarea: antrenorul fără Salvio vs. cu Salvio"}
  ]
}]}
```

AskUserQuestion nu e disponibil? Pune aceeași întrebare în text și așteaptă răspunsul.

## Cele 4 reguli

1. **Curiosity gap.** Hook-ul deschide o întrebare. Urmează conținutul, iar răspunsul la întrebarea din hook vine abia la final.
2. **Serie.** Le dai oamenilor un motiv să revină. Ex: „Ziua 1 în care încerc să aduc antrenori pe Salvio”, „Am rugat 10 antrenori să intre în Salvio. Câți au zis da?”, „MESERIA DE ANTRENOR · EP. X”. Motivul recurent al seriei: telefonul stă cu fața în jos, apoi e întors și se vede aplicația.
3. **Reacție viscerală.** Furie, bucurie, tristețe sau uimire. Imediat după, informația pe care trebuie s-o țină minte despre Salvio.
4. **Before/after.** Valoarea se vede de la început.

## Valabile mereu, indiferent de reguli

- **„Antrenor” sau „antrenoare” în prima secundă**, și în textul de pe ecran, și în voce. Un hook care s-ar potrivi oricărei afaceri e greșit.
- Text pe ecran din primul cadru, ca propoziție întreagă, nu cuvânt cu cuvânt. Postarea 1 a pierdut 50% din oameni în 2s.
- Vocea pornește de la 0.0s sau după un hook vizual de maxim ~1.5s. Utilizatorul vrea să testeze hook-ul vizual, așa că scrie în titlul scriptului ce variantă e, ca să comparăm skip rate-ul.
- Valoarea pentru antrenor apare în primele ~5s, fără poveste înainte. La postarea 1 a apărut abia la 13.7s.
- CTA, identic cu bio-ul: „Clienții din sala ta te văd mai ușor. Link în bio.”
- Scrii doar ce e adevărat despre produs. Verifică în `.agents/product-marketing.md`. Capcane cunoscute:
  - filtrul după gen e în căutare, nu pe hartă;
  - recenziile vin doar de la clienții reali ai antrenorului;
  - nu promiți niciodată „o să ai clienți”;
  - „clienți gratis” e fals, pentru că antrenorii plătesc. Ce e adevărat (oferta de pe landing, `server/src/services/trainerLandingPage.ts`): nu plătești nimic până nu-ți vine primul client prin Salvio, apoi încă 30 de zile gratuite, apoi 49,99 lei pe lună. Recitește oferta de acolo înainte s-o folosești, poate s-a schimbat.

## Banca de idei

Înainte să propui hook-uri sau subiecte, citește `idei.md` din folderul skill-ului. Acolo sunt ideile utilizatorului, cu varianta corectă a fiecăreia.

## Formatul scriptului

Pentru fiecare script, în ordinea asta:

1. Titlu, durata țintă (20–35s) și regulile alese.
2. Tabel cu coloanele: `Timp | Vizual | Text pe ecran | Voce | Regula`. Fiecare rând spune ce regulă folosește.
3. Descrierea postării (1–2 rânduri) și textul de pe copertă. Pune textul de pe copertă la mijloc: în grila de profil 3:4, partea de sus se taie.

## Dacă utilizatorul trimite regula 5

Utilizatorul a zis că are 5 reguli, dar a trimis doar 4. Când o trimite pe a cincea, adaug-o la „Cele 4 reguli”. AskUserQuestion acceptă maxim 4 opțiuni pe întrebare, așa că atunci împarte regulile în două întrebări cu `multiSelect`.
