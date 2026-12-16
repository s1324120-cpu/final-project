const RARITY_LABELS = {
    N: 'ふつうの奇跡',
    R: 'ちょっとレア',
    SR: 'かなりレア',
    SSR: '伝説級',
};
const PALETTES = ['coral', 'lemon', 'mint', 'sky', 'lilac', 'peach', 'cream', 'ocean', 'berry', 'seafoam'];
const BEHAVIORS = ['calm', 'curious', 'shy', 'energetic', 'sleepy', 'social'];
const SHAPES = ['round', 'blob', 'tall', 'star', 'fish', 'jellyfish', 'turtle', 'axolotl', 'puffer', 'seahorse', 'crab'];

const state = {
    tank: null,
    gallery: [],
    activeView: 'gacha',
    editMode: false,
    selectedDecorId: null,
    detailItemId: null,
    currentPublicTank: null,
    drag: null,
    suppressNextClick: false,
    encounterTimer: null,
    interactionTimer: null,
    interactionNodes: [],
    residentMotions: new WeakMap(),
    layoutSavePromise: Promise.resolve(),
};

const $ = id => document.getElementById(id);

function createBrowserSessionId() {
    const bytes = new Uint8Array(24);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function getBrowserSessionId() {
    const storageKey = 'aquarium_browser_session';
    try {
        let sessionId = window.sessionStorage.getItem(storageKey);
        if (!/^[a-f0-9]{48}$/.test(sessionId || '')) {
            sessionId = createBrowserSessionId();
            window.sessionStorage.setItem(storageKey, sessionId);
        }
        return sessionId;
    } catch (error) {
        return createBrowserSessionId();
    }
}

const browserSessionId = getBrowserSessionId();

const todayText = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
}).format(new Date());
$('today').textContent = todayText;

async function api(url, options = {}) {
    const response = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers: {
            'X-Aquarium-Session': browserSessionId,
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.headers || {}),
        },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || '通信に失敗しました。');
    return payload;
}

function safeEnum(value, choices, fallback) {
    return choices.includes(value) ? value : fallback;
}

function makeResidentIllustration(item) {
    const illustration = document.createElement('span');
    illustration.className = 'resident-illustration palette-' + safeEnum(item.palette, PALETTES, 'mint')
        + ' shape-' + safeEnum(item.shape, SHAPES, 'round')
        + ' behavior-' + safeEnum(item.behavior, BEHAVIORS, 'calm');

    const body = document.createElement('span');
    body.className = 'resident-body';

    const face = document.createElement('span');
    face.className = 'resident-face';
    const leftEye = document.createElement('i');
    const rightEye = document.createElement('i');
    leftEye.className = 'eye eye-left';
    rightEye.className = 'eye eye-right';
    const mouth = document.createElement('b');
    mouth.className = 'mouth';
    const leftBlush = document.createElement('em');
    const rightBlush = document.createElement('em');
    leftBlush.className = 'blush blush-left';
    rightBlush.className = 'blush blush-right';
    face.append(leftEye, rightEye, mouth, leftBlush, rightBlush);
    body.append(face);
    illustration.append(body);
    return illustration;
}

function makeSceneItem(item, options = {}) {
    const node = document.createElement(options.interactive ? 'button' : 'div');
    if (options.interactive) node.type = 'button';
    const kind = item.kind === 'resident' ? 'resident' : 'decor';
    const rarity = ['N', 'R', 'SR', 'SSR'].includes(item.rarity?.label) ? item.rarity.label : 'N';
    node.className = 'scene-item ' + kind + '-item rarity-' + rarity;
    if (options.mini) node.classList.add('mini-item');
    if (options.editable && kind === 'decor') node.classList.add('is-editable');
    node.style.left = clamp(item.x, 4, 96) + '%';
    node.style.top = clamp(item.y, 10, 92) + '%';
    node.style.setProperty('--item-rotation', (Number(item.rotation) || 0) + 'deg');
    node.style.zIndex = String(Math.round(Number(item.y) || 50) + 2);
    node.dataset.itemId = item.id || '';

    if (kind === 'resident') {
        node.append(makeResidentIllustration(item));
    } else {
        const art = document.createElement('span');
        art.className = 'decor-art';
        const emoji = document.createElement('span');
        emoji.className = 'decor-emoji';
        emoji.textContent = item.emoji || '✧';
        const base = document.createElement('span');
        base.className = 'decor-base';
        art.append(emoji, base);
        node.append(art);
    }

    const label = document.createElement('span');
    label.className = 'scene-label';
    label.textContent = item.name || item.type || 'ななし';
    node.append(label);

    const rarityBadge = document.createElement('span');
    rarityBadge.className = 'scene-rarity rarity-' + rarity;
    rarityBadge.textContent = rarity;
    node.append(rarityBadge);

    if (options.interactive) {
        node.setAttribute('aria-label', item.name + (options.editable && kind === 'decor'
            ? '。クリックして移動や回転'
            : '。詳しい情報を見る'));
        node.addEventListener('click', event => {
            if (state.suppressNextClick) {
                state.suppressNextClick = false;
                event.stopPropagation();
                return;
            }
            if (options.editable && state.editMode && kind === 'decor') {
                selectDecor(item.id);
                return;
            }
            if (typeof options.onItemClick === 'function') options.onItemClick(item);
            else showItemDetails(item, Boolean(options.editable));
        });
    } else {
        node.setAttribute('aria-label', item.name || item.type || '水槽のアイテム');
    }
    return node;
}

