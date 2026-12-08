# Roadmap

## Fase 0 — Fundação
- [x] Nome, licença, repositório
- [ ] Confirmar fontes e licenças dos dados ([DATA_SOURCES.md](../DATA_SOURCES.md))
- [x] Stack: Python + DuckDB (pipeline), TypeScript + Vite + MapLibre (frontend)

## Fase 1 — MVP: Carris Metropolitana
- [x] Script `fetch` que descarrega o GTFS
- [x] Script `build` que gera `index.json` (linhas, padrões, paragens → padrões) e `shapes/<linha>.json` (traçados simplificados, polyline)
- [x] Página com mapa: clicar → círculo com raio ajustável → paragens no raio → linhas desenhadas
- [x] Lista lateral das linhas encontradas; passar o rato realça a linha no mapa
- [x] Publicação estática: https://daqui.jacksonsieben.com (GitHub Pages)
- [x] Estado no URL (`#lat,lon,raio[,modos]`)
- [x] Pesquisa de moradas e locais (Nominatim, limitada à AML)

## Fase 2 — Mais operadores
- [x] Carris (autocarros, elétricos e ascensores de Lisboa)
- [x] Metro de Lisboa
- [x] CP (urbanos de Lisboa) e Fertagus
- [ ] Transtejo/Soflusa — sem GTFS oficial encontrado
- [x] Filtro por modo (metro, comboio, elétrico, ascensor, autocarro)
- [ ] CP: traçado pela via em vez de linhas retas entre estações
- [ ] Juntar paragens de operadores diferentes no mesmo local (ex.: estação Sete Rios)

## Fase 3 — Carro, bicicleta, trotinete
- [ ] Isócronas OpenRouteService (10/20/30 min) por modo
- [ ] Alternar camadas: transporte público vs. isócronas

## Ideias para depois
- Tempo real da Carris Metropolitana (veículos a circular nas linhas mostradas)
- Isócronas de transporte público (OpenTripPlanner)
- Usar o Daqui como biblioteca noutros projetos
