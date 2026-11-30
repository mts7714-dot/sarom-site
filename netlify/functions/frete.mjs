/* Frete por distância: recebe o CEP do cliente e devolve o endereço e os km de carro
   a partir do CEP de saída da loja. O preço é calculado no site (bloco FRETE do index.html).
   Serviços gratuitos e sem chave: ViaCEP (endereço), AwesomeAPI / BrasilAPI / OpenStreetMap
   (localização do CEP) e OSRM (distância pelas ruas).
   CEP de saída: variável ORIGEM_CEP no Netlify (Project configuration > Environment variables)
   ou, se ela não existir, o valor abaixo. */
const ORIGEM_PADRAO = "01310100";
const UA = { "User-Agent": "SAROM-site/1.0 (sarom-aromas.netlify.app)" };

const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": status === 200 ? "public, max-age=86400" : "no-store" }
});

async function buscar(url, ms = 6000) {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function endereco(cep) {
  const d = await buscar(`https://viacep.com.br/ws/${cep}/json/`);
  if (d && !d.erro) return { rua: d.logradouro || "", bairro: d.bairro || "", cidade: d.localidade || "", uf: d.uf || "" };
  const b = await buscar(`https://brasilapi.com.br/api/cep/v2/${cep}`);
  if (b && b.city) return { rua: b.street || "", bairro: b.neighborhood || "", cidade: b.city, uf: b.state || "" };
  return null;
}

const ok = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 ? { lat, lng } : null;

async function localizar(cep, end) {
  const a = await buscar(`https://cep.awesomeapi.com.br/json/${cep}`);
  let p = a && ok(parseFloat(a.lat), parseFloat(a.lng));
  if (p) return p;
  const b = await buscar(`https://brasilapi.com.br/api/cep/v2/${cep}`);
  const c = b && b.location && b.location.coordinates;
  p = c && ok(parseFloat(c.latitude), parseFloat(c.longitude));
  if (p) return p;
  if (end) {
    const q = new URLSearchParams({ street: end.rua, city: end.cidade, state: end.uf, country: "Brasil", format: "json", limit: "1" });
    const n = await buscar(`https://nominatim.openstreetmap.org/search?${q}`);
    p = n && n[0] && ok(parseFloat(n[0].lat), parseFloat(n[0].lon));
    if (p) return p;
  }
  return null;
}

function linhaReta(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function rota(a, b) {
  const r = await buscar(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`, 7000);
  const m = r && r.routes && r.routes[0] && r.routes[0].distance;
  return Number.isFinite(m) ? { km: m / 1000, aprox: false } : { km: linhaReta(a, b) * 1.35, aprox: true };
}

let origemCache = null;

export default async (req) => {
  const cep = (new URL(req.url).searchParams.get("cep") || "").replace(/\D/g, "");
  if (cep.length !== 8) return json({ erro: "Digite um CEP com 8 números." }, 400);
  const origemCep = (process.env.ORIGEM_CEP || ORIGEM_PADRAO).replace(/\D/g, "");

  const end = await endereco(cep);
  if (!end) return json({ erro: "Não achamos esse CEP. Confira os números." }, 404);
  const [dest, orig] = await Promise.all([
    localizar(cep, end),
    origemCache ? origemCache : localizar(origemCep, null)
  ]);
  if (orig) origemCache = orig;
  if (!dest || !orig) return json({ ...end, cep, erro: "Não conseguimos calcular a distância agora." }, 502);

  const { km, aprox } = await rota(orig, dest);
  return json({ ...end, cep, km: Math.round(km * 10) / 10, aprox });
};

export const config = { path: "/api/frete" };
