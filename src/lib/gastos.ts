import type { Ctx } from "@/lib/context";
import type { Account, Category, Transaction } from "@/lib/data";
import { normalizeMerchant } from "@/lib/categorize";
import { loadTransactions } from "@/lib/data";
import { toCashView } from "@/lib/cash-flow";

/**
 * Análise de gastos por período (data de cada compra/lançamento).
 * Faturas entram abertas nas compras; pagamentos de fatura e transferências ficam de fora.
 */

export type Preset = "mes" | "mes-anterior" | "trimestre" | "semestre" | "ano" | "12m" | "personalizado";
export const PRESETS: [Preset, string][] = [
  ["mes", "Este mês"], ["mes-anterior", "Mês anterior"], ["trimestre", "Últimos 3 meses"], ["semestre", "Últimos 6 meses"],
  ["ano", "Este ano"], ["12m", "Últimos 12 meses"], ["personalizado", "Personalizado"],
];
export type Tipo = "despesa" | "receita" | "investimento";

export interface Filtro {
  preset: Preset; de: string; ate: string; label: string;
  escopo: "pessoal" | "pj"; tipo: Tipo; origem: "" | "conta" | "cartao"; conta: string; quem: string; q: string;
  grupos: string[]; cats: string[];
  /** caixa: mês em que o dinheiro saiu (fatura pelo pagamento), igual a Lançamentos, Fluxo e Visão geral. compra: data de cada compra. */
  criterio: "caixa" | "compra";
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
export const mesLabel = (ym: string) => `${MESES[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}`;
export const dataBR = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

/** Lê os parâmetros da URL (strings ou listas) e monta o filtro com as datas do período. */
export function lerFiltro(sp: Record<string, string | string[] | undefined>, hoje = new Date()): Filtro {
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? ""; };
  const many = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v : v ? v.split(",") : []).filter(Boolean); };
  const y = hoje.getUTCFullYear(), m = hoje.getUTCMonth();
  const first = (yy: number, mm: number) => iso(new Date(Date.UTC(yy, mm, 1)));
  const last = (yy: number, mm: number) => iso(new Date(Date.UTC(yy, mm + 1, 0)));
  let preset = (PRESETS.some(([p]) => p === one("periodo")) ? one("periodo") : "mes") as Preset;
  let de = "", ate = "";
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (preset === "personalizado" && valid(one("de")) && valid(one("ate"))) { de = one("de"); ate = one("ate"); if (de > ate) [de, ate] = [ate, de]; }
  else if (preset === "personalizado") preset = "mes";
  if (preset === "mes") { de = first(y, m); ate = last(y, m); }
  if (preset === "mes-anterior") { de = first(y, m - 1); ate = last(y, m - 1); }
  if (preset === "trimestre") { de = first(y, m - 2); ate = last(y, m); }
  if (preset === "semestre") { de = first(y, m - 5); ate = last(y, m); }
  if (preset === "ano") { de = first(y, 0); ate = last(y, 11); }
  if (preset === "12m") { de = first(y, m - 11); ate = last(y, m); }
  const label = preset === "personalizado" ? `${dataBR(de)} a ${dataBR(ate)}` : `${PRESETS.find(([p]) => p === preset)![1]} (${dataBR(de)} a ${dataBR(ate)})`;
  const tipo = (["despesa", "receita", "investimento"].includes(one("tipo")) ? one("tipo") : "despesa") as Tipo;
  const origem = (["conta", "cartao"].includes(one("origem")) ? one("origem") : "") as Filtro["origem"];
  return { preset, de, ate, label, escopo: one("escopo") === "pj" ? "pj" : "pessoal", criterio: one("criterio") === "compra" ? "compra" : "caixa", tipo, origem, conta: one("conta"), quem: one("quem"), q: one("q").trim(), grupos: many("grupo"), cats: many("cat") };
}

/** Query string do filtro (para links, PDF e paginação). */
export function filtroQS(f: Filtro, extra: Record<string, string> = {}) {
  const u = new URLSearchParams();
  u.set("periodo", f.preset);
  if (f.preset === "personalizado") { u.set("de", f.de); u.set("ate", f.ate); }
  if (f.escopo !== "pessoal") u.set("escopo", f.escopo);
  if (f.criterio === "compra") u.set("criterio", "compra");
  if (f.tipo !== "despesa") u.set("tipo", f.tipo);
  if (f.origem) u.set("origem", f.origem);
  if (f.conta) u.set("conta", f.conta);
  if (f.quem) u.set("quem", f.quem);
  if (f.q) u.set("q", f.q);
  for (const g of f.grupos) u.append("grupo", g);
  for (const c of f.cats) u.append("cat", c);
  for (const [k, v] of Object.entries(extra)) u.set(k, v);
  return u.toString();
}

