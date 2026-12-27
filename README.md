# Daqui

> **Daqui, para onde vou?**
> Escolhe um ponto em Lisboa, define um raio e vê no mapa todas as linhas de transporte público que passam por ali — com o percurso completo de cada uma — e até onde chegas de carro, bicicleta ou trotinete.

**Ao vivo em https://daqui.jacksonsieben.com** · em desenvolvimento ativo
Transporte público: Carris Metropolitana, Carris, Metro, Fertagus e CP. Alcance a pé, de bicicleta, trotinete e carro (isócronas).

![Daqui: um ponto em Lisboa com raio de 500 m, as 21 linhas que lá passam e o traçado completo de cada uma](docs/img/screenshot.png)

> **In English:** pick a point in Lisbon and a radius, and Daqui shows the stops
> inside it, every public transport line that serves them drawn along its full
> route, and how far you get in 10, 20 or 30 minutes on foot, by bike or by car.
> You can filter by day, time window and trip length, and follow transfers.
> Built from the official GTFS feeds of Carris Metropolitana, Carris, Metro,
> Fertagus and CP; runs as a static site with MapLibre. Lisbon metropolitan area only.

## A ideia

1. Pesquisas uma morada ou clicas num ponto do mapa.
2. Escolhes um raio: 200 m, 500 m, 1 km…
3. O Daqui mostra:
   - **Transporte público** — as paragens dentro do raio, as linhas que lá passam e o **traçado inteiro** de cada linha pelas ruas, mesmo que comece a 20 km dali.
   - **Carro / bicicleta / trotinete** — isócronas: a área alcançável em 10, 20, 30 minutos.

Não é um planeador de viagens de A para B (para isso há o Google, Moovit, Citymapper). É uma ferramenta para **explorar o que está ligado a um sítio**.

## Âmbito

Por agora, apenas:

- **Lisboa** (cidade)
- **Área Metropolitana de Lisboa**: Carris Metropolitana, Fertagus e os comboios urbanos da CP

## Como funciona

```
GTFS oficiais ──► pré-processamento ──► GeoJSON compacto ──► mapa no browser
(Carris Metropolitana,  (paragens, linhas,      (por operador)       (MapLibre)
 Carris, Metro, CP…)     shapes simplificados)
                                                                         ▲
OpenRouteService (isócronas carro/bicicleta) ────────────────────────────┘
```

- `stops.txt` → paragens dentro do raio
- `stop_times.txt` + `trips.txt` → que linhas servem essas paragens
- `shapes.txt` → o traçado real de cada linha

Ver [docs/ROADMAP.md](docs/ROADMAP.md) para as fases e [DATA_SOURCES.md](DATA_SOURCES.md) para as fontes de dados.

## Desenvolvimento

Requisitos: [uv](https://docs.astral.sh/uv/) (Python ≥ 3.11) e Node ≥ 20.

```sh
# 1. dados: descarrega os GTFS (~110 MB) e gera web/public/data/ (~5 MB)
cd pipeline
uv run daqui-fetch
uv run daqui-build

# 2. frontend
cd ../web
cp .env.example .env.local   # opcional: chave openrouteservice para o "Alcance"
npm install
npm run dev        # http://localhost:5173
```

O URL guarda o estado: `#lat,lon,raio&chave=valor…`, por exemplo
`#38.74180,-9.16660,500&s=in&dia=s&h=480-540&dur=10-30` (chegar ao ponto num sábado
entre 8:00 e 9:00, com viagens de 10 a 30 min).

| chave | significado |
|---|---|
| `m` | modos, quando não são todos (`0` elétrico, `1` metro, `2` comboio, `3` autocarro, `7` ascensor) |
| `a` | alcance: `walk`, `bike`, `ebike`, `car` |
| `s` | sentido dos filtros de tempo: `in` (chegar aqui); por omissão sair |
| `dia` | `u` dia útil, `s` sábado, `d` domingo |
| `h` | janela horária em minutos desde as 00:00 (`480-540` = 8:00–9:00) |
| `dur` | duração da viagem em minutos |
| `n` | níveis de transbordo: `2` ou `3` (1 = só diretas) |
| `w` | metros a pé num transbordo (por omissão 300) |
| `r` | níveis só com metro/comboio, ex.: `23` |
| `v` | `p` = ver paragens alcançadas, `a` = ver área (por omissão, linhas) |
| `c` | vista área: metros entre casa e a paragem (por omissão 500) |

No GitHub Actions a chave do alcance vem do secret `ORS_API_KEY`; sem ele, o site publica-se sem a secção "Alcance".

Para acrescentar um operador, junta-o a `FEEDS` em `pipeline/daqui_pipeline/__init__.py` (com as correções que o GTFS precisar) e corre `daqui-fetch <id>` + `daqui-build`.

### Estrutura

```
pipeline/   Python + DuckDB: GTFS → index.json + shapes/<linha>.json
web/        TypeScript + Vite + MapLibre GL, site estático
data/raw/   GTFS descarregados (ignorado pelo git)
```

O GitHub Actions volta a gerar os dados e publica no GitHub Pages a cada push e todas as segundas-feiras.

## Licença

Código sob [GNU AGPL-3.0](LICENSE): podes usar, estudar, modificar e partilhar. Se distribuíres ou disponibilizares uma versão modificada (incluindo como serviço online), tens de publicar o código-fonte sob a mesma licença.

Os dados de transportes e mapas pertencem às respetivas entidades e têm licenças próprias — ver [DATA_SOURCES.md](DATA_SOURCES.md).
