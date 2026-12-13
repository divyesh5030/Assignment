export type ProgrammeCategory =
  | 'Education'
  | 'Health'
  | 'Environment'
  | 'Arts and culture'
  | 'Community'
  | 'Other';

const PROGRAMME_KEYWORDS: Record<Exclude<ProgrammeCategory, 'Other'>, string[]> = {
  Education: [
    'school',
    'student',
    'students',
    'pupils',
    'literacy',
    'numeracy',
    'stem',
    'curriculum',
    'classroom',
    'teacher',
    'teachers',
    'learning',
    'scholarship',
    'college',
    'university',
    'tutoring',
    'reading',
    'education',
    'youth training',
  ],
  Health: [
    'health',
    'mental health',
    'clinic',
    'medical',
    'patient',
    'patients',
    'hospital',
    'wellbeing',
    'therapy',
    'counselling',
    'counseling',
    'disability',
    'nursing',
    'nutrition',
    'rehabilitation',
    'recovery',
    'recovering',
    'addiction',
    'healthcare',
    'nhs',
  ],
  Environment: [
    'environment',
    'climate',
    'biodiversity',
    'wildlife',
    'conservation',
    'renewable',
    'solar',
    'carbon',
    'recycling',
    'woodland',
    'trees',
    'river',
    'wetland',
    'sustainability',
    'eco',
    'green space',
    'habitat',
    'pollinator',
    'pollinators',
    'wildflower',
    'wildflowers',
    'hives',
    'park',
    'parks',
    'planting',
    'ecology',
  ],
  'Arts and culture': [
    'arts',
    'art',
    'culture',
    'cultural',
    'music',
    'theatre',
    'theater',
    'museum',
    'gallery',
    'heritage',
    'dance',
    'film',
    'creative',
    'exhibition',
    'festival',
    'choir',
    'orchestra',
    'drama',
  ],
  Community: [
    'community',
    'neighbourhood',
    'neighborhood',
    'volunteers',
    'volunteer',
    'food bank',
    'foodbank',
    'homeless',
    'homelessness',
    'elderly',
    'isolated',
    'loneliness',
    'civic',
    'local hall',
    'social hub',
    'youth club',
    'mutual aid',
  ],
};

export function classifyProgramme(text: string): {
  programme: ProgrammeCategory;
  confidence: number;
} {
  const lower = text.toLowerCase();
  const scores: Array<{ category: Exclude<ProgrammeCategory, 'Other'>; hits: number }> = [];

  for (const [category, keywords] of Object.entries(PROGRAMME_KEYWORDS) as Array<
    [Exclude<ProgrammeCategory, 'Other'>, string[]]
  >) {
    let hits = 0;
    for (const kw of keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = lower.match(new RegExp(`\\b${escaped}\\b`, 'g'));
      if (matches) hits += matches.length;
    }
    if (hits > 0) {
      scores.push({ category, hits });
    }
  }

  if (scores.length === 0) {
    return { programme: 'Other', confidence: 0.4 };
  }

  scores.sort((a, b) => b.hits - a.hits);
  const top = scores[0]!;
  const second = scores[1];
  const margin = second ? top.hits - second.hits : top.hits;

  const rawConf = 0.55 + Math.min(0.35, top.hits * 0.06) + Math.min(0.08, margin * 0.03);
  const confidence = Number(Math.min(0.96, rawConf).toFixed(2));

  return {
    programme: top.category,
    confidence,
  };
}
