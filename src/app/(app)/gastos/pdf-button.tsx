"use client";

import { useState } from "react";

/** Link de download com aviso enquanto o PDF é gerado (pode levar alguns segundos com a IA). */
export function PdfButton({ href }: { href: string }) {
  const [gerando, setGerando] = useState(false);
  return (
    <a href={href} className="btn" aria-busy={gerando}
      onClick={() => { setGerando(true); setTimeout(() => setGerando(false), 45000); }}>
      {gerando ? "Gerando PDF… aguarde" : "Baixar relatório em PDF"}
    </a>
  );
}