function clamp(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    return Math.max(min, Math.min(max, number));
}

function renderScene(container, items, options = {}) {
    container.querySelectorAll('.resident-item').forEach(node => {
        const motion = state.residentMotions.get(node);
        if (!motion) return;
        motion.stopped = true;
        motion.animation?.cancel();
    });
    container.replaceChildren();
    for (const item of items || []) {
        container.append(makeSceneItem(item, options));
    }
}

function showItemDetails(item, canDiscard = false) {
    const isResident = item.kind === 'resident';
    const sprite = $('itemDetailSprite');
    sprite.replaceChildren();
    if (isResident) {
        sprite.append(makeResidentIllustration(item));
    } else {
        const emoji = document.createElement('span');
        emoji.className = 'item-detail-decor';
        emoji.textContent = item.emoji || '✧';
        sprite.append(emoji);
    }
    $('itemDetailKind').textContent = isResident ? '水槽の住人' : '水槽の内装';
    $('itemDetailType').textContent = item.type || (isResident ? '住人' : '内装');
    $('itemDetailName').textContent = item.name || 'ななし';
    $('itemDetailDescription').textContent = isResident
        ? (item.personality || 'まだ性格はわかりません。')
        : (item.description || item.type || '水槽を彩る内装です。');
    const ownedItem = canDiscard && state.tank?.items.some(candidate => candidate.id === item.id);
    state.detailItemId = ownedItem ? item.id : null;
    $('itemDetailDiscard').hidden = !ownedItem;
    const dialog = $('itemDetailDialog');
    if (!dialog.open) dialog.showModal();
}

function setStatus(message, isError = false) {
    const element = $(state.activeView === 'mine' ? 'tankStatusMessage' : 'gachaStatusMessage');
    element.textContent = message || '';
    element.classList.toggle('is-error', isError);
}

function renderOwnTank() {
    if (!state.tank) return;
    const tank = state.tank;
    const items = Array.isArray(tank.items) ? tank.items : [];
    renderScene($('tankItems'), items, { interactive: true, editable: true });
    if (!state.editMode) startResidentSwimming($('tankItems'), items);
    $('tankEmpty').hidden = items.length > 0;

    const residents = items.filter(item => item.kind === 'resident').length;
    const decor = items.length - residents;
    $('residentCount').textContent = residents;
    $('decorCount').textContent = decor;
    $('gachaCollectionCount').textContent = items.length;
    $('editButton').disabled = decor === 0;
    $('editButton').textContent = state.editMode ? '編集を終了' : '配置を編集';
    $('editButton').setAttribute('aria-pressed', String(state.editMode));
    $('publishButton').disabled = items.length === 0 && !tank.isPublished;
    $('publishButton').textContent = tank.isPublished
        ? (tank.changedSincePublish ? '公開内容を更新' : '公開水槽を更新')
        : '水槽を公開する';

    const status = $('tankStatus');
    if (items.length === 0 && tank.isPublished && tank.changedSincePublish) {
        status.textContent = '水槽を空にしました。公開ボタンで公開内容を更新できます。';
    } else if (items.length === 0) {
        status.textContent = '水槽に住人や内装を迎えてみましょう。';
    } else if (tank.isPublished && tank.changedSincePublish) {
        status.textContent = '模様替えした水槽は、公開ボタンでみんなに見せられます。';
    } else if (tank.isPublished) {
        status.textContent = '水槽は公開中です。新しい内容は公開ボタンで反映できます。';
    } else {
        status.textContent = '住人や内装が集まったら、好きなタイミングで公開できます。';
    }

    $('publishState').textContent = tank.isPublished
        ? (tank.changedSincePublish ? '公開中 · 変更あり' : '公開中')
        : 'まだ非公開';
    $('publishState').classList.toggle('is-published', tank.isPublished);
    $('publishState').classList.toggle('has-changes', Boolean(tank.changedSincePublish));

    if (tank.isPublished) {
        $('tankLikes').hidden = false;
        $('tankLikes').textContent = '♡ ' + tank.likes + ' いいね';
    } else {
        $('tankLikes').hidden = true;
    }

    $('ownTank').classList.toggle('edit-mode', state.editMode);
    $('drawButton').disabled = false;
    updateSelectionToolbar();
}

function selectDecor(itemId) {
    state.selectedDecorId = itemId;
    const item = state.tank?.items.find(candidate => candidate.id === itemId);
    if (item) $('selectionLabel').textContent = item.name;
    updateSelectionToolbar();
}

function updateSelectionToolbar() {
    const item = state.tank?.items.find(candidate => candidate.id === state.selectedDecorId && candidate.kind === 'decor');
    $('selectionToolbar').hidden = !(state.editMode && item);
    if (item) $('selectionLabel').textContent = item.name;
    $('discardSelectionButton').disabled = !item;
}

