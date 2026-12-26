// Canonical Kingdom of Lotus Citizens tiers and card editions.
// Derived from the 30-persona focus group & 3-round IMPRD review
// (web/lotus-net/review/citizens-tiers-imprd.md).
//
// Everyone in Lotusia is a Citizen with equal voice and identical mining rules.
// Monthly patronage on Patreon funds open-source Lotus development and unlocks
// engraved material editions of the Citizen ID card.

export const CITIZEN_TIERS = [
  {
    id: 'citizen',
    rank: 0,
    name: 'Citizen',
    priceLabel: 'Free',
    minCents: 0,
    edition: 'Plum Linen',
    mrzCode: 'CITIZEN',
    sealLabel: 'Civic Seal · Citizen',
    altMaterial: 'Deep plum linen card with cream-gold guilloché rosette and embossed lotus seal',
    summary: 'Full membership, equal voice, browser mining, local groups, and the classic engraved Citizen card.',
    cardPack: { sponsored: false, packSize: 0, cooldownDays: 0, label: 'Self-print 300-DPI MOO files anytime' },
    perks: [
      'Classic Plum Linen engraved Citizen ID card + MOO 300-DPI print files',
      'Browser mining pool & local community groups',
      'Equal voice — identical protocol & mining rules for all',
    ],
  },
  {
    id: 'supporter',
    rank: 1,
    name: 'Supporter',
    priceLabel: '$5 / mo',
    minCents: 500,
    edition: 'Brushed Pewter',
    mrzCode: 'SUPPORTER',
    sealLabel: 'Pewter Press · Development Backer',
    altMaterial: 'Brushed pewter metallic card with interlocking silver wave guilloché and silver-struck lotus crest',
    summary: 'Back independent Lotus development with engineering build notes, Discord role sync, and the Brushed Pewter edition.',
    cardPack: { sponsored: false, packSize: 0, cooldownDays: 0, label: 'Self-print 300-DPI MOO files anytime' },
    perks: [
      'Brushed Pewter metallic Citizen ID card + MOO 300-DPI print files',
      'Patron engineering build notes & dev retrospectives',
      'Optional Discord role sync & Plum Linen edition included',
    ],
  },
  {
    id: 'steward',
    rank: 2,
    name: 'Steward',
    priceLabel: '$25 / mo',
    minCents: 2500,
    edition: 'Burnished Bronze',
    mrzCode: 'STEWARD',
    sealLabel: 'Copperplate Mint · Commons Steward',
    altMaterial: 'Warm burnished bronze card with dual-ring lathe guilloché and copperplate lotus medallion',
    summary: 'Sustain core protocol work on lotusd, Vase, and Explorer—includes a Lotus-paid 50-pack of glossy 2-sided cards every 6 months.',
    cardPack: { sponsored: true, packSize: 50, cooldownDays: 180, label: '50 glossy 2-sided cards every 6 months (Lotus-paid)' },
    perks: [
      'Burnished Bronze copperplate Citizen ID card edition',
      '50 glossy 2-sided physical cards shipped free every 6 months (or MOO self-print anytime)',
      'Everything in Supporter, plus all lower card editions',
    ],
  },
  {
    id: 'patron',
    rank: 3,
    name: 'Patron',
    priceLabel: '$50 / mo',
    minCents: 5000,
    edition: 'Imperial Amethyst & Gold',
    mrzCode: 'PATRON',
    sealLabel: 'Gold Leaf · Protocol Patron',
    altMaterial: 'Imperial amethyst velvet card with champagne-gold foil filigree and radiant sunburst lotus seal',
    summary: 'Underwrite major open-source milestones—includes a Lotus-paid 100-pack of glossy 2-sided cards every 3 months.',
    cardPack: { sponsored: true, packSize: 100, cooldownDays: 90, label: '100 glossy 2-sided cards every 3 months (Lotus-paid)' },
    perks: [
      'Imperial Amethyst & Gold foil Citizen ID card edition',
      '100 glossy 2-sided physical cards shipped free every 3 months (or MOO self-print anytime)',
      'Optional name or handle credit in release acknowledgments',
    ],
  },
  {
    id: 'benefactor',
    rank: 4,
    name: 'Benefactor',
    priceLabel: '$100 / mo',
    minCents: 10000,
    edition: 'Obsidian Mint',
    mrzCode: 'BENEFACTOR',
    sealLabel: 'Obsidian Mint · Holographic Kinegram',
    altMaterial: 'Matte obsidian titanium card with iridescent holographic kinegram security strip and prismatic foil sheen',
    summary: 'Flagship open-source patronage—includes a Lotus-paid 100-pack of glossy 2-sided cards every 2 months.',
    cardPack: { sponsored: true, packSize: 100, cooldownDays: 60, label: '100 glossy 2-sided cards every 2 months (Lotus-paid)' },
    perks: [
      'Obsidian Mint card edition with holographic kinegram strip',
      '100 glossy 2-sided physical cards shipped free every 2 months (or MOO self-print anytime)',
      'Priority listing in optional release acknowledgments',
    ],
  },
]

export const TIER_BY_ID = Object.fromEntries(CITIZEN_TIERS.map(t => [t.id, t]))

const TITLE_ALIASES = {
  citizen: 'citizen',
  supporter: 'supporter',
  // Before "sponsor": titles match the first name they contain.
  'founding sponsor': 'benefactor',
  sponsor: 'supporter',
  steward: 'steward',
  contributor: 'steward',
  patron: 'patron',
  benefactor: 'benefactor',
  founder: 'benefactor',
  sovereign: 'benefactor',
}

export function resolveTier({ recognition = '', entitledCents = 0, showTitle = true } = {}) {
  if (!showTitle) return TIER_BY_ID.citizen
  const clean = String(recognition || '').trim().toLowerCase()
  for (const [alias, id] of Object.entries(TITLE_ALIASES)) {
    if (clean === alias || clean.includes(alias)) return TIER_BY_ID[id]
  }
  const cents = Number(entitledCents) || 0
  if (cents >= 10000) return TIER_BY_ID.benefactor
  if (cents >= 5000) return TIER_BY_ID.patron
  if (cents >= 1500) return TIER_BY_ID.steward
  if (cents >= 500) return TIER_BY_ID.supporter
  return TIER_BY_ID.citizen
}

export function unlockedTiers(tierId) {
  const active = TIER_BY_ID[tierId] || TIER_BY_ID.citizen
  return CITIZEN_TIERS.filter(t => t.rank <= active.rank)
}