export interface Item { id: string; date: string; mes: string; original: number | null; description: string; amount: number; cat: Category | null; grp: string; catName: string; fora: boolean; account: string | null; cartao: boolean; merchant: string; member: string | null }
export interface CatTot { id: string; name: string; grp: string; total: number; n: number; prev: number; planned: number; fora: boolean; color?: string | null }
export interface GrpTot { grp: string; total: number; n: number; prev: number; planned: number; cats: CatTot[]; color?: string | null }
export interface Estab { key: string; nome: string; total: number; n: number; grp: string; catName: string; meses: number }
export interface Recorrente { key: string; nome: string; catName: string; grp: string; meses: number; media: number; ultimo: string; anual: number; assinatura: boolean }
export interface Atencao { titulo: string; detalhe: string; nivel: "alta" | "media" }
export interface Analise {
  filtro: Filtro; itens: Item[]; txs: Transaction[]; lista: Transaction[]; total: number; totalFora: number; totalPrev: number; meses: number;
  grupos: GrpTot[]; porMes: { mes: string; total: number }[]; estab: Estab[]; recorrentes: Recorrente[]; atencao: Atencao[];
  prevDe: string; prevAte: string;
}

const SUB = /(netflix|spotify|amazon ?prime|prime video|disney|hbo|max\b|globoplay|deezer|youtube|apple\.com|icloud|google|microsoft|office|adobe|canva|chatgpt|openai|anthropic|claude|dropbox|uber ?one|ifood ?club|rappi ?pro|smart ?fit|gympass|wellhub|academia|assinatura|mensalidade|clube|paramount|telecine|crunchyroll|kindle|audible|linkedin|notion|zoom|life360|sem parar|veloe|conectcar)/i;

async function loadByDate(ctx: Ctx, f: { de: string; ate: string; escopo: string }) {
  const all: Transaction[] = [];
  for (let from = 0; ; from += 1000) {
    let q = ctx.supabase.from("transactions").select("*").eq("household_id", ctx.household.id).eq("scope", f.escopo).gte("date", f.de).lte("date", f.ate);
    if (ctx.viewer.txScope === "proprios" && ctx.viewer.role !== "dono" && ctx.viewer.role !== "admin") q = q.eq("member_user_id", ctx.viewer.userId);
    const { data, error } = await q.order("date", { ascending: false }).range(from, from + 999);
    if (error) throw new Error(error.message);
    all.push(...((data ?? []) as Transaction[]));
    if (!data || data.length < 1000) break;
  }
  return all;
}

