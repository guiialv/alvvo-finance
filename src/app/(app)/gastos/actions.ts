"use server";

import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/context";
import { loadAccounts, loadCategories, loadMembers } from "@/lib/data";
import { aiKeyFor } from "@/lib/ai";
import { aiRecomendarGastos } from "@/lib/ai-tasks";
import { analisarGastos, fatosParaIA, filtroQS, lerFiltro, type Recomendacoes } from "@/lib/gastos";

export interface IaState { error?: string; ok?: boolean }

/** Gera as recomendações da IA para o filtro atual e guarda (a última) nas preferências do membro. */
export async function gerarRecomendacoes(_: IaState | undefined, f: FormData): Promise<IaState> {
  const ctx = await requireArea("lancamentos");
  const key = await aiKeyFor(ctx);
  if (!key) return { error: "A inteligência artificial não está ativa nesta conta. Ative em Configurações → Inteligência artificial." };
  const sp = Object.fromEntries(new URLSearchParams(String(f.get("qs") ?? "")).entries());
  const params = new URLSearchParams(String(f.get("qs") ?? ""));
  const filtro = lerFiltro({ ...sp, grupo: params.getAll("grupo"), cat: params.getAll("cat") });
  try {
    const [cats, accounts, members] = await Promise.all([loadCategories(ctx), loadAccounts(ctx), loadMembers(ctx)]);
    const a = await analisarGastos(ctx, filtro, cats.filter((c) => c.scope === filtro.escopo), accounts, members);
    if (!a.itens.length) return { error: "Não há lançamentos neste filtro para analisar." };
    const data: Recomendacoes = await aiRecomendarGastos(key, fatosParaIA(a));
    await ctx.supabase.rpc("set_my_prefs", { hh: ctx.household.id, p: { gastosIA: { key: filtroQS(filtro), at: new Date().toISOString(), data } } });
    revalidatePath("/gastos");
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Falha ao gerar as recomendações." };
  }
}