$('editButton').addEventListener('click', () => {
    state.editMode = !state.editMode;
    if (!state.editMode) state.selectedDecorId = null;
    renderOwnTank();
    $('editHint').textContent = state.editMode
        ? '内装をドラッグして移動できます。回転ボタンで向きを変えられます。'
        : '水槽をタップすると近くの住人が集まります。住人たちは内装にも興味津々です。';
});

$('ownTank').addEventListener('pointerdown', event => {
    if (!state.editMode) return;
    const node = event.target.closest('.scene-item.decor-item');
    if (!node) return;
    const item = state.tank?.items.find(candidate => candidate.id === node.dataset.itemId);
    if (!item) return;

    event.preventDefault();
    selectDecor(item.id);
    node.setPointerCapture(event.pointerId);
    state.drag = {
        id: item.id,
        node,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: Number(item.x),
        startY: Number(item.y),
        moved: false,
    };
});

$('ownTank').addEventListener('pointermove', event => {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rectangle = $('ownTank').getBoundingClientRect();
    const deltaX = (event.clientX - drag.startClientX) / rectangle.width * 100;
    const deltaY = (event.clientY - drag.startClientY) / rectangle.height * 100;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 0.6) drag.moved = true;
    drag.node.style.left = clamp(drag.startX + deltaX, 5, 95) + '%';
    drag.node.style.top = clamp(drag.startY + deltaY, 12, 92) + '%';
});

$('ownTank').addEventListener('pointerup', event => {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    state.drag = null;
    if (!drag.moved) return;

    state.suppressNextClick = true;
    const item = state.tank.items.find(candidate => candidate.id === drag.id);
    if (!item) return;
    const rectangle = $('ownTank').getBoundingClientRect();
    const nodeRectangle = drag.node.getBoundingClientRect();
    item.x = clamp((nodeRectangle.left + nodeRectangle.width / 2 - rectangle.left) / rectangle.width * 100, 5, 95);
    item.y = clamp((nodeRectangle.top + nodeRectangle.height / 2 - rectangle.top) / rectangle.height * 100, 12, 92);
    renderOwnTank();
    state.layoutSavePromise = saveLayout();
    window.setTimeout(() => { state.suppressNextClick = false; }, 50);
});

$('ownTank').addEventListener('pointercancel', () => {
    state.drag = null;
    renderOwnTank();
});

$('rotateButton').addEventListener('click', () => {
    const item = state.tank?.items.find(candidate => candidate.id === state.selectedDecorId);
    if (!item) return;
    item.rotation = ((Number(item.rotation) || 0) + 15) % 360;
    renderOwnTank();
    state.layoutSavePromise = saveLayout();
});

async function discardTankItem(itemId, button) {
    const item = state.tank?.items.find(candidate => candidate.id === itemId);
    if (!item) return;
    const impact = item.kind === 'resident'
        ? '\n住民を捨てると、次回の公開時に水槽運が少し下がります。'
        : '';
    if (!window.confirm('「' + (item.name || item.type || 'このアイテム') + '」を捨てますか？' + impact)) return;
    if (button) button.disabled = true;
    try {
        await state.layoutSavePromise;
        const payload = await api('/api/tank/items/' + encodeURIComponent(itemId), { method: 'DELETE' });
        state.tank = payload.tank;
        if (state.selectedDecorId === itemId) state.selectedDecorId = null;
        if (item.kind === 'decor' && !state.tank.items.some(candidate => candidate.kind === 'decor')) {
            state.editMode = false;
            $('editHint').textContent = '水槽をタップすると近くの住人が集まります。住人たちは内装にも興味津々です。';
        }
        if (state.detailItemId === itemId) {
            state.detailItemId = null;
            $('itemDetailDialog').close();
        }
        renderOwnTank();
        setStatus(item.name + 'を水槽から捨てました。');
    } catch (error) {
        setStatus(error.message, true);
    } finally {
        if (button) button.disabled = false;
    }
}

$('discardSelectionButton').addEventListener('click', () => {
    if (state.selectedDecorId) discardTankItem(state.selectedDecorId, $('discardSelectionButton'));
});

$('itemDetailDiscard').addEventListener('click', () => {
    if (state.detailItemId) discardTankItem(state.detailItemId, $('itemDetailDiscard'));
});

async function saveLayout() {
    const placements = state.tank.items
        .filter(item => item.kind === 'decor')
        .map(item => ({ id: item.id, x: item.x, y: item.y, rotation: item.rotation }));
    const previousSave = state.layoutSavePromise.catch(() => {});
    const pendingSave = previousSave.then(() => api('/api/tank/layout', {
        method: 'PUT',
        body: JSON.stringify({ placements }),
    }));
    const settledSave = pendingSave.then(payload => {
        state.tank = payload.tank;
        renderOwnTank();
    }).catch(error => {
        setStatus(error.message, true);
    });
    state.layoutSavePromise = settledSave;
    return settledSave;
}

function rarityText(rarity) {
    return RARITY_LABELS[rarity?.label] || 'ふつうの奇跡';
}

