// Pre-built starter tracks + the space level.
export const LEVELS = [
  { id: 'sunny', name: 'Sunny Loop', type: 'track',
    pieces: ['start', 'straight', 'booster', 'straight', 'loop', 'straight', 'curveR', 'curveR', 'straight', 'booster', 'straight', 'rampUp', 'rampDown', 'straight', 'finish'] },
  { id: 'canyon', name: 'Canyon Jump', type: 'track',
    pieces: ['start', 'booster', 'straight', 'rampUp', 'straight', 'booster', 'jump', 'straight', 'curveL', 'rampDown', 'straight', 'curveL', 'booster', 'loop', 'straight', 'finish'] },
  { id: 'twister', name: 'Twister Towers', type: 'track',
    pieces: ['start', 'booster', 'rampUp', 'rampUp', 'curveR', 'straight', 'curveR', 'rampDown', 'booster', 'loop', 'curveL', 'jump', 'curveL', 'rampDown', 'booster', 'straight', 'loop', 'finish'] },
  { id: 'space', name: 'Orbit Hop', type: 'space' },
  { id: 'custom', name: 'My Track', type: 'track', pieces: ['start'] },
];
