import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { requireArea } from "@/lib/context";
import { loadAccounts, loadCategories, loadMembers } from "@/lib/data";
import { aiKeyFor } from "@/lib/ai";
import { aiRecomendarGastos } from "@/lib/ai-tasks";
import { analisarGastos, dataBR, fatosParaIA, filtroQS, lerFiltro, mesLabel, type Recomendacoes } from "@/lib/gastos";

export const maxDuration = 60;

// Cores da marca
const INK = rgb(0.11, 0.09, 0.07), MUTED = rgb(0.45, 0.42, 0.38), LINE = rgb(0.88, 0.85, 0.8), GOLD = rgb(0.69, 0.52, 0.2), LOSS = rgb(0.64, 0.25, 0.19), SOFT = rgb(0.97, 0.95, 0.91), GAIN = rgb(0.31, 0.48, 0.32);
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: number, b: number) => { if (b <= 0) return "-"; const p = (v / b) * 100; return Math.abs(p) < 10 ? `${p.toFixed(1).replace(".", ",")}%` : `${Math.round(p)}%`; };
// Helvetica padrão (WinAnsi): mantém letras acentuadas e troca o que não pode ser desenhado
const ok = /[\x20-\x7E\xA0-\xFF–—‘’“”•…€]/;
const clean = (s: string) => [...String(s ?? "").normalize("NFC").replace(/→/g, "->").replace(/[\t\r\n]+/g, " ")].filter((c) => ok.test(c)).join("");