function showDrawResult(prize) {
    const isResident = prize.kind === 'resident';
    $('resultDialog').dataset.rarity = prize.rarity.label;
    $('resultKind').textContent = isResident ? 'NEW RESIDENT' : 'NEW DECOR';
    $('resultSprite').replaceChildren();
    if (isResident) {
        $('resultSprite').append(makeResidentIllustration(prize));
    } else {
        const emoji = document.createElement('span');
        emoji.className = 'result-decor-emoji';
        emoji.textContent = prize.emoji || '✧';
        $('resultSprite').append(emoji);
    }
    $('resultRarity').textContent = rarityText(prize.rarity) + ' · ' + prize.rarity.label;
    $('resultStars').textContent = '★'.repeat(prize.rarity.stars) + '☆'.repeat(10 - prize.rarity.stars);
    $('resultType').textContent = prize.type;
    $('resultName').textContent = prize.name;
    $('resultDescription').textContent = isResident
        ? prize.personality
        : (prize.description || prize.type);
    $('resultDialog').showModal();
}

$('drawButton').addEventListener('click', async () => {
    const button = $('drawButton');
    const view = $('gachaView');
    button.disabled = true;
    view.classList.add('is-drawing');
    view.setAttribute('aria-busy', 'true');
    $('drawButtonLabel').textContent = '水槽の運命を抽選中…';
    setStatus('AIが新しい出会いを考えています。');
    try {
        await state.layoutSavePromise;
        const payload = await api('/api/gacha', { method: 'POST', body: '{}' });
        state.tank = payload.tank;
        renderOwnTank();
        showDrawResult(payload.prize);
        setStatus(payload.prize.name + 'が水槽に加わりました。');
    } catch (error) {
        setStatus(error.message, true);
    } finally {
        button.disabled = false;
        view.classList.remove('is-drawing');
        view.removeAttribute('aria-busy');
        $('drawButtonLabel').textContent = 'ガチャを回す';
    }
});

$('resultDone').addEventListener('click', () => {
    $('resultDialog').close();
});
$('itemDetailClose').addEventListener('click', () => $('itemDetailDialog').close());
$('itemDetailDone').addEventListener('click', () => $('itemDetailDialog').close());

$('publishButton').addEventListener('click', () => {
    if (!state.tank || (state.tank.items.length === 0 && !state.tank.isPublished)) return;
    $('nicknameInput').value = state.tank.nickname || state.tank.publishedNickname || '';
    $('publishError').textContent = '';
    $('publishConfirm').textContent = state.tank.isPublished ? '公開内容を更新' : '公開する';
    $('publishDialog').showModal();
    $('nicknameInput').focus();
});

function closePublishDialog() {
    if ($('publishDialog').open) $('publishDialog').close();
}
$('publishClose').addEventListener('click', closePublishDialog);
$('publishCancel').addEventListener('click', closePublishDialog);

async function showLuckReveal(luck) {
    if (!luck) return;

    const dialog = $('luckRevealDialog');
    const assessment = $('luckAssessment');
    const result = $('luckRevealResult');
    dialog.dataset.state = 'assessing';
    $('luckRevealHeading').textContent = '水槽を査定中…';
    $('luckRevealGrade').textContent = '';
    $('luckRevealComment').textContent = '';
    assessment.hidden = false;
    assessment.setAttribute('aria-busy', 'true');
    result.hidden = true;
    dialog.showModal();

    await new Promise(resolve => window.setTimeout(resolve, 1000));

    $('luckRevealHeading').textContent = 'あなたの水槽の総合運勢は…';
    $('luckRevealGrade').textContent = luck.grade;
    $('luckRevealComment').textContent = luck.comment;
    assessment.hidden = true;
    assessment.setAttribute('aria-busy', 'false');
    result.hidden = false;
    dialog.dataset.state = 'result';
    $('luckRevealDone').focus();
}

$('luckRevealDialog').addEventListener('cancel', event => {
    if ($('luckRevealDialog').dataset.state === 'assessing') event.preventDefault();
});
$('luckRevealDone').addEventListener('click', () => $('luckRevealDialog').close());

$('publishConfirm').addEventListener('click', async () => {
    const button = $('publishConfirm');
    button.disabled = true;
    $('publishError').textContent = '';
    try {
        await state.layoutSavePromise;
        const payload = await api('/api/tank/publish', {
            method: 'POST',
            body: JSON.stringify({ nickname: $('nicknameInput').value }),
        });
        state.tank = payload.tank;
        renderOwnTank();
        closePublishDialog();
        setStatus('水槽を公開しました。水槽運もみんなに公開されています。');
        showLuckReveal(payload.tank.publishedLuck);
    } catch (error) {
        $('publishError').textContent = error.message;
    } finally {
        button.disabled = false;
    }
});

function setActiveView(view) {
    state.activeView = view;
    const isGacha = view === 'gacha';
    const isMine = view === 'mine';
    $('gachaView').hidden = !isGacha;
    $('myView').hidden = !isMine;
    $('galleryView').hidden = view !== 'gallery';
    $('gachaTab').classList.toggle('is-active', isGacha);
    $('myTab').classList.toggle('is-active', isMine);
    $('galleryTab').classList.toggle('is-active', view === 'gallery');
    $('gachaTab').setAttribute('aria-current', isGacha ? 'page' : 'false');
    $('myTab').setAttribute('aria-current', isMine ? 'page' : 'false');
    $('galleryTab').setAttribute('aria-current', view === 'gallery' ? 'page' : 'false');
    if (view === 'gallery') loadGallery();
}

