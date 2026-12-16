const today = document.getElementById('today');
const date = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
}).format(new Date());
today.textContent = date;

const button = document.getElementById('drawButton');
const machine = document.getElementById('machine');
const machineArea = document.getElementById('machineArea');
const result = document.getElementById('result');
const windowLabel = document.getElementById('windowLabel');
const drawNote = document.getElementById('drawNote');
const revealOverlay = document.getElementById('revealOverlay');
const revealClose = document.getElementById('revealClose');
const prizeEmoji = document.getElementById('prizeEmoji');
const PREVIOUS_PRIZE_KEY = 'fortuneGacha.previousPrize';
let revealTimer;
let revealReturnFocus;

function loadPreviousPrize() {
    try {
        const prize = JSON.parse(window.localStorage.getItem(PREVIOUS_PRIZE_KEY));
        if (prize && typeof prize.type === 'string' && typeof prize.name === 'string') {
            return { type: prize.type, name: prize.name };
        }
    } catch (error) {
        // Storage may be unavailable; the gacha can still run without history.
    }
    return null;
}

function savePreviousPrize(prize) {
    try {
        window.localStorage.setItem(PREVIOUS_PRIZE_KEY, JSON.stringify({
            type: prize.type,
            name: prize.name,
        }));
    } catch (error) {
        // Storage may be unavailable; the current draw still works.
    }
}

function setRevealContent(prize, rarity) {
    revealOverlay.dataset.rarity = rarity.label;
    document.getElementById('revealRarity').textContent = `${rarity.label} — ${rarity.name}`;
    document.getElementById('revealStarsFilled').textContent = '★'.repeat(rarity.stars);
    document.getElementById('revealStarsEmpty').textContent = '☆'.repeat(10 - rarity.stars);
    document.getElementById('revealStars').setAttribute('aria-label', `レア度 ${rarity.stars} / 10`);
    document.getElementById('revealEmoji').textContent = prize.emoji;
    document.getElementById('revealType').textContent = prize.type;
    document.getElementById('revealName').textContent = prize.name;
}

function openReveal({ autoDismiss = false, returnFocus = null } = {}) {
    window.clearTimeout(revealTimer);
    revealReturnFocus = returnFocus || document.activeElement;
    revealOverlay.hidden = false;
    revealOverlay.setAttribute('aria-hidden', 'false');
    revealOverlay.classList.remove('is-open', 'is-active', 'is-persistent');
    void revealOverlay.offsetWidth;
    revealOverlay.classList.add('is-open', autoDismiss ? 'is-active' : 'is-persistent');
    revealClose.focus();

    if (autoDismiss) {
        revealTimer = window.setTimeout(closeReveal, 2000);
    }
}

function closeReveal() {
    window.clearTimeout(revealTimer);
    revealOverlay.classList.remove('is-open', 'is-active', 'is-persistent');
    revealOverlay.hidden = true;
    revealOverlay.setAttribute('aria-hidden', 'true');
    button.disabled = false;

    if (revealReturnFocus) {
        revealReturnFocus.focus();
        revealReturnFocus = null;
    }
}

function resetButton() {
    button.querySelector('.button-icon').textContent = '↻';
    button.querySelector('span:nth-child(2)').textContent = 'もう一度まわす';
    button.disabled = false;
}

function showGachaResult(prize, rarity) {
    document.querySelector('.capsule-face').textContent = prize.emoji;
    prizeEmoji.textContent = prize.emoji;
    prizeEmoji.setAttribute('aria-label', `${prize.name}の登場演出を見る`);
    document.getElementById('prizeType').textContent = prize.type;
    document.getElementById('prizeName').textContent = prize.name;
    document.getElementById('fortune').textContent = `${rarity.fortuneGrade}。${prize.fortune}`;
    document.getElementById('mission').textContent = prize.mission;

    const badge = document.getElementById('rarityBadge');
    badge.dataset.rarity = rarity.label;
    badge.setAttribute('aria-label', `レア度 ${rarity.stars} / 10：${rarity.label}、${rarity.name}`);
    document.getElementById('ratingFilled').textContent = '★'.repeat(rarity.stars);
    document.getElementById('ratingEmpty').textContent = '☆'.repeat(10 - rarity.stars);
    document.getElementById('rarityText').textContent = `${rarity.label} — ${rarity.name}`;

    result.hidden = false;
    result.dataset.rarity = rarity.label;
    void result.offsetWidth;
    result.classList.add('is-revealing');
    machineArea.classList.remove('spinning');
    machine.classList.remove('spinning');
    machine.classList.add('revealing');
    setRevealContent(prize, rarity);
    openReveal({ autoDismiss: true });
    windowLabel.textContent = 'カプセルが到着！';
    button.querySelector('.button-icon').textContent = '↻';
    button.querySelector('span:nth-child(2)').textContent = 'もう一度まわす';
    drawNote.textContent = '運命は何度でも変わる。気が済むまでどうぞ。';
    window.setTimeout(() => machine.classList.remove('revealing'), 500);
    result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

prizeEmoji.addEventListener('click', () => {
    if (!result.hidden) openReveal({ returnFocus: prizeEmoji });
});

revealClose.addEventListener('click', closeReveal);

document.addEventListener('keydown', (event) => {
    if (revealOverlay.hidden) return;
    if (event.key === 'Escape') closeReveal();
    if (event.key === 'Tab') {
        event.preventDefault();
        revealClose.focus();
    }
});

button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    machine.classList.remove('spinning', 'revealing');
    machineArea.classList.remove('spinning');
    void machine.offsetWidth;
    machine.classList.add('spinning');
    machineArea.classList.add('spinning');
    button.querySelector('.button-icon').textContent = '⟳';
    button.querySelector('span:nth-child(2)').textContent = '抽選中…';
    windowLabel.textContent = 'ガラガラ…';
    drawNote.textContent = 'AIが今日の運命を考えています…';
    result.classList.remove('is-revealing');

    try {
        const [response] = await Promise.all([
            fetch('/api/gacha', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ previousItem: loadPreviousPrize() }),
            }),
            new Promise(resolve => window.setTimeout(resolve, 1550)),
        ]);
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to generate gacha result');
        if (!payload.prize || !payload.rarity) throw new Error('Invalid gacha response');

        savePreviousPrize(payload.prize);
        showGachaResult(payload.prize, payload.rarity);
    } catch (error) {
        console.error('Gacha request failed:', error);
        machineArea.classList.remove('spinning');
        machine.classList.remove('spinning', 'revealing');
        windowLabel.textContent = 'もう一度まわしてね';
        drawNote.textContent = '結果を作れませんでした。通信やAPIキーの設定を確認して、もう一度お試しください。';
        resetButton();
    }
});
