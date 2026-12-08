import Link from "next/link";
import { requireArea } from "@/lib/context";
import { loadAccounts, loadCategories, loadMembers } from "@/lib/data";
import { formatBRL } from "@/lib/format";
import { groupColor } from "@/lib/theme";
import { aiAvailable } from "@/lib/ai";
import { analisarGastos, dataBR, filtroQS, lerFiltro, mesLabel, PRESETS, type Recomendacoes } from "@/lib/gastos";
import { buildTxViews, toCatLite, toMemberLite } from "@/lib/tx-view";
import { Bar, Empty, Kpi, PageHeader, ScopeTabs } from "@/components/ui";
import { TxTable } from "@/components/tx-table";
import { IaButton } from "./ia-button";
import { PdfButton } from "./pdf-button";

export const maxDuration = 60;

type SP = Record<string, string | string[] | undefined>;
const pct = (v: number, b: number) => (b > 0 ? `${Math.round((v / b) * 100)}%` : "—");

export default async function GastosPage({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireArea("lancamentos");
  const sp = await searchParams;
  const f = lerFiltro(sp);
  const [allCats, accounts, members, me] = await Promise.all([
    loadCategories(ctx), loadAccounts(ctx), loadMembers(ctx),
    ctx.supabase.from("household_members").select("prefs").eq("household_id", ctx.household.id).eq("user_id", ctx.user.id).maybeSingle(),
  ]);
  const cats = allCats.filter((c) => c.scope === f.escopo);
  const a = await analisarGastos(ctx, f, cats, accounts, members);
  const qs = filtroQS(f);
  const ia = (me.data?.prefs as { gastosIA?: { key: string; at: string; data: Recomendacoes } } | null)?.gastosIA;
  const rec = ia && ia.key === qs ? ia.data : null;
  const maxG = Math.max(1, ...a.grupos.map((g) => g.total));
  const maxM = Math.max(1, ...a.porMes.map((m) => m.total));
  const grupos = [...new Set(cats.filter((c) => c.active && c.kind === f.tipo).map((c) => c.grp))];
  const mostrarItens = Number(Array.isArray(sp.itens) ? sp.itens[0] : sp.itens) || 60;
  const views = await buildTxViews(ctx, a.lista.slice(0, mostrarItens), accounts);
  const link = (p: Partial<typeof f>) => `/gastos?${filtroQS({ ...f, ...p })}`;
  const chip = (on: boolean) => `rounded-full px-3 py-1.5 text-xs font-medium ${on ? "bg-ink text-[#f6efe2]" : "bg-white text-ink/60 ring-1 ring-ink/10 hover:text-ink"}`;
  const tipoLabel = f.tipo === "despesa" ? "Gastos" : f.tipo === "receita" ? "Receitas" : "Investimentos";

  return (
    <div>
      <PageHeader title="Análise de gastos" subtitle={f.criterio === "caixa" ? "Escolha o período e os setores que quer avaliar. Os meses seguem o mesmo critério de Lançamentos, como no banco: cada pagamento de fatura quita as compras feitas até a data dele, que entram com o valor cheio no mês do pagamento; as compras posteriores ficam para o pagamento seguinte." : "Escolha o período e os setores que quer avaliar. Os meses seguem a data de cada compra, independentemente de quando a fatura foi paga."}>
        <ScopeTabs scope={f.escopo} basePath="/gastos" params={{ periodo: f.preset, de: f.preset === "personalizado" ? f.de : undefined, ate: f.preset === "personalizado" ? f.ate : undefined }} />
        <PdfButton href={`/gastos/pdf?${qs}`} />
      </PageHeader>

      {/* Filtros */}
      <section className="card mb-5">
        <div className="flex flex-wrap gap-2">
          {PRESETS.filter(([p]) => p !== "personalizado").map(([p, l]) => <Link key={p} href={link({ preset: p })} className={chip(f.preset === p)}>{l}</Link>)}
        </div>
        <form action="/gastos" className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input type="hidden" name="periodo" value="personalizado" />
          {f.escopo === "pj" && <input type="hidden" name="escopo" value="pj" />}
          <div><label className="label">De</label><input className="input" type="date" name="de" defaultValue={f.de} /></div>
          <div><label className="label">Até</label><input className="input" type="date" name="ate" defaultValue={f.ate} /></div>
          <div><label className="label">Critério dos meses</label>
            <select className="input" name="criterio" defaultValue={f.criterio}><option value="caixa">Mês do pagamento (igual a Lançamentos)</option><option value="compra">Data da compra</option></select></div>
          <div><label className="label">Tipo</label>
            <select className="input" name="tipo" defaultValue={f.tipo}><option value="despesa">Gastos</option><option value="receita">Receitas</option><option value="investimento">Investimentos</option></select></div>
          <div><label className="label">Origem</label>
            <select className="input" name="origem" defaultValue={f.origem}><option value="">Conta e cartões</option><option value="conta">Só conta corrente</option><option value="cartao">Só cartões</option></select></div>
          <div><label className="label">Cartão ou conta</label>
            <select className="input" name="conta" defaultValue={f.conta}><option value="">Todos</option>{accounts.filter((x) => x.active !== false && (x.scope ?? "pessoal") === f.escopo).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div><label className="label">Quem</label>
            <select className="input" name="quem" defaultValue={f.quem}><option value="">Todos</option>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></div>
          <div className="sm:col-span-2"><label className="label">Buscar estabelecimento</label><input className="input" name="q" defaultValue={f.q} placeholder="Ex.: iFood, Uber, Zona Sul" /></div>
          <details className="sm:col-span-2 lg:col-span-4" open={f.grupos.length > 0 || f.cats.length > 0}>
            <summary className="cursor-pointer py-2 text-sm font-medium text-brand">Setores e categorias{f.grupos.length + f.cats.length ? ` (${f.grupos.length + f.cats.length} selecionados)` : " (todos)"}</summary>
            <div className="mt-2 grid max-h-[340px] gap-3 overflow-y-auto rounded-xl bg-ink/[0.02] p-3 sm:grid-cols-2 lg:grid-cols-3">
              {grupos.map((g) => (
                <div key={g}>
                  <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="grupo" value={g} defaultChecked={f.grupos.includes(g)} /><span className="h-2 w-2 rounded-full" style={{ background: groupColor(g) }} />{g}</label>
                  <div className="ml-6 mt-1 space-y-0.5">
                    {cats.filter((c) => c.active && c.grp === g && c.kind === f.tipo).map((c) => (
                      <label key={c.id} className="flex items-center gap-2 text-[13px] text-ink/70"><input type="checkbox" name="cat" value={c.id} defaultChecked={f.cats.includes(c.id)} />{c.name}{c.excluded_from_totals ? <span className="text-[10.5px] text-ink/40">(fora do total)</span> : null}</label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-ink/45">Marque um setor inteiro ou só algumas categorias. Sem nada marcado, entram todos.</p>
          </details>
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
            <button className="btn">Aplicar filtros</button>
            <Link href={`/gastos${f.escopo === "pj" ? "?escopo=pj" : ""}`} className="btn-ghost">Limpar</Link>
            <span className="ml-auto text-xs text-ink/45">{f.label}</span>
          </div>
        </form>
      </section>

      {a.itens.length === 0 ? <Empty>Nenhum lançamento neste filtro.</Empty> : <>
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi label={`${tipoLabel} no período`} value={a.total} accent="#a33f30" sub={a.totalPrev ? `${a.total >= a.totalPrev ? "+" : "−"}${pct(Math.abs(a.total - a.totalPrev), a.totalPrev)} vs. período anterior (${formatBRL(a.totalPrev)})` : "sem período anterior"} />
          <Kpi label="Média por mês" value={a.total / Math.max(1, a.meses)} accent="#7a5c32" sub={`${a.meses} ${a.meses === 1 ? "mês" : "meses"}`} />
          <Kpi label="Parcelamentos" value={a.totalParcelado} accent="#b08433" sub={`${a.total > 0 ? Math.round((a.totalParcelado / a.total) * 100) : 0}% do total · à vista ${formatBRL(a.total - a.totalParcelado)}`} />
          <Kpi label="Fora do total (reembolsáveis)" value={a.totalFora} accent="#8a7f70" sub="categorias marcadas como fora do total" />
        </div>

        <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
          <div className="min-w-0 space-y-5">
            {/* Por setor */}
            <section className="card">
              <h2>Por setor e categoria</h2>
              <p className="mb-4 text-xs text-ink/50">Toque em um setor para ver as categorias. Percentuais sobre o total do período.</p>
              <div className="space-y-2">
                {a.grupos.map((g) => (
                  <details key={g.grp} className="rounded-xl bg-ink/[0.02] px-3 py-2.5">
                    <summary className="cursor-pointer list-none">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="flex min-w-0 items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: groupColor(g.grp, g.color) }} /><span className="truncate font-semibold">{g.grp}</span><span className="text-xs text-ink/45">{g.n}</span></span>
                        <span className="shrink-0 text-right"><b className="tabular-nums">{formatBRL(g.total)}</b> <span className="text-xs text-ink/45">{pct(g.total, a.total + a.totalFora)}</span></span>
                      </div>
                      <div className="mt-1.5"><Bar value={Math.max(0, g.total)} max={maxG} color={groupColor(g.grp, g.color)} /></div>
                    </summary>
                    <table className="mt-3 w-full text-[13px]">
                      <thead><tr className="text-left text-[10.5px] uppercase tracking-wide text-ink/40"><th className="py-1 font-medium">Categoria</th><th className="py-1 text-right font-medium">Total</th><th className="hidden py-1 text-right font-medium sm:table-cell">Por mês</th><th className="py-1 text-right font-medium">Anterior</th></tr></thead>
                      <tbody>
                        {g.cats.map((c) => (
                          <tr key={c.id} className="border-t border-ink/5">
                            <td className="py-1.5 pr-2">{c.id === "_sem" ? c.name : <Link className="hover:text-brand" href={link({ cats: [c.id], grupos: [] })}>{c.name}</Link>} <span className="text-ink/40">· {c.n}</span>{c.fora && <span className="ml-1 text-[10.5px] text-ink/40">fora do total</span>}
                              {c.planned > 0 && <div className={`text-[11px] ${c.total > c.planned ? "text-loss" : "text-ink/45"}`}>orçado {formatBRL(c.planned)}</div>}</td>
                            <td className="py-1.5 text-right font-medium tabular-nums">{formatBRL(c.total)}</td>
                            <td className="hidden py-1.5 text-right tabular-nums text-ink/60 sm:table-cell">{formatBRL(c.total / Math.max(1, a.meses))}</td>
                            <td className={`py-1.5 text-right tabular-nums ${c.prev && c.total > c.prev * 1.2 ? "text-loss" : "text-ink/50"}`}>{c.prev ? formatBRL(c.prev) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                ))}
              </div>
            </section>

            {/* Lista */}
            <section className="card p-0">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink/5 px-5 py-3">
                <div><h2>Lançamentos do filtro</h2><p className="text-xs text-ink/50">Toque em um item para ver os detalhes ou mudar a categoria.</p></div>
                <span className="text-xs text-ink/45">{Math.min(mostrarItens, a.lista.length)} de {a.lista.length}</span>
              </div>
              <div className="md:overflow-x-auto"><TxTable rows={views} cats={toCatLite(allCats)} members={toMemberLite(members)} cycleStartDay={ctx.household.cycle_start_day} /></div>
              {a.lista.length > mostrarItens && <div className="border-t border-ink/5 px-5 py-3"><Link className="btn-ghost" href={`/gastos?${filtroQS(f, { itens: String(mostrarItens + 100) })}`}>Mostrar mais 100</Link></div>}
            </section>
          </div>

          <aside className="min-w-0 space-y-5">
            {/* IA */}
            <section className="card" style={{ background: "radial-gradient(120% 90% at 100% 0%, #f6dfb0 0%, rgba(246,223,176,0) 55%), linear-gradient(150deg, #fffdf8, #f6ecda)" }}>
              <h2>Recomendações</h2>
              {rec ? (
                <div className="mt-2 space-y-4 text-sm">
                  <p className="text-ink/75">{rec.resumo}</p>
                  {rec.atencao.length > 0 && <div><div className="label">Pontos de atenção</div><ul className="mt-1 space-y-2">{rec.atencao.map((x, i) => <li key={i}><b>{x.titulo}.</b> <span className="text-ink/70">{x.detalhe}</span></li>)}</ul></div>}
                  {rec.revisar.length > 0 && <div><div className="label">O que revisar</div><ul className="mt-1 space-y-2">{rec.revisar.map((x, i) => <li key={i}><b>{x.titulo}.</b> <span className="text-ink/70">{x.detalhe}</span>{x.economia && <span className="ml-1 text-gain">Economia: {x.economia}</span>}</li>)}</ul></div>}
                  {rec.dicas.length > 0 && <div><div className="label">Como controlar melhor</div><ul className="mt-1 space-y-2">{rec.dicas.map((x, i) => <li key={i}><b>{x.titulo}.</b> <span className="text-ink/70">{x.detalhe}</span></li>)}</ul></div>}
                  <p className="text-[11px] text-ink/40">Gerado em {new Date(ia!.at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}. Também entra no PDF.</p>
                  {aiAvailable(ctx) && <IaButton qs={qs} label="Gerar novamente" />}
                </div>
              ) : (
                <div className="mt-2 space-y-3 text-sm text-ink/70">
                  <p>A inteligência artificial lê este período e indica os setores e estabelecimentos que pedem atenção, as recorrências e assinaturas que podem ser revistas e formas práticas de controlar melhor esses gastos.</p>
                  {aiAvailable(ctx) ? <IaButton qs={qs} label="Gerar recomendações com IA" /> : <p className="text-xs text-ink/50">A IA não está ativa nesta conta. Os pontos de atenção abaixo são calculados sem IA.</p>}
                </div>
              )}
            </section>

            {a.atencao.length > 0 && (
              <section className="card">
                <h2 className="mb-3">Pontos de atenção</h2>
                <ul className="space-y-3 text-sm">
                  {a.atencao.map((x, i) => (
                    <li key={i} className="flex gap-2.5"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${x.nivel === "alta" ? "bg-loss" : "bg-[#c9973f]"}`} /><span><b>{x.titulo}</b><br /><span className="text-ink/65">{x.detalhe}</span></span></li>
                  ))}
                </ul>
              </section>
            )}

            {a.porMes.length > 1 && (
              <section className="card">
                <h2>Mês a mês</h2>
                <p className="mb-3 text-xs text-ink/50"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#a33f30]" />À vista no mês <span className="ml-3 mr-1 inline-block h-2 w-2 rounded-full bg-[#d9b874]" />Parcelas</p>
                <div className="space-y-2">{a.porMes.map((m) => (
                  <div key={m.mes} className="grid grid-cols-[52px_1fr_auto] items-center gap-3 text-sm" title={`À vista ${formatBRL(m.total - m.parcelado)} · Parcelas ${formatBRL(m.parcelado)}`}>
                    <span className="text-ink/55">{mesLabel(m.mes)}</span>
                    <span className="flex h-2 overflow-hidden rounded-full bg-ink/[0.06]"><span className="h-full bg-[#a33f30]" style={{ width: `${(Math.max(0, m.total - m.parcelado) / maxM) * 100}%` }} /><span className="h-full bg-[#d9b874]" style={{ width: `${(Math.max(0, m.parcelado) / maxM) * 100}%` }} /></span>
                    <span className="text-right tabular-nums">{formatBRL(m.total)}<span className="block text-[10.5px] text-ink/45">parc. {formatBRL(m.parcelado)}</span></span>
                  </div>
                ))}</div>
              </section>
            )}

            <section className="card">
              <h2 className="mb-3">Maiores estabelecimentos</h2>
              <div className="space-y-2.5">{a.estab.slice(0, 12).map((e) => (
                <Link key={e.key} href={link({ q: e.nome.split(" ").slice(0, 2).join(" ") })} className="block text-sm hover:text-brand">
                  <div className="flex items-baseline justify-between gap-3"><span className="truncate font-medium">{e.nome}</span><span className="shrink-0 tabular-nums">{formatBRL(e.total)}</span></div>
                  <div className="text-xs text-ink/45">{e.catName} · {e.n} {e.n === 1 ? "compra" : "compras"} · {e.meses} {e.meses === 1 ? "mês" : "meses"}</div>
                </Link>
              ))}</div>
            </section>

            {a.recorrentes.length > 0 && (
              <section className="card">
                <h2>Recorrências e assinaturas</h2>
                <p className="mb-3 text-xs text-ink/50">Cobranças que se repetem em 3 meses ou mais (últimos 6 meses).</p>
                <div className="space-y-2.5">{a.recorrentes.slice(0, 15).map((r) => (
                  <div key={r.key} className="text-sm">
                    <div className="flex items-baseline justify-between gap-3"><span className="truncate font-medium">{r.nome}{r.assinatura && <span className="ml-1.5 rounded-full bg-[#efe3cc] px-1.5 py-0.5 text-[10px] font-semibold text-[#7a5c32]">assinatura</span>}</span><span className="shrink-0 tabular-nums">{formatBRL(r.media)}/mês</span></div>
                    <div className="text-xs text-ink/45">{r.catName} · {r.meses} meses · última em {dataBR(r.ultimo)} · {formatBRL(r.anual)} por ano</div>
                  </div>
                ))}</div>
              </section>
            )}
          </aside>
        </div>
      </>}
    </div>
  );
}
