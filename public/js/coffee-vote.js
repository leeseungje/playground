import { el, toast } from './util.js';

const TYPES = [
  { id: 'americano', label: '아메리카노', note: '깔끔하고 익숙한 맛' },
  { id: 'ethiopia', label: '에티오피아', note: '향긋하고 산뜻하게' },
  { id: 'decaf', label: '디카페인', note: '카페인 부담 없이' },
  { id: 'other', label: '기타', note: '직접 입력' },
];
const TYPE_LABEL = Object.fromEntries(TYPES.map(({ id, label }) => [id, label]));
const OPTION_LABEL = {
  lessHot: '덜 뜨겁게', extraShot: '샷 추가', waterLess: '물 조금', waterMore: '물 많이', light: '연하게',
  iceMore: '얼음 많이', noIce: '얼음 빼고', iceLess: '얼음 조금',
};
const OPTIONS = {
  hot: ['lessHot', 'extraShot', 'waterLess', 'waterMore', 'light'],
  ice: ['extraShot', 'iceMore', 'waterLess', 'noIce', 'waterMore', 'iceLess', 'light'],
};
const initialDraft = () => ({ type: 'americano', temperature: 'ice', size: 's', options: [], customName: '' });

function orderKey(order) {
  return `${order.type}|${order.temperature}|${order.size}|${order.type === 'other' ? (order.customName ?? '').trim().toLocaleLowerCase() : ''}`;
}

function orderTitle(order) {
  const temperature = order.temperature === 'ice' ? '아이스' : '핫';
  const menu = order.type === 'other' ? (order.customName?.trim() || '기타') : TYPE_LABEL[order.type];
  return `${temperature} ${menu} ${order.size.toUpperCase()}`;
}

function optionSummary(options) {
  return options?.length ? options.map((option) => OPTION_LABEL[option]).join(' · ') : '옵션 없음';
}

