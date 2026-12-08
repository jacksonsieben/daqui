# Fontes de dados

Os dados **não** são incluídos no repositório: são descarregados e processados por `pipeline/` (localmente ou no GitHub Actions, todas as segundas-feiras). Cada fonte mantém a sua licença; o Daqui dá a atribuição devida na interface e aqui.

## Transporte público (GTFS)

| Feed | Operador | URL | Traçados | Estado |
|---|---|---|---|---|
| `cm` | Carris Metropolitana (TML) | `https://api.carrismetropolitana.pt/v2/gtfs` | ✅ | ✅ em uso |
| `carris` | Carris (Lisboa cidade) | `https://gateway.carris.pt/gateway/gtfs/api/v2.8/GTFS` | ✅ | ✅ em uso |
| `metro` | Metropolitano de Lisboa | `https://www.metrolisboa.pt/google_transit/googleTransit.zip` | ✅ (simplificados) | ✅ em uso |
| `fertagus` | Fertagus | `https://www.fertagus.pt/GTFSTMLzip/Fertagus_GTFS.zip` | ✅ | ✅ em uso |
| `cp` | CP – Comboios de Portugal | `https://publico.cp.pt/gtfs/gtfs.zip` | ❌ | ✅ em uso (só urbanos de Lisboa) |
| — | Transtejo / Soflusa | não encontrado feed oficial atual | — | ⏳ |

Licenças: **por confirmar** para todos os feeds. Até lá, o Daqui mostra o nome e o site de cada operador como atribuição.

### Notas e correções por feed

As correções estão em `pipeline/daqui_pipeline/__init__.py`.

**Carris Metropolitana** (feed 2026-12-02)
- ZIP de ~62 MB, ~750 MB descomprimido; `stop_times.txt` tem ~620 MB. Tem `pattern_id`, cores e destinos: não precisa de correções.

**Carris**
- Não traz cores → amarelo Carris para todas as linhas.
- Todas as rotas vêm como autocarro (`route_type=3`). Corrigido: linhas `…E` → elétrico; `51E`–`55E` → ascensor/funicular (Glória, Bica, Santa Justa, Graça).
- Sem `trip_headsign` → destino = última paragem da viagem.

**Metro de Lisboa**
- `route_short_name` é "Az", "Am", "Vd", "Vm" → usamos o nome ("Azul", "Amarela"…).
- `routes.txt` tem BOM UTF-8 (tratado).

**Fertagus**
- Completo (padrões, traçados, cores).

**CP**
- Feed nacional → filtrado às linhas de Sintra, Cascais, Azambuja e Sado.
- Sem `shapes.txt` → o traçado é desenhado ligando as estações por ordem (não segue a via).
- Uma rota por par origem–destino; agrupadas por linha. Cores definidas à mão.
- Tipos GTFS estendidos (`109`) normalizados para comboio.

## Mapas e encaminhamento

| Uso | Fonte | Licença |
|---|---|---|
| Mapa base | [OpenFreeMap](https://openfreemap.org) (estilo Positron), dados OpenStreetMap | ODbL — "© OpenStreetMap contributors" |
| Pesquisa de moradas | [Nominatim](https://nominatim.openstreetmap.org) — só ao submeter (os termos proíbem autocomplete), limitada à AML. O Photon (komoot) permitiria autocomplete mas estava a demorar ~30 s | ODbL |
| Isócronas a pé / bicicleta / trotinete / carro | [openrouteservice](https://openrouteservice.org) via `https://api.heigit.org/openrouteservice/v2/isochrones/…` (o antigo `api.openrouteservice.org` foi desligado a 2026-11-24). Chave gratuita, 500 pedidos/dia | dados OSM (ODbL); termos da API ORS |
| Alternativa self-hosted | Valhalla ou OSRM com extrato OSM de Portugal (Geofabrik) | ODbL |

Trotinete elétrica não tem perfil próprio em nenhum motor; usa-se `cycling-electric` como aproximação.

## A fazer

- [ ] Confirmar a licença de cada GTFS e documentar o texto de atribuição exigido.
- [ ] Encontrar um GTFS atual da Transtejo/Soflusa.
- [ ] CP: traçados pela via (OSM `railway=rail`) em vez de linhas retas entre estações.


**CP, Linha de Cascais:** o GTFS só tem viagens até São Pedro do Estoril (Cascais, Estoril e Monte Estoril existem em `stops.txt` mas nenhuma viagem lá passa). O Daqui mostra o que o feed tem.
