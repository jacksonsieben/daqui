# Fontes de dados

Os dados **não** são incluídos no repositório: são descarregados e processados localmente por scripts. Cada fonte mantém a sua licença; o Daqui dá a atribuição devida na interface e aqui.

## Transporte público (GTFS)

| Operador | Fonte | Shapes | Tempo real | Licença | Estado |
|---|---|---|---|---|---|
| Carris Metropolitana | `https://api.carrismetropolitana.pt/v2/gtfs` (publicado por TML – Transportes Metropolitanos de Lisboa) | ✅ | ✅ API v2 | a confirmar | ✅ testado 2026-12-08 |
| Carris (Lisboa cidade) | Gateway Carris (`gateway.carris.pt`) | ? | ? | a confirmar | ⏳ por testar |
| Metro de Lisboa | GTFS público | ? | — | a confirmar | ⏳ por testar |
| CP – Comboios de Portugal | GTFS público | ? | — | a confirmar | ⏳ por testar |
| Fertagus | GTFS público | ? | — | a confirmar | ⏳ por testar |
| Transtejo / Soflusa | GTFS público | ? | — | a confirmar | ⏳ por testar |

### Notas — Carris Metropolitana (feed 2026-12-02)

- ZIP de ~62 MB, ~750 MB descomprimido.
- `stop_times.txt` tem ~620 MB → tem de ser pré-processado (só precisamos de saber *que linhas param em que paragens*, não os horários).
- `shapes.txt` ~92 MB → simplificar geometria (ex.: Douglas-Peucker) e deduplicar por padrão de linha.
- 4 `agency_id` (uma por área/concessão), todas "Carris Metropolitana".
- Contacto do feed: `feed_info.txt` → TML.

## Mapas e encaminhamento

| Uso | Fonte | Licença |
|---|---|---|
| Mapa base | OpenStreetMap (via tiles OpenFreeMap / MapTiler / outro) | ODbL — "© OpenStreetMap contributors" |
| Isócronas carro / bicicleta / bicicleta elétrica | [OpenRouteService](https://openrouteservice.org) (chave gratuita) | dados OSM (ODbL); termos da API ORS |
| Alternativa self-hosted | Valhalla ou OSRM com extrato OSM de Portugal (Geofabrik) | ODbL |

Trotinete elétrica não tem perfil próprio em nenhum motor; usa-se `cycling-electric` como aproximação.

## A fazer

- [ ] Confirmar a licença de cada GTFS e documentar aqui o texto de atribuição exigido.
- [ ] Testar os URLs de Carris, Metro, CP, Fertagus e Transtejo.
