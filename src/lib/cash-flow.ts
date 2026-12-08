import type { Ctx } from "@/lib/context";
import { type Category, fetchAll, type Transaction } from "@/lib/data";
import { conciliarFatura } from "@/lib/conciliar";

type Tx = Transaction & { flow?: "entrada" | "saida" | null; reconciled_batch_id?: string | null };

export interface CashView {
  /** Lançamentos “de caixa”: extrato do mês, com cada fatura paga aberta nas categorias das compras */
  txs: Transaction[];
  /** Ciclos sem extrato importado: ficam na visão por competência (compras do cartão no mês da fatura) */
  competencia: string[];
  /** Transferências e empréstimos que passaram pela conta (não são renda nem gasto) */
  transfers: { entrou: number; saiu: number };
  /** Faturas pagas no período que foram abertas por categoria / sem detalhe */
  faturas: { abertas: number; semDetalhe: number; valor: number; fora: number };
  /** Contas pagas fora das contas importadas (marcadas como pagas na Agenda ou lançadas à mão, sem conta) */
  foraDoExtrato: number;
  /** Compras do cartão cobertas pelos pagamentos de fatura do período (valor cheio, mês = mês do pagamento) */
  cartao: Transaction[];
  /** Pagamentos de fatura do período que foram abertos nas compras */
  pagamentosAbertos: Set<string>;
  /** Resultado da conciliação das faturas pagas no período */
  conciliacoes: { fatura: string; vencimento: string | null; exata: boolean; pendentes: number; diferencas: { pagamento: string; diferenca: number }[] }[];
}

/**
 * Visão de caixa: o que entrou e saiu da conta corrente em cada ciclo. O pagamento de uma fatura é
 * substituído pelas compras que ele quitou, com o valor cheio de cada compra, como no banco: um pagamento
 * (inclusive antecipado) quita as compras da fatura feitas até a data dele; as compras posteriores ficam
 * para o pagamento seguinte da mesma fatura.
 */