export async function GET(req: Request) {
  const ctx = await requireArea("lancamentos");
  const url = new URL(req.url);
  const sp: Record<string, string | string[]> = Object.fromEntries(url.searchParams.entries());
  sp.grupo = url.searchParams.getAll("grupo"); sp.cat = url.searchParams.getAll("cat");
  const f = lerFiltro(sp);
  const [allCats, accounts, members, me] = await Promise.all([
    loadCategories(ctx), loadAccounts(ctx), loadMembers(ctx),
    ctx.supabase.from("household_members").select("prefs").eq("household_id", ctx.household.id).eq("user_id", ctx.user.id).maybeSingle(),
  ]);
  const cats = allCats.filter((c) => c.scope === f.escopo);
  const a = await analisarGastos(ctx, f, cats, accounts, members);
  const qs = filtroQS(f);
  const cache = (me.data?.prefs as { gastosIA?: { key: string; data: Recomendacoes } } | null)?.gastosIA;
  let rec: Recomendacoes | null = cache && cache.key === qs ? cache.data : null;
  if (!rec && a.itens.length && url.searchParams.get("ia") !== "0") {
    const key = await aiKeyFor(ctx);
    if (key) {
      try {
        rec = await aiRecomendarGastos(key, fatosParaIA(a));
        await ctx.supabase.rpc("set_my_prefs", { hh: ctx.household.id, p: { gastosIA: { key: qs, at: new Date().toISOString(), data: rec } } });
      } catch { rec = null; }
    }
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle(`Relatório de gastos · ${f.label}`); pdf.setAuthor("Alvvo Finance"); pdf.setCreator("Alvvo Finance");
  const R = await pdf.embedFont(StandardFonts.Helvetica), B = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 44, CW = W - M * 2;
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const need = (h: number) => { if (y - h < M + 18) newPage(); };
  const text = (s: string, x: number, size = 9, font: PDFFont = R, color = INK) => page.drawText(clean(s), { x, y, size, font, color });
  const right = (s: string, xr: number, size = 9, font: PDFFont = R, color = INK) => { const t = clean(s); page.drawText(t, { x: xr - font.widthOfTextAtSize(t, size), y, size, font, color }); };
  const fit = (s: string, w: number, size: number, font: PDFFont = R) => { let t = clean(s); if (font.widthOfTextAtSize(t, size) <= w) return t; while (t.length > 1 && font.widthOfTextAtSize(t + "…", size) > w) t = t.slice(0, -1); return t + "…"; };
  const wrap = (s: string, w: number, size: number, font: PDFFont = R) => {
    const out: string[] = []; let line = "";
    for (const word of clean(s).split(" ")) { const t = line ? `${line} ${word}` : word; if (font.widthOfTextAtSize(t, size) > w && line) { out.push(line); line = word; } else line = t; }
    if (line) out.push(line); return out;
  };
  const para = (s: string, x = M, w = CW, size = 9, font: PDFFont = R, color = INK, lh = 12.5) => { for (const l of wrap(s, w, size, font)) { need(lh); text(l, x, size, font, color); y -= lh; } };
  const rule = (c = LINE) => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: c });
  const h2 = (s: string) => { need(40); y -= 8; text(s, M, 13, B); y -= 6; page.drawLine({ start: { x: M, y }, end: { x: M + 28, y }, thickness: 1.5, color: GOLD }); y -= 14; };

  // Cabeçalho
  page.drawRectangle({ x: 0, y: H - 108, width: W, height: 108, color: rgb(0.11, 0.09, 0.07) });
  y = H - 44; text("ALVVO FINANCE", M, 9, B, GOLD); y -= 24;
  text(f.tipo === "despesa" ? "Relatório de gastos" : f.tipo === "receita" ? "Relatório de receitas" : "Relatório de investimentos", M, 20, B, rgb(0.96, 0.94, 0.89)); y -= 18;
  text(`${f.label} · ${f.escopo === "pj" ? "Empresa (PJ)" : "Pessoal"} · ${ctx.household.name}`, M, 9.5, R, rgb(0.85, 0.8, 0.72));
  y = H - 128;
  const filtros: string[] = [];
  if (f.origem) filtros.push(f.origem === "conta" ? "só conta corrente" : "só cartões");
  if (f.conta) filtros.push(accounts.find((x) => x.id === f.conta)?.name ?? "conta");
  if (f.quem) filtros.push(members.find((m) => m.user_id === f.quem)?.display_name ?? "membro");
  if (f.grupos.length) filtros.push(`setores: ${f.grupos.join(", ")}`);
  if (f.cats.length) filtros.push(`categorias: ${f.cats.map((id) => cats.find((c) => c.id === id)?.name ?? "").filter(Boolean).join(", ")}`);
  if (f.q) filtros.push(`busca: "${f.q}"`);
  para(`Filtros: ${filtros.length ? filtros.join(" · ") : "todos os lançamentos do período"}. ${f.criterio === "caixa" ? "Meses pelo pagamento, como no banco: cada pagamento de fatura (inclusive antecipado) quita as compras feitas até a data dele, que entram com o valor cheio no mês do pagamento; as compras posteriores entram no mês do pagamento seguinte. Mesmo critério de Lançamentos, Fluxo e Visão geral." : "Meses pela data de cada compra, independentemente de quando a fatura foi paga."} Pagamentos de fatura e transferências não entram. Gerado em ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.`, M, CW, 8, R, MUTED, 11);
  y -= 6;

  // Resumo em caixas
  const boxes: [string, string, string][] = [
    ["Total no período", brl(a.total), a.totalPrev ? `${a.total >= a.totalPrev ? "+" : "-"}${pct(Math.abs(a.total - a.totalPrev), a.totalPrev)} vs. período anterior` : "sem período anterior"],
    ["Média por mês", brl(a.total / Math.max(1, a.meses)), `${a.meses} ${a.meses === 1 ? "mês" : "meses"}`],
    ["Parcelamentos", brl(a.totalParcelado), `${pct(a.totalParcelado, a.total)} do total · à vista ${brl(a.total - a.totalParcelado)}`],
    ["Fora do total", brl(a.totalFora), "reembolsáveis e similares"],
  ];
  need(62);
  const bw = (CW - 18) / 4;
  boxes.forEach(([l, v, s], i) => {
    const x = M + i * (bw + 6);
    page.drawRectangle({ x, y: y - 52, width: bw, height: 56, color: SOFT });
    page.drawText(clean(l.toUpperCase()), { x: x + 8, y: y - 10, size: 6.5, font: B, color: MUTED });
    page.drawText(clean(v), { x: x + 8, y: y - 28, size: 13, font: B, color: INK });
    page.drawText(fit(s, bw - 14, 7), { x: x + 8, y: y - 42, size: 7, font: R, color: MUTED });
  });
  y -= 70;
  if (!a.itens.length) { para("Nenhum lançamento neste filtro."); }

  // Recomendações da IA
  if (rec) {
    h2("Recomendações");
    para(rec.resumo, M, CW, 9.5, R, INK, 13);
    const bloco = (t: string, its: { titulo: string; detalhe: string; economia?: string }[]) => {
      if (!its.length) return;
      y -= 4; need(30); text(t.toUpperCase(), M, 7.5, B, GOLD); y -= 13;
      for (const x of its) { para(`•  ${x.titulo}. ${x.detalhe}${x.economia ? ` Economia estimada: ${x.economia}.` : ""}`, M + 4, CW - 4, 9, R, INK, 12.5); y -= 3; }
    };
    bloco("Pontos de atenção", rec.atencao); bloco("O que revisar", rec.revisar); bloco("Como controlar melhor", rec.dicas);
  }
  if (a.atencao.length) {
    h2(rec ? "Sinais calculados" : "Pontos de atenção");
    for (const x of a.atencao) { need(26); page.drawCircle({ x: M + 3, y: y + 3, size: 2.5, color: x.nivel === "alta" ? LOSS : GOLD }); text(x.titulo, M + 12, 9.5, B); y -= 12.5; para(x.detalhe, M + 12, CW - 12, 8.5, R, MUTED, 11.5); y -= 3; }
  }

  // Por setor e categoria
  if (a.grupos.length) {
    h2("Por setor e categoria");
    const cols = { cat: M, tot: M + 262, pc: M + 300, mes: M + 368, ant: M + 438, orc: W - M };
    const head = () => { need(18); text("Setor / categoria", cols.cat, 7, B, MUTED); right("Total", cols.tot, 7, B, MUTED); right("%", cols.pc, 7, B, MUTED); right("Por mês", cols.mes, 7, B, MUTED); right("Anterior", cols.ant, 7, B, MUTED); right("Orçado", cols.orc, 7, B, MUTED); y -= 6; rule(); y -= 11; };
    head();
    const base = a.total + a.totalFora;
    for (const g of a.grupos) {
      need(30);
      page.drawRectangle({ x: M - 4, y: y - 4, width: CW + 8, height: 15, color: SOFT });
      text(fit(`${g.grp}  (${g.n})`, 190, 9.5, B), cols.cat, 9.5, B); right(brl(g.total), cols.tot, 9.5, B); right(pct(g.total, base), cols.pc, 8.5); right(brl(g.total / Math.max(1, a.meses)), cols.mes, 8.5); right(g.prev ? brl(g.prev) : "-", cols.ant, 8.5, R, g.prev && g.total > g.prev * 1.2 ? LOSS : MUTED); right(g.planned ? brl(g.planned) : "-", cols.orc, 8.5, R, MUTED);
      y -= 15;
      for (const c of g.cats) {
        if (y - 12 < M + 18) { newPage(); head(); }
        text(fit(`${c.name}${c.fora ? " (fora do total)" : ""}  · ${c.n}`, 190, 8.5), cols.cat + 10, 8.5);
        right(brl(c.total), cols.tot, 8.5); right(pct(c.total, base), cols.pc, 8, R, MUTED); right(brl(c.total / Math.max(1, a.meses)), cols.mes, 8, R, MUTED);
        right(c.prev ? brl(c.prev) : "-", cols.ant, 8, R, c.prev && c.total > c.prev * 1.2 ? LOSS : MUTED); right(c.planned ? brl(c.planned) : "-", cols.orc, 8, R, c.planned && c.total > c.planned ? LOSS : MUTED);
        y -= 12;
      }
      y -= 3;
    }
    need(16); rule(INK); y -= 12; text("Total do período", cols.cat, 9.5, B); right(brl(a.total), cols.tot, 9.5, B); y -= 12;
    if (a.totalFora) { text("Fora do total (reembolsáveis)", cols.cat, 8.5, R, MUTED); right(brl(a.totalFora), cols.tot, 8.5, R, MUTED); y -= 12; }
  }

  // Mês a mês: compras à vista (do próprio mês) x parcelas de compras anteriores
  if (a.porMes.length > 1) {
    h2("Mês a mês");
    para("Barra escura: compras feitas à vista no mês. Barra clara: parcelas de compras parceladas.", M, CW, 8, R, MUTED, 11); y -= 2;
    const max = Math.max(1, ...a.porMes.map((m) => m.total));
    need(14); right("À vista", W - M - 150, 7, B, MUTED); right("Parcelas", W - M - 75, 7, B, MUTED); right("Total", W - M, 7, B, MUTED); y -= 12;
    for (const m of a.porMes) {
      need(14); text(mesLabel(m.mes), M, 8.5, R, MUTED);
      const larg = CW - 290, av = Math.max(0, m.total - m.parcelado);
      page.drawRectangle({ x: M + 50, y: y - 1, width: Math.max(1, larg * av / max), height: 7, color: LOSS, opacity: 0.8 });
      if (m.parcelado > 0) page.drawRectangle({ x: M + 50 + larg * av / max, y: y - 1, width: Math.max(1, larg * m.parcelado / max), height: 7, color: GOLD, opacity: 0.55 });
      right(brl(av), W - M - 150, 8, R, MUTED); right(brl(m.parcelado), W - M - 75, 8, R, MUTED); right(brl(m.total), W - M, 8.5); y -= 13;
    }
  }

  // Estabelecimentos
  if (a.estab.length) {
    h2("Maiores estabelecimentos");
    for (const e of a.estab.slice(0, 15)) {
      need(13); text(fit(e.nome, 220, 8.5, B), M, 8.5, B); text(fit(`${e.catName} · ${e.n} ${e.n === 1 ? "compra" : "compras"} · ${e.meses} ${e.meses === 1 ? "mês" : "meses"}`, 200, 8), M + 230, 8, R, MUTED); right(brl(e.total), W - M, 8.5); y -= 12.5;
    }
  }

  // Recorrências
  if (a.recorrentes.length) {
    h2("Recorrências e assinaturas");
    para("Cobranças que se repetem em 3 meses ou mais, considerando os últimos 6 meses.", M, CW, 8, R, MUTED, 11); y -= 2;
    for (const r of a.recorrentes.slice(0, 25)) {
      need(13); text(fit(`${r.nome}${r.assinatura ? "  [assinatura]" : ""}`, 215, 8.5, B), M, 8.5, B); text(fit(`${r.catName} · ${r.meses} meses · últ. ${dataBR(r.ultimo).slice(0, 5)}`, 128, 8), M + 222, 8, R, MUTED);
      right(`${brl(r.media)}/mês`, W - M - 80, 8.5); right(`${brl(r.anual)}/ano`, W - M, 8, R, MUTED); y -= 12.5;
    }
    const subs = a.recorrentes.filter((r) => r.assinatura);
    if (subs.length) { y -= 2; need(13); text(`Assinaturas: ${brl(subs.reduce((s, r) => s + r.media, 0))} por mês, ${brl(subs.reduce((s, r) => s + r.anual, 0))} por ano.`, M, 9, B, GAIN); y -= 13; }
  }

  // Parcelamentos: em que parcela está cada compra e quanto ainda falta
  const parcs = a.itens.filter((i) => i.parcela && i.amount > 0);
  if (parcs.length) {
    h2("Compras parceladas");
    para("Parcela cobrada no período (n de N), quantas faltam e o valor que ainda vai entrar nas próximas faturas.", M, CW, 8, R, MUTED, 11); y -= 2;
    // Mantém a parcela mais recente de cada compra
    const ult = new Map<string, typeof parcs[number]>();
    for (const i of parcs) { const k = `${i.merchant}|${i.parcela!.de}|${i.amount.toFixed(2)}`; const o = ult.get(k); if (!o || i.parcela!.n > o.parcela!.n) ult.set(k, i); }
    const lista = [...ult.values()].sort((x, z) => (z.parcela!.de - z.parcela!.n) * z.amount - (x.parcela!.de - x.parcela!.n) * x.amount);
    need(16); text("Compra", M, 7, B, MUTED); right("Parcela", M + 300, 7, B, MUTED); right("Valor", M + 370, 7, B, MUTED); right("Faltam", M + 420, 7, B, MUTED); right("A pagar", W - M, 7, B, MUTED); y -= 6; rule(); y -= 11;
    let falta = 0;
    for (const i of lista) {
      const p = i.parcela!, resta = Math.max(0, p.de - p.n), vr = resta * i.amount; falta += vr;
      need(12);
      text(fit(i.description, 240, 8), M, 8); right(`${p.n}/${p.de}`, M + 300, 8, B, p.n >= p.de ? GAIN : p.n / p.de < 0.5 ? LOSS : GOLD);
      right(brl(i.amount), M + 370, 8); right(resta ? String(resta) : "última", M + 420, 8, R, MUTED); right(resta ? brl(vr) : "-", W - M, 8);
      y -= 11.5;
    }
    need(14); rule(INK); y -= 12; text("Ainda a pagar nas próximas faturas", M, 9, B); right(brl(falta), W - M, 9, B); y -= 12;
  }

  // Itens por setor e categoria
  if (a.itens.length) {
    newPage();
    h2("Lançamentos por setor e categoria");
    for (const g of a.grupos) {
      need(34); text(g.grp, M, 11, B); right(brl(g.total), W - M, 11, B); y -= 6; rule(GOLD); y -= 12;
      for (const c of g.cats) {
        const its = a.itens.filter((i) => (i.cat?.id ?? "_sem") === c.id);
        need(28); text(`${c.name}${c.fora ? " (fora do total)" : ""}`, M + 6, 9, B, rgb(0.3, 0.26, 0.2)); right(`${c.n} ${c.n === 1 ? "lançamento" : "lançamentos"} · ${brl(c.total)}`, W - M, 8.5, B, rgb(0.3, 0.26, 0.2)); y -= 12;
        for (const i of its) {
          need(11.5);
          text(dataBR(i.date).slice(0, 5) + "/" + i.date.slice(2, 4), M + 12, 7.8, R, MUTED);
          const larg = (i.original != null ? 205 : 250) - (i.parcela ? 34 : 0);
          const desc = fit(i.description, larg, 8);
          text(desc, M + 60, 8);
          // Parcela: (n/N) — vermelho no começo, dourado na metade final, verde na última
          if (i.parcela) page.drawText(`(${i.parcela.n}/${i.parcela.de})`, { x: M + 60 + R.widthOfTextAtSize(desc, 8) + 4, y, size: 7.5, font: B, color: i.parcela.n >= i.parcela.de ? GAIN : i.parcela.n / i.parcela.de < 0.5 ? LOSS : GOLD });
          text(fit(`${i.account ?? (i.cartao ? "cartão" : "conta")}${i.member ? ` · ${i.member}` : ""}`, i.original != null ? 95 : 130, 7.5), M + (i.original != null ? 270 : 318), 7.5, R, MUTED);
          right(i.original != null ? `${brl(i.amount)} (de ${brl(i.original)})` : brl(i.amount), W - M, 8, R, i.amount < 0 ? GAIN : INK);
          y -= 11;
        }
        y -= 4;
      }
      y -= 6;
    }
  }

  // Rodapé com numeração
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(clean(`Alvvo Finance · ${f.label} · página ${i + 1} de ${pages.length}`), { x: M, y: 24, size: 7, font: R, color: MUTED }));

  const bytes = await pdf.save();
  const nome = `relatorio-${f.tipo === "despesa" ? "gastos" : f.tipo}-${f.de}-a-${f.ate}.pdf`;
  return new Response(Buffer.from(bytes), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${nome}"`, "cache-control": "no-store" } });
}
