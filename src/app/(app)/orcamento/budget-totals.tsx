"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatBRL } from "@/lib/format";

type K = "receita" | "investimento" | "despesa";
export interface PlanCat { kind: K; grp: string; color: string; v: number }

const Ctx = createContext<{ cats: Record<string, PlanCat>; set: (id: string, v: number) => void } | null>(null);

/** Guarda os valores orçados do ciclo no cliente, para a totalização acompanhar a digitação. */
export function BudgetTotals({ initial, children }: { initial: Record<string, PlanCat>; children: ReactNode }) {
  const [cats, setCats] = useState(initial);
  // Quando a página recarrega com valores novos do servidor (ex.: "Copiar ciclo anterior"), aplica só o que mudou lá
  const prev = useRef(initial);
  const sig = JSON.stringify(Object.entries(initial).map(([k, x]) => [k, x.v]));
  useEffect(() => {
    const old = prev.current ?? {};
    prev.current = initial;
    setCats((c) => {
      let n = c;
      for (const [id, x] of Object.entries(initial)) if (!old[id] || old[id].v !== x.v || !c[id]) n = { ...n, [id]: x };
      return n;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  const set = useCallback((id: string, v: number) => setCats((c) => (c[id] && c[id].v !== v ? { ...c, [id]: { ...c[id], v } } : c)), []);
  return <Ctx.Provider value={{ cats, set }}>{children}</Ctx.Provider>;
}

export function useBudgetSet() {
  return useContext(Ctx)?.set;
}

/** "1.234,56" → 1234.56 (aceita também "1234.56"). */
export function parseValor(s: string): number {
  const t = s.replace(/[^\d,.-]/g, "");
  if (!t) return 0;
  const n = t.includes(",") ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t);
  return Number.isFinite(n) ? n : 0;
}

const LABEL: Record<K, string> = { receita: "Receitas previstas", despesa: "Despesas orçadas", investimento: "Investimentos planejados" };
const COR: Record<K, string> = { receita: "#4f7a52", despesa: "#a33f30", investimento: "#b08433" };

function useTotais() {
  const c = useContext(Ctx);
  return useMemo(() => {
    const tot: Record<K, number> = { receita: 0, despesa: 0, investimento: 0 };
    const grupos: Record<K, Map<string, { v: number; color: string }>> = { receita: new Map(), despesa: new Map(), investimento: new Map() };
    let preenchidas = 0;
    for (const x of Object.values(c?.cats ?? {})) {
      if (!x.v) continue;
      preenchidas++;
      tot[x.kind] += x.v;
      const g = grupos[x.kind].get(x.grp) ?? { v: 0, color: x.color };
      g.v += x.v;
      grupos[x.kind].set(x.grp, g);
    }
    return { tot, grupos, preenchidas, total: Object.keys(c?.cats ?? {}).length, saldo: tot.receita - tot.despesa - tot.investimento };
  }, [c?.cats]);
}

const pct = (v: number, base: number) => (base > 0 ? `${((v / base) * 100).toFixed(0)}%` : "");

/** Quadro completo do planejamento: totais por tipo e por grupo, saldo previsto. */
export function PlanoResumo({ ciclo }: { ciclo: string }) {
  const { tot, grupos, preenchidas, total, saldo } = useTotais();
  return (
    <section className="card mb-6" style={{ background: "radial-gradient(120% 90% at 100% 0%, #f6dfb0 0%, rgba(246,223,176,0) 55%), linear-gradient(150deg, #fffdf8, #f6ecda)" }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2>Planejamento de {ciclo}</h2>
          <p className="text-xs text-ink/50">Soma de tudo o que foi orçado até agora · {preenchidas} de {total} categorias preenchidas</p>
        </div>
        <div className="text-right">
          <div className="label">{saldo >= 0 ? "Sobra prevista" : "Falta prevista"}</div>
          <div className={`text-2xl font-semibold tabular-nums ${saldo < 0 ? "text-loss" : "text-gain"}`}>{formatBRL(Math.abs(saldo))}</div>
          {tot.receita > 0 && <div className="text-xs text-ink/50">{pct(Math.abs(saldo), tot.receita)} das receitas</div>}
        </div>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {(["receita", "despesa", "investimento"] as K[]).map((k) => (
          <div key={k} className="rounded-2xl bg-white/70 p-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: COR[k] }}>{LABEL[k]}</span>
              {k !== "receita" && tot.receita > 0 && <span className="text-xs text-ink/45">{pct(tot[k], tot.receita)} da receita</span>}
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{formatBRL(tot[k])}</div>
            <ul className="mt-2 space-y-1 text-[13px]">
              {[...grupos[k]].sort((a, b) => b[1].v - a[1].v).map(([g, x]) => (
                <li key={g} className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: x.color }} /><span className="truncate text-ink/70">{g}</span></span>
                  <span className="tabular-nums text-ink/80">{formatBRL(x.v)}</span>
                </li>
              ))}
              {grupos[k].size === 0 && <li className="text-ink/40">Nada orçado ainda.</li>}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink/45">Receitas − despesas − investimentos = {saldo >= 0 ? "sobra" : "falta"} prevista. Categorias marcadas como “fora do total” não entram na soma.</p>
    </section>
  );
}

/** Barra fixa no rodapé enquanto se preenche a lista. */
export function PlanoBarra() {
  const { tot, saldo } = useTotais();
  const item = (l: string, v: number, cor?: string) => (
    <span className="flex flex-col leading-tight"><span className="text-[10px] uppercase tracking-[0.12em] text-[#f6efe2]/55">{l}</span><span className="font-semibold tabular-nums" style={cor ? { color: cor } : undefined}>{formatBRL(v)}</span></span>
  );
  return (
    <div className="sticky bottom-[84px] z-20 mt-6 lg:bottom-4">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 rounded-2xl bg-ink px-5 py-3 text-sm text-[#f6efe2] shadow-lg">
        <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#e2a64b]">Total planejado</span>
        {item("Receitas", tot.receita)}
        {item("Despesas", tot.despesa)}
        {item("Investimentos", tot.investimento)}
        {item(saldo >= 0 ? "Sobra prevista" : "Falta prevista", Math.abs(saldo), saldo < 0 ? "#f0a08f" : "#a8d5a0")}
      </div>
    </div>
  );
}
