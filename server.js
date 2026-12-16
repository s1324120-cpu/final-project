const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// API Key などの環境変数は .env.local から読み込む
require('dotenv').config({ path: path.join(__dirname, '.env.local') });

const app = express();
const PORT = process.env.PORT || 8080;
const SESSION_COOKIE = 'aquarium_session';
const DATA_DIRECTORY = path.join(__dirname, '.data');
const DATA_FILE = path.join(DATA_DIRECTORY, 'aquariums.json');

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(ensureBrowserSession);
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
app.use(express.static(path.join(__dirname, 'public')));

// ===== LLM 設定 =====
const PROVIDER = 'openai';
const MODELS = {
    openai: 'gpt-6-luna',
    gemini: 'gemini-4-hydrogen',
};
const MODEL = MODELS[PROVIDER];

const OPENAI_API_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

let promptTemplate;
let gachaPromptTemplate;
try {
    promptTemplate = fs.readFileSync(path.join(__dirname, 'prompt.md'), 'utf8');
    gachaPromptTemplate = fs.readFileSync(path.join(__dirname, 'gacha-prompt.md'), 'utf8');
} catch (error) {
    console.error('Error reading prompt files:', error);
    process.exit(1);
}

// レア度の排出率は既存設定を維持する。
const GACHA_RARITIES = [
    { label: 'N', name: 'ふつうの奇跡', stars: 1, weight: 30 },
    { label: 'R', name: 'ちょっとレア', stars: 3, weight: 30 },
    { label: 'SR', name: 'かなりレア', stars: 6, weight: 30 },
    { label: 'SSR', name: '伝説級', stars: 10, weight: 10 },
];
const VALID_BEHAVIORS = ['calm', 'curious', 'shy', 'energetic', 'sleepy', 'social'];
const VALID_PALETTES = ['coral', 'lemon', 'mint', 'sky', 'lilac', 'peach', 'cream', 'ocean', 'berry', 'seafoam'];
const VALID_SHAPES = ['round', 'blob', 'tall', 'star', 'fish', 'jellyfish', 'turtle', 'axolotl', 'puffer', 'seahorse', 'crab'];

const store = loadStore();

function loadStore() {
    try {
        const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        if (parsed && parsed.tanks && typeof parsed.tanks === 'object') {
            return parsed;
        }
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.error('Could not load aquarium data:', error);
        }
    }
    return { tanks: {} };
}

function saveStore() {
    fs.mkdirSync(DATA_DIRECTORY, { recursive: true });
    const temporaryFile = DATA_FILE + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(temporaryFile, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(temporaryFile, DATA_FILE);
}

function readCookie(cookieHeader, key) {
    if (!cookieHeader) return '';
    const prefix = key + '=';
    const entry = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    return entry ? entry.slice(prefix.length) : '';
}

function ensureBrowserSession(req, res, next) {
    const browserSessionId = req.get('X-Aquarium-Session');
    if (/^[a-f0-9]{48}$/.test(browserSessionId || '')) {
        req.sessionId = browserSessionId;
        return next();
    }

    let sessionId = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (!/^[a-f0-9]{48}$/.test(sessionId)) {
        sessionId = crypto.randomBytes(24).toString('hex');
    }
    const cookieParts = [SESSION_COOKIE + '=' + sessionId, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
    if (req.secure) cookieParts.push('Secure');
    res.setHeader('Set-Cookie', cookieParts.join('; '));
    req.sessionId = sessionId;
    next();
}

function getOrCreateTank(sessionId) {
    let tank = Object.values(store.tanks).find(candidate => candidate.ownerSessionId === sessionId);
    if (tank) return tank;

    tank = {
        id: crypto.randomUUID(),
        ownerSessionId: sessionId,
        items: [],
        nickname: '',
        isPublished: false,
        publishedItems: null,
        publishedNickname: '',
        publishedLuck: null,
        publishedDiscardedResidentCount: 0,
        publishedAt: null,
        likedBy: [],
        discardedResidentCount: 0,
        createdAt: new Date().toISOString(),
    };
    store.tanks[tank.id] = tank;
    saveStore();
    return tank;
}

function rarityView(rarity) {
    return { label: rarity.label, name: rarity.name, stars: rarity.stars };
}

function getOwnTankView(tank) {
    const changedSincePublish = tank.isPublished && (
        tank.nickname !== tank.publishedNickname
        || JSON.stringify(tank.items) !== JSON.stringify(tank.publishedItems)
    );
    return {
        id: tank.id,
        items: tank.items,
        nickname: tank.nickname,
        isPublished: tank.isPublished,
        publishedNickname: tank.publishedNickname,
        publishedLuck: tank.publishedLuck,
        likes: tank.likedBy.length,
        publishedAt: tank.publishedAt,
        changedSincePublish,
    };
}

function getPublicTankView(tank, sessionId) {
    return {
        id: tank.id,
        nickname: tank.publishedNickname,
        items: tank.publishedItems,
        luck: tank.publishedLuck,
        likes: tank.likedBy.length,
        liked: tank.likedBy.includes(sessionId),
        publishedAt: tank.publishedAt,
    };
}

function sanitizeText(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength);
}

function pickWeighted(items) {
    const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const item of items) {
        roll -= item.weight;
        if (roll < 0) return item;
    }
    return items[0];
}

