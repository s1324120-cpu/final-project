const express = require('express');
const fs = require('fs');
// API Key などの環境変数は .env.local から読み込む
require('dotenv').config({ path: '.env.local' });

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static('public'));

// ===== 設定 =====
// 利用するLLMプロバイダを選択します（'openai' または 'gemini'）
const PROVIDER = 'openai';

// プロバイダごとに利用するモデル
const MODELS = {
    openai: 'gpt-6-luna',        // OpenAI（デフォルト）
    gemini: 'gemini-4-hydrogen', // Google Gemini
};
const MODEL = MODELS[PROVIDER];

let promptTemplate;
try {
    promptTemplate = fs.readFileSync('prompt.md', 'utf8');
} catch (error) {
    console.error('Error reading prompt.md:', error);
    process.exit(1);
}

let gachaPromptTemplate;
try {
    gachaPromptTemplate = fs.readFileSync('gacha-prompt.md', 'utf8');
} catch (error) {
    console.error('Error reading gacha-prompt.md:', error);
    process.exit(1);
}

const OPENAI_API_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

// レア度ごとの抽選後に運勢を重み付けし、全体では
// 大吉・凶10%、吉・末吉15%、小吉・中吉25%になる設定。
const GACHA_RARITIES = [
    { label: 'N', name: 'ふつうの奇跡', stars: 1, weight: 30, fortuneGrades: [{ grade: '凶', weight: 10 }, { grade: '末吉', weight: 15 }, { grade: '小吉', weight: 5 }] },
    { label: 'R', name: 'ちょっとレア', stars: 3, weight: 30, fortuneGrades: [{ grade: '小吉', weight: 20 }, { grade: '中吉', weight: 10 }] },
    { label: 'SR', name: 'かなりレア', stars: 6, weight: 30, fortuneGrades: [{ grade: '中吉', weight: 15 }, { grade: '吉', weight: 15 }] },
    { label: 'SSR', name: '伝説級', stars: 10, weight: 10, fortuneGrades: [{ grade: '大吉', weight: 10 }] },
];

// public/ 内の .html 一覧を返す（index.html がこの一覧を使ってリンクを表示する）
app.get('/api/pages', (req, res) => {
    const files = fs.readdirSync('public')
        .filter(name => name.endsWith('.html') && name !== 'index.html');
    res.json(files);
});

// 問題数の上限（過剰なリクエストでトークンを浪費しないようにする）
const MAX_COUNT = 20;

app.post('/api/', async (req, res) => {
    try {
        // title と、変数置換に使うその他のキーを受け取る
        // （prompt.md がプロンプトを定義するので、リクエストでの上書きは許可しない）
        const { title = 'Generated Content', ...variables } = req.body;

        // count が指定されている場合は 1〜MAX_COUNT の範囲に収める
        if (variables.count !== undefined) {
            const count = Number(variables.count);
            if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
                return res.status(400).json({
                    error: `count must be an integer between 1 and ${MAX_COUNT}`,
                });
            }
        }

        // prompt.md のテンプレート変数 ${key} をリクエストの値で置換する
        const finalPrompt = fillTemplate(promptTemplate, variables);

        const llmResult = await callLLM(finalPrompt);
        const result = extractArray(llmResult);

        res.json({
            title: title,
            data: result,
        });

    } catch (error) {
        // 詳細はサーバーログにのみ出力し、クライアントには汎用メッセージを返す
        console.error('API Error:', error);
        res.status(500).json({ error: 'Failed to generate content. Please try again.' });
    }
});

// ガチャのレア度はサーバーで抽選し、LLMに結果の文章を生成させる
app.post('/api/gacha', async (req, res) => {
    try {
        const rarity = pickGachaRarity();
        const previousItem = sanitizePreviousGachaItem(req.body?.previousItem);
        const excludedItems = previousItem ? [previousItem] : [];
        let prize;

        // LLM が直前と同じアイテムや分類を返した場合は、候補を明示して再生成する。
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const additionalAvoidance = excludedItems.slice(1)
                .map(item => JSON.stringify(item))
                .join('、');
            const finalPrompt = fillTemplate(gachaPromptTemplate, {
                rarityLabel: rarity.label,
                rarityName: rarity.name,
                stars: rarity.stars,
                fortuneGrade: rarity.fortuneGrade,
                previousItem: previousItem ? JSON.stringify(previousItem) : 'なし（初回）',
                additionalAvoidance: additionalAvoidance || 'なし',
            });
            const generated = await callLLM(finalPrompt);
            const candidate = validateGachaResult(generated);

            if (!excludedItems.some(item => isSameGachaItem(candidate, item))) {
                prize = candidate;
                break;
            }

            excludedItems.push({ type: candidate.type, name: candidate.name });
        }

        if (!prize) {
            throw new Error('LLM could not generate a different gacha item after retries');
        }

        res.json({
            rarity: {
                label: rarity.label,
                name: rarity.name,
                stars: rarity.stars,
                fortuneGrade: rarity.fortuneGrade,
            },
            prize,
        });
    } catch (error) {
        console.error('Gacha API Error:', error);
        res.status(500).json({ error: 'ガチャ結果を生成できませんでした。少し待ってからもう一度お試しください。' });
    }
});

