"use client";

import { useActionState } from "react";
import { gerarRecomendacoes, type IaState } from "./actions";

export function IaButton({ qs, label }: { qs: string; label: string }) {
  const [st, action, pending] = useActionState<IaState | undefined, FormData>(gerarRecomendacoes, undefined);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="qs" value={qs} />
      <button className="btn" disabled={pending}>{pending ? "Analisando os gastos…" : label}</button>
      {pending && <p className="text-xs text-ink/50">A análise leva de 15 a 40 segundos.</p>}
      {st?.error && <p className="text-sm text-loss">{st.error}</p>}
    </form>
  );
}