function pickRarity() {
    return pickWeighted(GACHA_RARITIES);
}

function pickPrizeKind() {
    return Math.random() < 0.4 ? 'resident' : 'decor';
}

function validateGachaResult(result, kind) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error('LLM returned an invalid gacha result');
    }

    const type = sanitizeText(result.type, 60);
    const name = sanitizeText(result.name, 60);
    if (!type || !name) {
        throw new Error('LLM returned an incomplete gacha result');
    }

    const prize = { kind, type, name };
    if (kind === 'resident') {
        const personality = sanitizeText(result.personality, 180);
        const behavior = sanitizeText(result.behavior, 40);
        const palette = sanitizeText(result.palette, 20);
        const shape = sanitizeText(result.shape, 20);
        if (!personality || !VALID_BEHAVIORS.includes(behavior)
            || !VALID_PALETTES.includes(palette) || !VALID_SHAPES.includes(shape)) {
            throw new Error('LLM returned an invalid resident profile');
        }
        Object.assign(prize, { personality, behavior, palette, shape });
    } else {
        const emoji = sanitizeText(result.emoji, 12);
        const description = sanitizeText(result.description, 180);
        if (!emoji || !description) throw new Error('LLM returned an invalid decor description');
        Object.assign(prize, { emoji, description });
    }
    return prize;
}

function getGachaResponseSchema(kind, allowedShapes = VALID_SHAPES) {
    const properties = {
        type: { type: 'string' },
        name: { type: 'string' },
    };

    if (kind === 'resident') {
        Object.assign(properties, {
            personality: { type: 'string' },
            behavior: { type: 'string', enum: VALID_BEHAVIORS },
            palette: { type: 'string', enum: VALID_PALETTES },
            shape: { type: 'string', enum: allowedShapes },
        });
    } else {
        properties.emoji = { type: 'string' };
        properties.description = { type: 'string' };
    }

    return {
        type: 'object',
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
    };
}

function getPlacement(tank, kind) {
    const count = tank.items.length;
    if (kind === 'resident') {
        return {
            x: 16 + Math.random() * 68,
            y: 22 + Math.random() * 48,
            rotation: 0,
        };
    }
    const decorCount = tank.items.filter(item => item.kind === 'decor').length;
    const positions = [
        { x: 18, y: 77 }, { x: 38, y: 80 }, { x: 61, y: 78 }, { x: 82, y: 76 },
        { x: 27, y: 70 }, { x: 51, y: 73 }, { x: 73, y: 69 }, { x: 13, y: 73 },
    ];
    const position = positions[decorCount % positions.length];
    const cycle = Math.floor(decorCount / positions.length);
    return {
        x: Math.max(10, Math.min(90, position.x + ((cycle % 3) - 1) * 4 + (Math.random() * 6 - 3))),
        y: Math.max(61, Math.min(84, position.y - (cycle % 4) * 5 + (Math.random() * 3 - 1.5))),
        rotation: (count % 3 - 1) * 4,
    };
}

function calculateTankLuck(items, discardedResidentCount = 0) {
    const rarityStars = { N: 1, R: 3, SR: 6, SSR: 10 };
    const totalStars = items.reduce((sum, item) => sum + (rarityStars[item.rarity?.label] || 1), 0);
    const averageStars = totalStars / items.length;
    const residentCount = items.filter(item => item.kind === 'resident').length;
    const decorCount = items.length - residentCount;
    const balanceBonus = residentCount > 0 && decorCount > 0 ? 0.8 : 0.2;
    const score = averageStars + balanceBonus - Math.max(0, discardedResidentCount) * 0.25;
    const subject = residentCount > 0 && decorCount > 0
        ? '住人と内装の調和が'
        : residentCount > 0 ? '住人たちの個性が' : '内装の彩りが';

    let grade;
    if (score >= 8.7) {
        grade = '大吉';
    } else if (score >= 6.8) {
        grade = '吉';
    } else if (score >= 5) {
        grade = '中吉';
    } else if (score >= 3.5) {
        grade = '小吉';
    } else if (score >= 1.2) {
        grade = '末吉';
    } else {
        grade = '凶';
    }

    const endings = {
        '大吉': '水槽に追い風を呼び込んでいます。',
        '吉': '心地よい流れをつくっています。',
        '中吉': '落ち着いた調和をつくっています。',
        '小吉': '小さな発見を運んできそうです。',
        '末吉': 'ゆっくりよい流れを育てています。',
        '凶': '静かな景色の中に、小さな発見がありそうです。',
    };
    const comment = subject + endings[grade];
    return { grade, comment, score };
}

