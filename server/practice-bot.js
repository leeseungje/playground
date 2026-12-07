import { randomInt } from 'node:crypto';
import { bestHand, compareScore, SUITS } from './cards.js';

export const PRACTICE_PROFILES = [
  { name: '균형형 봇', callMargin: 0.025, aggression: 0.40, bluff: 0.05, sizing: 0.55 },
  { name: '신중형 봇', callMargin: 0.09, aggression: 0.24, bluff: 0.02, sizing: 0.45 },
  { name: '공격형 봇', callMargin: -0.035, aggression: 0.62, bluff: 0.13, sizing: 0.72 },
];

const fullDeck = SUITS.flatMap((s) => Array.from({ length: 13 }, (_, i) => ({ r: i + 2, s })));
const key = ({ r, s }) => `${r}${s}`;

// 보이는 카드만 제거한다. 실제 상대의 패나 서버 덱 순서는 이 함수에 전달하지 않는다.
export function estimateEquity(hole, board, opponents, samples = 64) {
  const known = new Set([...hole, ...board].map(key));
  const pool = fullDeck.filter((card) => !known.has(key(card)));
  const remainingBoard = 5 - board.length;
  const draws = remainingBoard + opponents * 2;
  let share = 0;
  for (let sample = 0; sample < samples; sample++) {
    const deck = [...pool];
    for (let i = 0; i < draws; i++) {
      const j = randomInt(i, deck.length);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const runout = [...board, ...deck.slice(0, remainingBoard)];
    const mine = bestHand([...hole, ...runout]).score;
    let tied = 1;
    for (let i = remainingBoard; i < draws; i += 2) {
      const theirs = bestHand([deck[i], deck[i + 1], ...runout]).score;
      const result = compareScore(mine, theirs);
      if (result < 0) {
        tied = 0;
        break;
      }
      if (result === 0) tied++;
    }
    if (tied) share += 1 / tied;
  }
  return share / samples;
}

export function decidePracticeAction({ hole, board, opponents, options, profile, inPosition }) {
  const equity = estimateEquity(hole, board, opponents);
  const odds = options.toCall / Math.max(1, options.pot + options.toCall);
  const position = inPosition ? 0.025 : -0.025;
  const roll = randomInt(1000) / 1000;
  const value = equity > Math.max(odds + 0.17, 1 / (opponents + 1) + 0.13);
  const bluff = options.canCheck && opponents === 1 && roll < profile.bluff;
  if (options.canRaise && ((value && roll < profile.aggression + position) || bluff)) {
    const sizing = Math.round((options.pot + options.toCall) * profile.sizing / options.bigBlind) * options.bigBlind;
    return {
      type: 'raise',
      amount: Math.max(options.minTo, Math.min(options.maxTo, options.currentBet + sizing)),
    };
  }
  if (options.canCheck) return { type: 'check' };
  return { type: equity + position >= odds + profile.callMargin ? 'call' : 'fold' };
}