$('gachaTab').addEventListener('click', () => setActiveView('gacha'));
$('myTab').addEventListener('click', () => setActiveView('mine'));
$('galleryTab').addEventListener('click', () => setActiveView('gallery'));
$('gachaAquariumButton').addEventListener('click', () => setActiveView('mine'));
$('backToTankButton').addEventListener('click', () => setActiveView('mine'));

function addTankDecorations(tankElement) {
    const classes = ['tank-waterline', 'tank-shimmer shimmer-one', 'tank-shimmer shimmer-two',
        'tank-bubble bubble-one', 'tank-bubble bubble-two', 'tank-bubble bubble-three',
        'tank-plant plant-left', 'tank-plant plant-right', 'tank-gravel'];
    for (const className of classes) {
        const element = document.createElement('div');
        element.className = className;
        element.setAttribute('aria-hidden', 'true');
        if (className.startsWith('tank-plant')) {
            for (let i = 0; i < 3; i += 1) element.append(document.createElement('i'));
        }
        tankElement.append(element);
    }
}

function createMiniTank(items) {
    const tank = document.createElement('div');
    tank.className = 'water-tank mini-tank';
    tank.setAttribute('aria-hidden', 'true');
    addTankDecorations(tank);
    const itemsElement = document.createElement('div');
    itemsElement.className = 'tank-items';
    tank.append(itemsElement);
    renderScene(itemsElement, items, { mini: true });
    return tank;
}

function createGalleryCard(tank, rank) {
    const card = document.createElement('article');
    card.className = 'gallery-card';

    const header = document.createElement('div');
    header.className = 'gallery-card-heading';
    const nickname = document.createElement('h3');
    nickname.textContent = tank.nickname;
    const rankTag = document.createElement('span');
    rankTag.className = 'rank-tag';
    rankTag.textContent = '#' + rank;
    header.append(nickname, rankTag);

    const scene = createMiniTank(tank.items);
    scene.classList.add('gallery-scene');

    const footer = document.createElement('div');
    footer.className = 'gallery-card-info';
    const luck = document.createElement('span');
    luck.className = 'gallery-luck';
    luck.textContent = (tank.luck?.grade || '—') + ' 水槽運';
    const likeCount = document.createElement('span');
    likeCount.className = 'gallery-likes';
    likeCount.textContent = '♡ ' + tank.likes;
    footer.append(luck, likeCount);

    const actions = document.createElement('div');
    actions.className = 'gallery-card-actions';
    const visit = document.createElement('button');
    visit.type = 'button';
    visit.className = 'button button-soft visit-button';
    visit.textContent = '水槽を訪ねる';
    visit.addEventListener('click', () => openPublicTank(tank.id));

    const like = document.createElement('button');
    like.type = 'button';
    like.className = 'button like-button compact-like';
    like.disabled = tank.liked || tank.id === state.tank?.id;
    if (tank.liked) like.classList.add('is-liked');
    like.textContent = (tank.liked ? '♥ ' : '♡ ') + 'いいね';
    like.addEventListener('click', () => likeTank(tank.id));

    actions.append(visit, like);
    card.append(header, scene, footer, actions);
    card.addEventListener('click', event => {
        if (event.target.closest('button')) return;
        openPublicTank(tank.id);
    });
    return card;
}

async function loadGallery() {
    $('galleryStatus').textContent = '';
    try {
        const payload = await api('/api/tanks');
        state.gallery = payload.tanks || [];
        $('galleryList').replaceChildren();
        $('galleryEmpty').hidden = state.gallery.length > 0;
        if (state.gallery.length > 0) {
            state.gallery.forEach((tank, index) => $('galleryList').append(createGalleryCard(tank, index + 1)));
        }
    } catch (error) {
        $('galleryStatus').textContent = error.message;
    }
}

async function openPublicTank(id) {
    try {
        const payload = await api('/api/tanks/' + encodeURIComponent(id));
        state.currentPublicTank = payload.tank;
        renderPublicTank(payload.tank);
        $('detailDialog').showModal();
    } catch (error) {
        $('galleryStatus').textContent = error.message;
    }
}

function renderPublicTank(tank) {
    $('detailNickname').textContent = tank.nickname;
    const residentCount = tank.items.filter(item => item.kind === 'resident').length;
    const decorCount = tank.items.length - residentCount;
    $('detailCounts').textContent = '住人 ' + residentCount + ' · 内装 ' + decorCount;
    renderScene($('detailItems'), tank.items, {
        interactive: true,
        onItemClick: showItemDetails,
    });
    startResidentSwimming($('detailItems'), tank.items);
    $('detailLuckGrade').textContent = tank.luck?.grade || '—';
    $('detailLuckComment').textContent = tank.luck?.comment || '';
    $('detailLuckCard').hidden = !tank.luck;
    $('detailLikeCount').textContent = '♡ ' + tank.likes + ' いいね';
    $('likeButton').disabled = Boolean(tank.liked) || tank.id === state.tank?.id;
    $('likeButton').classList.toggle('is-liked', Boolean(tank.liked));
    $('likeButton').innerHTML = '<span aria-hidden="true">' + (tank.liked ? '♥' : '♡') + '</span> '
        + (tank.liked ? 'いいね済み' : 'いいね');
    $('detailNote').textContent = tank.id === state.tank?.id
        ? '自分の水槽には「いいね」できません。'
        : (tank.liked ? 'この水槽には「いいね」済みです。' : '');
}

