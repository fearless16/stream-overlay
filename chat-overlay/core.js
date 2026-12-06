/* Chat overlay: Config, shared state, DOM handles and scroll/escape helpers.
   Classic script sharing globals with the other chat-overlay/*.js files.
   Load order lives in chat-overlay.html. */

const CONFIG = {
  maxMessages: 200,
  demoInterval: 4000,
  wsUrl: new URLSearchParams(location.search).get('ws') || 'ws://localhost:8765',
  autoDismiss: 75000,
};

const state = {
  hasRealData: false,
  wsReconnectAttempts: 0,
  ws: null,
  pinnedId: null,
  scorecardVisible: false,
  brbActive: false,
  brbTimerInterval: null,
  brbSeconds: 0,
  userColors: new Map(),
  colorPool: [
    '#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#ff6bff', '#ff9f43',
    '#00d4ff', '#ff4757', '#2ed573', '#eccc68', '#ff6348', '#7bed9f',
    '#70a1ff', '#ffa502', '#ff6b81', '#a29bfe', '#fd79a8', '#00cec9',
    '#e17055', '#81ecec', '#fab1a0', '#55efc4', '#74b9ff', '#ffeaa7'
  ],
  colorIndex: 0,
  msgHistory: [],
  replayIndex: -1,
  replayTimer: null,
  userScrolledUp: false,
  subGoal: 600,
};

const $ = id => document.getElementById(id);
const DOM = {
  container: $('chat-container'),
  scContent: $('sc-content'),
  showComment: $('show-comment'),
  chatCount: $('chatCount'),
  spList: $('sp-list'),
  healthInd: $('health-ind'),
  healthText: $('health-text'),
  scorecard: $('scorecard'),
  ctrlPanel: $('ctrl-panel'),
  brbOverlay: $('brb-overlay'),
  brbTimer: $('brb-timer'),
  brbCloseBtn: $('brb-close-btn'),
  scBackdrop: $('sc-backdrop'),
  viewerCount: $('viewerCount'),
  subCount: $('subCount'),
  subGoal: $('subGoal'),
  subRemain: $('subRemain'),
  subBarFill: $('subBarFill'),
  subWidget: $('sub-widget')
};

function isAtBottom() {
  return DOM.container.scrollHeight - DOM.container.scrollTop - DOM.container.clientHeight < 60;
}

function scrollToBottom(smooth = false) {
  DOM.container.scrollTo({ top: DOM.container.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = String(str ?? '');
  return div.innerHTML;
}
