/**
 * Conciliação de fatura de cartão: descobre, item a item, quais compras cada pagamento quitou.
 *
 * Como o banco faz: um pagamento antecipado quita o que já estava lançado na fatura até aquele dia.
 * Compras dos últimos dias antes do pagamento podem ainda não ter sido lançadas e ficam para o
 * pagamento seguinte (o do vencimento, que quita tudo o que restou até o fechamento).
 *
 * Por isso a divisão não é só pela data: procura-se o conjunto de compras cuja soma bate, centavo a
 * centavo, com o valor de cada pagamento. As compras mais antigas (já lançadas com certeza) entram
 * direto; as dos dias próximos ao pagamento são testadas até a soma fechar.
 */

export interface ItemFatura { id: string; date: string; amount: number; parcela?: boolean }
export interface PagamentoFatura { id: string; date: string; amount: number }
export interface Conciliacao {
  /** pagamento -> ids das compras que ele quitou */
  quitou: Map<string, string[]>;
  /** compras ainda não quitadas (fatura com saldo a pagar) */
  pendentes: string[];
  /** true quando todas as somas bateram com os pagamentos */
  exata: boolean;
  /** pagamentos cuja soma não bateu (diferença em R$: pagamento − compras atribuídas) */
  diferencas: { pagamento: string; diferenca: number }[];
}

const cents = (v: number) => Math.round(v * 100);
const dias = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);



/**
 * @param total valor total da fatura (para saber se o último pagamento quita o restante)
 */
export function conciliarFatura(itens: ItemFatura[], pagamentos: PagamentoFatura[], total: number | null): Conciliacao {
  const ord = [...itens].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const pays = [...pagamentos].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const quitou = new Map<string, string[]>();
  const diferencas: Conciliacao["diferencas"] = [];
  let exata = true;
  const livres = new Set(ord.map((i) => i.id));
  const somaPag = pays.reduce((a, p) => a + Math.abs(p.amount), 0);
  const somaItens = ord.reduce((a, i) => a + i.amount, 0);
  const totalRef = total ?? somaItens;
  const quitada = Math.abs(somaPag - totalRef) <= 0.05 || somaPag > totalRef;

  pays.forEach((p, k) => {
    const ultimo = k === pays.length - 1;
    const resto = ord.filter((i) => livres.has(i.id));
    // Último pagamento de uma fatura quitada: leva tudo o que restou (compras até o fechamento)
    if (ultimo && quitada) {
      quitou.set(p.id, resto.map((i) => i.id));
      resto.forEach((i) => livres.delete(i.id));
      const dif = Math.abs(p.amount) - resto.reduce((a, i) => a + i.amount, 0);
      if (Math.abs(dif) > 0.05) { exata = false; diferencas.push({ pagamento: p.id, diferenca: Math.round(dif * 100) / 100 }); }
      return;
    }
    const alvo = cents(Math.abs(p.amount));
    const naoParc = resto.filter((i) => !i.parcela);
    const parcelas = resto.filter((i) => i.parcela);
    const soma = (xs: ItemFatura[]) => xs.reduce((a, i) => a + cents(i.amount), 0);
    // Hipóteses no formato do banco, da mais simples para a mais complexa:
    //  - parcelas: todas lançadas na abertura / só as de data até o pagamento / nenhuma;
    //  - corte: compras até o dia X (de X = dia do pagamento até 10 dias antes) já estavam lançadas;
    //  - ajuste: até 2 compras posteriores ao corte já lançadas, ou até 2 compras dos últimos dias ainda não lançadas.
    const variantes: ItemFatura[][] = [parcelas, parcelas.filter((i) => i.date <= p.date), []];
    const cortes: string[] = [];
    for (let d = 0; d <= 10; d++) cortes.push(new Date(Date.parse(p.date) - d * 86400000).toISOString().slice(0, 10));
    const combos = (xs: ItemFatura[], k: number): ItemFatura[][] => k === 0 ? [[]] : xs.flatMap((x, n) => combos(xs.slice(n + 1), k - 1).map((r) => [x, ...r]));
    let escolha: ItemFatura[] | null = null;
    busca: for (let k = 0; k <= 2; k++) for (const pv of variantes) for (const corte of cortes) {
      const base = [...naoParc.filter((i) => i.date <= corte), ...pv];
      const falta = alvo - soma(base);
      if (k === 0) { if (Math.abs(falta) <= 2) { escolha = base; break busca; } continue; }
      const apos = naoParc.filter((i) => i.date > corte && dias(i.date, p.date) <= 5).slice(0, 40);
      for (const c of combos(apos, k)) if (Math.abs(falta - soma(c)) <= 2) { escolha = [...base, ...c]; break busca; }
      const ultimos = naoParc.filter((i) => i.date <= corte && dias(corte, i.date) <= 2).slice(0, 40);
      for (const c of combos(ultimos, k)) if (Math.abs(falta + soma(c)) <= 2) { const fora = new Set(c.map((x) => x.id)); escolha = base.filter((x) => !fora.has(x.id)); break busca; }
    }
    if (!escolha) {
      // Não fechou centavo a centavo: usa o corte por data cuja soma mais se aproxima do valor pago, sem passar dele,
      // e registra a diferença para conferência
      let melhor: { base: ItemFatura[]; falta: number } | null = null;
      for (const pv of variantes) for (const corte of cortes) {
        const base = [...naoParc.filter((i) => i.date <= corte), ...pv];
        const falta = alvo - soma(base);
        if (falta >= -2 && (!melhor || falta < melhor.falta)) melhor = { base, falta };
      }
      escolha = melhor?.base ?? [];
      exata = false;
      diferencas.push({ pagamento: p.id, diferenca: Math.round(melhor ? melhor.falta : alvo) / 100 });
    }
    quitou.set(p.id, escolha.map((i) => i.id));
    escolha.forEach((i) => livres.delete(i.id));
  });
  return { quitou, pendentes: [...livres], exata, diferencas };
}