function getPublishedLuckScore(tank) {
    if (Number.isFinite(tank.publishedLuck?.score)) return tank.publishedLuck.score;
    const items = tank.publishedItems || [];
    if (items.length === 0) return 0;
    return calculateTankLuck(items, tank.publishedDiscardedResidentCount || 0).score;
}

// public/ 内の .html 一覧を返す（index.html がこの一覧を使ってリンクを表示する）
app.get('/api/pages', (req, res) => {
    const files = fs.readdirSync(path.join(__dirname, 'public'))
        .filter(name => name.endsWith('.html') && name !== 'index.html');
    res.json(files);
});

// IT パスポートクイズ向けの汎用生成 API
const MAX_COUNT = 20;
app.post('/api/', async (req, res) => {
    try {
        const { title = 'Generated Content', ...variables } = req.body;
        if (variables.count !== undefined) {
            const count = Number(variables.count);
            if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
                return res.status(400).json({
                    error: 'count must be an integer between 1 and ' + MAX_COUNT,
                });
            }
        }
        const finalPrompt = fillTemplate(promptTemplate, variables);
        const llmResult = await callLLM(finalPrompt);
        const result = extractArray(llmResult);
        res.json({ title, data: result });
    } catch (error) {
        console.error('API Error:', error);
        res.status(500).json({ error: 'Failed to generate content. Please try again.' });
    }
});

app.get('/api/me', (req, res) => {
    const tank = getOrCreateTank(req.sessionId);
    res.json({ tank: getOwnTankView(tank) });
});

app.post('/api/gacha', async (req, res) => {
    try {
        const rarity = pickRarity();
        const kind = pickPrizeKind();
        const tank = getOrCreateTank(req.sessionId);
        const usedShapes = new Set(tank.items
            .filter(item => item.kind === 'resident')
            .map(item => item.shape));
        const unusedShapes = VALID_SHAPES.filter(shape => !usedShapes.has(shape));
        const allowedShapes = unusedShapes.length > 0 ? unusedShapes : VALID_SHAPES;
        const finalPrompt = fillTemplate(gachaPromptTemplate, {
            kind: kind,
            rarityLabel: rarity.label,
            rarityName: rarity.name,
            stars: rarity.stars,
            shapeChoices: allowedShapes.join(', '),
        });
        const generated = await callLLM(finalPrompt, getGachaResponseSchema(kind, allowedShapes));
        const prize = validateGachaResult(generated, kind);
        const placement = getPlacement(tank, kind);
        const item = {
            id: crypto.randomUUID(),
            ...prize,
            rarity: rarityView(rarity),
            ...placement,
            createdAt: new Date().toISOString(),
        };
        tank.items.push(item);
        saveStore();
        res.json({ prize: item, tank: getOwnTankView(tank) });
    } catch (error) {
        console.error('Gacha API Error:', error);
        res.status(500).json({ error: 'ガチャ結果を生成できませんでした。少し待ってからもう一度お試しください。' });
    }
});

app.put('/api/tank/layout', (req, res) => {
    const tank = getOrCreateTank(req.sessionId);
    const placements = Array.isArray(req.body?.placements) ? req.body.placements : [];
    const placementById = new Map(placements.map(placement => [placement?.id, placement]));
    let changed = false;

    for (const item of tank.items) {
        if (item.kind !== 'decor') continue;
        const placement = placementById.get(item.id);
        if (!placement) continue;
        const x = Number(placement.x);
        const y = Number(placement.y);
        const rotation = Number(placement.rotation);
        if (![x, y, rotation].every(Number.isFinite)) continue;
        item.x = Math.max(5, Math.min(95, x));
        item.y = Math.max(12, Math.min(92, y));
        item.rotation = ((rotation % 360) + 360) % 360;
        changed = true;
    }

    if (changed) saveStore();
    res.json({ tank: getOwnTankView(tank) });
});

app.delete('/api/tank/items/:id', (req, res) => {
    const tank = getOrCreateTank(req.sessionId);
    const itemIndex = tank.items.findIndex(item => item.id === req.params.id);
    if (itemIndex === -1) {
        return res.status(404).json({ error: '水槽のアイテムが見つかりません。' });
    }

    const [removedItem] = tank.items.splice(itemIndex, 1);
    if (removedItem.kind === 'resident') {
        tank.discardedResidentCount = (tank.discardedResidentCount || 0) + 1;
    }
    saveStore();
    res.json({ tank: getOwnTankView(tank) });
});