const shiftMonths = (d: string, n: number) => { const x = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1 + n, 1)); return iso(x); };
const shiftDays = (d: string, n: number) => iso(new Date(Date.parse(d + "T12:00:00Z") + n * 86400000));
const monthsBetween = (de: string, ate: string) => {
  const out: string[] = [];
  let y = Number(de.slice(0, 4)), m = Number(de.slice(5, 7));
  const ey = Number(ate.slice(0, 4)), em = Number(ate.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
};
const nomeEstab = (s: string) => s.replace(/\s+/g, " ").replace(/\b(\d{2}\/\d{2})\b.*$/, "").trim().slice(0, 48);

export async function analisarGastos(ctx: Ctx, f: Filtro, cats: Category[], accounts: Account[], members: { user_id: string; display_name: string }[]): Promise<Analise> {
  const byId = new Map(cats.map((c) => [c.id, c] as [string, Category]));
  const cardIds = new Set(accounts.filter((a) => a.type === "cartao").map((a) => a.id));
  const accName = new Map(accounts.map((a) => [a.id, a.name] as [string, string]));
  const memName = new Map(members.map((m) => [m.user_id, m.display_name] as [string, string]));
  const dias = Math.round((Date.parse(f.ate) - Date.parse(f.de)) / 86400000) + 1;
  const prevAte = shiftDays(f.de, -1), prevDe = shiftDays(f.de, -dias);
  // Recorrências: olha pelo menos 6 meses para trás
  const recDe = [f.de, shiftDays(f.ate, -183)].sort()[0];
  // Critério caixa: cada fatura entra inteira (valor cheio de cada compra) no mês em que foi paga;
  // se foi paga em partes, no mês em que a maior parte foi paga. Conta corrente pelo mês do lançamento.
  const porCaixa = async (de: string, ate: string) => {
    const cycles = monthsBetween(de, ate);
    const wide = monthsBetween(shiftMonths(de, -2), shiftMonths(ate, 2));
    const raw = await loadTransactions(ctx, { scope: f.escopo, cycles: wide });
    await toCashView(ctx, raw, cats, wide); // liga pagamentos antecipados à fatura correspondente
    const isPay = (t: Transaction) => (t.category_id ? byId.get(t.category_id)?.name === "Pagamento de fatura" : false);
    const pagos = new Map<string, Map<string, number>>();
    for (const t of raw as (Transaction & { reconciled_batch_id?: string | null })[]) {
      if (t.source !== "extrato" || !isPay(t) || !t.reconciled_batch_id) continue;
      const m = pagos.get(t.reconciled_batch_id) ?? new Map<string, number>();
      m.set(t.cycle, (m.get(t.cycle) ?? 0) + Math.abs(Number(t.amount)));
      pagos.set(t.reconciled_batch_id, m);
    }
    const mesDaFatura = new Map<string, string>();
    for (const [b, m] of pagos) mesDaFatura.set(b, [...m.entries()].sort((x, y) => y[1] - x[1])[0][0]);
    const faturasNoPeriodo = [...mesDaFatura.entries()].filter(([, c]) => cycles.includes(c)).map(([b]) => b);
    const cashCycles = new Set(raw.filter((t) => t.source === "extrato").map((t) => t.cycle));
    const out: Transaction[] = [];
    for (const t of raw) {
      if (!cycles.includes(t.cycle)) continue;
      const cartao = t.source === "fatura" || (t.account_id ? cardIds.has(t.account_id) : false);
      if (cartao) { if (!cashCycles.has(t.cycle) && !(t.import_batch_id && mesDaFatura.has(t.import_batch_id))) out.push(t); continue; } // mês sem extrato: pela fatura do mês
      out.push(t);
    }
    for (let k = 0; k < faturasNoPeriodo.length; k += 100) {
      const ids = faturasNoPeriodo.slice(k, k + 100);
      const { data } = await ctx.supabase.from("transactions").select("*").eq("household_id", ctx.household.id).eq("scope", f.escopo).in("import_batch_id", ids);
      for (const i of (data ?? []) as Transaction[]) out.push({ ...i, cycle: mesDaFatura.get(i.import_batch_id!)! });
    }
    return out;
  };
  const load = (de: string, ate: string) => (f.criterio === "caixa" ? porCaixa(de, ate) : loadByDate(ctx, { ...f, de, ate }));
  const prevMeses = monthsBetween(f.de, f.ate).length;
  const pDe = f.criterio === "caixa" ? shiftMonths(f.de, -prevMeses) : prevDe;
  const pAte = f.criterio === "caixa" ? shiftDays(f.de, -1) : prevAte;
  const [cur, prev, rec, bud] = await Promise.all([
    load(f.de, f.ate), load(pDe, pAte),
    recDe < f.de ? loadByDate(ctx, { ...f, de: recDe, ate: shiftDays(f.de, -1) }) : Promise.resolve([] as Transaction[]),
    ctx.supabase.from("budgets").select("category_id, planned, cycle").eq("household_id", ctx.household.id).in("cycle", monthsBetween(f.de, f.ate)),
  ]);

  const isCard = (t: Transaction) => (t.account_id ? cardIds.has(t.account_id) : false) || t.source === "fatura";
  const kindOf = (t: Transaction) => (t.category_id ? byId.get(t.category_id)?.kind : undefined) ?? t.kind;
  const ok = (t: Transaction, comFiltro: boolean) => {
    const c = t.category_id ? byId.get(t.category_id) : undefined;
    if (kindOf(t) !== f.tipo) return false;
    if (c && c.name === "Pagamento de fatura") return false;
    if (!comFiltro) return true;
    if (f.origem === "conta" && isCard(t)) return false;
    if (f.origem === "cartao" && !isCard(t)) return false;
    if (f.conta && t.account_id !== f.conta) return false;
    if (f.quem && t.member_user_id !== f.quem) return false;
    const grp = c?.grp ?? "A classificar";
    if (f.grupos.length && !f.grupos.includes(grp)) return false;
    if (f.cats.length && !(t.category_id && f.cats.includes(t.category_id))) return false;
    if (f.q && !t.description.toLowerCase().includes(f.q.toLowerCase())) return false;
    return true;
  };
  // Valor como gasto: receitas e investimentos pelo valor absoluto; despesa com sinal (estornos reduzem)
  const val = (t: Transaction) => {
    const a = Number(t.amount);
    if (f.tipo !== "despesa") return Math.abs(a);
    const flow = (t as Transaction & { flow?: string | null }).flow;
    return t.source === "extrato" && flow ? (flow === "saida" ? Math.abs(a) : -Math.abs(a)) : a;
  };
  const toItem = (t: Transaction): Item => {
    const c = t.category_id ? byId.get(t.category_id) ?? null : null;
    return {
      id: t.id, date: t.date, mes: f.criterio === "caixa" ? t.cycle : t.date.slice(0, 7),
      original: (t as Transaction & { original_amount?: number }).original_amount != null && Math.abs(Number((t as Transaction & { original_amount?: number }).original_amount) - val(t)) > 0.05 ? Number((t as Transaction & { original_amount?: number }).original_amount) : null,
      description: t.description, amount: Math.round(val(t) * 100) / 100, cat: c, grp: c?.grp ?? "A classificar", catName: c?.name ?? "A classificar",
      fora: !!c?.excluded_from_totals, account: t.account_id ? accName.get(t.account_id) ?? null : null, cartao: isCard(t),
      merchant: t.merchant_key || normalizeMerchant(t.description), member: t.member_user_id ? memName.get(t.member_user_id) ?? null : null,
    };
  };
  const txs = cur.filter((t) => ok(t, true)).sort((a, b) => b.date.localeCompare(a.date));
  // Lista editável: no critério caixa, a compra aparece com o id real (parcelas de pagamento somadas)
  const lista: Transaction[] = [];
  const porId = new Map<string, Transaction>();
  for (const t of txs) {
    const id = t.id.includes(":") ? t.id.split(":").pop()! : t.id;
    const ja = porId.get(id);
    if (ja) { ja.amount = Number(ja.amount) + Number(t.amount); continue; }
    const n = { ...t, id } as Transaction; porId.set(id, n); lista.push(n);
  }
  const t2cat = (t: Transaction) => t.category_id;
  const itens = txs.map(toItem);
  const prevItens = prev.filter((t) => ok(t, true)).map(toItem);
  const total = itens.filter((i) => !i.fora).reduce((a, i) => a + i.amount, 0);
  const totalFora = itens.filter((i) => i.fora).reduce((a, i) => a + i.amount, 0);
  const totalPrev = prevItens.filter((i) => !i.fora).reduce((a, i) => a + i.amount, 0);
  const meses = monthsBetween(f.de, f.ate).length;

  // Por setor (grupo) e categoria
  const planned = new Map<string, number>();
  const plannedMes = new Set<string>(); // categoria|mês com orçamento
  for (const b of (bud.data ?? []) as { category_id: string; planned: number; cycle: string }[]) {
    planned.set(b.category_id, (planned.get(b.category_id) ?? 0) + Number(b.planned));
    if (Number(b.planned) > 0) plannedMes.add(`${b.category_id}|${b.cycle}`);
  }
  // Gasto só nos meses que têm orçamento (para comparar com o orçado de forma justa)
  const gastoOrcado = new Map<string, number>();
  for (const i of txs.map((t) => t)) { const k = t2cat(i); if (k && plannedMes.has(`${k}|${i.cycle}`)) gastoOrcado.set(k, (gastoOrcado.get(k) ?? 0) + val(i)); }
  const catMap = new Map<string, CatTot>();
  const keyOf = (i: Item) => i.cat?.id ?? "_sem";
  for (const i of itens) {
    const k = keyOf(i);
    const c = catMap.get(k) ?? { id: k, name: i.catName, grp: i.grp, total: 0, n: 0, prev: 0, planned: planned.get(k) ?? 0, fora: i.fora, color: i.cat?.color };
    c.total += i.amount; c.n++; catMap.set(k, c);
  }
  for (const i of prevItens) { const c = catMap.get(keyOf(i)); if (c) c.prev += i.amount; }
  const grpMap = new Map<string, GrpTot>();
  for (const c of catMap.values()) {
    const g = grpMap.get(c.grp) ?? { grp: c.grp, total: 0, n: 0, prev: 0, planned: 0, cats: [], color: c.color };
    g.total += c.total; g.n += c.n; g.prev += c.prev; g.planned += c.planned; g.cats.push(c); grpMap.set(c.grp, g);
  }
  const grupos = [...grpMap.values()].map((g) => ({ ...g, cats: g.cats.sort((a, b) => b.total - a.total) })).sort((a, b) => b.total - a.total);

  const porMesMap = new Map<string, number>(monthsBetween(f.de, f.ate).map((m) => [m, 0]));
  for (const i of itens) if (!i.fora) porMesMap.set(i.mes, (porMesMap.get(i.mes) ?? 0) + i.amount);
  const porMes = [...porMesMap.entries()].map(([mes, total]) => ({ mes, total }));

  // Estabelecimentos
  const em = new Map<string, Estab & { ms: Set<string> }>();
  for (const i of itens) {
    if (!i.merchant || i.amount <= 0) continue;
    const e = em.get(i.merchant) ?? { key: i.merchant, nome: nomeEstab(i.description), total: 0, n: 0, grp: i.grp, catName: i.catName, meses: 0, ms: new Set<string>() };
    e.total += i.amount; e.n++; e.ms.add(i.date.slice(0, 7)); em.set(i.merchant, e);
  }
  const estab = [...em.values()].map(({ ms, ...e }) => ({ ...e, meses: ms.size })).sort((a, b) => b.total - a.total).slice(0, 20);

  // Recorrências e assinaturas: mesmo estabelecimento em 3+ meses diferentes, valor parecido
  const recAll = [...rec.filter((t) => ok(t, true)).map(toItem), ...itens].map((i) => ({ ...i, amount: i.original ?? i.amount })).filter((i) => i.amount > 0 && f.tipo === "despesa");
  const rm = new Map<string, Item[]>();
  for (const i of recAll) rm.set(i.merchant, [...(rm.get(i.merchant) ?? []), i]);
  const recorrentes: Recorrente[] = [];
  for (const [key, its] of rm) {
    const ms = new Set(its.map((i) => i.date.slice(0, 7)));
    if (ms.size < 3) continue;
    const porMesR = [...ms].map((m) => its.filter((i) => i.date.startsWith(m)).reduce((a, i) => a + i.amount, 0));
    const media = porMesR.reduce((a, v) => a + v, 0) / porMesR.length;
    const desvio = Math.sqrt(porMesR.reduce((a, v) => a + (v - media) ** 2, 0) / porMesR.length);
    const ultimo = its.map((i) => i.date).sort().pop()!;
    const assinatura = SUB.test(its[0].description) || /assinatura|streaming|software|aplicativo/i.test(its[0].catName);
    const fixo = desvio / Math.max(1, media) < 0.12 && its.length <= ms.size + 1;
    if (!assinatura && !fixo && desvio / Math.max(1, media) > 0.6) continue; // gasto frequente mas muito irregular: aparece em estabelecimentos
    if (ultimo < shiftDays(f.ate, -62)) continue; // já não acontece
    recorrentes.push({ key, nome: nomeEstab(its[0].description), catName: its[0].catName, grp: its[0].grp, meses: ms.size, media: Math.round(media * 100) / 100, ultimo, anual: Math.round(media * 12 * 100) / 100, assinatura });
  }
  recorrentes.sort((a, b) => Number(b.assinatura) - Number(a.assinatura) || b.anual - a.anual);

  // Pontos de atenção (regras objetivas; a IA aprofunda)
  const atencao: Atencao[] = [];
  const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (f.tipo === "despesa") {
    const acima = [...catMap.values()].map((c) => ({ c, g: gastoOrcado.get(c.id) ?? 0 })).filter(({ c, g }) => !c.fora && c.planned > 0 && g > c.planned * 1.1 && g - c.planned > 100);
    for (const { c, g } of acima.sort((a, b) => (b.g - b.c.planned) - (a.g - a.c.planned)).slice(0, 4))
      atencao.push({ nivel: g > c.planned * 1.4 ? "alta" : "media", titulo: `${c.name} acima do orçamento`, detalhe: `${brl(g)} gastos para ${brl(c.planned)} orçados nos meses com orçamento (${Math.round((g / c.planned - 1) * 100)}% acima).` });
    for (const c of [...catMap.values()].filter((c) => !c.fora && c.prev > 0 && c.total > c.prev * 1.25 && c.total - c.prev > 200).sort((a, b) => (b.total - b.prev) - (a.total - a.prev)).slice(0, 4))
      if (!atencao.some((a) => a.titulo.startsWith(c.name))) atencao.push({ nivel: c.total > c.prev * 1.6 ? "alta" : "media", titulo: `${c.name} subiu ${Math.round((c.total / c.prev - 1) * 100)}%`, detalhe: `${brl(c.total)} no período, contra ${brl(c.prev)} no período anterior de mesma duração.` });
    for (const e of estab.filter((e) => e.n >= Math.max(6, meses * 4)).slice(0, 3))
      atencao.push({ nivel: "media", titulo: `${e.nome}: ${e.n} compras`, detalhe: `${brl(e.total)} no período, média de ${brl(e.total / e.n)} por compra. Gastos frequentes e pequenos somam muito ao longo do ano.` });
    const subs = recorrentes.filter((r) => r.assinatura);
    if (subs.length >= 3) atencao.push({ nivel: "media", titulo: `${subs.length} assinaturas e cobranças recorrentes`, detalhe: `Somam cerca de ${brl(subs.reduce((a, r) => a + r.media, 0))} por mês (${brl(subs.reduce((a, r) => a + r.anual, 0))} por ano). Vale revisar quais ainda são usadas.` });
    const unc = catMap.get("_sem");
    if (unc && unc.total > total * 0.05) atencao.push({ nivel: "media", titulo: "Gastos sem categoria", detalhe: `${brl(unc.total)} em ${unc.n} lançamentos ainda não classificados. Classificar melhora a leitura do relatório.` });
  }
  return { filtro: f, itens, txs, lista, total, totalFora, totalPrev, meses, grupos, porMes, estab, recorrentes, atencao, prevDe: pDe, prevAte: pAte };
}

/** Resumo em texto para a IA (sem descrições pessoais além dos estabelecimentos). */
export function fatosParaIA(a: Analise) {
  const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const L: string[] = [];
  L.push(`Período: ${a.filtro.label} (${a.meses} ${a.meses === 1 ? "mês" : "meses"}). Tipo: ${a.filtro.tipo}. Critério: ${a.filtro.criterio === "caixa" ? "mês do pagamento (faturas pelo pagamento)" : "data de cada compra"}.`);
  L.push(`Total: ${brl(a.total)} (período anterior de mesma duração: ${brl(a.totalPrev)}). Reembolsáveis/fora do total: ${brl(a.totalFora)}.`);
  L.push("Por setor e categoria (total · nº de lançamentos · período anterior · orçado):");
  for (const g of a.grupos.slice(0, 12)) {
    L.push(`- ${g.grp}: ${brl(g.total)}`);
    for (const c of g.cats.slice(0, 8)) L.push(`  · ${c.name}${c.fora ? " (fora do total)" : ""}: ${brl(c.total)} · ${c.n} · ant. ${brl(c.prev)}${c.planned ? ` · orçado ${brl(c.planned)}` : ""}`);
  }
  L.push("Maiores estabelecimentos (total · compras · meses com compra · categoria):");
  for (const e of a.estab.slice(0, 15)) L.push(`- ${e.nome}: ${brl(e.total)} · ${e.n} · ${e.meses} · ${e.catName}`);
  L.push("Recorrentes/assinaturas (média mensal · meses · custo anual):");
  for (const r of a.recorrentes.slice(0, 20)) L.push(`- ${r.nome} (${r.catName})${r.assinatura ? " [assinatura]" : ""}: ${brl(r.media)} · ${r.meses} · ${brl(r.anual)}/ano`);
  L.push("Evolução mensal: " + a.porMes.map((m) => `${mesLabel(m.mes)} ${brl(m.total)}`).join(", "));
  return L.join("\n");
}

export interface Recomendacoes { resumo: string; atencao: { titulo: string; detalhe: string }[]; revisar: { titulo: string; detalhe: string; economia?: string }[]; dicas: { titulo: string; detalhe: string }[] }
