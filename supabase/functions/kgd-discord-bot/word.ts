// Gera o roteiro em Word (.docx) no padrão da equipe: título, links clicáveis, partes em destaque e parágrafos.
const X = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const ehParte = (l: string) => /^\[?(opening|closing|chapter\s+\d+\b.*)\]?$/i.test(l.trim()) && l.trim().length <= 140;
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CAB = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const TABELA = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = TABELA[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// ZIP sem compressão: suficiente para um documento só de texto.
function zip(arqs: [string, string][]): Uint8Array {
  const te = new TextEncoder(), partes: Uint8Array[] = [], indice: Uint8Array[] = []; let pos = 0;
  for (const [nome, txt] of arqs) {
    const n = te.encode(nome), d = te.encode(txt), c = crc(d);
    const campos = (v: DataView, o: number) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true); v.setUint16(o + 6, 0, true); v.setUint16(o + 8, 0x5c21, true); v.setUint32(o + 10, c, true); v.setUint32(o + 14, d.length, true); v.setUint32(o + 18, d.length, true); v.setUint16(o + 22, n.length, true); };
    const l = new Uint8Array(30 + n.length), lv = new DataView(l.buffer); lv.setUint32(0, 0x04034b50, true); campos(lv, 4); l.set(n, 30);
    const k = new Uint8Array(46 + n.length), kv = new DataView(k.buffer); kv.setUint32(0, 0x02014b50, true); kv.setUint16(4, 20, true); campos(kv, 6); kv.setUint32(42, pos, true); k.set(n, 46);
    partes.push(l, d); indice.push(k); pos += l.length + d.length;
  }
  const tam = indice.reduce((a, b) => a + b.length, 0), f = new Uint8Array(22), fv = new DataView(f.buffer);
  fv.setUint32(0, 0x06054b50, true); fv.setUint16(8, arqs.length, true); fv.setUint16(10, arqs.length, true); fv.setUint32(12, tam, true); fv.setUint32(16, pos, true);
  const tudo = [...partes, ...indice, f], s = new Uint8Array(tudo.reduce((a, b) => a + b.length, 0)); let o = 0; for (const p of tudo) { s.set(p, o); o += p.length; }
  return s;
}

export function word(roteiro: string): Uint8Array {
  const rels: string[] = []; let primeira = true;
  const corpo = roteiro.replace(/^\ufeff/, '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const t = `<w:t xml:space="preserve">${X(l)}</w:t>`;
    if (primeira) { primeira = false; return `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r>${t}</w:r></w:p>`; }
    if (/^https?:\/\/\S+$/.test(l)) { rels.push(l); return `<w:p><w:pPr><w:spacing w:after="40"/></w:pPr><w:hyperlink r:id="rIdL${rels.length}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>${t}</w:r></w:hyperlink></w:p>`; }
    if (ehParte(l)) return `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r>${t}</w:r></w:p>`;
    return `<w:p><w:r>${t}</w:r></w:p>`;
  }).join('');
  const fonte = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/>';
  const est = (id: string, nome: string, ppr: string, rpr: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${nome}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  return zip([
    ['[Content_Types].xml', CAB + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
    ['_rels/.rels', CAB + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', CAB + `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${corpo}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/_rels/document.xml.rels', CAB + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>${rels.map((u, i) => `<Relationship Id="rIdL${i + 1}" Type="${R}/hyperlink" Target="${X(u)}" TargetMode="External"/>`).join('')}</Relationships>`],
    ['word/styles.xml', CAB + `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${fonte}<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${est('Title', 'Title', '<w:spacing w:before="0" w:after="200"/>', '<w:b/><w:sz w:val="30"/><w:szCs w:val="30"/>')}${est('Heading2', 'heading 2', '<w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="26"/><w:szCs w:val="26"/>')}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1155CC"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`],
  ]);
}

// Bloco muito longo vira parágrafos menores, sempre no fim de uma frase e sem mudar nenhuma palavra.
export function paragrafos(t: string, alvo = 420): string {
  return t.split('\n').flatMap((l) => {
    if (l.length <= 900) return [l];
    const frases = l.split(/(?<=[.!?…]["”’']?)\s+(?=["“‘']?[A-Z])/), s: string[] = []; let a = '';
    for (const f of frases) { if (a && a.length >= alvo * .7 && a.length + f.length > alvo) { s.push(a); a = f; } else a = a ? a + ' ' + f : f; }
    if (a) { if (s.length && a.length < 120) s[s.length - 1] += ' ' + a; else s.push(a); }
    return s.flatMap((p, i) => i ? ['', p] : [p]);
  }).join('\n');
}
