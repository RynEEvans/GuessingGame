(() => {
  const $ = (sel) => document.querySelector(sel);

  const joinView = $('#joinView');
  const roomView = $('#roomView');
  const nameInput = $('#nameInput');
  const codeInput = $('#codeInput');
  const status = $('#status');
  const createBtn = $('#createBtn');
  const joinBtn = $('#joinBtn');
  const codeBtn = $('#codeBtn');
  const roomOptions = $('#roomOptions');
  const hideRoomCode = $('#hideRoomCode');
  const closeRoomToNewPlayers = $('#closeRoomToNewPlayers');
  const leaveRoomBtn = $('#leaveRoomBtn');
  const playerList = $('#playerList');
  const roundChip = $('#roundChip');
  const gameTimer = $('#gameTimer');
  const spectatorVisibilityControl = $('#spectatorVisibilityControl');
  const showSpectatorCards = $('#showSpectatorCards');
  const notesPanel = $('#notesPanel');
  const notesInput = $('#notesInput');
  const notesBold = $('#notesBold');
  const notesItalic = $('#notesItalic');
  const notesUnderline = $('#notesUnderline');
  const notesStrike = $('#notesStrike');
  const notesX = $('#notesX');
  const notesCheck = $('#notesCheck');
  const notesStatus = $('#notesStatus');
  const powerupShop = $('#powerupShop');
  const banner = $('#banner');
  const prompt = $('#prompt');
  const controls = $('#controls');
  const logEl = $('#log');
  const chatChip = $('#chatChip');
  const notice = $('#notice');
  const personalSettingsBtn = $('#personalSettingsBtn');
  const personalSettingsPanel = $('#personalSettingsPanel');
  const soundVolumeInput = $('#soundVolume');
  const soundVolumeValue = $('#soundVolumeValue');
  const voteSound = new Audio('/sounds/notifcation.mp3');
  const incorrectGuessSound = new Audio('/sounds/buzzer-error.mp3');
  const correctGuessSound = new Audio('/sounds/grunt-birthday-party.mp3');
  const powerupSound = new Audio('/sounds/power-up-sfx.mp3');
  voteSound.preload = 'auto';
  incorrectGuessSound.preload = 'auto';
  correctGuessSound.preload = 'auto';
  powerupSound.preload = 'auto';

  const devConsole = $('#devConsole');
  const devStatus = $('#devStatus');
  const devRoom = $('#devRoom');
  const devState = $('#devState');
  const devSend = $('#devSend');
  const devSendBtn = $('#devSendBtn');
  const devSuggestions = $('#devSuggestions');
  const devError = $('#devError');
  const devView = $('#devView');

  setInterval(() => {
    const btn = document.querySelector('#skipPollBtn');
    if (!btn || btn.disabled === false) return;
    const openedAt = Number(btn.dataset.openedAt || 0);
    if (openedAt && Date.now() - openedAt >= 10000) btn.disabled = false;
  }, 250);
  setInterval(updateGameTimer, 1000);
  setInterval(updatePlayerClocks, 250);

  let ws = null;
  let myId = null;
  let logoClicks = 0;
  let selectedPowerupTargetId = null;
  let notesRoomCode = null;
  let resumeToken = null;
  let autoRejoinPending = false;
  let settingsOpen = false;
  let gameStartedAt = null;
  let gameEndedAt = null;
  let pollWasOpen = false;
  let previousLogLength = null;
  const playerSessionKey = 'guessing-game-player';
  const soundVolumeStorageKey = 'guessing-game-sound-volume';

  function readSavedPlayer() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(playerSessionKey) || 'null');
      if (saved && typeof saved.name === 'string' && typeof saved.code === 'string'
        && typeof saved.resumeToken === 'string') return saved;
      if (saved) {
        sessionStorage.removeItem(playerSessionKey);
        console.error('Saved player session was invalid and has been cleared.');
      }
    } catch (err) {
      console.error('Could not read saved player session:', err);
      setStatus('Could not read the saved room session. Join the room again.', true);
    }
    return null;
  }

  function savePlayerSession(code, name) {
    try {
      sessionStorage.setItem(playerSessionKey, JSON.stringify({ code, name, resumeToken }));
    } catch (err) {
      console.error('Could not save player session:', err);
      showError('Could not save your room session. Check browser storage settings.');
    }
  }

  function clearSavedPlayer() {
    try {
      sessionStorage.removeItem(playerSessionKey);
    } catch (err) {
      console.error('Could not clear saved player session:', err);
      showError('Could not clear the saved room session. Check browser storage settings.');
    }
  }

  function loadRoomNotes(code) {
    if (notesRoomCode === code) return;
    notesRoomCode = code;
    try {
      const saved = localStorage.getItem(`guessing-game-notes-${code}`) || '';
      if (saved.startsWith('gg-notes-html-v1:')) {
        const parsed = new DOMParser().parseFromString(saved.slice('gg-notes-html-v1:'.length), 'text/html');
        const allowedTags = new Set(['B', 'BR', 'DEL', 'DIV', 'EM', 'I', 'P', 'S', 'STRIKE', 'STRONG', 'U']);
        const sanitize = (node) => {
          if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || '');
          const children = [...node.childNodes].map(sanitize);
          if (!allowedTags.has(node.nodeName)) {
            const fragment = document.createDocumentFragment();
            fragment.append(...children);
            return fragment;
          }
          const element = document.createElement(node.nodeName.toLowerCase());
          element.append(...children);
          return element;
        };
        notesInput.replaceChildren(...[...parsed.body.childNodes].map(sanitize));
      } else {
        notesInput.textContent = saved;
      }
      notesStatus.textContent = 'Notes are saved in this browser for this room.';
    } catch (err) {
      notesInput.replaceChildren();
      notesStatus.textContent = 'Browser storage is unavailable; notes may not be saved.';
      console.error('Could not load saved notes:', err);
    }
  }

  function saveNotes() {
    if (!notesRoomCode) return;
    try {
      localStorage.setItem(`guessing-game-notes-${notesRoomCode}`, `gg-notes-html-v1:${notesInput.innerHTML}`);
      notesStatus.textContent = 'Notes saved.';
    } catch (err) {
      notesStatus.textContent = 'Could not save notes. Check browser storage space or settings.';
      console.error('Could not save notes:', err);
    }
  }

  function insertNoteMark(mark) {
    const selection = window.getSelection();
    let range;
    if (selection?.rangeCount && notesInput.contains(selection.anchorNode)) {
      range = selection.getRangeAt(0);
      if (!range.collapsed) range.collapse(false);
      const container = range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer
        : range.startContainer.parentElement;
      const struckText = container?.closest('s, strike, del');
      if (struckText && notesInput.contains(struckText)) {
        range.setStartAfter(struckText);
        range.collapse(true);
      }
    } else {
      range = document.createRange();
      range.selectNodeContents(notesInput);
      range.collapse(false);
    }
    const markNode = document.createTextNode(`${mark} `);
    range.insertNode(markNode);
    range.setStartAfter(markNode);
    range.collapse(true);
    notesInput.focus();
    selection?.removeAllRanges();
    selection?.addRange(range);
    saveNotes();
  }

  function formatNote(command) {
    notesInput.focus();
    document.execCommand(command);
    updateNoteToolbar();
    saveNotes();
  }

  const noteFormatButtons = [
    [notesBold, 'bold'],
    [notesItalic, 'italic'],
    [notesUnderline, 'underline'],
    [notesStrike, 'strikeThrough'],
  ];

  function updateNoteToolbar() {
    const selection = window.getSelection();
    const selectionInsideNotes = selection?.rangeCount
      && notesInput.contains(selection.getRangeAt(0).commonAncestorContainer);
    for (const [button, command] of noteFormatButtons) {
      const active = !!selectionInsideNotes && document.queryCommandState(command);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  for (const [button, command] of noteFormatButtons) {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => formatNote(command));
  }
  notesInput.addEventListener('keyup', updateNoteToolbar);
  notesInput.addEventListener('mouseup', updateNoteToolbar);
  notesInput.addEventListener('focus', updateNoteToolbar);
  document.addEventListener('selectionchange', updateNoteToolbar);

  notesX.addEventListener('mousedown', (event) => event.preventDefault());
  notesX.addEventListener('click', () => insertNoteMark('✕'));
  notesCheck.addEventListener('mousedown', (event) => event.preventDefault());
  notesCheck.addEventListener('click', () => insertNoteMark('✓'));

  notesInput.addEventListener('input', () => {
    updateNoteToolbar();
    saveNotes();
  });

  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    ws.onopen = () => {
      createBtn.disabled = joinBtn.disabled = false;
      devStatus.value = 'open';
      const saved = readSavedPlayer();
      if (saved) {
        nameInput.value = saved.name;
        codeInput.value = saved.code;
        resumeToken = saved.resumeToken;
        autoRejoinPending = true;
        createBtn.disabled = joinBtn.disabled = true;
        status.textContent = 'Rejoining your room…';
        send({ type: 'join', ...saved });
      } else {
        status.textContent = 'Connected. Create a room or join with a code.';
      }
    };
    ws.onclose = () => { setStatus('Disconnected. Refresh to reconnect.', true); devStatus.value = 'closed'; };
    ws.onerror = () => { setStatus('Connection error.', true); devStatus.value = 'error'; };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'joined') {
        myId = msg.id;
        resumeToken = msg.resumeToken;
        autoRejoinPending = false;
        leaveRoomBtn.disabled = false;
      }
      else if (msg.type === 'state') {
        msg.receivedAt = Date.now();
        render(msg);
      }
      else if (msg.type === 'sound' && msg.sound === 'powerup') {
        playSound(powerupSound);
      }
      else if (msg.type === 'left') {
        clearSavedPlayer();
        resumeToken = null;
        myId = null;
        createBtn.disabled = joinBtn.disabled = false;
        leaveRoomBtn.disabled = false;
        roomView.hidden = true;
        joinView.hidden = false;
        setStatus('You left the room. Join another room or create one.');
      }
      else if (msg.type === 'error') {
        if (autoRejoinPending) {
          clearSavedPlayer();
          resumeToken = null;
          autoRejoinPending = false;
        }
        showError(msg.message);
      }
      else if (msg.type === 'kicked') {
        clearSavedPlayer();
        resumeToken = null;
        myId = null;
        createBtn.disabled = joinBtn.disabled = false;
        roomView.hidden = true;
        joinView.hidden = false;
        codeInput.value = '';
        setStatus(msg.message || 'You were kicked from the room.', true);
      }
      else if (msg.type === 'dev-result') devError.textContent = msg.message;
      else if (msg.type === 'category-result') {
        notice.textContent = msg.message;
        notice.hidden = false;
      }
      else if (msg.type === 'eye') showDevEye(msg);
      devState.textContent = ev.data;
      devState.classList.remove('fresh');
      void devState.offsetWidth;
      devState.classList.add('fresh');
    };
  }

  leaveRoomBtn.addEventListener('click', () => {
    leaveRoomBtn.disabled = true;
    send({ type: 'leave' });
  });

  function showError(text) {
    createBtn.disabled = joinBtn.disabled = false;
    leaveRoomBtn.disabled = false;
    if (!devConsole.hidden) {
      devError.textContent = text;
    } else if (!roomView.hidden) {
      notice.textContent = text;
      notice.hidden = false;
    } else {
      setStatus(text, true);
    }
  }

  function showDevEye(msg) {
    devView.hidden = false;
    devView.innerHTML = msg.word
      ? `<div class="muted">Your card in <b>${escapeHtml(msg.phase)}</b>:</div>
         <p class="secret">${escapeHtml(msg.word)}</p>`
      : `<div class="muted">No card yet (${escapeHtml(msg.phase || 'unknown')}).</div>`;
  }

  function send(obj) { ws.send(JSON.stringify(obj)); }

  function setStatus(text, isError = false) {
    status.textContent = text;
    status.classList.toggle('err', isError);
  }

  function meOf(s) {
    return s.players.find((p) => p.id === myId);
  }

  function formatElapsedTime(milliseconds) {
    const totalSeconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
  }

  function formatCountdown(milliseconds) {
    const totalSeconds = Math.ceil(Math.max(0, milliseconds) / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function updatePlayerClocks() {
    for (const clock of document.querySelectorAll('[data-blitz-clock]')) {
      const base = Number(clock.dataset.timeLeft || 0);
      const receivedAt = Number(clock.dataset.receivedAt || 0);
      const elapsed = clock.dataset.running === 'true' && receivedAt ? Date.now() - receivedAt : 0;
      clock.textContent = formatCountdown(base - elapsed);
    }
  }

  function updateGameTimer() {
    if (!gameStartedAt) {
      gameTimer.hidden = true;
      return;
    }
    const endTime = gameEndedAt || Date.now();
    gameTimer.textContent = `Game ${formatElapsedTime(Math.max(0, endTime - gameStartedAt))}`;
    gameTimer.hidden = false;
  }

  function readSoundVolume() {
    try {
      const saved = localStorage.getItem(soundVolumeStorageKey);
      if (saved === null) return 100;
      const volume = Number(saved);
      if (Number.isFinite(volume) && volume >= 0 && volume <= 100) return volume;
      console.error('Saved sound volume is invalid; using 100%.');
    } catch (err) {
      console.error('Could not read sound volume:', err);
    }
    return 100;
  }

  function setSoundVolume(value, save = true) {
    const volume = Number(value);
    const normalizedVolume = volume / 100;
    for (const sound of [voteSound, incorrectGuessSound, correctGuessSound, powerupSound]) {
      sound.volume = normalizedVolume;
    }
    soundVolumeInput.value = String(volume);
    soundVolumeValue.textContent = `${volume}%`;
    if (save) {
      try {
        localStorage.setItem(soundVolumeStorageKey, String(volume));
      } catch (err) {
        console.error('Could not save sound volume:', err);
      }
    }
  }

  function playSound(sound) {
    sound.currentTime = 0;
    sound.play().catch((err) => console.warn('Could not play game sound:', err));
  }

  setSoundVolume(readSoundVolume(), false);
  personalSettingsBtn.addEventListener('click', () => {
    const open = personalSettingsPanel.hidden;
    personalSettingsPanel.hidden = !open;
    personalSettingsBtn.setAttribute('aria-expanded', String(open));
  });
  soundVolumeInput.addEventListener('input', () => setSoundVolume(soundVolumeInput.value));
  document.addEventListener('keydown', (event) => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape' && document.activeElement === notesInput) {
      event.preventDefault();
      notesInput.blur();
      return;
    }
    if (event.code === 'Space' && document.activeElement === document.body && !roomView.hidden) {
      event.preventDefault();
      notesPanel.open = true;
      notesInput.focus();
      return;
    }
    if (/^[123]$/.test(event.key) && !roomView.hidden && !powerupShop.hidden) {
      const activeElement = document.activeElement;
      const isEditing = activeElement.isContentEditable
        || ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeElement.tagName);
      if (!isEditing) {
        const powerupButton = $({
          1: '#revealLetterBtn',
          2: '#stealTimeBtn',
          3: '#bonusTimeBtn',
        }[event.key]);
        if (powerupButton && !powerupButton.disabled) {
          event.preventDefault();
          powerupButton.click();
          return;
        }
      }
    }
    const yesButton = $('#yesBtn');
    const noButton = $('#noBtn');
    const questionButton = $('#qBtn');
    const guessButton = $('#gBtn');
    const voiceDoneButton = $('#voiceDoneBtn');
    const skipPollButton = $('#skipPollBtn');
    const button = event.key === 'ArrowLeft'
      ? (yesButton || voiceDoneButton || questionButton)
      : event.key === 'ArrowRight'
        ? (noButton || guessButton)
        : event.key === 'ArrowDown'
          ? skipPollButton
          : null;
    if (!button) return;
    if (document.activeElement !== document.body
      && document.activeElement !== yesButton
      && document.activeElement !== noButton
      && document.activeElement !== questionButton
      && document.activeElement !== guessButton
      && document.activeElement !== voiceDoneButton
      && document.activeElement !== skipPollButton) return;
    event.preventDefault();
    button.click();
  });

  function render(s) {
    notice.hidden = true;
    const pollOpen = Boolean(s.poll);
    if (pollOpen && !pollWasOpen) {
      playSound(voteSound);
    }
    pollWasOpen = pollOpen;

    const me = meOf(s);
    gameStartedAt = s.gameStartedAt || null;
    gameEndedAt = s.gameEndedAt || null;
    updateGameTimer();

    if (previousLogLength !== null) {
      const newEntries = s.log.slice(previousLogLength);
      if (newEntries.some((entry) => entry.type === 'guess')) {
        playSound(incorrectGuessSound);
      }
      if (newEntries.some((entry) => entry.type === 'win')) {
        playSound(correctGuessSound);
      }
    }
    previousLogLength = s.log.length;

    if (me) {
      joinView.hidden = true;
      roomView.hidden = false;
      loadRoomNotes(s.code);
      savePlayerSession(s.code, me.name);
    }

    codeBtn.textContent = s.roomCodeHidden ? 'Hidden' : s.code;
    codeBtn.disabled = !!s.roomCodeHidden;
    codeBtn.title = s.roomCodeHidden ? 'The host hid the room code' : 'Copy code';
    devRoom.value = `${s.roomCodeHidden ? 'Hidden' : s.code} · ${s.phase} · round ${s.round}`;
    roomOptions.hidden = !me || me.id !== s.hostId;
    hideRoomCode.checked = !!s.roomCodeHidden;
    closeRoomToNewPlayers.checked = !!s.closedToNewPlayers;
    roundChip.textContent = `Round ${s.round} · Rotation ${s.rotation}`;
    roundChip.hidden = s.round < 1;
    chatChip.textContent = s.chat === 'voice' ? 'Voice' : 'Text';
    chatChip.hidden = false;
    spectatorVisibilityControl.hidden = !s.myIsLeader;
    showSpectatorCards.checked = !!s.spectatorCardsVisible;
    updateDevSuggestions(s);
    renderPlayers(s);
    renderBanner(s);
    renderPrompt(s, me);
    renderControls(s, me);
    renderPowerupShop(s, me);
    renderLog(s);
  }

  function updateDevSuggestions(s) {
    const suggestions = new Set([
      '/help',
      '/shuffle_players',
      '/eye_open',
    ]);
    for (const player of s.players) {
      suggestions.add(`/leader "${player.name}"`);
      suggestions.add(`/kick "${player.name}"`);
      if (player.spec) suggestions.add(`/give_word "${player.name}" "`);
    }
    for (const category of [...(s.categories?.all || []), ...(s.categories?.custom || [])]) {
      suggestions.add(`/category "${category}"`);
    }
    suggestions.add('/leader "');
    suggestions.add('/kick "');
    suggestions.add('/category "');
    devSuggestions.replaceChildren(...[...suggestions].map((value) => {
      const option = document.createElement('option');
      option.value = value;
      return option;
    }));
  }

  function renderPlayers(s) {
    playerList.innerHTML = s.players.map((p) => {
      const classes = ['player'];
      if (myId && p.id === myId) classes.push('me');
      if (!p.online) classes.push('offline');
      if (s.phase === 'questioning' && p.id === s.turnId) classes.push('turn');
      let card = '';
      if (p.card) card = `<span class="cardchip">${escapeHtml(p.card)}</span>`;
      else if (p.id === myId && p.online && s.phase === 'questioning') {
        const revealedLetters = new Map([
          ...(s.myPrivateReveals || []).map(({ letterIndex, letter }) => [letterIndex, letter]),
          ...(s.myOwnerReveals || []).map(({ index, letter }) => [index, letter]),
        ]);
        const maskedWord = Array.from({ length: s.myWordLetterCount || 0 }, (_, index) =>
          revealedLetters.has(index) ? escapeHtml(revealedLetters.get(index)) : '?').join('');
        card = `<span class="cardchip mine" aria-label="Your word, letters shown in order">${maskedWord || '?'}</span>`;
      }
      const tick = p.resolved ? ' ✓' : p.timedOut ? ' ⌛' : '';
      const specTag = p.spec ? ' <span class="spectag">watching</span>' : '';
      const crown = p.id === s.hostId ? ' <span class="crown" title="Host">👑</span>' : '';
      const clock = s.gameMode === 'blitz' && s.phase === 'questioning' && !p.spec
        ? `<span class="player-clock" data-blitz-clock data-running="${s.turnId === p.id}" data-time-left="${p.timeRemainingMs || 0}" data-received-at="${s.receivedAt || 0}">${formatCountdown(p.timeRemainingMs || 0)}</span>`
        : '';
      return `<span class="${classes.join(' ')}">${crown}${escapeHtml(p.name)}${tick}${specTag}${card}${clock}<span class="score">${p.score}</span></span>`;
    }).join('');
    updatePlayerClocks();
  }

  function renderBanner(s) {
    const winner = s.winnerId ? s.players.find((p) => p.id === s.winnerId) : null;
    let text = '';
    if (s.phase === 'lobby') text = 'Ready when the room has at least 2 players.';
    else if (s.phase === 'assigning') text = s.category
      ? `Round ${s.round} — theme: <b>${escapeHtml(s.category)}</b>. Hand someone any word you like.`
      : 'Each player gives a word to another player. Guess the word given to you!';
    else if (s.phase === 'review') text = 'Words are in — vote on each one. Fair for the guesser or not?';
    else if (s.phase === 'questioning') text = `Theme: <b>${escapeHtml(s.category || '?')}</b> · ` + (s.chat === 'voice'
      ? 'Ask your yes/no questions out loud (voice chat), or guess your word outright.'
      : 'Words on the table. Ask the room yes/no questions, or guess your word outright.')
      + (s.gameMode === 'blitz' ? ` Blitz: your ${s.blitzMinutes}-minute clock runs on your turns.` : '');
    else if (s.phase === 'reveal') text = `Round ${s.round} over!`;
    else if (s.phase === 'over') text = winner
      ? `🏆 <b>${escapeHtml(winner.name)}</b> wins with ${winner.score} points after ${s.round} round${s.round === 1 ? '' : 's'}!`
      : `Game ended after ${s.round} rounds in a tie.`;
    if (text) { banner.innerHTML = text; banner.hidden = false; }
    else banner.hidden = true;
  }

  function renderPrompt(s, me) {
    prompt.hidden = true;

    if (s.phase === 'assigning' && me && !me.spec) {
      const target = s.players.find((p) => p.id === s.myTargetId);
      const giver = s.players.find((p) => p.myTargetId === me.id);
      prompt.hidden = false;
      prompt.innerHTML =
        `<div>Theme: <b>${escapeHtml(s.category || '…')}</b> — just a suggestion. Hand over any word you like.</div>
         <div>You're giving <b>${escapeHtml(target?.name || '……')}</b> a word they'll have to guess.</div>
         <div class="muted" style="margin-top:6px">And <b>${escapeHtml(giver?.name || 'another player')}</b> is giving you yours — guess it using yes/no questions!</div>`;
      return;
    }

    if (s.phase === 'questioning' && me?.resolved) {
      const mine = s.players.find((p) => p.id === myId);
      const giver = s.players.find((p) => p.id === mine?.giverId);
      prompt.hidden = false;
      prompt.innerHTML = `Card solved! ✓ The word was<p class="secret">${escapeHtml(mine?.card || '?')}</p>
        <div class="muted">given by ${escapeHtml(giver?.name || '…')}</div>
        <div class="muted" style="margin-top:4px">You can still vote on other people's polls.</div>`;
      return;
    }

    if ((s.phase === 'reveal' || s.phase === 'over') && s.myHasCard) {
      const mine = s.players.find((p) => p.id === myId);
      const giver = s.players.find((p) => p.id === mine?.giverId);
      prompt.hidden = false;
      prompt.innerHTML = `The word you had to guess was<p class="secret">${escapeHtml(mine?.card || '?')}</p>
        <div class="muted">given by ${escapeHtml(giver?.name || '…')}${mine?.resolved ? ' — you got it!' : ''}</div>`;
    }
  }

  function renderEndgameResults(s) {
    const rankedPlayers = s.players
      .filter((player) => !player.spec)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let rank = 0;
    let previousScore = null;
    const standings = rankedPlayers.map((player, index) => {
      if (index === 0 || player.score !== previousScore) rank = index + 1;
      previousScore = player.score;
      return `<li>
        <span class="placement">${rank}.</span>
        <span class="standings-name">${escapeHtml(player.name)}</span>
        <strong>${player.score} point${player.score === 1 ? '' : 's'}</strong>
      </li>`;
    }).join('');

    const accolades = [
      { title: 'Longest turn', key: 'maxMs', format: formatElapsedTime },
      { title: 'Longest combined time', key: 'totalMs', format: formatElapsedTime },
      { title: 'Most questions asked', key: 'questionPresses', format: (count) => `${count} question${count === 1 ? '' : 's'}` },
      { title: 'Most guesses', key: 'guessPresses', format: (count) => `${count} guess${count === 1 ? '' : 'es'}` },
    ].map(({ title, key, format }) => {
      const values = rankedPlayers.map((player) => ({
        player,
        value: s.turnStats?.[player.id]?.[key] || 0,
      }));
      const highest = Math.max(0, ...values.map(({ value }) => value));
      if (highest === 0) return '';
      const winners = values
        .filter(({ value }) => value === highest)
        .map(({ player }) => escapeHtml(player.name))
        .join(', ');
      return `<div class="accolade">
        <strong>${title}</strong>
        <span>${winners}</span>
        <span class="muted">${format(highest)}</span>
      </div>`;
    }).join('');

    return `<div class="game-results">
      <section>
        <h2>Final standings</h2>
        <ol class="standings">${standings}</ol>
      </section>
      <section>
        <h2>Accolades</h2>
        ${accolades ? `<div class="accolades">${accolades}</div>` : '<div class="muted">No accolades earned.</div>'}
      </section>
    </div>`;
  }

  function renderPowerupShop(s, me) {
    if (s.gameMode !== 'blitz' || s.phase !== 'questioning' || !me || me.spec) {
      powerupShop.hidden = true;
      powerupShop.innerHTML = '';
      return;
    }

    powerupShop.hidden = false;
    const unavailable = me.resolved || me.timedOut;
    const used = s.myPowerupsUsed || { stealTime: false, bonusTime: false };
    const powerupsLocked = used.bonusTime;
    const targets = s.players.filter((player) =>
      player.id !== myId && !player.spec && player.online && !player.resolved && !player.timedOut);
    const selectedTargetId = targets.some((player) => player.id === selectedPowerupTargetId)
      ? selectedPowerupTargetId
      : targets[0]?.id || '';
    const hints = (s.myPrivateReveals || [])
      .map(({ letter, index }) => `${escapeHtml(letter)} (position ${index + 1})`)
      .join(', ');
    const targetOptions = targets.map((player) =>
      `<option value="${escapeHtml(player.id)}" ${player.id === selectedTargetId ? 'selected' : ''}>${escapeHtml(player.name)}</option>`)
      .join('');

    powerupShop.innerHTML = `
      <summary class="panel-summary"><span class="panel-title" role="heading" aria-level="2">Time powerup shop</span></summary>
      <div class="powerup-shop-content">
      ${unavailable
        ? '<p class="muted">Powerups are available until your word is solved or your time runs out.</p>'
        : `<p class="muted">${powerupsLocked
          ? 'Time recharge used. You cannot use more powerups this round.'
          : 'Use powerups any time during the question round. Time costs come from your remaining clock.'}</p>
          <div class="powerup-item">
            <strong>Reveal a letter</strong>
            <p class="muted">Privately reveal one letter of your word. Costs some of your remaining time.</p>
            <button type="button" id="revealLetterBtn" class="primary" aria-keyshortcuts="1" ${powerupsLocked || s.myPrivateReveals.length >= s.myWordLetterCount ? 'disabled' : ''}>Reveal letter (1)</button>
          </div>
          <div class="powerup-item">
            <strong>Steal time</strong>
            <p class="muted">Take 20% of an opponent’s current time. Costs 10% of yours and reveals up to two letters of their word to everyone else. Once per round.</p>
            <label for="powerupTarget">Opponent</label>
            <select id="powerupTarget" ${powerupsLocked || !targets.length ? 'disabled' : ''}>${targetOptions || '<option value="">No eligible opponents</option>'}</select>
            <button type="button" id="stealTimeBtn" class="primary" aria-keyshortcuts="2" ${powerupsLocked || used.stealTime || !targets.length ? 'disabled' : ''}>Steal time (2)</button>
          </div>
          <div class="powerup-item">
            <strong>Time boost</strong>
            <p class="muted">Add 30% of your round’s max time. Once per round; reveals up to two letters from every player’s word to everyone except its owner.</p>
            <button type="button" id="bonusTimeBtn" class="primary" aria-keyshortcuts="3" ${used.bonusTime ? 'disabled' : ''}>Add time (3)</button>
          </div>
          ${hints ? `<p class="powerup-hints"><strong>Your private hints:</strong> ${hints}</p>` : ''}`}
      </div>
    `;

    if (unavailable) return;
    const targetSelect = $('#powerupTarget');
    if (targetSelect) {
      selectedPowerupTargetId = targetSelect.value || selectedPowerupTargetId;
      targetSelect.addEventListener('change', () => {
        selectedPowerupTargetId = targetSelect.value;
      });
    }
    $('#revealLetterBtn').onclick = () => send({ type: 'powerup', powerup: 'reveal-letter' });
    $('#stealTimeBtn').onclick = () => {
      const targetId = $('#powerupTarget').value;
      if (targetId) send({ type: 'powerup', powerup: 'steal-time', targetId });
    };
    $('#bonusTimeBtn').onclick = () => send({ type: 'powerup', powerup: 'bonus-time' });
  }

  function renderControls(s, me) {
    const prevSecret = controls.querySelector('#secretInput')?.value || '';
    controls.innerHTML = '';
    controls.hidden = false;

    if (s.phase !== 'lobby') settingsOpen = false;

    if (me?.spec && s.phase !== 'over') {
      controls.innerHTML = `<div class="muted">Watching — you'll play from the next round.</div>`;
      return;
    }

    if (s.phase === 'lobby') {
      const isHost = me && me.id === s.hostId;
      const allReady = s.readyNeeded >= 2 && s.readyCount === s.readyNeeded;
      const cats = s.categories || { all: [], custom: [], enabled: [] };
      const knownCats = [...cats.all, ...cats.custom];
      const enabledSet = new Set(cats.enabled);
      const catRows = knownCats.map((c) => `
        <label class="catrow">
          <input type="checkbox" data-cat="${escapeHtml(c)}" ${enabledSet.has(c) ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
          <span>${escapeHtml(c)}</span>
          ${cats.custom.includes(c) && isHost ? `<button type="button" class="catdel" data-del="${escapeHtml(c)}" title="Remove">✕</button>` : ''}
        </label>`).join('');
      controls.innerHTML = `
        <div class="setting">
          <label for="chatModeSelect">Chat mode</label>
          <select id="chatModeSelect" ${isHost ? '' : 'disabled'}>
            <option value="text">Text chat</option>
            <option value="voice">Voice chat</option>
          </select>
        </div>
        <div class="row" style="margin-bottom:8px">
          <button id="readyBtn" class="${s.myReady ? 'good' : 'primary'}">${s.myReady ? 'Ready ✓' : 'Ready'}</button>
          ${isHost ? `<button id="startBtn" class="primary" ${allReady ? '' : 'disabled'}>Start game (${s.readyCount}/${s.readyNeeded} ready)</button>` : ''}
        </div>
        ${isHost
          ? `<div class="muted" style="margin-bottom:8px">${allReady ? 'Everyone ready — start the round when you are.' : 'Waiting for everyone to ready up.'}</div>`
          : `<div class="muted" style="margin-bottom:8px">${s.readyCount} of ${s.readyNeeded} ready — waiting for the host to start.</div>`}
        <div class="setrow"><button id="settingsBtn">⚙ Settings</button></div>
        <div id="settingsPanel" ${settingsOpen ? '' : 'hidden'}>
          ${isHost ? '' : '<div class="muted" style="margin-bottom:6px">Only the host can change these.</div>'}
          <label class="devlabel" for="gameModeSelect">Game Modes</label>
          <div class="setting">
            <label for="gameModeSelect">Mode</label>
            <select id="gameModeSelect" ${isHost ? '' : 'disabled'}>
              <option value="standard">Standard</option>
              <option value="blitz">Blitz</option>
            </select>
          </div>
          <div id="blitzMinutesSetting" class="setting" ${s.gameMode === 'blitz' ? '' : 'hidden'}>
            <label for="blitzMinutesInput">Time per player each round (minutes)</label>
            <input id="blitzMinutesInput" type="number" min="1" max="60" step="1" value="${s.blitzMinutes}" ${isHost ? '' : 'disabled'} />
            <div class="muted">Successful guesses earn their solve-order points plus 1 bonus; timeouts earn the bottom points in timeout order.</div>
          </div>
          <label class="devlabel" for="catList">Categories</label>
          ${isHost && knownCats.length ? `<div class="category-actions">
            <button type="button" id="selectAllCategories">Select all</button>
            <button type="button" id="deselectAllCategories">Deselect all</button>
          </div>` : ''}
          ${catRows ? `<div id="catList" class="catlist">${catRows}</div>` : '<div class="muted">No categories loaded.</div>'}
          <div class="setting">
            <label for="roundLimitSelect">Rounds per game</label>
            <select id="roundLimitSelect" ${isHost ? '' : 'disabled'}>
              <option value="1">1 round</option>
              <option value="3">3 rounds</option>
              <option value="5">5 rounds</option>
              <option value="10">10 rounds</option>
              <option value="null">Unlimited</option>
            </select>
          </div>
          <div class="catadd">
            <input id="catInput" type="text" maxlength="300" placeholder="Add categories, separated by commas…" ${isHost ? '' : 'disabled'} />
            <button id="catAddBtn" class="primary" ${isHost ? '' : 'disabled'}>Add</button>
          </div>
        </div>`;
      $('#gameModeSelect').value = s.gameMode;
      $('#gameModeSelect').onchange = (e) => {
        $('#blitzMinutesSetting').hidden = e.target.value !== 'blitz';
        send({ type: 'set-game-mode', gameMode: e.target.value });
      };
      $('#blitzMinutesInput').onchange = (e) => {
        const minutes = Number(e.target.value);
        if (!e.target.checkValidity() || !Number.isInteger(minutes)) {
          showError('Choose a Blitz time between 1 and 60 minutes.');
          e.target.value = String(s.blitzMinutes);
          return;
        }
        send({ type: 'set-blitz-minutes', minutes });
      };
      $('#chatModeSelect').value = s.chat;
      $('#chatModeSelect').onchange = (e) => send({ type: 'set-chat', chat: e.target.value });
      $('#roundLimitSelect').value = s.roundLimit === null ? 'null' : String(s.roundLimit);
      $('#roundLimitSelect').onchange = (e) => {
        const value = e.target.value;
        send({ type: 'set-round-limit', roundLimit: value === 'null' ? null : Number(value) });
      };
      const rbtn = $('#readyBtn');
      rbtn.disabled = s.readyNeeded < 2;
      rbtn.onclick = () => send({ type: 'ready' });
      const sbtn = $('#startBtn');
      if (sbtn) sbtn.onclick = () => send({ type: 'start' });
      $('#settingsBtn').onclick = () => {
        settingsOpen = !settingsOpen;
        $('#settingsPanel').hidden = !settingsOpen;
      };
      const setAllCategories = (checked) => {
        const checkboxes = [...document.querySelectorAll('[data-cat]')];
        for (const cb of checkboxes) cb.checked = checked;
        const categories = checked ? checkboxes.map((cb) => cb.dataset.cat) : [];
        send({ type: 'set-filter', categories });
      };
      const selectAllBtn = $('#selectAllCategories');
      if (selectAllBtn) selectAllBtn.onclick = () => setAllCategories(true);
      const deselectAllBtn = $('#deselectAllCategories');
      if (deselectAllBtn) deselectAllBtn.onclick = () => setAllCategories(false);
      for (const cb of document.querySelectorAll('[data-cat]')) {
        cb.onchange = () => {
          const checked = [...document.querySelectorAll('[data-cat]:checked')].map((c) => c.dataset.cat);
          send({ type: 'set-filter', categories: checked });
        };
      }
      for (const del of document.querySelectorAll('[data-del]')) {
        del.onclick = () => send({ type: 'remove-category', name: del.dataset.del });
      }
      const catInput = $('#catInput');
      const catAddBtn = $('#catAddBtn');
      if (catAddBtn && !catAddBtn.disabled) {
        const add = () => {
          const names = [...new Set(catInput.value.split(',').map((name) => name.trim()).filter(Boolean))];
          if (names.length) {
            send({ type: 'add-category', names });
            catInput.value = '';
          }
        };
        catAddBtn.onclick = add;
        catInput.onkeydown = (e) => { if (e.key === 'Enter') add(); };
      }
      return;
    }

    if (s.phase === 'assigning') {
      const total = s.players.filter((p) => p.online).length;
      let words = s.categoryWords || [];
      let html = '';
      if (!me || s.mySubmitted || s.myPending) {
        html = `<div class="muted">${s.submittedCount + s.pendingCount} of ${total} handed in a word… the room reviews them all together.</div>`;
      } else {
        const target = s.players.find((p) => p.id === s.myTargetId);
        let shuffleRow = '';
        if (s.submittedCount + s.pendingCount === 0 && (s.categories?.enabled?.length || 0) > 0) {
          shuffleRow = `<div class="row" style="margin-bottom:10px">
            <button type="button" id="shuffleBtn">Shuffle the theme</button>
          </div>`;
        }
        html = `
          ${shuffleRow}
          <form class="secretForm">
            <input id="secretInput" type="text" maxlength="24" placeholder="A word for ${escapeHtml(target?.name || 'them')}…" autocomplete="off" />
            <div class="row">
              <button type="button" id="giveBtn" ${words.length === 0 ? 'disabled' : ''}>Give me a word</button>
              <button type="submit" class="primary">Hand it over</button>
            </div>
          </form>`;
      }
      controls.innerHTML = html;
      const shuffleBtn = controls.querySelector('#shuffleBtn');
      if (shuffleBtn) shuffleBtn.onclick = () => send({ type: 'shuffle' });
      const form = controls.querySelector('form.secretForm');
      if (form) {
        const input = $('#secretInput');
        if (prevSecret) input.value = prevSecret;
        $('#giveBtn').onclick = () => {
          input.value = words[Math.floor(Math.random() * words.length)];
          input.focus();
        };
        form.onsubmit = (e) => {
          e.preventDefault();
          const v = input.value.trim();
          if (v) send({ type: 'set-secret', secret: v });
        };
      }
      return;
    }

    if (s.phase === 'review') {
      const reviews = s.reviews || [];
      const votable = reviews.filter((x) => x.canVote);
      const myDone = votable.filter((r) => r.myVote !== null).length;
      let html = `<div class="muted" style="margin-bottom:8px">${myDone} of ${votable.length} words you've reviewed</div>`;
      for (const r of reviews) {
        if (r.canVote) {
          const giver = s.players.find((p) => p.id === r.giverId);
          const target = s.players.find((p) => p.id === r.targetId);
          const body = r.myVote !== null
            ? `<div class="muted" style="margin-top:6px">You voted ${r.myVote ? 'yes' : 'no'} · ${r.voted} of ${r.votersOut} reviewed</div>`
            : `<div class="row" style="margin-top:8px">
                <button class="good" data-review="${r.id}" data-yes="1">Reasonable</button>
                <button class="bad" data-review="${r.id}" data-yes="0">Not fair</button>
              </div>
              <div class="muted" style="margin-top:6px">${r.voted} of ${r.votersOut} reviewed</div>`;
          html += `
            <div class="reviewCard">
              <div class="muted">${escapeHtml(giver?.name || '?')} wants to give ${escapeHtml(target?.name || '?')}:</div>
              <div class="polltext">“${escapeHtml(r.word || '?')}”</div>
              ${body}
            </div>`;
        } else if (r.iAmGiver) {
          html += `<div class="muted">Your word “${escapeHtml(r.word || '?')}” is waiting on the room…</div>`;
        } else {
          html += `<div class="muted">The room is checking the word coming to you…</div>`;
        }
      }
      controls.innerHTML = html;
      for (const btn of controls.querySelectorAll('[data-review]')) {
        btn.onclick = () => send({ type: 'review-vote', id: btn.dataset.review, yes: btn.dataset.yes === '1' });
      }
      return;
    }

    if (s.phase === 'questioning') {
      const asker = s.players.find((p) => p.id === s.turnId);
      if (!me || !asker) {
        controls.innerHTML = `<div class="muted">…</div>`;
        return;
      }

      if (s.poll) {
        const poll = s.poll;
        const askerName = s.players.find((p) => p.id === poll.askerId)?.name || '?';
        if (poll.askerId === myId) {
          controls.innerHTML = `<div class="muted">Waiting for votes on your question… (${poll.voters}/${poll.needed})</div>
            <button id="skipPollBtn" class="primary" style="margin-top:10px" data-opened-at="${poll.openedAt || 0}" aria-keyshortcuts="ArrowDown" disabled>Skip (10s)</button>`;
          $('#skipPollBtn').onclick = () => send({ type: 'skip' });
        } else if (poll.myVote !== null) {
          controls.innerHTML = `<div class="muted">${escapeHtml(askerName)} asks: “${escapeHtml(poll.question)}” — you voted. Waiting (${poll.voters}/${poll.needed})…</div>`;
        } else {
          controls.innerHTML = `
            <div class="pollq">${escapeHtml(askerName)} asks:</div>
            <div class="polltext">“${escapeHtml(poll.question)}”</div>
            <div class="row" style="margin-top:10px">
              <button class="good" id="yesBtn" aria-keyshortcuts="ArrowLeft">Yes</button>
              <button class="bad" id="noBtn" aria-keyshortcuts="ArrowRight">No</button>
            </div>
            <div class="muted" style="margin-top:6px">Keyboard: ← Yes · → No</div>
            <div class="muted" style="margin-top:8px">${poll.voters}/${poll.needed} voted</div>`;
          $('#yesBtn').onclick = () => send({ type: 'vote', yes: true });
          $('#noBtn').onclick = () => send({ type: 'vote', yes: false });
        }
        return;
      }

      if (me.timedOut) {
        controls.innerHTML = `<div class="muted">Your Blitz time is up. Waiting for the round to finish…</div>`;
        return;
      }

      if (myId === s.turnId) {
        controls.innerHTML = `
          <div class="row">
            <button id="qBtn" class="primary" aria-keyshortcuts="ArrowLeft">Question?</button>
            <button id="gBtn" class="guess" aria-keyshortcuts="ArrowRight">Guess!</button>
          </div>
          <div class="muted" style="margin-top:8px">Pick one — ← Question · → Guess</div>`;
        $('#qBtn').onclick = () => {
          send({ type: 'turn-choice', choice: 'question' });
          if (s.chat === 'voice') {
            controls.innerHTML = `
              <div class="muted">Ask your yes/no question out loud, then open the vote for the room.</div>
              <button id="voiceDoneBtn" class="primary" style="margin-top:10px" aria-keyshortcuts="ArrowLeft">Open the vote (←)</button>`;
            $('#voiceDoneBtn').onclick = () => send({ type: 'question', voice: true });
            return;
          }
          controls.innerHTML = `
            <form class="askForm">
              <input id="askInput" type="text" maxlength="120" placeholder="Is my card…? (the room will vote)" autocomplete="off" />
              <button type="submit" class="primary">Ask</button>
            </form>
            <div class="muted" style="margin-top:8px">Question locked in — the room will vote yes/no.</div>`;
          controls.querySelector('form').onsubmit = (e) => {
            e.preventDefault();
            const v = $('#askInput').value.trim();
            if (v) send({ type: 'question', text: v });
          };
          $('#askInput').focus();
        };
        $('#gBtn').onclick = () => {
          send({ type: 'turn-choice', choice: 'guess' });
          controls.innerHTML = `
            <form class="askForm">
              <input id="guessInput" type="text" maxlength="120" placeholder="Your secret word is…" autocomplete="off" />
              <button type="submit" class="guess">Lock it in</button>
            </form>
            <div class="muted" style="margin-top:8px">Guess locked in — right or wrong, your turn ends.</div>`;
          controls.querySelector('form').onsubmit = (e) => {
            e.preventDefault();
            const v = $('#guessInput').value.trim();
            if (v) send({ type: 'guess', guess: v });
          };
          $('#guessInput').focus();
        };
      } else {
        controls.innerHTML = `<div class="muted">Waiting for ${escapeHtml(asker.name)} to ask…</div>`;
      }
      return;
    }

    if (s.phase === 'reveal') {
      controls.innerHTML = `<button id="nextBtn" class="primary">Next round</button>`;
      $('#nextBtn').onclick = () => send({ type: 'next-round' });
      return;
    }

    if (s.phase === 'over') {
      controls.innerHTML = `${renderEndgameResults(s)}<button id="restartBtn" class="primary">Play again</button>`;
      $('#restartBtn').onclick = () => send({ type: 'restart' });
      return;
    }

    controls.hidden = true;
  }

  function renderLog(s) {
    logEl.innerHTML = '';
    for (const entry of s.log) {
      const li = document.createElement('li');
      if (entry.type === 'powerup') {
        li.innerHTML = `<span class="powerup-log">${escapeHtml(entry.text)}</span>`;
      } else if (entry.type === 'system' || entry.type === 'sys') {
        li.innerHTML = `<span class="sys">${escapeHtml(entry.text)}</span>`;
      } else if (entry.type === 'q') {
        const who = s.players.find((p) => p.id === entry.who);
        li.innerHTML = `<span class="who">${escapeHtml(who?.name || '?')}:</span> ${escapeHtml(entry.text)}`;
      } else if (entry.type === 'guess') {
        const who = s.players.find((p) => p.id === entry.who);
        li.innerHTML = `<span class="who">${escapeHtml(who?.name || '?')}</span> guessed “${escapeHtml(entry.text)}” — <span class="no">nope, not it.</span>`;
      } else if (entry.type === 'poll') {
        const who = s.players.find((p) => p.id === entry.askerId);
        li.innerHTML = `<span class="poll ${entry.yes ? 'yes' : 'no'}">Poll: ${entry.yes ? 'YES' : 'NO'}</span>
          <span class="sys"> (${entry.yesCount} Yes · ${entry.noCount} No) — ${escapeHtml(who?.name || '?')}'s question</span>`;
      } else if (entry.type === 'win') {
        li.innerHTML = `<span class="win">${escapeHtml(entry.text)}</span>`;
      }
      logEl.appendChild(li);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  createBtn.onclick = () => {
    const name = nameInput.value.trim();
    if (!name) return setStatus('Enter a name first.', true);
    createBtn.disabled = true;
    codeInput.value = '';
    send({ type: 'create', name, chat: $('#chatSelect').value });
  };

  joinBtn.onclick = () => {
    const name = nameInput.value.trim();
    const code = codeInput.value.trim().toUpperCase();
    if (!name) return setStatus('Enter a name first.', true);
    if (!code) return setStatus('Enter the room code to join.', true);
    joinBtn.disabled = true;
    send({ type: 'join', name, code });
  };

  codeBtn.onclick = () => {
    if (!codeBtn.disabled && navigator.clipboard) navigator.clipboard.writeText(codeBtn.textContent);
  };

  $('#logoG').onclick = () => {
    logoClicks += 1;
    if (logoClicks >= 13) {
      logoClicks = 0;
      devConsole.hidden = !devConsole.hidden;
    }
  };

  $('#devClose').onclick = () => { devConsole.hidden = true; };
  showSpectatorCards.onchange = () => {
    send({ type: 'set-spectator-visibility', visible: showSpectatorCards.checked });
  };
  const updateRoomOptions = () => send({
    type: 'set-room-options',
    roomCodeHidden: hideRoomCode.checked,
    closedToNewPlayers: closeRoomToNewPlayers.checked,
  });
  hideRoomCode.onchange = updateRoomOptions;
  closeRoomToNewPlayers.onchange = updateRoomOptions;

  function devSendRaw() {
    devError.textContent = '';
    const raw = devSend.value.trim();
    if (!raw) return;
    if (raw.startsWith('/')) {
      const cmd = raw.split(/\s+/)[0].toLowerCase();
      if (cmd === '/help') {
        devError.textContent = [
          'Dev commands (leaders only):',
          '/leader "Player Name" — promote a player to host and grant dev commands',
          '/kick "Player Name" — remove a player from the room',
          '/give_word "Spectator" "Word" — add a spectator to the active round with a word to guess',
          '/category "Category" — set the category before anyone submits a word',
          '/shuffle_players — shuffle player order during secret assignment',
          '/eye_open — show your own secret card',
          '/help — show this command list',
        ].join('\n');
        return;
      } else if (cmd === '/leader') {
        const match = raw.match(/^\/leader\s+"([^"]+)"\s*$/i);
        if (!match) {
          devError.textContent = 'Use /leader "player name".';
        } else {
          send({ type: 'dev-leader', name: match[1] });
          devSend.value = '';
        }
      } else if (cmd === '/category') {
        const match = raw.match(/^\/category\s+"([^"]+)"\s*$/i);
        if (!match) {
          devError.textContent = 'Use /category "category name".';
        } else {
          send({ type: 'dev-category', name: match[1] });
          devSend.value = '';
        }
      } else if (cmd === '/give_word') {
        const match = raw.match(/^\/give_word\s+"([^"]+)"\s+"([^"]+)"\s*$/i);
        if (!match) {
          devError.textContent = 'Use /give_word "spectator name" "word" during the question round.';
        } else {
          send({ type: 'dev-give-word', name: match[1], word: match[2] });
          devSend.value = '';
        }
      } else if (cmd === '/eye_open') {
        send({ type: 'dev-eye' });
        devSend.value = '';
      } else if (cmd === '/shuffle_players') {
        send({ type: 'dev-shuffle' });
        devSend.value = '';
      } else if (cmd === '/kick') {
        const match = raw.match(/^\/kick\s+"([^"]+)"\s*$/i);
        if (!match) {
          devError.textContent = 'Use /kick "player name".';
        } else {
          send({ type: 'dev-kick', name: match[1] });
          devSend.value = '';
        }
      } else {
        devError.textContent = `Unknown command: ${cmd}`;
      }
      return;
    }
    try {
      send(JSON.parse(raw));
      devSend.value = '';
    } catch {
      devError.textContent = 'Not valid JSON.';
    }
  }
  devSendBtn.onclick = devSendRaw;
  devSend.onkeydown = (e) => {
    if (e.key === 'Enter') {
      devSendRaw();
    } else if (e.key === 'Tab') {
      const input = devSend.value.trimStart().toLowerCase();
      if (!input.startsWith('/')) return;
      const match = [...devSuggestions.options]
        .map((option) => option.value)
        .find((value) => value.toLowerCase().startsWith(input) && value.toLowerCase() !== input);
      if (match) {
        e.preventDefault();
        devSend.value = match;
        devSend.setSelectionRange(match.length, match.length);
      }
    }
  };

  connect();
})();