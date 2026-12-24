import { Room } from './game.js';

export const holdemGame = {
  makeRoom: (code, onChange, { practice, token, roomTitle, coffeeBetEnabled }) =>
    new Room(code, {
      onChange,
      practiceOwner: practice === true ? token : null,
      roomTitle: practice === true ? 'AI 연습' : roomTitle,
      options: practice === true && coffeeBetEnabled === true ? { mode: 'tournament', coffeeBetEnabled: true } : {},
    }),
  dispose: (room) => {
    room.clearTurnTimer();
    room.clearFlowTimer();
    room.clearGoblin();
    room.clearLoanTimers();
    for (const cancel of room.dropTimers?.values() ?? []) cancel();
    for (const vote of room.kickVotes?.values() ?? []) vote.cancel?.();
  },
  handlers: {
    start: (room, pid) => room.start(pid),
    pause: (room, pid) => room.pause(pid),
    rebuy: (room, pid) => room.rebuy(pid),
    action: (room, pid, message) => room.act(pid, String(message.type), message.amount, message),
    settings: (room, pid, message) => room.updateSettings(pid, message),
    coffeeVote: (room, pid, message) => room.voteCoffee(pid, message.order),
    chat: (room, pid, message) => room.sendChat(pid, message.text),
    chatReact: (room, pid, message) => room.reactToChat(pid, Number(message.id), message.emoji),
    react: (room, pid, message) => room.react(pid, message.emoji),
    voteKick: (room, pid, message) => room.voteKick(pid, typeof message.target === 'string' ? message.target : ''),
    claimGoblin: (room, pid, message) => room.claimGoblin(pid, String(message.id ?? '')),
    requestLoan: (room, pid, message) => room.requestLoan(pid, String(message.target ?? ''), message.amount),
    respondLoan: (room, pid, message) => room.respondLoan(pid, String(message.id ?? ''), message.approve === true),
  },
};
