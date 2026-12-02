"use server";

import { revalidatePath } from "next/cache";
import { logAction, requireAdmin } from "@/lib/context";
import { adoptBill, refreshBalances, refreshConnections, syncHousehold, type SyncSummary } from "@/lib/pluggy/sync";
import { pluggyConfigured } from "@/lib/pluggy/client";

const str = (f: FormData, k: string) => String(f.get(k) ?? "");
const done = () => revalidatePath("/conexoes");

export async function refreshBank() {
  const ctx = await requireAdmin();
  if (!pluggyConfigured()) return;
  const { data: platform } = await ctx.supabase.rpc("is_platform_admin");
  await refreshConnections(ctx.supabase, ctx.household.id, !!platform, ctx.user.id);
  done();
}

export interface SyncState { summary?: SyncSummary; error?: string }
export async function runSync(_: SyncState | undefined, f: FormData): Promise<SyncState> {
  const ctx = await requireAdmin();
  const dryRun = str(f, "mode") !== "importar";
  try {
    // Atualiza contas, saldos e vínculos antes (cartões novos entram sozinhos)
    const { data: platform } = await ctx.supabase.rpc("is_platform_admin");
    const linkErrors = await refreshConnections(ctx.supabase, ctx.household.id, !!platform, ctx.user.id);
    const summary = await syncHousehold(ctx, { dryRun });
    summary.errors.unshift(...linkErrors);
    if (!dryRun) {
      const n = summary.lines.reduce((a, l) => a + (l.action === "importar" || l.action === "atualizar" ? l.rows : 0), 0);
      await logAction(ctx, `Sincronizou o Open Finance: ${n} lançamento(s)`);
      for (const p of ["/", "/lancamentos", "/conta", "/faturas", "/orcamento", "/fluxo", "/conexoes"]) revalidatePath(p);
    }
    revalidatePath("/conexoes"); // a comparação PDF × Open Finance é atualizada também na prévia
    return { summary };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Falha ao sincronizar." };
  }
}

/** Visão geral: atualiza saldos, faturas atuais e o histórico diário da conta (não importa lançamentos). */
export async function refreshBankBalances() {
  const ctx = await requireAdmin();
  if (!pluggyConfigured()) return;
  await refreshBalances(ctx.supabase, ctx.household.id, ctx.user.id);
  // Depois da primeira aprovação, o botão também traz os lançamentos novos
  const { data: c } = await ctx.supabase.from("bank_connections").select("last_sync_at").eq("household_id", ctx.household.id).not("last_sync_at", "is", null).limit(1);
  if (c?.length) await syncHousehold(ctx);
  for (const p of ["/", "/lancamentos", "/conta", "/faturas", "/orcamento", "/fluxo", "/conexoes"]) revalidatePath(p);
}

/** Comparação: usar a versão do banco para uma fatura cujo PDF veio incompleto. */
export async function adoptBankBill(f: FormData) {
  const ctx = await requireAdmin();
  const { data: c } = await ctx.supabase.from("source_comparisons").select("account_id, kind, ref, label").eq("id", str(f, "id")).eq("household_id", ctx.household.id).single();
  if (!c || c.kind !== "fatura") return;
  const n = await adoptBill(ctx, c.account_id as string, c.ref as string);
  await logAction(ctx, `Fatura ${c.label} substituída pela versão do Open Finance (${n} lançamentos)`);
  for (const p of ["/", "/lancamentos", "/conta", "/faturas", "/orcamento", "/fluxo", "/conexoes"]) revalidatePath(p);
}

/** Define se a conta/cartão do banco é pessoal ou da empresa. Os lançamentos já importados dela acompanham. */
export async function setAccountScope(f: FormData) {
  const ctx = await requireAdmin();
  const accountId = str(f, "account_id");
  const scope = str(f, "scope") === "pj" ? "pj" : "pessoal";
  const hh = ctx.household.id;
  const { data: acc } = await ctx.supabase.from("accounts").select("id, name, scope").eq("id", accountId).eq("household_id", hh).single();
  if (!acc || acc.scope === scope) return;
  await ctx.supabase.from("accounts").update({ scope }).eq("id", accountId).eq("household_id", hh);
  // Lançamentos desta conta: mudam de escopo; categoria do outro escopo volta para "a classificar"
  const { data: cats } = await ctx.supabase.from("categories").select("id").eq("household_id", hh).eq("scope", scope);
  const ok = ((cats ?? []) as { id: string }[]).map((c) => c.id);
  await ctx.supabase.from("transactions").update({ scope }).eq("household_id", hh).eq("account_id", accountId);
  let q = ctx.supabase.from("transactions").update({ category_id: null }).eq("household_id", hh).eq("account_id", accountId).not("category_id", "is", null);
  if (ok.length) q = q.not("category_id", "in", `(${ok.join(",")})`);
  await q;
  await logAction(ctx, `Conta ${acc.name} marcada como ${scope === "pj" ? "da empresa (PJ)" : "pessoal"}`);
  for (const p of ["/", "/lancamentos", "/conta", "/faturas", "/orcamento", "/fluxo", "/pj", "/conexoes"]) revalidatePath(p);
}
