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
- [x] Isócronas openrouteservice/HeiGIT (10/20/30 min): a pé, bicicleta, trotinete (bicicleta elétrica), carro
- [x] Cache no browser (7 dias) para poupar a quota partilhada de 500 pedidos/dia
- [ ] Proxy no servidor para esconder a chave e partilhar a cache entre visitantes

## Fase 4 — Tempo (filtros que funcionam em conjunto)

Base comum: hoje o pipeline descarta os horários. Estas fases precisam de os
guardar de forma compacta, por padrão:
- **tempos entre paragens** (minutos desde a primeira paragem, mediana das viagens);
- **partidas** de cada padrão (hora de início de cada viagem) por tipo de dia
  (útil / sábado / domingo-feriado), a partir de `calendar` / `calendar_dates`.
Estimativa: poucos MB no total, carregados por linha, como os traçados.

- [x] **Duração da viagem (intervalo, ex.: 20–50 min)** — em cada linha, desenhar só
  o troço alcançável dentro do intervalo a partir da paragem onde se apanha;
  o resto da linha fica esbatido ou desaparece. As linhas sem nenhum troço dentro do intervalo saem da lista.
- [x] **Horário (intervalo, ex.: chegar entre 8:00 e 9:00, ou sair entre…)** — duas
  direções: *sair* do ponto nesse intervalo ou *chegar* ao ponto nesse intervalo.
  Conta só as viagens que passam nas paragens do raio dentro do intervalo; mostra a
  frequência (ex.: "a cada 12 min") e esconde linhas sem serviço nesse período.
- [x] Os dois filtros combinam: "saindo entre 8:00 e 8:30, até onde chego em 20–50 min".
- [x] Escolha do dia (útil / sábado / domingo)
- [ ] Data concreta (feriados)
- [x] Tempos por viagem: perfis de tempo por padrão (viagens a ≤ 2 min agrupadas), também nos semidiretos

## Fase 5 — Profundidade (transbordos)

- [x] Escolher o número de **níveis** (1 = só linhas diretas; 2 = linhas diretas mais
  as linhas que se apanham onde elas param; …), com limite (ex.: 3).
- [x] Por nível, opção **só metro/comboio** (ex.: nível 2 só com transbordo para metro/comboio).
- [x] Transbordo = paragens a ≤ X m a pé (ajustável, 100–800 m, 300 m por omissão)
- [x] Tempo de caminhada no transbordo (4,8 km/h + 1 min para mudar)
- [ ] Com os filtros da fase 4 isto passa a ser encaminhamento a sério: algoritmo
  tipo **RAPTOR** (rondas = níveis), a correr no browser num Web Worker sobre os
  horários compactos. Sem filtros de tempo basta uma expansão em grafo
  paragem → linha → paragem.
- [x] Visual: linhas mais finas/esbatidas por nível **ou** paragens coloridas por nível (botão); lista agrupada por nível; realce do caminho completo
- [x] Versão sem horários (expansão em grafo, `network.json` por operador)
- [x] Versão com horários (RAPTOR, `dep-<dia>.json`): transbordo que chega mais cedo, combinada com os filtros da fase 4; "chegar" corre sobre a rede invertida no tempo
- [x] Vista de paragens colorida por minutos
- [x] Horários por viagem (cada perfil de tempo é um percurso RAPTOR, só com as paragens servidas)
- [ ] Web Worker, se a rede crescer (hoje ~0,1 s no thread principal)
- Alternativa se o browser não chegar: OpenTripPlanner no servidor (pesado de manter).

## Ideias para depois
- Tempo real da Carris Metropolitana (veículos a circular nas linhas mostradas)
- Isócronas de transporte público (OpenTripPlanner)
- Usar o Daqui como biblioteca noutros projetos

## Fase 6 — Área para viver

Base para outros projetos (ex.: procura de casa): transformar a teia de
transportes numa área.

- [x] Vista **área**: grelha de ~100 m a ≤ X m (200–1000, 500 por omissão) das paragens alcançadas
- [x] Mais escuro = menos tempo porta a porta (com horários) + mais linhas diferentes
- [x] Exportar a área em GeoJSON (retângulos com classe, minutos e n.º de linhas + parâmetros da consulta)
- [ ] Distância a pé pela rede de ruas em vez de linha reta