$('detailClose').addEventListener('click', () => $('detailDialog').close());
$('likeButton').addEventListener('click', async () => {
    const tank = state.currentPublicTank;
    if (!tank || $('likeButton').disabled) return;
    $('likeButton').disabled = true;
    try {
        const payload = await api('/api/tanks/' + encodeURIComponent(tank.id) + '/like', { method: 'POST', body: '{}' });
        tank.likes = payload.likes;
        tank.liked = payload.liked;
        renderPublicTank(tank);
        await loadGallery();
    } catch (error) {
        $('detailNote').textContent = error.message;
        $('likeButton').disabled = false;
    }
});

async function likeTank(id) {
    try {
        await api('/api/tanks/' + encodeURIComponent(id) + '/like', { method: 'POST', body: '{}' });
        await loadGallery();
    } catch (error) {
        $('galleryStatus').textContent = error.message;
    }
}

function interactionLine(first, second) {
    const behavior = first.behavior;
    if (behavior === 'curious') return first.name + 'が' + second.name + 'のあとを、興味津々でついていきます。';
    if (behavior === 'shy') return first.name + 'が' + second.name + 'のそばで、小さく手を振っています。';
    if (behavior === 'energetic') return first.name + 'が' + second.name + 'を誘って、くるりとひと回り。';
    if (behavior === 'sleepy') return first.name + 'が' + second.name + 'のそばで、うとうとしています。';
    if (behavior === 'social') return first.name + 'と' + second.name + 'が、楽しそうにおしゃべりしています。';
    return first.name + 'が' + second.name + 'のそばで、のんびりひと休み。';
}

function startResidentEncounters() {
    window.clearInterval(state.encounterTimer);
    state.encounterTimer = window.setInterval(() => {
        if (state.activeView !== 'mine' || state.editMode || !state.tank) return;
        const residents = state.tank.items.filter(item => item.kind === 'resident');
        const decor = state.tank.items.filter(item => item.kind === 'decor');
        if (residents.length === 0) return;

        if (decor.length && (residents.length === 1 || Math.random() < 0.68)) {
            startResidentDecorInteraction(residents, decor);
            return;
        }
        if (residents.length < 2) return;
        const firstIndex = Math.floor(Math.random() * residents.length);
        let secondIndex = Math.floor(Math.random() * (residents.length - 1));
        if (secondIndex >= firstIndex) secondIndex += 1;
        const first = residents[firstIndex];
        const second = residents[secondIndex];
        const firstNode = Array.from($('tankItems').querySelectorAll('[data-item-id]'))
            .find(node => node.dataset.itemId === first.id);
        const secondNode = Array.from($('tankItems').querySelectorAll('[data-item-id]'))
            .find(node => node.dataset.itemId === second.id);
        showTankInteraction(interactionLine(first, second), [firstNode, secondNode]);
    }, 11500);
}

const SWIM_PACE = {
    calm: [6900, 9600],
    curious: [4700, 6900],
    shy: [7600, 10400],
    energetic: [3600, 5100],
    sleepy: [9000, 12200],
    social: [5000, 7200],
};

function sceneIsVisible(container) {
    if (!container.isConnected) return false;
    const dialog = container.closest('dialog');
    if (dialog) return dialog.open;
    if (container.closest('#myView')) return state.activeView === 'mine';
    return true;
}

function swimDestination(current, bounds) {
    let destination = current;
    for (let attempt = 0; attempt < 10; attempt += 1) {
        destination = {
            x: bounds.minX + Math.random() * (bounds.maxX - bounds.minX),
            y: bounds.minY + Math.random() * (bounds.maxY - bounds.minY),
        };
        if (Math.hypot((destination.x - current.x) * 0.72, destination.y - current.y) >= 20) break;
    }
    return destination;
}

function getSwimBounds(node, tank) {
    const tankWidth = tank.clientWidth || 720;
    const tankHeight = tank.clientHeight || 400;
    const nodeWidth = node.offsetWidth || 116;
    const nodeHeight = node.offsetHeight || 116;
    const horizontalPadding = Math.max(12, (nodeWidth / tankWidth) * 50 + 2);
    const verticalPadding = Math.max(16, (nodeHeight / tankHeight) * 50 + 2);
    return {
        minX: horizontalPadding,
        maxX: 100 - horizontalPadding,
        minY: Math.max(18, verticalPadding),
        maxY: Math.min(74, 100 - verticalPadding),
    };
}

function readResidentPosition(node, tank) {
    const tankRect = tank.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    return {
        x: clamp((nodeRect.left + nodeRect.width / 2 - tankRect.left) / tankRect.width * 100, 4, 96),
        y: clamp((nodeRect.top + nodeRect.height / 2 - tankRect.top) / tankRect.height * 100, 10, 92),
    };
}

