// Mini-PDF-maker (geen bibliotheken nodig): tekst in Helvetica, lijnen en gekleurde vlakken op één A4.
// Coördinaten in punten, (0,0) linksonder; A4 = 595 x 842.

// Breedtes van Helvetica (per 1000) voor de tekens die we vaak gebruiken; rest ≈ 556.
const BREED = {
  " ": 278, "!": 278, '"': 355, "#": 556, "%": 889, "&": 667, "'": 191, "(": 333, ")": 333, "*": 389, "+": 584,
  ",": 278, "-": 333, ".": 278, "/": 278, ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722,
  O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556,
  o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500, "€": 556,
};

export function tekstBreedte(tekst, grootte, vet = false) {
  let w = 0;
  for (const c of String(tekst)) w += BREED[c] ?? 556;
  return (w / 1000) * grootte * (vet ? 1.05 : 1);
}

// Tekst naar WinAnsi-bytes (als "binaire" string) + PDF-escapes.
function ansi(tekst) {
  let uit = "";
  for (const c of String(tekst)) {
    let code = c === "€" ? 0x80 : c === "’" ? 0x92 : c === "‘" ? 0x91 : c === "“" ? 0x93 : c === "”" ? 0x94 : c === "–" ? 0x96 : c === "—" ? 0x97 : c.charCodeAt(0);
    if (code > 255) code = 0x3f; // ?
    const ch = String.fromCharCode(code);
    uit += ch === "(" || ch === ")" || ch === "\\" ? "\\" + ch : ch;
  }
  return uit;
}

export class Pagina {
  constructor() {
    this.ops = [];
  }
  tekst(x, y, tekst, { grootte = 10, vet = false, kleur = [0.12, 0.14, 0.16], rechts = false } = {}) {
    const xx = rechts ? x - tekstBreedte(tekst, grootte, vet) : x;
    this.ops.push(`${kleur.join(" ")} rg BT /${vet ? "F2" : "F1"} ${grootte} Tf ${xx.toFixed(2)} ${y.toFixed(2)} Td (${ansi(tekst)}) Tj ET`);
  }
  lijn(x1, y1, x2, y2, { kleur = [0.8, 0.83, 0.85], dikte = 0.6 } = {}) {
    this.ops.push(`${kleur.join(" ")} RG ${dikte} w ${x1} ${y1} m ${x2} ${y2} l S`);
  }
  vlak(x, y, w, h, kleur) {
    this.ops.push(`${kleur.join(" ")} rg ${x} ${y} ${w} ${h} re f`);
  }
  // Lange tekst over meerdere regels; geeft de nieuwe y terug.
  alinea(x, y, tekst, maxBreedte, opties = {}) {
    const g = opties.grootte || 10;
    let regel = "";
    for (const woord of String(tekst).split(/\s+/)) {
      const probeer = regel ? `${regel} ${woord}` : woord;
      if (tekstBreedte(probeer, g) > maxBreedte && regel) {
        this.tekst(x, y, regel, opties);
        y -= g * 1.35;
        regel = woord;
      } else regel = probeer;
    }
    if (regel) { this.tekst(x, y, regel, opties); y -= g * 1.35; }
    return y;
  }
  pdf() {
    const inhoud = this.ops.join("\n");
    const objecten = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
      `<< /Length ${inhoud.length} >>\nstream\n${inhoud}\nendstream`,
    ];
    let uit = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
    const plekken = [];
    objecten.forEach((o, i) => {
      plekken.push(uit.length);
      uit += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = uit.length;
    uit += `xref\n0 ${objecten.length + 1}\n0000000000 65535 f \n`;
    for (const p of plekken) uit += `${String(p).padStart(10, "0")} 00000 n \n`;
    uit += `trailer\n<< /Size ${objecten.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const bytes = new Uint8Array(uit.length);
    for (let i = 0; i < uit.length; i++) bytes[i] = uit.charCodeAt(i) & 0xff;
    return bytes;
  }
}
