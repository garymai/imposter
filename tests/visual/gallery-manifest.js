'use strict';

const DEVICES = [
  { id: 'mobile-safari', label: 'Mobile Safari', meta: 'iPhone 13 · WebKit · 390×844' },
  { id: 'mobile-chrome', label: 'Mobile Chrome', meta: 'Pixel 7 · Chromium · 412×915' },
  { id: 'desktop-chrome', label: 'Desktop Chrome', meta: 'Chromium · 1280×800' }
];

const SCREENS = [
  { id: '01-home-join', file: '01-home-join.png', title: 'Home: Join Game', group: 'Home & Avatar', config: 'Default Join tab, room code at bottom', captureMode: 'fullPage' },
  { id: '02-home-create', file: '02-home-create.png', title: 'Home: Host Game', group: 'Home & Avatar', config: 'Host Game tab', captureMode: 'fullPage' },
  { id: '03-avatar-customizer-top', file: '03-avatar-customizer-top.png', title: 'Avatar Customizer: Drawing Stage', group: 'Home & Avatar', config: 'Wizard hat, pen size 8, smile stroke, top view', captureMode: 'viewport' },
  { id: '04-avatar-customizer-hats', file: '04-avatar-customizer-hats.png', title: 'Avatar Customizer: Emojis & Hats', group: 'Home & Avatar', config: 'Scrolled to Base Emoji, Hat grid & Save footer', captureMode: 'viewport' },

  { id: '05-lobby-classic-host', file: '05-lobby-classic-host.png', title: 'Lobby: Classic Host', group: 'Lobby & Modals', config: '4p, 2/10 Word Categories, Hint: Balanced', captureMode: 'fullPage' },
  { id: '06-lobby-classic-guest', file: '06-lobby-classic-guest.png', title: 'Lobby: Classic Guest', group: 'Lobby & Modals', config: 'Read-only summary, (You) first, Edit avatar', captureMode: 'fullPage' },
  { id: '07-lobby-double-blind', file: '07-lobby-double-blind.png', title: 'Lobby: Double Blind Classic', group: 'Lobby & Modals', config: 'Double Blind ON, Decoy Closeness: Close', captureMode: 'fullPage' },
  { id: '08-lobby-questions-picker', file: '08-lobby-questions-picker.png', title: 'Lobby: Question Multi-Select', group: 'Lobby & Modals', config: 'Question Mode, panel open, 2 topics selected', captureMode: 'fullPage' },
  { id: '09-lobby-12p-viewport', file: '09-lobby-12p-viewport.png', title: 'Lobby: 12 Players (Live Sticky Footer)', group: 'Lobby & Modals', config: '12p / 3 imposters, live sticky footer & scroll fade', captureMode: 'viewport' },
  { id: '10-modal-qr-code', file: '10-modal-qr-code.png', title: 'Modal: QR Code', group: 'Lobby & Modals', config: 'Deterministic LAN IP 192.168.1.50 & QR canvas', captureMode: 'viewport' },
  { id: '11-modal-custom-questions', file: '11-modal-custom-questions.png', title: 'Modal: Custom Questions', group: 'Lobby & Modals', config: '1 submitted prompt + form', captureMode: 'viewport' },

  { id: '12-role-card-hidden', file: '12-role-card-hidden.png', title: 'RoleCard: Hidden', group: 'Classic Mode', config: 'Tap to Reveal card + disabled Ready button until revealed', captureMode: 'fullPage' },
  { id: '13-role-card-innocent', file: '13-role-card-innocent.png', title: 'RoleCard: Innocent Revealed', group: 'Classic Mode', config: 'Classic Innocent sees Secret Word', captureMode: 'fullPage' },
  { id: '14-role-card-imposter-hint', file: '14-role-card-imposter-hint.png', title: 'RoleCard: Imposter + Clue Hint', group: 'Classic Mode', config: '??? HIDDEN ??? + Clue Hint (Balanced)', captureMode: 'fullPage' },
  { id: '15-role-card-double-blind', file: '15-role-card-double-blind.png', title: 'RoleCard: Double Blind Word', group: 'Classic Mode', config: 'Neutral assigned decoy word card', captureMode: 'fullPage' },
  { id: '16-clue-round', file: '16-clue-round.png', title: 'Clue Round', group: 'Classic Mode', config: 'Active speaker hero + 4p Turn Order', captureMode: 'fullPage' },

  { id: '17-question-answering', file: '17-question-answering.png', title: 'Question Answering', group: 'Question Mode', config: 'Secret prompt + live submission list', captureMode: 'fullPage' },
  { id: '18-question-reveal', file: '18-question-reveal.png', title: 'Question Reveal: Standard', group: 'Question Mode', config: 'Revealed Normal prompt + 4 answers', captureMode: 'fullPage' },
  { id: '19-question-reveal-double-blind', file: '19-question-reveal-double-blind.png', title: 'Question Reveal: Double Blind', group: 'Question Mode', config: 'Hidden roles & Peek Question expanded', captureMode: 'fullPage' },

  { id: '20-voting-single', file: '20-voting-single.png', title: 'Voting: 1 Imposter (4p)', group: 'Voting & Results', config: '1 suspect selected (Alex)', captureMode: 'fullPage' },
  { id: '21-voting-multi-4imp', file: '21-voting-multi-4imp.png', title: 'Voting: 4 Imposters (12p)', group: 'Voting & Results', config: '2 of 4 suspects picked (Select 2 More)', captureMode: 'fullPage' },
  { id: '22-imposter-guess-imposter', file: '22-imposter-guess-imposter.png', title: 'Imposter Guess: DB Plot Twist', group: 'Voting & Results', config: 'Caught Double Blind imposter decoy reveal + typed guess', captureMode: 'fullPage' },
  { id: '23-imposter-guess-innocent', file: '23-imposter-guess-innocent.png', title: 'Imposter Guess: Innocent Waiting', group: 'Voting & Results', config: 'Suspense view + Host Skip AFK button', captureMode: 'fullPage' },
  { id: '24-results-classic-db', file: '24-results-classic-db.png', title: 'Results: Double Blind Classic', group: 'Voting & Results', config: 'Innocents Win + winner avatars + decoy word', captureMode: 'fullPage' },
  { id: '25-results-questions-imposter-win', file: '25-results-questions-imposter-win.png', title: 'Results: Question Mode', group: 'Voting & Results', config: 'Imposters Win + author credit + both prompts', captureMode: 'fullPage' },
  { id: '26-results-classic-hint', file: '26-results-classic-hint.png', title: 'Results: Classic + Clue Hint', group: 'Voting & Results', config: 'Standard Classic Results with Secret Word + Imposter Clue Hint (Balanced)', captureMode: 'fullPage' }
];

const GROUPS = Array.from(new Set(SCREENS.map((s) => s.group)));

module.exports = { DEVICES, SCREENS, GROUPS };