function requestResidentMove(node, destination, options = {}) {
    const motion = state.residentMotions.get(node);
    if (!motion || motion.stopped || !node.isConnected) return;

    const target = {
        x: clamp(destination.x, 5, 95),
        y: clamp(destination.y, 12, 82),
    };
    if (motion.reducedMotion) {
        motion.position = target;
        node.style.left = target.x + '%';
        node.style.top = target.y + '%';
        motion.holdUntil = Date.now() + (options.holdMs || 0);
        options.onArrive?.();
        return;
    }

    motion.command = {
        id: Math.random(),
        target,
        holdMs: options.holdMs ?? 2800,
        onArrive: options.onArrive,
    };
    if (motion.animation) {
        motion.position = readResidentPosition(node, motion.tank);
        node.style.left = motion.position.x + '%';
        node.style.top = motion.position.y + '%';
        motion.animation.cancel();
    }
}

function showTankInteraction(message, residents = [], decorNode = null) {
    const bubble = $('encounterBubble');
    window.clearTimeout(state.interactionTimer);
    for (const node of state.interactionNodes) {
        node.classList.remove('is-interacting', 'is-reacting');
    }
    const activeNodes = [...new Set([...residents, decorNode].filter(Boolean))];
    activeNodes.forEach(node => node.classList.add(node.classList.contains('decor-item') ? 'is-reacting' : 'is-interacting'));
    state.interactionNodes = activeNodes;
    bubble.textContent = message;
    bubble.hidden = false;
    state.interactionTimer = window.setTimeout(() => {
        state.interactionNodes.forEach(node => node.classList.remove('is-interacting', 'is-reacting'));
        state.interactionNodes = [];
        bubble.hidden = true;
    }, 3000);
}

function residentDecorLine(resident, decor) {
    const name = resident.name || '住人';
    const decorName = decor.name || decor.type || '内装';
    switch (safeEnum(resident.behavior, BEHAVIORS, 'calm')) {
        case 'curious': return name + 'が' + decorName + 'を見つけて、興味津々で観察しています。';
        case 'shy': return name + 'が' + decorName + 'の陰から、そっとのぞいています。';
        case 'energetic': return name + 'が' + decorName + 'のまわりを、くるくる泳いでいます。';
        case 'sleepy': return name + 'が' + decorName + 'のそばで、うとうとひと休み。';
        case 'social': return name + 'が' + decorName + 'に寄り添って、楽しそうにしています。';
        default: return name + 'が' + decorName + 'のそばで、静かな時間を過ごしています。';
    }
}

function startResidentDecorInteraction(residents = null, decorItems = null) {
    const availableResidents = residents || state.tank?.items.filter(item => item.kind === 'resident') || [];
    const availableDecor = decorItems || state.tank?.items.filter(item => item.kind === 'decor') || [];
    if (!availableResidents.length || !availableDecor.length || state.editMode) return;

    const resident = availableResidents[Math.floor(Math.random() * availableResidents.length)];
    const decor = availableDecor[Math.floor(Math.random() * availableDecor.length)];
    const residentNode = Array.from($('tankItems').querySelectorAll('.resident-item'))
        .find(node => node.dataset.itemId === resident.id);
    const decorNode = Array.from($('tankItems').querySelectorAll('.decor-item'))
        .find(node => node.dataset.itemId === decor.id);
    if (!residentNode || !decorNode) return;

    const target = {
        x: clamp(Number(decor.x) + (Math.random() < 0.5 ? -1 : 1) * (7 + Math.random() * 4), 8, 92),
        y: clamp(Number(decor.y) + (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 4), 16, 78),
    };
    requestResidentMove(residentNode, target, {
        holdMs: 3400,
        onArrive: () => showTankInteraction(residentDecorLine(resident, decor), [residentNode], decorNode),
    });
}

function showTankTapRipple(x, y) {
    const ripple = document.createElement('span');
    ripple.className = 'tank-tap-ripple';
    ripple.setAttribute('aria-hidden', 'true');
    ripple.style.left = x + '%';
    ripple.style.top = y + '%';
    $('ownTank').append(ripple);
    window.setTimeout(() => ripple.remove(), 950);
}

function gatherResidentsAt(x, y) {
    const tank = $('ownTank');
    showTankTapRipple(x, y);
    const items = state.tank?.items || [];
    const residentItems = items.filter(item => item.kind === 'resident');
    if (!residentItems.length) return;

    const tankRect = tank.getBoundingClientRect();
    const centerX = tankRect.left + tankRect.width * x / 100;
    const centerY = tankRect.top + tankRect.height * y / 100;
    const candidates = residentItems.map(item => {
        const node = Array.from($('tankItems').querySelectorAll('.resident-item'))
            .find(candidate => candidate.dataset.itemId === item.id);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        const distance = Math.hypot(rect.left + rect.width / 2 - centerX, rect.top + rect.height / 2 - centerY);
        return { item, node, distance };
    }).filter(Boolean).sort((a, b) => a.distance - b.distance);
    if (!candidates.length) return;

    const nearby = candidates.filter(candidate => candidate.distance <= Math.max(190, tankRect.width * 0.3));
    const group = (nearby.length ? nearby : candidates.slice(0, Math.min(2, candidates.length))).slice(0, 5);
    group.forEach((candidate, index) => {
        const angle = (Math.PI * 2 * index / group.length) + Math.random() * 0.3;
        const radiusX = group.length === 1 ? 0 : 5 + Math.random() * 3;
        const radiusY = group.length === 1 ? 0 : 3 + Math.random() * 2;
        requestResidentMove(candidate.node, {
            x: x + Math.cos(angle) * radiusX,
            y: y + Math.sin(angle) * radiusY,
        }, { holdMs: 3100 });
    });
    const names = group.map(candidate => candidate.item.name || '住人');
    showTankInteraction(group.length === 1
        ? names[0] + 'が、タップした場所へ泳いでやってきます。'
        : names.join('、') + 'たちが、タップした場所へ集まってきます。',
    group.map(candidate => candidate.node));
}