app.post('/api/tank/publish', (req, res) => {
    const tank = getOrCreateTank(req.sessionId);
    const nickname = sanitizeText(req.body?.nickname, 24);
    if (!nickname) {
        return res.status(400).json({ error: 'ニックネームを入力してください。' });
    }
    if (tank.items.length === 0 && !tank.isPublished) {
        return res.status(400).json({ error: '住人か内装をひとつ迎えてから公開できます。' });
    }

    tank.nickname = nickname;
    tank.publishedNickname = nickname;
    tank.publishedItems = JSON.parse(JSON.stringify(tank.items));
    tank.publishedLuck = tank.publishedItems.length > 0
        ? calculateTankLuck(tank.publishedItems, tank.discardedResidentCount || 0)
        : null;
    tank.publishedDiscardedResidentCount = tank.discardedResidentCount || 0;
    tank.isPublished = true;
    tank.publishedAt = new Date().toISOString();
    saveStore();
    res.json({ tank: getOwnTankView(tank) });
});

app.get('/api/tanks', (req, res) => {
    const tanks = Object.values(store.tanks)
        .filter(tank => tank.isPublished && Array.isArray(tank.publishedItems))
        .sort((a, b) => {
            const luckDifference = getPublishedLuckScore(b) - getPublishedLuckScore(a);
            if (luckDifference) return luckDifference;
            const likesDifference = b.likedBy.length - a.likedBy.length;
            return likesDifference || new Date(b.publishedAt) - new Date(a.publishedAt);
        })
        .map(tank => getPublicTankView(tank, req.sessionId));
    res.json({ tanks });
});

app.get('/api/tanks/:id', (req, res) => {
    const tank = store.tanks[req.params.id];
    if (!tank || !tank.isPublished || !Array.isArray(tank.publishedItems)) {
        return res.status(404).json({ error: '水槽が見つかりません。' });
    }
    res.json({ tank: getPublicTankView(tank, req.sessionId) });
});

app.post('/api/tanks/:id/like', (req, res) => {
    const tank = store.tanks[req.params.id];
    if (!tank || !tank.isPublished) {
        return res.status(404).json({ error: '水槽が見つかりません。' });
    }
    if (tank.ownerSessionId === req.sessionId) {
        return res.status(400).json({ error: '自分の水槽には「いいね」できません。' });
    }
    if (!tank.likedBy.includes(req.sessionId)) {
        tank.likedBy.push(req.sessionId);
        saveStore();
    }
    res.json({
        likes: tank.likedBy.length,
        liked: true,
    });
});

function fillTemplate(template, variables) {
    return template.replace(/\$\{(\w+)\}/g, (match, key) => (
        Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : match
    ));
}

async function callLLM(prompt, responseSchema) {
    if (PROVIDER === 'openai') return callOpenAI(prompt, responseSchema);
    if (PROVIDER === 'gemini') return callGemini(prompt);
    throw new Error('Invalid provider configuration');
}

async function callOpenAI(prompt, responseSchema) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY environment variable is not set');

    const response = await fetch(OPENAI_API_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey,
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [{ role: 'system', content: prompt }],
            reasoning_effort: 'low',
            max_completion_tokens: 2048,
            response_format: responseSchema
                ? {
                    type: 'json_schema',
                    json_schema: {
                        name: 'gacha_prize',
                        strict: true,
                        schema: responseSchema,
                    },
                }
                : { type: 'json_object' },
        }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || 'OpenAI API error');
    return parseJsonResponse(data.choices?.[0]?.message?.content);
}

async function callGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY environment variable is not set');

    const response = await fetch(GEMINI_API_BASE_URL + MODEL + ':generateContent?key=' + apiKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                maxOutputTokens: 4096,
                response_mime_type: 'application/json',
                thinkingConfig: { thinkingLevel: 'LOW' },
            },
        }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || 'Gemini API error');
    return parseJsonResponse(data.candidates?.[0]?.content?.parts?.[0]?.text);
}

function parseJsonResponse(responseText) {
    if (typeof responseText !== 'string') throw new Error('LLM returned an empty response');
    try {
        return JSON.parse(responseText);
    } catch (parseError) {
        throw new Error('Failed to parse LLM response: ' + parseError.message);
    }
}

function extractArray(parsedData) {
    if (!parsedData || typeof parsedData !== 'object' || Array.isArray(parsedData)) {
        throw new Error('LLM response must be a JSON object.');
    }
    const arrayData = Object.values(parsedData).find(Array.isArray);
    if (!arrayData) throw new Error('No array found in the LLM response object.');
    return arrayData;
}

app.listen(PORT, () => {
    console.log('Server running on http://localhost:' + PORT);
    console.log('Config: ' + PROVIDER + ' - ' + MODEL);
});
