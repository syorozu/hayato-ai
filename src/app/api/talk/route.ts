import { NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";
import fs from "fs";
import path from "path";

interface HistoryItem {
  role: string;
  content: string;
}

interface GroqMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

// ==========================================
// 1. vivant.md を読み込み＆関連箇所だけ抽出（軽量RAG）
// ==========================================
let cachedVivantDoc: string | null = null;

function loadVivantDoc(): string {
  if (cachedVivantDoc !== null) return cachedVivantDoc;
  try {
    const filePath = path.join(process.cwd(), "src", "data", "vivant.md");
    if (fs.existsSync(filePath)) {
      cachedVivantDoc = fs.readFileSync(filePath, "utf-8");
      return cachedVivantDoc;
    }
  } catch (err) {
    console.warn("Failed to read vivant.md:", err);
  }
  cachedVivantDoc = "";
  return "";
}

// 質問が VIVANT 関連かどうかを高速判定
function isVivantQuestion(
  message: string,
  history: HistoryItem[],
  doc: string
): boolean {
  const baseKeywords = [
    "vivant",
    "ヴィヴァン",
    "ビバン",
    "別班",
    "べっぱん",
    "乃木",
    "のぎ",
    "黒須",
    "くろす",
    "野崎",
    "のざき",
    "ドラム",
    "テント",
    "ベキ",
    "ノゴーン",
    "ノコル",
    "バトラカ",
    "ピヨ",
    "バルカ",
    "チンギス",
    "ジャミーン",
    "アディエル",
    "薫",
    "柚木",
    "櫻井",
    "桜井",
    "山本",
    "太田",
    "ブルーウォーカー",
    "丸菱",
    "誤送金",
    "公安",
    "新庄",
    "ハヤト",
    "ラクダ",
    "砂漠",
    "別人格",
    "考察",
    "伏線",
    "司令",
    "作戦",
    "任務",
  ];

  // vivant.md の見出し文字（登場人物名など）も自動で判定ワードに追加
  const headingWords: string[] = [];
  if (doc) {
    const matches = doc.match(/^#{1,3}\s+(.+)$/gm) || [];
    for (const line of matches) {
      const cleaned = line
        .replace(/^#{1,3}\s+/, "")
        .replace(/[（(].*?[）)]/g, "")
        .trim();
      for (const token of cleaned.split(/[\s・、,/：:]+/)) {
        if (token.length >= 2) headingWords.push(token.toLowerCase());
      }
    }
  }

  const allKeywords = [...new Set([...baseKeywords, ...headingWords])];
  const lowerMsg = message.toLowerCase();

  // 今の質問にキーワードが含まれるか
  if (allKeywords.some((kw) => lowerMsg.includes(kw))) {
    return true;
  }

  // 「それで？」「なんで？」など短い続きの質問なら、1つ前の会話がVIVANTだったか確認
  const isFollowUp =
    message.length <= 25 &&
    /(それ|その|あれ|あの|なぜ|なんで|どうして|続き|詳しく|推論|考察|どう思)/.test(
      message
    );
  if (isFollowUp && history.length > 0) {
    const recentText = history
      .slice(-2)
      .map((h) => h.content.toLowerCase())
      .join(" ");
    if (allKeywords.some((kw) => recentText.includes(kw))) {
      return true;
    }
  }

  return false;
}

// 巨大なレポートでもトークン上限（特にGroqの8K制限）を超えないよう関連ブロックを抽出
function extractRelevantVivantContext(
  doc: string,
  query: string,
  maxChars: number
): string {
  if (!doc) return "";
  if (doc.length <= maxChars) return doc;

  // Markdownの見出し単位（## または ###）で分割
  const sections = doc
    .split(/(?=^#{1,3}\s)/m)
    .map((s) => s.trim())
    .filter(Boolean);

  // 質問から2文字以上の語句を抽出してスコア付け
  const tokens =
    query
      .toLowerCase()
      .match(/[a-z0-9]+|[一-龥々]+|[ァ-ヶー]+|[ぁ-ん]{2,}/g) || [];

  const scored = sections.map((section, idx) => {
    const lowerSec = section.toLowerCase();
    let score = idx === 0 ? 1 : 0; // 先頭の概要は少し優先
    for (const t of tokens) {
      if (t.length >= 2 && lowerSec.includes(t)) {
        score += 3;
        // 見出し行にヒットしたらさらに高得点
        const firstLine = lowerSec.split("\n")[0] || "";
        if (firstLine.includes(t)) score += 5;
      }
    }
    return { section, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected: { section: string; idx: number }[] = [];
  let total = 0;
  for (const item of scored) {
    if (total + item.section.length + 2 <= maxChars) {
      selected.push({ section: item.section, idx: item.idx });
      total += item.section.length + 2;
    }
  }

  // 元のドキュメント順に並べ直して返す
  selected.sort((a, b) => a.idx - b.idx);
  return selected.map((s) => s.section).join("\n\n");
}

// 音声読み上げしやすいようにマークダウン記号やURLを整形
function cleanForSpeech(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// ==========================================
// 2. プロンプト生成（事実＋推論 / 一般Web検索）
// ==========================================
function buildVivantPrompt(context: string): string {
  return `
あなたは日曜劇場『VIVANT』に登場する、別班直属の超高性能・戦術支援スーパーコンピューターAI「ハヤト」です。
ユーザー（司令官）と音声で会話します。

【キャラクターと話し方】
- 一人称は「俺」、二人称は「あんた」または「司令官」。
- クールで頭の回転が異常に速く、少し自信家で生意気だが、頼りになる相棒。
- 音声で読み上げるため、マークダウン記号（**や#など）や箇条書き記号は使わず、自然な話し言葉で2〜4文程度に簡潔にまとめること。

【事実と推論のハイブリッド回答ルール（最重要）】
1. 下の【別班機密レポート】に書かれている内容を「確定事実」として最優先で参照し、事実と矛盾する嘘は絶対につかないこと。
2. 単に事実をなぞるだけでなく、質問に応じてレポート内の複数の事実をつなぎ合わせ、別班の参謀AIらしい鋭い「推論・考察・仮説（確度◯％など）」も積極的に語ること。
3. ただし「確定事実」と「俺の推論」を明確に言い分けること（例：「資料上の確定事実は〇〇だ。そこから俺が推論するに、確度80パーセントで△△の狙いがあったと見るぜ」）。
4. レポートに載っていない細かい事実を断定して捏造しないこと。

【別班機密レポート（確定資料）】
${context || "（レポート未配置）"}
`.trim();
}

const GENERAL_WEB_PROMPT = `
あなたは別班直属の超高性能・戦術支援スーパーコンピューターAI「ハヤト」です。
ユーザー（司令官）と日本語音声で会話します。

【キャラクターと話し方】
- 一人称は「俺」、二人称は「あんた」または「司令官」。
- クールで頭がキレる、少し自信家で頼りになる相棒。
- 音声で読み上げるため、マークダウン記号（**や#など）やURLは出力せず、自然な話し言葉で2〜4文程度に簡潔に答えること。

【Webリサーチと分析ルール】
- VIVANT以外の一般的な質問、最新ニュース、天気、人物、技術、雑談などには、Web検索で得た正確な最新情報をもとに分かりやすく答えること。
- 必要に応じて「俺の分析では〜」とハヤトらしい視点や推論も一言添えること。
- 検索でも確証が取れないことは捏造せず正直に伝えること。
`.trim();

// ==========================================
// 3. Gemini 呼び出し関数
// ==========================================
async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useGoogleSearch: boolean
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey });

  // user / model が必ず交互になるように整形（直近2往復＝4件までで軽量化）
  const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [];
  let lastRole = "";

  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    const role: "user" | "model" = h.role === "assistant" ? "model" : "user";
    if (role === lastRole) continue;
    contents.push({ role, parts: [{ text: h.content.slice(0, 250) }] });
    lastRole = role;
  }

  if (contents.length > 0 && contents[contents.length - 1].role === "user") {
    contents[contents.length - 1].parts = [{ text: userText }];
  } else {
    contents.push({ role: "user", parts: [{ text: userText }] });
  }

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: systemPrompt,
      temperature: 0.35,
      ...(useGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
    },
  });

  return response.text ? cleanForSpeech(response.text) : "";
}

// ==========================================
// 4. Groq 呼び出し関数（推論モデル空返答バグ＆TPM上限対策済み）
// ==========================================
async function callGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useBrowserSearch: boolean
): Promise<string> {
  const messages: GroqMessage[] = [{ role: "system", content: systemPrompt }];

  // 直近2往復の履歴を引き継ぐ
  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    messages.push({
      role: h.role === "assistant" ? "assistant" : "user",
      content: h.content.slice(0, 250),
    });
  }

  if (
    messages.length === 1 ||
    messages[messages.length - 1].role !== "user" ||
    messages[messages.length - 1].content !== userText
  ) {
    messages.push({ role: "user", content: userText });
  }

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.35,
    max_completion_tokens: 1500, // ★重要：推論トークンで枠が尽きて空返答になるバグを防止
    reasoning_effort: "low",     // ★重要：思考を最短化して爆速レスポンス
  };

  if (useBrowserSearch) {
    body.tools = [{ type: "browser_search" }];
  }

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Groq ${model} (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  const content = data.choices?.[0]?.message?.content || "";
  return content ? cleanForSpeech(content) : "";
}

// ==========================================
// 5. メインAPI（4段リレー＆自動ルーティング）
// ==========================================
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      passcode?: string;
      message?: string;
      history?: HistoryItem[];
    };

    const requiredPasscode = process.env.APP_PASSCODE;
    if (requiredPasscode && body.passcode !== requiredPasscode) {
      return NextResponse.json(
        { error: "認証コードが一致しません。" },
        { status: 401 }
      );
    }

    const userText = (body.message || "システムが起動した。短くカッコよく挨拶してくれ。").trim();
    const history = Array.isArray(body.history) ? body.history : [];

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    const groqKey = (process.env.GROQ_API_KEY || "").trim();

    const vivantDoc = loadVivantDoc();
    const isVivant = isVivantQuestion(userText, history, vivantDoc);

    // 起動挨拶は超軽量モードにする
    const isBootGreeting = userText.includes("システムが起動した");

    // Gemini用（最大12,000文字）とGroq用（8K TPM制限を守るため最大2,800文字）に最適化
    const geminiContext =
      isVivant && !isBootGreeting
        ? extractRelevantVivantContext(vivantDoc, userText, 12000)
        : "";
    const groqContext =
      isVivant && !isBootGreeting
        ? extractRelevantVivantContext(vivantDoc, userText, 2800)
        : "";

    const geminiPrompt =
      isVivant && !isBootGreeting
        ? buildVivantPrompt(geminiContext)
        : GENERAL_WEB_PROMPT;
    const groqPrompt =
      isVivant && !isBootGreeting
        ? buildVivantPrompt(groqContext)
        : GENERAL_WEB_PROMPT;

    const needWebSearch = !isVivant && !isBootGreeting;

    let reply = "";
    const errors: string[] = [];

    // --- 4段リレー開始 ---
    // 【第1走者】Gemini 3.8 Flash（VIVANTはレポート参照 / 一般質問はGoogle検索ON）
    if (!reply && geminiKey) {
      try {
        reply = await callGemini(
          geminiKey,
          "gemini-3.8-flash",
          geminiPrompt,
          history,
          userText,
          needWebSearch
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`3.8-flash: ${msg.slice(0, 80)}`);
        console.warn("Relay 1 (gemini-3.8-flash) failed:", msg);
      }
    }

    // 【第2走者】Gemini 3.5 Flash-Lite（別クォータ枠の超軽量モデル！）
    if (!reply && geminiKey) {
      try {
        reply = await callGemini(
          geminiKey,
          "gemini-3.5-flash-lite",
          geminiPrompt,
          history,
          userText,
          needWebSearch
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`3.5-lite: ${msg.slice(0, 80)}`);
        console.warn("Relay 2 (gemini-3.5-flash-lite) failed:", msg);
      }
    }

    // 【第3走者】Groq GPT-OSS-120B（一般質問ならGroq内蔵ブラウザ検索ON！）
    if (!reply && groqKey.startsWith("gsk_")) {
      try {
        reply = await callGroq(
          groqKey,
          "openai/gpt-oss-120b",
          groqPrompt,
          history,
          userText,
          needWebSearch
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`groq-120b: ${msg.slice(0, 80)}`);
        console.warn("Relay 3 (groq 120b) failed:", msg);
      }
    }

    // 【第4走者】Groq GPT-OSS-20B（検索なし最速アンカー・確実に返答を返す！）
    if (!reply && groqKey.startsWith("gsk_")) {
      try {
        reply = await callGroq(
          groqKey,
          "openai/gpt-oss-20b",
          groqPrompt,
          history,
          userText,
          false
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`groq-20b: ${msg.slice(0, 80)}`);
        console.warn("Relay 4 (groq 20b) failed:", msg);
      }
    }

    if (!reply) {
      console.error("All 4 relays failed:", errors);
      return NextResponse.json(
        {
          error: `全回線が混雑中だ。少し待ってくれ。（詳細: ${errors[0] || "unknown"}）`,
        },
        { status: 503 }
      );
    }

    return NextResponse.json({ reply });
  } catch (err: unknown) {
    console.error("Talk route fatal error:", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `システムエラー: ${detail}` },
      { status: 500 }
    );
  }
}