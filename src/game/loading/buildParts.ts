/**
 * The parts of building a world in the order they come: each one's share of
 * the work (milliseconds measured on a PC, first visit) and what the loading
 * screen says meanwhile.
 */
export const BUILD_PARTS = {
  plan: { weight: 70, line: 'Laying out the streets' },
  roads: { weight: 350, line: 'Raising the overpasses' },
  rails: { weight: 300, line: 'Fitting the guard rails' },
  walls: { weight: 160, line: 'Fitting the guard rails' },
  streets: { weight: 70, line: 'Painting the crossings' },
  shaders: { weight: 200, line: 'Setting up the lights' },
  cars: { weight: 160, line: 'Parking the cars' },
  sidewalks: { weight: 200, line: 'Opening the sidewalks' },
  races: { weight: 100, line: 'Opening the sidewalks' },
  roadworks: { weight: 320, line: 'Paving the roads' },
  blocks: { weight: 30, line: 'Putting up the buildings' },
  dressing: { weight: 70, line: 'Planting the trees' },
  lamps: { weight: 140, line: 'Putting up the street lamps' },
  picture: { weight: 80, line: 'Waking up the drivers' },
  drivers: { weight: 260, line: 'Ready to roll' },
} as const satisfies Record<string, { weight: number; line: string }>;

export const BUILD_WEIGHTS: Readonly<Record<string, number>> = Object.fromEntries(Object.entries(BUILD_PARTS).map(([part, { weight }]) => [part, weight]));

export const buildLine = (part: string): string => (part in BUILD_PARTS ? BUILD_PARTS[part as keyof typeof BUILD_PARTS].line : '');
