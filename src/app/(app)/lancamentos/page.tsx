import Link from "next/link";
import { requireArea } from "@/lib/context";
import { currentCycle, cycleRange, isValidCycle } from "@/lib/cycle";
import { categoryIndex, loadAccounts, loadCategories, loadMembers, loadTransactions, type Transaction } from "@/lib/data";
import { toCashView } from "@/lib/cash-flow";
import { buildFlow } from "@/lib/flow";
import { formatBRL } from "@/lib/format";
import type { Scope } from "@/lib/categories-default";
import { buildTxViews, toCatLite, toMemberLite } from "@/lib/tx-view";
import { KPI_BG, CycleNav, Empty, PageHeader, Pill, ScopeTabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { TxTable } from "@/components/tx-table";
import { createTransaction } from "./actions";

type SP = { ciclo?: string; escopo?: string; categoria?: string; grupo?: string; q?: string; novo?: string; origem?: string };

export default async function LancamentosPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireArea("lancamentos");
  const sp = await searchParams;
  const startDay = ctx.household.cycle_start_day;
  const scope: Scope = sp.escopo === "pj" ? "pj" : "pessoal";
  const cycle = isValidCycle(sp.ciclo) ? sp.ciclo : currentCycle(startDay);

  const [allCats, accounts, members, txsAll] = await Promise.all([
    loadCategories(ctx), loadAccounts(ctx), loadMembers(ctx), loadTransactions(ctx, { scope, cycles: [cycle] }),
  ]);
  const { byId } = categoryIndex(allCats);
  type T = Transaction & { flow?: "entrada" | "saida" | null; reconciled_batch_id?: string | null };
  const cardIds = new Set(accounts.filter((a) => a.type === "cartao").map((a) => a.id));
  const isCard = (t: T) => (t.account_id ? cardIds.has(t.account_id) : false) || t.source === "fatura" || (!!t.import_batch_id && t.source !== "extrato");

  // Critério de caixa (igual a Visão geral, Orçamento e Fluxo): com extrato no ciclo, as compras no cartão que aparecem
  // são as das faturas PAGAS neste ciclo (consumo do mês anterior), cada uma na sua categoria — e o pagamento da fatura
  // fica na lista só como referência, sem somar de novo. Sem extrato no ciclo, vale a fatura que vence no ciclo.
  const raw = txsAll as T[];
  const hasExtrato = raw.some((t) => t.source === "extrato");
  // Totais do ciclo pelo mesmo critério da Visão geral, do Orçamento e do Fluxo (também liga pagamentos antecipados à fatura)
  const scopeCats = allCats.filter((c) => c.scope === scope);
  const cv = await toCashView(ctx, raw, scopeCats, [cycle]);
  const fl = buildFlow(cv.txs.filter((t) => t.cycle === cycle), scopeCats);
  const tot = { renda: fl?.receitas ?? 0, despesas: fl?.despesas ?? 0, invest: fl?.investimentos ?? 0, sobra: fl?.saldo ?? 0 };
  let base: T[] = raw;
  // Compras quitadas pelos pagamentos de fatura deste ciclo (valor cheio, como no banco)
  const openedPay = cv.pagamentosAbertos;
  if (hasExtrato) {
    base = [...raw.filter((t) => !isCard(t)), ...cv.cartao.map((t) => ({ ...t, date: (t as T & { data_compra?: string }).data_compra ?? t.date }) as T)]
      .sort((a, b) => b.date.localeCompare(a.date));
  }
  let txs = base;
  if (sp.categoria === "a-classificar") txs = txs.filter((t) => !t.category_id || byId.get(t.category_id)?.grp === "A classificar");
  else if (sp.categoria) txs = txs.filter((t) => t.category_id === sp.categoria);
  if (sp.grupo) txs = txs.filter((t) => (t.category_id ? byId.get(t.category_id)?.grp : "A classificar") === sp.grupo);
  if (sp.q) { const q = sp.q.toLowerCase(); txs = txs.filter((t) => t.description.toLowerCase().includes(q)); }

  // Entradas x saídas = o que passou pela conta. Fatura paga e aberta: entram as compras (× parcela paga), não o pagamento.
  if (sp.origem === "conta") txs = txs.filter((t) => !isCard(t));
  if (sp.origem === "cartao") txs = txs.filter((t) => isCard(t));
  const isIncome = (t: T) => ((t.category_id && byId.get(t.category_id)?.kind) || t.kind) === "receita";
  const flowOf = (t: T): "entrada" | "saida" => t.flow ?? (isIncome(t) ? "entrada" : Number(t.amount) < 0 ? "entrada" : "saida");
  const cash = (txs as T[]).filter((t) => !isCard(t) && !openedPay.has(t.id));
  const cardOpened = hasExtrato ? (txs as T[]).filter((t) => isCard(t)).reduce((a, t) => a + Number(t.amount), 0) : 0;
  const out = cash.filter((t) => flowOf(t) === "saida").reduce((a, t) => a + Math.abs(Number(t.amount)), 0) + cardOpened;
  const inc = cash.filter((t) => flowOf(t) === "entrada").reduce((a, t) => a + Math.abs(Number(t.amount)), 0);
  const filtrado = !!(sp.categoria || sp.grupo || sp.q || sp.origem);
  const cardTotal = hasExtrato ? cardOpened : (txs as T[]).filter(isCard).reduce((a, t) => a + Number(t.amount), 0);
  const qs = (p: Partial<SP>) => `/lancamentos?${new URLSearchParams(Object.entries({ escopo: scope, ciclo: cycle, categoria: sp.categoria, grupo: sp.grupo, q: sp.q, origem: sp.origem, ...p }).filter(([, v]) => v) as [string, string][]).toString()}`;
  const filterCat = sp.categoria && sp.categoria !== "a-classificar" ? byId.get(sp.categoria) : null;
  const rows = await buildTxViews(ctx, txs, accounts);
  const groups = [...new Set(allCats.filter((c) => c.active).map((c) => `${c.scope === "pj" ? "PJ · " : ""}${c.grp}`))];

  return (
    <div>
      <PageHeader title="Lançamentos" subtitle={hasExtrato ? "O que entrou e saiu da conta no mês. Cada pagamento de fatura aparece aberto nas compras que ele quitou, com o valor cheio: um pagamento antecipado quita as compras feitas até a data dele, e as seguintes ficam para o próximo pagamento. Toque em um lançamento para ver os detalhes." : "Ciclo sem extrato importado: mostra as compras do cartão das faturas que vencem no ciclo. Clique em um lançamento para ver os detalhes."}>
        <ScopeTabs scope={scope} basePath="/lancamentos" params={{ ciclo: cycle }} />
        <CycleNav cycle={cycle} startDay={startDay} basePath="/lancamentos" params={{ escopo: scope, categoria: sp.categoria, q: sp.q }} />
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form action="/lancamentos" className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <input type="hidden" name="escopo" value={scope} /><input type="hidden" name="ciclo" value={cycle} />
          {sp.origem && <input type="hidden" name="origem" value={sp.origem} />}
          <span className="relative w-full sm:w-64">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink/35"><Icon name="search" /></span>
            <input className="input w-full pl-9" name="q" defaultValue={sp.q} placeholder="Buscar estabelecimento…" />
          </span>
          <select className="input !w-auto flex-1 sm:flex-none" name="grupo" defaultValue={sp.grupo ?? ""} aria-label="Setor">
            <option value="">Todos os setores</option>
            {[...new Set(scopeCats.filter((c) => c.active).map((c) => c.grp))].map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <select className="input !w-auto flex-1 sm:flex-none" name="categoria" defaultValue={sp.categoria ?? ""} aria-label="Categoria">
            <option value="">Todas as categorias</option>
            <option value="a-classificar">A classificar</option>
            {[...new Set(scopeCats.filter((c) => c.active).map((c) => c.grp))].map((g) => <optgroup key={g} label={g}>{scopeCats.filter((c) => c.active && c.grp === g).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>)}
          </select>
          <button className="btn-ghost">Filtrar</button>
        </form>
        <Link className={`btn-ghost ${sp.categoria === "a-classificar" ? "!border-orange-300 !bg-orange-50 !text-orange-800" : ""}`} href={`/lancamentos?escopo=${scope}&ciclo=${cycle}&categoria=a-classificar`}>Só a classificar</Link>
        {filterCat ? <span className="inline-flex items-center gap-1"><Pill cat={filterCat} /><Link className="text-ink/40 hover:text-ink" href={`/lancamentos?escopo=${scope}&ciclo=${cycle}`}><Icon name="x" /></Link></span>
          : (sp.q || sp.categoria || sp.grupo) && <Link className="btn-ghost" href={`/lancamentos?escopo=${scope}&ciclo=${cycle}`}>Limpar filtros</Link>}
        <Link className="btn-ghost" href={`/gastos?periodo=personalizado&de=${cycleRange(cycle, startDay).start}&ate=${cycleRange(cycle, startDay).end}${scope === "pj" ? "&escopo=pj" : ""}${sp.grupo ? `&grupo=${encodeURIComponent(sp.grupo)}` : ""}${sp.categoria && sp.categoria !== "a-classificar" ? `&cat=${sp.categoria}` : ""}`}>Análise e relatório PDF →</Link>
        <div className="flex gap-1 rounded-full bg-ink/[0.05] p-1 text-[12.5px]">
          {([["", "Tudo"], ["conta", "Conta corrente"], ["cartao", "Cartões"]] as const).map(([k, l]) => (
            <Link key={k || "tudo"} href={qs({ origem: k || undefined })} className={`rounded-full px-3 py-1 ${(sp.origem ?? "") === k ? "bg-ink text-[#f6efe2]" : "text-ink/60 hover:text-ink"}`}>{l}</Link>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-sm">
          <span className="text-ink/50">{txs.length} itens</span>
          {!filtrado ? <>
            <span className="rounded-full px-3 py-1" style={{ background: KPI_BG.receitas }} title="Receitas do ciclo, sem transferências entre contas próprias (igual à Visão geral e ao Fluxo)">Renda <b className="tabular-nums text-gain">{formatBRL(tot.renda)}</b></span>
            <span className="rounded-full px-3 py-1" style={{ background: KPI_BG.despesas }} title="Gastos da conta + compras das faturas pagas no ciclo, sem reembolsos, custos PJ e transferências (igual à Visão geral e ao Fluxo)">Despesas <b className="tabular-nums">{formatBRL(tot.despesas)}</b></span>
            {tot.invest > 0 && <span className="rounded-full px-3 py-1" style={{ background: KPI_BG.investido }}>Investido <b className="tabular-nums">{formatBRL(tot.invest)}</b></span>}
            <span className="rounded-full px-3 py-1 text-ink/60" style={{ background: KPI_BG.sobra }}>{tot.sobra >= 0 ? "Sobra" : "Déficit"} <b className={`tabular-nums ${tot.sobra < 0 ? "text-loss" : "text-ink/75"}`}>{formatBRL(Math.abs(tot.sobra))}</b></span>
          </> : sp.origem !== "cartao" && <>
            <span className="rounded-full px-3 py-1" style={{ background: KPI_BG.receitas }} title="Entradas dos lançamentos filtrados">Entradas <b className="tabular-nums text-gain">{formatBRL(inc)}</b></span>
            <span className="rounded-full px-3 py-1" style={{ background: KPI_BG.despesas }} title="Saídas dos lançamentos filtrados; cada fatura paga entra pelas compras dela">Saídas <b className="tabular-nums">{formatBRL(out)}</b></span>
          </>}
          {cardTotal !== 0 && (hasExtrato
            ? <span className="text-ink/45" title="Compras do cartão quitadas pelos pagamentos de fatura deste mês, com o valor cheio de cada compra">Compras do cartão pagas no mês <b className="tabular-nums text-ink/60">{formatBRL(cardTotal)}</b>{openedPay.size ? ` · ${openedPay.size} ${openedPay.size === 1 ? "pagamento de fatura" : "pagamentos de fatura"}` : ""}</span>
            : <span className="text-ink/45" title="Compras no cartão das faturas do ciclo">Cartões <b className="tabular-nums text-ink/60">{formatBRL(cardTotal)}</b></span>)}
        </div>
      </div>

      {cv.conciliacoes.filter((c) => !c.exata || c.pendentes > 0).map((c) => (
        <p key={c.fatura} className="mb-3 rounded-2xl border border-[#e2d8c6] bg-surface px-4 py-2.5 text-[13px] text-ink/70">
          <Link href={`/faturas/${c.fatura}`} className="font-medium text-brand">Fatura{c.vencimento ? ` com vencimento em ${c.vencimento.slice(8, 10)}/${c.vencimento.slice(5, 7)}` : ""}</Link>
          {!c.exata ? `: o pagamento não fechou centavo a centavo com nenhum conjunto de compras lançadas até a data dele (diferença de ${formatBRL(Math.abs(c.diferencas.reduce((a, d) => a + d.diferenca, 0)))}). Foram usadas as compras até a data cuja soma mais se aproxima do valor pago. Confira a fatura no app do banco; fatura importada incompleta, juros ou saldo anterior também causam diferença.` : ""}
          {c.exata && c.pendentes > 0 ? `: ${c.pendentes} ${c.pendentes === 1 ? "compra ainda não foi quitada" : "compras ainda não foram quitadas"} (entram no mês do próximo pagamento).` : ""}
        </p>
      ))}

      <details className="card mb-4" open={sp.novo === "1"} id="novo">
        <summary className="cursor-pointer text-sm font-medium text-brand">+ Novo lançamento</summary>
        <form action={createTransaction} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <input type="hidden" name="scope" value={scope} />
          <div><label className="label">Data</label><input className="input" type="date" name="date" defaultValue={`${cycle}-15`} required /></div>
          <div className="lg:col-span-2"><label className="label">Descrição</label><input className="input" name="description" required placeholder="Ex.: Supermercado Sonda" /></div>
          <div><label className="label">Valor (R$)</label><input className="input" name="amount" inputMode="decimal" required placeholder="0,00" /></div>
          <div className="lg:col-span-2"><label className="label">Categoria</label>
            <select className="input" name="category_id" defaultValue="">
              <option value="">A classificar</option>
              {groups.map((g) => <optgroup key={g} label={g}>{allCats.filter((c) => c.active && `${c.scope === "pj" ? "PJ · " : ""}${c.grp}` === g).map((c) => <option key={c.id} value={c.id}>{c.subgroup ? `${c.name} · ${c.subgroup}` : c.name}</option>)}</optgroup>)}
            </select>
          </div>
          <div><label className="label">Conta / cartão</label><select className="input" name="account_id" defaultValue=""><option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
          <div><label className="label">Quem</label><select className="input" name="member_user_id" defaultValue={ctx.user.id}>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></div>
          <div><label className="label">Parcelas</label><input className="input" type="number" name="installments" min={1} max={48} defaultValue={1} /></div>
          <div className="lg:col-span-2"><label className="label">Observação</label><input className="input" name="notes" /></div>
          <div className="flex items-end"><button className="btn w-full">Salvar</button></div>
        </form>
        <p className="mt-3 text-xs text-ink/40">Receitas: escolha uma categoria do grupo Receitas. Parcelado: o valor é dividido e lançado nos ciclos seguintes.</p>
      </details>

      {rows.length === 0 ? <Empty>Nenhum lançamento neste ciclo. <Link className="font-medium text-brand" href="/faturas/importar">Importe uma fatura →</Link></Empty> : (
        <div className="card overflow-x-auto p-0">
          <TxTable rows={rows} cats={toCatLite(allCats)} members={toMemberLite(members)} cycleStartDay={startDay} />
        </div>
      )}
    </div>
  );
}