/** `cycles` = ciclos do período exibido (para os totais de transferências/faturas); os demais ciclos carregados seguem o mesmo critério. */
export async function toCashView(ctx: Ctx, txs: Transaction[], cats: Category[], cycles: string[]): Promise<CashView> {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const all = txs as Tx[];
  const cashCycles = new Set(all.filter((t) => t.source === "extrato").map((t) => t.cycle));
  const competencia = cycles.filter((c) => !cashCycles.has(c));
  const semDetalhe = cats.find((c) => c.name === "Fatura de cartão sem detalhe");
  const isFaturaPayment = (t: Tx) => t.category_id ? byId.get(t.category_id)?.name === "Pagamento de fatura" : false;

  // Compras das faturas pagas no período
  const payments = all.filter((t) => cashCycles.has(t.cycle) && t.source === "extrato" && isFaturaPayment(t) && (t.flow ?? "saida") === "saida");
  type B = { id: string; due_date: string; statement_total: number | null; current_total: number | null };
  let bsCache: B[] | null = null;
  const batches = async () => bsCache ??= ((await ctx.supabase.from("import_batches").select("id, due_date, statement_total, current_total")
    .eq("household_id", ctx.household.id).eq("doc_type", "fatura").not("due_date", "is", null)).data ?? []) as B[];
  // Pagamento antecipado (antes do vencimento) ainda sem fatura ligada: liga à fatura que vence logo depois
  // cujo total dos lançamentos, descontado o que já foi pago no vencimento, bate com o valor
  const used = new Set<string>();
  const ligar = async (ps: Tx[]) => {
    const loose = ps.filter((p) => !p.reconciled_batch_id).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    if (!loose.length) return;
    const bs = await batches();
    for (const p of loose) {
      const lim = new Date(Date.parse(p.date) + 25 * 86400000).toISOString().slice(0, 10);
      const v = Math.abs(Number(p.amount));
      const hit = bs.filter((b) => b.due_date >= p.date && b.due_date <= lim && !used.has(b.id)).find((b) => {
        const cur = Number(b.current_total ?? b.statement_total ?? 0), st = Number(b.statement_total ?? 0);
        return Math.abs(cur - st - v) < 0.05 || Math.abs(cur - v) < 0.05;
      });
      if (hit) { used.add(hit.id); p.reconciled_batch_id = hit.id; }
    }
  };
  await ligar(payments);
  const batchIds = [...new Set(payments.map((p) => p.reconciled_batch_id).filter((x): x is string => !!x))];

  // Todos os pagamentos de cada fatura (inclusive os de outros meses), para saber o que cada um quitou
  const porFatura = new Map<string, Tx[]>();
  for (const p of payments) if (p.reconciled_batch_id) porFatura.set(p.reconciled_batch_id, [...(porFatura.get(p.reconciled_batch_id) ?? []), p]);
  if (batchIds.length) {
    const payCats = cats.filter((c) => c.name === "Pagamento de fatura").map((c) => c.id);
    const dues = (await batches()).filter((b) => batchIds.includes(b.id)).map((b) => b.due_date).sort();
    if (payCats.length && dues.length) {
      const de = new Date(Date.parse(dues[0]) - 60 * 86400000).toISOString().slice(0, 10);
      const ate = new Date(Date.parse(dues[dues.length - 1]) + 20 * 86400000).toISOString().slice(0, 10);
      const outros = await fetchAll<Tx>(() => ctx.supabase.from("transactions").select("*").eq("household_id", ctx.household.id)
        .eq("source", "extrato").in("category_id", payCats).gte("date", de).lte("date", ate));
      const ja = new Set(payments.map((p) => p.id));
      const extra = outros.filter((o) => !ja.has(o.id) && (o.flow ?? "saida") === "saida");
      await ligar(extra);
      for (const o of extra) if (o.reconciled_batch_id && batchIds.includes(o.reconciled_batch_id)) porFatura.set(o.reconciled_batch_id, [...(porFatura.get(o.reconciled_batch_id) ?? []), o]);
    }
  }
  const items = batchIds.length
    ? await fetchAll<Tx>(() => ctx.supabase.from("transactions").select("*").eq("household_id", ctx.household.id).in("import_batch_id", batchIds))
    : [];
  // Conciliação item a item: quais compras cada pagamento quitou (a soma tem de bater com o valor pago)
  const quitadas = new Map<string, Tx[]>(); // pagamento -> compras
  const conciliacoes: CashView["conciliacoes"] = [];
  const infoBatch = new Map((batchIds.length ? await batches() : []).map((b) => [b.id, b] as [string, B]));
  for (const [b, ps] of porFatura) {
    const its = items.filter((i) => i.import_batch_id === b);
    if (!its.length) continue;
    const bi = infoBatch.get(b);
    const total = bi?.current_total != null ? Number(bi.current_total) : bi?.statement_total != null ? Number(bi.statement_total) : null;
    const r = conciliarFatura(
      its.map((i) => ({ id: i.id, date: i.date, amount: Number(i.amount), parcela: !!i.installment_total })),
      ps.map((x) => ({ id: x.id, date: x.date, amount: Math.abs(Number(x.amount)) })), total);
    const byItem = new Map(its.map((i) => [i.id, i] as [string, Tx]));
    for (const [pid, ids] of r.quitou) quitadas.set(pid, ids.map((id) => byItem.get(id)!).filter(Boolean));
    if (ps.some((x) => cycles.includes(x.cycle))) conciliacoes.push({ fatura: b, vencimento: bi?.due_date ?? null, exata: r.exata, pendentes: r.pendentes.length, diferencas: r.diferencas });
  }
  const temItens = new Set(items.map((i) => i.import_batch_id));
  const cartao: Transaction[] = [];
  const pagamentosAbertos = new Set<string>();

  const out: Transaction[] = [];
  const transfers = { entrou: 0, saiu: 0 };
  const faturas = { abertas: 0, semDetalhe: 0, valor: 0, fora: 0 };
  let foraDoExtrato = 0;
  const extratoTx = all.filter((t) => t.source === "extrato");
  // Pago fora das contas importadas (Agenda ou lançamento manual sem conta). Se o extrato já trouxer o mesmo valor
  // em até 7 dias, vale o extrato — evita contar duas vezes.
  const pagoFora = (t: Tx) => (t.source === "agenda" || t.source === "manual") && !t.account_id
    && !extratoTx.some((e) => Math.abs(Math.abs(Number(e.amount)) - Math.abs(Number(t.amount))) < 0.01 && Math.abs(Date.parse(e.date) - Date.parse(t.date)) <= 7 * 86400000);
  for (const t of all) {
    const cash = cashCycles.has(t.cycle);
    if (!cash) { out.push(t); continue; } // sem extrato no ciclo: competência
    if (t.source !== "extrato" && !pagoFora(t)) continue; // compras no cartão entram pela fatura paga
    if (t.source !== "extrato" && cycles.includes(t.cycle)) foraDoExtrato += Math.abs(Number(t.amount));
    const c = t.category_id ? byId.get(t.category_id) : undefined;
    const kind = c?.kind ?? t.kind;
    const v = Math.abs(Number(t.amount));
    const inPeriod = cycles.includes(t.cycle);
    if (isFaturaPayment(t) && (t.flow ?? "saida") === "saida") {
      if (inPeriod) faturas.valor += v;
      if (t.reconciled_batch_id && temItens.has(t.reconciled_batch_id)) {
        const its = quitadas.get(t.id) ?? [];
        if (inPeriod) { faturas.abertas++; pagamentosAbertos.add(t.id); }
        for (const i of its) {
          const ci = i.category_id ? byId.get(i.category_id) : undefined;
          // Compra de outro escopo (ex.: custo PJ no cartão pessoal), reembolsável ou transferência: não é gasto pessoal
          if (i.scope !== t.scope || ci?.excluded_from_totals || (ci?.kind ?? i.kind) === "transferencia") {
            if (inPeriod) faturas.fora += Number(i.amount);
            if (i.scope !== t.scope) continue;
          }
          // Data do pagamento (o dinheiro saiu nesse dia); a data da compra fica em data_compra
          const row = { ...i, cycle: t.cycle, date: t.date, data_compra: i.date } as Transaction;
          if (inPeriod) cartao.push(row);
          out.push(row);
        }
      } else {
        if (inPeriod) faturas.semDetalhe++;
        out.push({ ...t, category_id: semDetalhe?.id ?? null, kind: "despesa", amount: v } as Transaction);
      }
      continue;
    }
    if (kind === "transferencia" || c?.excluded_from_totals) {
      if (inPeriod) { if ((t.flow ?? (Number(t.amount) < 0 ? "entrada" : "saida")) === "entrada") transfers.entrou += v; else transfers.saiu += v; }
      continue;
    }
    out.push(t);
  }
  return { txs: out, competencia, transfers, faturas, foraDoExtrato, cartao, pagamentosAbertos, conciliacoes };
}
