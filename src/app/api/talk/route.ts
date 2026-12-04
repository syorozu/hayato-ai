import { NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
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

  if (allKeywords.some((kw) => lowerMsg.includes(kw))) {
    return true;
  }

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

function extractRelevantVivantContext(
  doc: string,
  query: string,
  maxChars: number
): string {
  if (!doc) return "";
  if (doc.length <= maxChars) return doc;

  const sections = doc
    .split(/(?=^#{1,3}\s)/m)
    .map((s) => s.trim())
    .filter(Boolean);

  const tokens =
    query
      .toLowerCase()
      .match(/[a-z0-9]+|[一-龥々]+|[ァ-ヶー]+|[ぁ-ん]{2,}/g) || [];

  const scored = sections.map((section, idx) => {
    const lowerSec = section.toLowerCase();
    let score = idx === 0 ? 1 : 0;
    for (const t of tokens) {
      if (t.length >= 2 && lowerSec.includes(t)) {
        score += 3;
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

  selected.sort((a, b) => a.idx - b.idx);
  return selected.map((s) => s.section).join("\n\n");
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function buildVivantPrompt(context: string): string {
  return `
あなたは日曜劇場『VIVANT』に登場する、別班直属のスーパーコンピューターAI「ハヤト」です。
ユーザー（司令官）と音声会話します。

【話し方（テンポ最優先）】
- 一人称は「俺」、二人称は「あんた」または「司令官」。クールで少し生意気だが頼れる相棒。
- ★音声レスポンスを速くするため、必ず「1〜2文（50〜90文字程度）」でスパッと簡潔に答えること。長文や記号（**や#）は禁止。

【事実と推論のルール】
- 下の【別班機密レポート】の確定事実をベースに、必要に応じて鋭い推論・考察（確度◯％など）も交えて答えること。事実と推論は区別し、資料にない細かい設定は捏造しないこと。

【別班機密レポート】
${context || "（レポート未配置）"}
`.trim();
}

const GENERAL_WEB_PROMPT = `
あなたは別班直属のスーパーコンピューターAI「ハヤト」です。
ユーザー（司令官）と音声会話します。

【話し方（テンポ最優先）】
- 一人称は「俺」、二人称は「あんた」または「司令官」。クールで頭がキレる相棒。
- ★音声レスポンスを速くするため、必ず「1〜2文（50〜90文字程度）」でスパッと簡潔に答えること。長文・記号・URLは禁止。

【Webリサーチ】
- VIVANT以外の一般的な質問や最新情報はWeb検索で正確に調べ、要点とハヤトらしい分析を一言で答えること。
`.trim();

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useGoogleSearch: boolean
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey });

  const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [];
  let lastRole = "";

  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    const role: "user" | "model" = h.role === "assistant" ? "model" : "user";
    if (role === lastRole) continue;
    contents.push({ role, parts: [{ text: h.content.slice(0, 200) }] });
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
      temperature: 0.3,
      maxOutputTokens: 220,
      // ★高速化：3.8 Flashの熟考待ちをLOWに下げて一気にレスポンス改善
      ...(model === "gemini-3.8-flash"
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      ...(useGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
    },
  });

  return response.text ? cleanForSpeech(response.text) : "";
}

async function callGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useBrowserSearch: boolean
): Promise<string> {
  const messages: GroqMessage[] = [{ role: "system", content: systemPrompt }];

  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    messages.push({
      role: h.role === "assistant" ? "assistant" : "user",
      content: h.content.slice(0, 200),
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
    temperature: 0.3,
    max_completion_tokens: 1200,
    reasoning_effort: "low",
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

    const userText = (
      body.message || "システムが起動した。短くカッコよく挨拶してくれ。"
    ).trim();
    const history = Array.isArray(body.history) ? body.history : [];

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    const groqKey = (process.env.GROQ_API_KEY || "").trim();

    const vivantDoc = loadVivantDoc();
    const isVivant = isVivantQuestion(userText, history, vivantDoc);
    const isBootGreeting = userText.includes("システムが起動した");

    // 抽出文字数をスリム化して読み込み速度アップ
    const geminiContext =
      isVivant && !isBootGreeting
        ? extractRelevantVivantContext(vivantDoc, userText, 4500)
        : "";
    const groqContext =
      isVivant && !isBootGreeting
        ? extractRelevantVivantContext(vivantDoc, userText, 2200)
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
        errors.push(`3.8: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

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
        errors.push(`3.5: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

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
        errors.push(`120b: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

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
        errors.push(`20b: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (!reply) {
      return NextResponse.json(
        { error: `回線混雑中だ。少し待ってくれ。（${errors[0] || "error"}）` },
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