function sanitizePreviousGachaItem(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const type = sanitizePreviousGachaValue(item.type);
    const name = sanitizePreviousGachaValue(item.name);
    return type && name ? { type, name } : null;
}

function sanitizePreviousGachaValue(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);
}

function isSameGachaItem(prize, previousItem) {
    return normalizeGachaValue(prize.name) === normalizeGachaValue(previousItem.name)
        || normalizeGachaValue(prize.type) === normalizeGachaValue(previousItem.type);
}

function normalizeGachaValue(value) {
    return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function pickGachaRarity() {
    const totalWeight = GACHA_RARITIES.reduce((sum, rarity) => sum + rarity.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const rarity of GACHA_RARITIES) {
        roll -= rarity.weight;
        if (roll < 0) {
            const fortuneGrade = pickWeightedFortuneGrade(rarity.fortuneGrades);
            return { ...rarity, fortuneGrade };
        }
    }
    const rarity = GACHA_RARITIES[0];
    const fortuneGrade = pickWeightedFortuneGrade(rarity.fortuneGrades);
    return { ...rarity, fortuneGrade };
}

function pickWeightedFortuneGrade(fortuneGrades) {
    const totalWeight = fortuneGrades.reduce((sum, outcome) => sum + outcome.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const outcome of fortuneGrades) {
        roll -= outcome.weight;
        if (roll < 0) return outcome.grade;
    }
    return fortuneGrades[0].grade;
}

function validateGachaResult(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error('LLM returned an invalid gacha result');
    }

    const fields = ['emoji', 'type', 'name', 'fortune', 'mission'];
    const prize = {};
    for (const field of fields) {
        const value = result[field];
        if (typeof value !== 'string' || value.trim().length === 0 || value.length > 500) {
            throw new Error(`LLM returned an invalid gacha ${field}`);
        }
        prize[field] = field === 'fortune'
            ? removeFortuneGradePrefix(value)
            : value.trim();
        if (field === 'fortune' && !prize[field]) {
            throw new Error('LLM returned an empty gacha fortune after removing its grade prefix');
        }
    }
    return prize;
}

function removeFortuneGradePrefix(fortune) {
    let text = fortune.trim();
    const prefixPattern = /^(?:大吉|中吉|小吉|末吉|吉|凶)(?:[。．、,:：]\s*|\s+)/;
    let match = prefixPattern.exec(text);
    while (match) {
        text = text.slice(match[0].length).trim();
        match = prefixPattern.exec(text);
    }
    return text;
}

// prompt.md 内の ${key} を variables の値で安全に置換する
function fillTemplate(template, variables) {
    return template.replace(/\$\{(\w+)\}/g, (match, key) => {
        return Object.prototype.hasOwnProperty.call(variables, key)
            ? String(variables[key])
            : match; // 対応する値がなければそのまま残す
    });
}

async function callLLM(prompt) {
    if (PROVIDER === 'openai') return callOpenAI(prompt);
    if (PROVIDER === 'gemini') return callGemini(prompt);
    throw new Error('Invalid provider configuration');
}

async function callOpenAI(prompt) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
        throw new Error('OPENAI_API_KEY environment variable is not set');
    }

    const response = await fetch(OPENAI_API_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: prompt }
            ],
            max_completion_tokens: 2000,
            response_format: { type: "json_object" }
        })
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error?.message || 'OpenAI API error');
    }

    const data = await response.json();
    const responseText = data.choices[0].message.content;
    return parseJsonResponse(responseText);
}

async function callGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error('GEMINI_API_KEY environment variable is not set');
    }

    const response = await fetch(`${GEMINI_API_BASE_URL}${MODEL}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            contents: [{
                parts: [{ text: prompt }]
            }],
            generationConfig: {
                // 思考型モデルでは思考トークンもこの上限に含まれるため、余裕を持たせる
                maxOutputTokens: 8192,
                response_mime_type: "application/json",
                // クイズ生成に深い思考は不要。HIGH（既定）だと思考で上限に達し JSON が途中で切れることがある
                thinkingConfig: { thinkingLevel: "LOW" }
            }
        })
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error?.message || 'Gemini API error');
    }

    const data = await response.json();
    const responseText = data.candidates[0].content.parts[0].text;
    return parseJsonResponse(responseText);
}

function parseJsonResponse(responseText) {
    try {
        return JSON.parse(responseText);
    } catch (parseError) {
        throw new Error('Failed to parse LLM response: ' + parseError.message);
    }
}

// LLM が返した JSON オブジェクトから最初に見つかった配列を取り出す
function extractArray(parsedData) {
    if (!parsedData || typeof parsedData !== 'object' || Array.isArray(parsedData)) {
        throw new Error('LLM response must be a JSON object.');
    }
    const arrayData = Object.values(parsedData).find(Array.isArray);
    if (!arrayData) {
        throw new Error('No array found in the LLM response object.');
    }
    return arrayData;
}

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Config: ${PROVIDER} - ${MODEL}`);
});
