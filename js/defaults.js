// Vorgaben: Gebindegrößen, Produktliste, Lagerorte, Verwendungszwecke.
// Nährstoffe in % (N, P2O5, K2O, MgO, S, CaO) – Richtwerte, in der App änderbar.

const bb = s => ({ l: `Big Bag ${s} kg`, s });
const sack = s => ({ l: `Sack ${s} kg`, s });

export const SAAT_GRUPPEN = {
  mais: 'Saatmais',
  gras: 'Grassamen / Mischungen',
  getreide: 'Getreide (Grünschnittroggen, Hafer …)',
  sonstiges: 'Sonstiges Saatgut',
};

export function packsFor(p) {
  if (!p) return [];
  if (p.cat === 'duenger') {
    return [bb(500), bb(600), bb(700), bb(750), bb(1000), sack(20), sack(25), sack(30), sack(40), sack(50)];
  }
  switch (p.group) {
    case 'mais': return [{ l: 'Einheit (50.000 Körner)', s: 1 }];
    case 'gras': return [sack(5), sack(10), sack(15), sack(20), sack(25)];
    case 'getreide': return [sack(25), sack(30), sack(50), bb(500), bb(1000)];
    default: return [sack(5), sack(10), sack(20), sack(25), sack(30), sack(50), bb(500), bb(1000)];
  }
}

const d = (name, n = {}) => ({ cat: 'duenger', name, unit: 'kg', nut: { N: 0, P: 0, K: 0, Mg: 0, S: 0, Ca: 0, ...n } });
const s = (name, group) => ({ cat: 'saatgut', name, group, unit: group === 'mais' ? 'E' : 'kg', nut: {} });

export const DEFAULT_PRODUCTS = [
  d('NP 18/46 (DAP)', { N: 18, P: 46 }),
  d('Alzon 46', { N: 46 }),
  d('Harnstoff 46', { N: 46 }),
  d('NAC 27 (KAS 27 % Gran, Linzer)', { N: 27 }),
  d('Kali 60', { K: 60 }),
  d('NPK 15-15-15', { N: 15, P: 15, K: 15 }),
  d('Schwefelsaures Ammoniak (21 N + 24 S)', { N: 21, S: 24 }),
  d('Ammonsulfatsalpeter (26 N + 13 S)', { N: 26, S: 13 }),
  d('Tripel-Superphosphat 46', { P: 46 }),
  d('Kieserit (25 MgO + 20 S)', { Mg: 25, S: 20 }),
  s('Saatmais', 'mais'),
  s('Grünland-Nachsaatmischung', 'gras'),
  s('Feldfutter / Kleegras', 'gras'),
  s('Grünschnittroggen', 'getreide'),
  s('Hafer', 'getreide'),
];

export const DEFAULT_LOCATIONS = ['Hauptlager'];
export const DEFAULT_SUPPLIERS = ['Lagerhaus'];
export const DEFAULT_PURPOSES = ['Mais', 'Grünland', 'Grünland-Nachsaat', 'Feldfutter', 'Grünschnittroggen', 'Getreide', 'Zwischenfrucht'];

export const NUTRIENTS = [
  ['N', 'N'], ['P', 'P₂O₅'], ['K', 'K₂O'], ['Mg', 'MgO'], ['S', 'S'], ['Ca', 'CaO'],
];