function handleOwnTankTap(event) {
    if (state.suppressNextClick) {
        state.suppressNextClick = false;
        return;
    }
    if (state.activeView !== 'mine' || state.editMode || !state.tank) return;
    if (event.target.closest('.selection-toolbar, .encounter-bubble, .tank-tap-ripple')) return;
    const sceneItem = event.target.closest('.scene-item');
    if (sceneItem && !sceneItem.classList.contains('decor-item')) return;
    if (!sceneItem && event.target.closest('button, input, a')) return;

    const tankRect = $('ownTank').getBoundingClientRect();
    let clientX = event.clientX;
    let clientY = event.clientY;
    if (sceneItem || event.detail === 0 || (clientX === 0 && clientY === 0)) {
        const targetRect = (sceneItem || $('ownTank')).getBoundingClientRect();
        clientX = targetRect.left + targetRect.width / 2;
        clientY = targetRect.top + targetRect.height / 2;
    }
    const x = clamp((clientX - tankRect.left) / tankRect.width * 100, 5, 95);
    const y = clamp((clientY - tankRect.top) / tankRect.height * 100, 12, 82);
    gatherResidentsAt(x, y);
}

$('ownTank').addEventListener('click', handleOwnTankTap, true);
$('ownTank').addEventListener('keydown', event => {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.target !== $('ownTank')) return;
    event.preventDefault();
    gatherResidentsAt(50, 52);
});

function startResidentSwimming(container, items) {
    const tank = container.closest('.water-tank');
    if (!tank) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const residents = (items || []).filter(item => item.kind === 'resident');
    for (const item of residents) {
        const node = Array.from(container.querySelectorAll('.resident-item'))
            .find(candidate => candidate.dataset.itemId === (item.id || ''));
        if (!node) continue;
        const illustration = node.querySelector('.resident-illustration');
        const pace = SWIM_PACE[safeEnum(item.behavior, BEHAVIORS, 'calm')];
        const motion = {
            node,
            tank,
            reducedMotion,
            stopped: false,
            animation: null,
            command: null,
            holdUntil: 0,
            x: clamp(item.x, 4, 96),
            y: clamp(item.y, 10, 92),
        };
        motion.position = { x: motion.x, y: motion.y };
        state.residentMotions.set(node, motion);
        if (reducedMotion) continue;

        const swim = async () => {
            while (node.isConnected && !motion.stopped) {
                if (document.hidden || !sceneIsVisible(container)) {
                    await new Promise(resolve => window.setTimeout(resolve, 700));
                    continue;
                }
                if (motion.holdUntil > Date.now() && !motion.command) {
                    await new Promise(resolve => window.setTimeout(resolve, Math.min(300, motion.holdUntil - Date.now())));
                    continue;
                }
                const command = motion.command;
                const destination = command?.target || swimDestination(motion.position, getSwimBounds(node, tank));
                illustration.classList.toggle('swimming-left', destination.x < motion.position.x);
                const animation = node.animate([
                    { left: motion.position.x + '%', top: motion.position.y + '%' },
                    { left: destination.x + '%', top: destination.y + '%' },
                ], {
                    duration: command ? 850 + Math.random() * 450 : pace[0] + Math.random() * (pace[1] - pace[0]),
                    easing: 'ease-in-out',
                    fill: 'forwards',
                });
                motion.animation = animation;
                await animation.finished.catch(() => {});
                if (!node.isConnected || motion.stopped) {
                    animation.cancel();
                    break;
                }
                motion.position = readResidentPosition(node, tank);
                node.style.left = motion.position.x + '%';
                node.style.top = motion.position.y + '%';
                animation.cancel();
                if (motion.animation === animation) motion.animation = null;
                if (command && motion.command === command
                    && Math.hypot(motion.position.x - destination.x, motion.position.y - destination.y) < 2) {
                    motion.command = null;
                    motion.holdUntil = Date.now() + command.holdMs;
                    command.onArrive?.();
                }
                await new Promise(resolve => window.setTimeout(resolve, 250 + Math.random() * 700));
            }
        };
        swim();
    }
}

async function initialize() {
    try {
        const payload = await api('/api/me');
        state.tank = payload.tank;
        renderOwnTank();
        startResidentEncounters();
    } catch (error) {
        setStatus(error.message, true);
        $('drawButton').disabled = false;
    }
}

initialize();
