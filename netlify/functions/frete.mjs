/* Frete por distância: recebe o CEP do cliente e devolve o endereço e os km de carro
   a partir da nossa sede. O preço é calculado no site (bloco FRETE do index.html).

   Serviços gratuitos e sem chave: ViaCEP/BrasilAPI (endereço), AwesomeAPI, BrasilAPI e
   OpenStreetMap (localização) e OSRM (distância pelas ruas).

   Por que vários serviços: a localização de um CEP às vezes vem errada, principalmente em
   ruas e estradas longas (ex.: Via Raposo Tavares tem um CEP só para quilômetros de pista).
   Por isso a função junta os pontos de todos os serviços e fica com o que está dentro do
   bairro informado pelo CEP. Se nenhum bater com o bairro, usa o centro do bairro.

   Sede (ponto de saída):
   - ORIGEM_COORD: latitude e longitude exatas da sede (do Google Maps). É o mais preciso.
   - Se ficar null, a sede é localizada pelo CEP de ORIGEM_CEP, do mesmo jeito que o cliente.
   As variáveis ORIGEM_LAT / ORIGEM_LNG ou ORIGEM_CEP no Netlify, se existirem, têm prioridade.

   Diagnóstico: /api/frete?cep=00000000&debug=1 mostra todos os pontos encontrados. */
const ORIGEM_CEP = "06753390";
const ORIGEM_COORD = { lat: -23.600, lng: -46.758 }; // sede (Google Maps, arredondado a ~100 m)

const UA = { "User-Agent": "SAROM-site/1.1 (sarom-aromas.netlify.app)", "Accept-Language": "pt-BR" };
const BAIRRO_RAIO_KM = 2.5;   // ponto a até 2,5 km do centro do bairro conta como "dentro do bairro"
const CONSENSO_KM = 1.5;      // dois serviços a até 1,5 km um do outro "concordam"

const json = (corpo, status = 200, cache = true) => new Response(JSON.stringify(corpo), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": status === 200 && cache ? "public, max-age=3600" : "no-store" }
});

async function buscar(url, ms = 4500) {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const ponto = (lat, lng, fonte) => {
  lat = parseFloat(lat); lng = parseFloat(lng);
  // só aceita pontos no Brasil (evita 0,0 e coordenadas trocadas)
  return Number.isFinite(lat) && Number.isFinite(lng) && lat < 6 && lat > -34 && lng < -34 && lng > -74 ? { lat, lng, fonte } : null;
};

function km(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function endereco(cep) {
  const d = await buscar(`https://viacep.com.br/ws/${cep}/json/`);
  if (d && !d.erro) return { rua: d.logradouro || "", bairro: d.bairro || "", cidade: d.localidade || "", uf: d.uf || "" };
  const b = await buscar(`https://brasilapi.com.br/api/cep/v2/${cep}`);
  if (b && b.city) return { rua: b.street || "", bairro: b.neighborhood || "", cidade: b.city, uf: b.state || "" };
  return null;
}

const nominatim = params => buscar(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ countrycodes: "br", format: "json", ...params })}`, 3000);

async function candidatos(cep, end) {
  const lista = [];
  const [a, b] = await Promise.all([
    buscar(`https://cep.awesomeapi.com.br/json/${cep}`),
    buscar(`https://brasilapi.com.br/api/cep/v2/${cep}`)
  ]);
  if (a) lista.push(ponto(a.lat, a.lng, "awesomeapi"));
  const c = b && b.location && b.location.coordinates;
  if (c) lista.push(ponto(c.latitude, c.longitude, "brasilapi"));

  // OpenStreetMap: centro do bairro e todos os trechos da rua (uma consulta por vez, como pede o serviço)
  let bairro = null;
  if (end.bairro) {
    const n = await nominatim({ q: `${end.bairro}, ${end.cidade}, ${end.uf}`, limit: "1" });
    bairro = n && n[0] ? ponto(n[0].lat, n[0].lon, "osm-bairro") : null;
  }
  if (end.rua) {
    const n = await nominatim({ street: end.rua, city: end.cidade, state: end.uf, limit: "10" });
    (n || []).forEach(r => lista.push(ponto(r.lat, r.lon, "osm-rua")));
  }
  return { lista: lista.filter(Boolean), bairro };
}

function escolher({ lista, bairro }) {
  // centro do bairro muito longe de todos os outros pontos = provável bairro com mesmo nome em outro lugar
  if (bairro && lista.length && Math.min(...lista.map(p => km(p, bairro))) > 25) bairro = null;
  if (bairro) {
    // o ponto mais perto do centro do bairro, se estiver dentro do bairro; senão, o próprio centro do bairro
    const perto = lista.map(p => ({ p, d: km(p, bairro) })).sort((x, y) => x.d - y.d)[0];
    return perto && perto.d <= BAIRRO_RAIO_KM ? perto.p : bairro;
  }
  // sem bairro: o ponto com que mais serviços concordam (empate: ordem da lista)
  let melhor = null, votos = -1;
  for (const p of lista) {
    const v = lista.filter(q => q !== p && km(p, q) <= CONSENSO_KM).length;
    if (v > votos) { melhor = p; votos = v; }
  }
  return melhor;
}

async function localizar(cep, end) {
  const c = await candidatos(cep, end);
  return { escolhido: escolher(c), ...c };
}

async function rota(a, b) {
  const r = await buscar(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`, 4500);
  const m = r && r.routes && r.routes[0] && r.routes[0].distance;
  return Number.isFinite(m) ? { km: m / 1000, aprox: false } : { km: km(a, b) * 1.35, aprox: true };
}

let origemCache = null;
async function origem() {
  const lat = process.env.ORIGEM_LAT, lng = process.env.ORIGEM_LNG;
  const fixo = lat && lng ? ponto(lat, lng, "env") : ORIGEM_COORD ? ponto(ORIGEM_COORD.lat, ORIGEM_COORD.lng, "fixo") : null;
  if (fixo) return { escolhido: fixo };
  if (origemCache) return origemCache;
  const cep = (process.env.ORIGEM_CEP || ORIGEM_CEP).replace(/\D/g, "");
  const end = await endereco(cep);
  if (!end) return { escolhido: null };
  const o = await localizar(cep, end);
  if (o.escolhido) origemCache = o;
  return o;
}

export default async (req) => {
  const url = new URL(req.url);
  const cep = (url.searchParams.get("cep") || "").replace(/\D/g, "");
  const debug = url.searchParams.has("debug");
  if (cep.length !== 8) return json({ erro: "Digite um CEP com 8 números." }, 400);

  const end = await endereco(cep);
  if (!end) return json({ erro: "Não achamos esse CEP. Confira os números." }, 404);
  const [dest, orig] = await Promise.all([localizar(cep, end), origem()]);
  if (!dest.escolhido || !orig.escolhido) return json({ ...end, cep, erro: "Não conseguimos calcular a distância agora.", ...(debug ? { dest, orig } : {}) }, 502);

  const r = await rota(orig.escolhido, dest.escolhido);
  const corpo = { ...end, cep, km: Math.round(r.km * 10) / 10, aprox: r.aprox };
  if (debug) Object.assign(corpo, { linhaRetaKm: Math.round(km(orig.escolhido, dest.escolhido) * 10) / 10, dest, orig });
  return json(corpo, 200, !debug);
};

export const config = { path: "/api/frete" };
