// Busca os avisos ativos do INMET e grava alertas.json com os avisos de cada município do RJ.
// Rodado pelo GitHub Actions (Node 20). A estrutura da resposta do INMET não foi confirmada
// quando este script foi escrito: o bloco "diagnostico" do alertas.json mostra o que foi lido.
import fs from "node:fs";

const URL_AVISOS = "https://apiprevmet3.inmet.gov.br/avisos/ativos";
const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const txt = v => Array.isArray(v) ? v.join(",") : (v && typeof v === "object") ? JSON.stringify(v) : String(v ?? "");
const dataBR = d => d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
const somaDias = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); return dataBR(new Date(Date.UTC(y, m - 1, d + n, 12))); };
const dia = v => {
  const s = String(v ?? "");
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{2})\/(\d{2})\/(\d{4})/); if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
};

// Lista de municípios lida do próprio index.html (fonte única)
const html = fs.readFileSync("index.html", "utf8");
const mm = html.match(/const MUN=`([^`]+)`/);
if (!mm) throw new Error("Lista MUN não encontrada no index.html");
const NOMES = mm[1].split(";").map(s => s.split(",")[0]);
const POR_NORM = new Map(NOMES.map(n => [norm(n), n]));

const resp = await fetch(URL_AVISOS, { signal: AbortSignal.timeout(30000), headers: { "User-Agent": "boletim-risco-climatico" } });
if (!resp.ok) throw new Error("INMET respondeu HTTP " + resp.status);
const j = await resp.json();

// Reúne os avisos em uma lista única, guardando o "balde" (hoje/futuro) de origem
const brutos = [];
if (Array.isArray(j)) j.forEach(a => brutos.push({ a, bucket: "hoje" }));
else for (const [k, v] of Object.entries(j)) if (Array.isArray(v)) v.forEach(a => brutos.push({ a, bucket: norm(k) }));

const RELEVANTE = /calor|chuva|vento|tempest|ressaca|umidade|inunda|alag|deslizam|ciclone|granizo|tormenta/;
const hoje = dataBR(new Date());
const municipios = {};
let semSeveridade = 0, semMunicipio = 0;

for (const { a, bucket } of brutos) {
  if (!a || typeof a !== "object") continue;
  const chaves = Object.keys(a);
  const ch = re => chaves.filter(k => re.test(norm(k)));

  // Filtro de estado (quando existir campo de UF/estado)
  const kUF = ch(/^(uf|estado)/);
  if (kUF.length) {
    const t = norm(kUF.map(k => txt(a[k])).join(" "));
    if (!/\brj\b/.test(t) && !t.includes("rio de janeiro")) continue;
  }

  // Municípios citados
  const kMun = ch(/munic|cidade/);
  const nomes = new Set();
  kMun.forEach(k => txt(a[k]).replace(/[\[\]"]/g, "").split(/[,;|\n]+/).forEach(x => nomes.add(norm(x))));
  const alvo = [...nomes].filter(n => POR_NORM.has(n)).map(n => POR_NORM.get(n));
  if (!alvo.length) { semMunicipio++; continue; }

  // Severidade
  const kSev = ch(/severidade|^cor|nivel|grau|risco/);
  const kDesc = ch(/descricao|fenomeno|evento|titulo|aviso/);
  const ts = norm(kSev.map(k => txt(a[k])).join(" ") + " " + kDesc.map(k => txt(a[k])).join(" "));
  const sev = /grande perigo|vermelh/.test(ts) ? "vermelho" : /potencial|amarel/.test(ts) ? "amarelo" : /perigo|laranj/.test(ts) ? "laranja" : null;
  if (!sev) { semSeveridade++; continue; }

  const titulo = (kDesc.map(k => txt(a[k]).trim()).find(Boolean) || "Aviso meteorológico").slice(0, 140);
  if (kDesc.length && !RELEVANTE.test(norm(titulo))) continue;

  // Datas (com alternativa pelo balde hoje/futuro)
  let inicio = dia(a[ch(/inicio|^ini|start/)[0]]), fim = dia(a[ch(/^fim|final|termin|^end/)[0]]);
  if (!inicio) { inicio = bucket === "hoje" ? hoje : somaDias(hoje, 1); }
  if (!fim) { fim = bucket === "hoje" ? hoje : somaDias(hoje, 5); }

  for (const nome of alvo) {
    const lista = (municipios[nome] ||= []);
    if (!lista.some(x => x.sev === sev && x.titulo === titulo && x.inicio === inicio)) lista.push({ sev, titulo, inicio, fim });
  }
}

const saida = {
  atualizado: new Date().toISOString(),
  fonte: "INMET (avisos ativos)",
  municipios,
  diagnostico: {
    estrutura: Array.isArray(j) ? "lista" : Object.keys(j),
    total_avisos: brutos.length,
    campos_do_primeiro: brutos[0] ? Object.keys(brutos[0].a) : [],
    ignorados_sem_municipio_do_rj: semMunicipio,
    ignorados_sem_severidade: semSeveridade
  }
};
fs.writeFileSync("alertas.json", JSON.stringify(saida, null, 1));
console.log("Avisos lidos:", brutos.length, "| municípios com aviso:", Object.keys(municipios).length);
