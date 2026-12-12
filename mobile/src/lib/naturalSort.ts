// File name order, same rule as the server (backend/app/services/storage.py natural_key).

type Part = [number, number, string];

function parts(name: string): Part[] {
  const out: Part[] = [];
  for (const chunk of name.toLowerCase().split(/(\d+)/)) {
    if (/^\d+$/.test(chunk)) out.push([0, Number(chunk), '']);
    else if (chunk) out.push([1, 0, chunk]);
  }
  return out;
}

/** Numbers by value, before text: "2.png" < "10.png" < "a.png". */
export function naturalCompare(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  for (let k = 0; k < Math.min(pa.length, pb.length); k++) {
    const [ka, na, sa] = pa[k];
    const [kb, nb, sb] = pb[k];
    if (ka !== kb) return ka - kb;
    if (na !== nb) return na - nb;
    if (sa !== sb) return sa < sb ? -1 : 1;
  }
  return pa.length - pb.length;
}
