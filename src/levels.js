// Pre-built starter tracks + v6 fork tracks + the space level.
export const LEVELS = [
  { id: 'sunny', name: 'Sunny Loop', type: 'track',
    pieces: ['start', 'straight', 'booster', 'straight', 'loop', 'straight', 'curveR', 'curveR', 'straight', 'booster', 'straight', 'rampUp', 'rampDown', 'straight', 'finish'] },
  { id: 'canyon', name: 'Canyon Jump', type: 'track',
    pieces: ['start', 'booster', 'straight', 'rampUp', 'straight', 'booster', 'jump', 'straight', 'curveL', 'rampDown', 'straight', 'curveL', 'booster', 'loop', 'straight', 'finish'] },
  { id: 'twister', name: 'Twister Towers', type: 'track',
    pieces: ['start', 'booster', 'rampUp', 'rampUp', 'curveR', 'straight', 'curveR', 'rampDown', 'booster', 'loop', 'curveL', 'jump', 'curveL', 'rampDown', 'booster', 'straight', 'loop', 'finish'] },
  { id: 'forkfury', name: 'Fork & Fury', type: 'track',
    pieces: {
      v: 6,
      main: ['start', 'straight', 'booster', 'split'],
      fork: {
        left:  ['curveL', 'straight', 'curveR', 'booster', 'loop', 'booster', 'booster'],
        right: ['curveR', 'straight', 'curveL', 'rampUp', 'booster', 'jump', 'rampDown', 'straight', 'straight'],
        merged: true,
        after: ['merge', 'booster', 'straight', 'finish'],
      },
    } },
  { id: 'twinfin', name: 'Twin Finishes', type: 'track',
    pieces: {
      v: 6,
      main: ['start', 'booster', 'straight', 'split'],
      fork: {
        left:  ['curveL', 'straight', 'curveR', 'booster', 'loop', 'booster', 'finish'],
        right: ['curveR', 'straight', 'curveL', 'rampUp', 'booster', 'jump', 'rampDown', 'straight', 'straight', 'finish'],
        merged: false,
        after: [],
      },
    } },
  { id: 'space', name: 'Orbit Hop', type: 'space' },
  { id: 'custom', name: 'My Track', type: 'track', pieces: { v: 6, main: ['start'], fork: null } },
];