export function createCoffeeVote(root, { send }) {
  let currentVote = null;
  let currentKey = '';
  let draft = initialDraft();
  let dismissed = false;

  const status = el('p', { class: 'coffee-vote-status', 'aria-live': 'polite' });
  const totalLine = el('p', { class: 'coffee-vote-total' });
  const payerReason = el('span', {});
  const menuTally = el('div', { class: 'coffee-menu-tally', 'aria-label': '커피 종류별 주문 수' });
  const aggregateList = el('div', { class: 'coffee-aggregate-list', 'aria-label': '메뉴·옵션별 주문 집계' });
  const ordersList = el('ul', { class: 'coffee-orders-list', 'aria-label': '참가자별 주문' });
  const doneMessage = el('p', { class: 'coffee-vote-done hidden' }, '주문표가 완성됐어요. 꼴찌가 이 목록대로 주문하면 됩니다.');

  const typeButtons = TYPES.map((item) => el('button', {
    type: 'button', class: 'coffee-choice', 'data-type': item.id,
    onclick: () => { draft.type = item.id; renderDraft(); },
  }, el('strong', {}, item.label), el('small', {}, item.note)));
  const temperatureButtons = [
    ['ice', '아이스', '차갑게'], ['hot', '핫', '따뜻하게'],
  ].map(([value, label, note]) => el('button', {
    type: 'button', class: 'coffee-segment', 'data-temperature': value,
    onclick: () => {
      draft.temperature = value;
      const validOptions = new Set(OPTIONS[value]);
      draft.options = draft.options.filter((option) => validOptions.has(option));
      renderDraft();
    },
  }, el('strong', {}, label), el('small', {}, note)));
  const sizeButtons = [['s', 'S', '작은 사이즈'], ['l', 'L', '큰 사이즈']].map(([value, label, note]) => el('button', {
    type: 'button', class: 'coffee-segment', 'data-size': value,
    onclick: () => { draft.size = value; renderDraft(); },
  }, el('strong', {}, label), el('small', {}, note)));
  const optionsGrid = el('div', { class: 'coffee-options' });
  const selectedTally = el('p', { class: 'coffee-selected-tally', 'aria-live': 'polite' });
  const selectedCount = el('p', { class: 'coffee-selected-count', 'aria-live': 'polite' });
  const customNameInput = el('input', { class: 'coffee-other-name', type: 'text', maxlength: '32', placeholder: '예: 카페라떼', 'aria-label': '기타 커피 이름' });
  const customNameField = el('label', { class: 'coffee-other-field hidden' }, el('span', { class: 'coffee-field-label' }, '메뉴 이름'), customNameInput);
  customNameInput.addEventListener('input', () => { draft.customName = customNameInput.value; renderDraft(); });
  const form = el('form', { class: 'coffee-vote-form' });
  const submitButton = el('button', { type: 'submit', class: 'btn primary coffee-submit' }, '내 주문 투표');
  form.append(
    el('div', { class: 'coffee-field' }, el('span', { class: 'coffee-field-label' }, '종류'), el('div', { class: 'coffee-type-grid' }, typeButtons)),
    customNameField,
    el('div', { class: 'coffee-split-fields' },
      el('div', { class: 'coffee-field' }, el('span', { class: 'coffee-field-label' }, '온도'), el('div', { class: 'coffee-segments' }, temperatureButtons)),
      el('div', { class: 'coffee-field' }, el('span', { class: 'coffee-field-label' }, '사이즈'), el('div', { class: 'coffee-segments' }, sizeButtons)),
    ),
    el('div', { class: 'coffee-field' }, el('span', { class: 'coffee-field-label' }, '추가 옵션 · 선택 사항'), optionsGrid),
    selectedTally,
    selectedCount,
    submitButton,
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentVote?.canVote) return;
    if (draft.type === 'other' && !draft.customName.trim()) return toast('기타 메뉴 이름을 입력해 주세요', 'error');
    submitButton.disabled = true;
    const result = await send('coffeeVote', { order: { ...draft, options: [...draft.options] } });
    submitButton.disabled = false;
    if (result.error) return toast(result.error, 'error');
    toast(result.complete ? '커피 주문 투표가 모두 모였어요.' : '커피 주문을 투표했어요.');
  });

  const overlay = el('div', { class: 'coffee-vote-overlay' });
  const dialog = el('section', { class: 'coffee-vote-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'coffeeVoteTitle' });
  const collapseButton = el('button', { type: 'button', class: 'coffee-vote-collapse', 'aria-label': '커피 투표 접기', onclick: () => setDismissed(true) }, '×');
  dialog.append(
    el('header', { class: 'coffee-vote-header' },
      el('div', {}, el('span', { class: 'coffee-kicker' }, 'LUNCH COFFEE BET'), el('h2', { id: 'coffeeVoteTitle' }, '커피 주문 투표')),
      collapseButton,
    ),
    el('p', { class: 'coffee-loser-callout' }, el('span', { class: 'coffee-loser-label' }, '오늘 주문 담당'), el('strong', { id: 'coffeeLoserName' }), payerReason),
    el('p', { class: 'coffee-vote-guide' }, '각자 마실 커피 한 잔을 고르세요. 사람 참가자의 순위가 정해지면 바로 투표가 열립니다.'),
    status,
    totalLine,
    menuTally,
    form,
    doneMessage,
    el('section', { class: 'coffee-orders-section' }, el('h3', {}, '참가자별 주문'), ordersList),
    el('section', { class: 'coffee-orders-section coffee-aggregate-section' }, el('h3', {}, '최종 주문 수량'), aggregateList),
  );
  overlay.append(dialog);
  const reopenButton = el('button', { type: 'button', class: 'coffee-vote-reopen hidden', onclick: () => setDismissed(false) }, '☕ 주문표 보기');
  root.replaceChildren(overlay, reopenButton);

  function setDismissed(value) {
    dismissed = value;
    renderVisibility();
  }

  function renderVisibility() {
    const completedForOtherPlayer = currentVote?.status === 'complete' && !currentVote.isBuyer;
    overlay.classList.toggle('hidden', dismissed || !currentVote || completedForOtherPlayer);
    reopenButton.classList.toggle('hidden', !dismissed || !currentVote || completedForOtherPlayer);
  }

  function renderDraft() {
    customNameField.classList.toggle('hidden', draft.type !== 'other');
    if (customNameInput.value !== draft.customName) customNameInput.value = draft.customName;
    for (const button of typeButtons) {
      const selected = button.dataset.type === draft.type;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const button of temperatureButtons) {
      const selected = button.dataset.temperature === draft.temperature;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const button of sizeButtons) {
      const selected = button.dataset.size === draft.size;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    optionsGrid.replaceChildren(...OPTIONS[draft.temperature].map((option) => {
      const checkbox = el('input', { type: 'checkbox', checked: draft.options.includes(option) });
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          if (option === 'waterLess') draft.options = draft.options.filter((item) => item !== 'waterMore');
          if (option === 'waterMore') draft.options = draft.options.filter((item) => item !== 'waterLess');
          if (['iceMore', 'iceLess', 'noIce'].includes(option)) draft.options = draft.options.filter((item) => !['iceMore', 'iceLess', 'noIce'].includes(item));
          draft.options = [...draft.options, option];
        } else draft.options = draft.options.filter((item) => item !== option);
        renderDraft();
      });
      return el('label', { class: 'coffee-option' }, checkbox, el('span', {}, OPTION_LABEL[option]));
    }));
    selectedTally.textContent = `선택: ${orderTitle(draft)}${draft.options.length ? ` · ${optionSummary(draft.options)}` : ''}`;
    const selectedKey = orderKey(draft);
    const matches = currentVote?.votes?.filter((entry) => entry.order && orderKey(entry.order) === selectedKey) ?? [];
    const counts = new Map();
    for (const entry of matches) for (const option of entry.order.options ?? []) counts.set(option, (counts.get(option) ?? 0) + 1);
    const optionCounts = [...counts].map(([option, count]) => `${OPTION_LABEL[option]} ${count}`).join(' · ');
    selectedCount.textContent = `같은 메뉴 ${matches.length}잔 · 옵션 집계: ${optionCounts}`;
    selectedCount.dataset.count = String(matches.length);
    selectedCount.title = optionCounts;
  }

  function renderVoteResults(vote) {
    const placed = vote.votes.filter((entry) => entry.order);
    totalLine.textContent = `커피 ${placed.length}잔 주문 · ${vote.voted}/${vote.total}명 투표`;
    menuTally.replaceChildren(...TYPES.map((type) => {
      const count = placed.filter((entry) => entry.order.type === type.id).length;
      return el('div', { class: 'coffee-menu-count' }, el('span', {}, type.label), el('strong', {}, `${count}잔`));
    }));
    const grouped = new Map();
    for (const entry of placed) {
      const key = orderKey(entry.order);
      const group = grouped.get(key) ?? { title: orderTitle(entry.order), count: 0, options: new Map() };
      group.count++;
      for (const option of entry.order.options ?? []) group.options.set(option, (group.options.get(option) ?? 0) + 1);
      grouped.set(key, group);
    }
    aggregateList.replaceChildren(...[...grouped.values()].map((group) => el('div', { class: 'coffee-aggregate-row' },
      el('div', {}, el('strong', {}, group.title), el('b', {}, `${group.count}잔`)),
      el('small', {}, [...group.options].map(([option, count]) => `${OPTION_LABEL[option]} ${count}`).join(' · ') || '추가 옵션 없음'),
    )));
    if (!grouped.size) aggregateList.replaceChildren(el('p', { class: 'coffee-empty' }, '아직 주문이 없습니다.'));
    ordersList.replaceChildren(...vote.votes.map((entry) => el('li', { class: entry.order ? 'has-order' : '' },
      el('strong', {}, entry.name),
      entry.order ? el('span', {}, orderTitle(entry.order)) : el('span', { class: 'coffee-pending' }, '투표 전'),
      entry.order ? el('small', {}, optionSummary(entry.order.options)) : null,
    )));
    status.textContent = vote.status === 'complete' ? '모든 참가자가 투표했습니다.' : '메뉴를 고르고 투표해 주세요.';
    doneMessage.textContent = '사람 참가자들의 주문이 모였습니다. 이 목록대로 주문하면 됩니다.';
    doneMessage.classList.toggle('hidden', vote.status !== 'complete');
    form.classList.toggle('hidden', !vote.canVote);
    submitButton.textContent = vote.myVote ? '주문 투표 수정' : '내 주문 투표';
    submitButton.disabled = !vote.canVote;
    const selectedKey = orderKey(draft);
    const matches = vote.votes.filter((entry) => entry.order && orderKey(entry.order) === selectedKey);
    const counts = new Map();
    for (const entry of matches) for (const option of entry.order.options ?? []) counts.set(option, (counts.get(option) ?? 0) + 1);
    const optionCounts = [...counts].map(([option, count]) => `${OPTION_LABEL[option]} ${count}`).join(' · ') || '옵션 선택 없음';
    selectedCount.textContent = `같은 메뉴 ${matches.length}잔 · 옵션 집계: ${optionCounts}`;
    selectedCount.title = `${matches.length}잔 선택됨 · ${optionCounts}`;
  }

  function render(state) {
    const vote = state?.coffeeVote;
    if (!vote) {
      currentVote = null;
      currentKey = '';
      dismissed = false;
      root.classList.add('hidden');
      renderVisibility();
      return;
    }
    root.classList.remove('hidden');
    const previousStatus = currentVote?.status;
    const key = `${state.code}:${state.tourney.winnerId ?? vote.loserName}`;
    if (key !== currentKey) {
      currentKey = key;
      dismissed = false;
      draft = vote.myVote ? { ...vote.myVote, options: [...vote.myVote.options] } : initialDraft();
    }
    currentVote = vote;
    if (previousStatus !== 'complete' && vote.status === 'complete' && vote.isBuyer) dismissed = false;
    dialog.querySelector('#coffeeLoserName').textContent = vote.loserName;
    payerReason.textContent = '사람 참가자 중 꼴찌라 주문을 맡아 주세요.';
    renderDraft();
    renderVoteResults(vote);
    renderVisibility();
  }

  return { render };
}
