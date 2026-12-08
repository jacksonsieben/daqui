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
- [ ] Publicação estática (GitHub Pages) — workflow pronto, falta ativar Pages no repositório

## Fase 2 — Mais operadores
- [ ] **Carris (autocarros e elétricos de Lisboa)** — prioridade: no centro de Lisboa a CM quase não tem paragens
- [ ] Metro de Lisboa
- [ ] CP, Fertagus, Transtejo/Soflusa
- [ ] Filtro por modo (autocarro, elétrico, metro, comboio, barco)

## Fase 3 — Carro, bicicleta, trotinete
- [ ] Isócronas OpenRouteService (10/20/30 min) por modo
- [ ] Alternar camadas: transporte público vs. isócronas

## Ideias para depois
- Tempo real da Carris Metropolitana (veículos a circular nas linhas mostradas)
- Isócronas de transporte público (OpenTripPlanner)
- Pesquisa de moradas (Nominatim / Photon)
- Usar o Daqui como biblioteca noutros projetos
