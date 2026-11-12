# cache/

Genereras av `make extract`. Ligger inte i git (bara denna fil och `.gitkeep`).
Serveras skrivskyddat av nginx under `/cache/` med långa cache-headers.

`manifest.json` skrivs sist och bara när alla steg lyckats. Saknas den visar
statussidan "Cachen är inte extraherad".

`make clean-cache` tömmer katalogen.
