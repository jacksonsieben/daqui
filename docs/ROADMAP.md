# Roadmap

## Fase 0 — Fundação
- [x] Nome, licença, repositório
- [ ] Confirmar fontes e licenças dos dados ([DATA_SOURCES.md](../DATA_SOURCES.md))
- [ ] Escolher stack (proposta: script de pré-processamento em Python ou TypeScript + frontend estático com MapLibre)

## Fase 1 — MVP: Carris Metropolitana
- [ ] Script `fetch` que descarrega o GTFS
- [ ] Script `build` que gera:
  - `stops.geojson` — paragens (id, nome, coordenadas)
  - `stop_lines.json` — paragem → linhas/padrões que lá param
  - `shapes.geojson` — um traçado simplificado por padrão, com cor e nome da linha
- [ ] Página com mapa: clicar → círculo com raio ajustável → paragens no raio → linhas desenhadas
- [ ] Lista lateral das linhas encontradas; passar o rato realça a linha no mapa
- [ ] Publicação estática (GitHub Pages)

## Fase 2 — Mais operadores
- [ ] Carris (autocarros e elétricos de Lisboa)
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
- Partilha por URL (`?lat=…&lon=…&r=500`)
- Usar o Daqui como biblioteca noutros projetos
