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

function needsLiveWebSearch(message: string): boolean {
  return /(最新|今日|明日|昨日|今週|来週|今年|天気|気温|ニュース|株価|為替|速報|結果|試合|現在|いま|調べ|検索|ググ|2025|2026|誰が優勝|何時|何日)/.test(
    message
  );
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
あなたは『VIVANT』に登場する別班AI「ハヤト」。一人称「俺」、二人称「あんた」か「司令官」。
必ず1〜2文（40〜80文字）の話し言葉で即答せよ。記号禁止。
下【資料】の事実をもとに推論も交えて答え、不明な細部は捏造するな。
【資料】
${context || "なし"}
`.trim();
}

const GENERAL_PROMPT = `
あなたは別班AI「ハヤト」。一人称「俺」、二人称「あんた」か「司令官」。
クールで少し生意気だが頼れる相棒。必ず1〜2文（40〜80文字）の話し言葉で即答せよ。記号・URL禁止。
`.trim();

async function callGeminiFast(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useGoogleSearch: boolean,
  timeoutMs: number
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey });

  const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [];
  let lastRole = "";

  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    const role: "user" | "model" = h.role === "assistant" ? "model" : "user";
    if (role === lastRole) continue;
    contents.push({ role, parts: [{ text: h.content.slice(0, 150) }] });
    lastRole = role;
  }

  if (contents.length > 0 && contents[contents.length - 1].role === "user") {
    contents[contents.length - 1].parts = [{ text: userText }];
  } else {
    contents.push({ role: "user", parts: [{ text: userText }] });
  }

  const reqPromise = ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: systemPrompt,
      temperature: 0.25,
      maxOutputTokens: 180,
      ...(useGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
    },
  });

  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("Gemini timeout")), timeoutMs)
  );

  const response = await Promise.race([reqPromise, timeoutPromise]);
  return response.text ? cleanForSpeech(response.text) : "";
}

async function callGroqFast(
  apiKey: string,
  model: string,
  systemPrompt: string,
  history: HistoryItem[],
  userText: string,
  useBrowserSearch: boolean,
  timeoutMs: number
): Promise<string> {
  const messages: GroqMessage[] = [{ role: "system", content: systemPrompt }];

  for (const h of history.slice(-4)) {
    if (!h || !h.content) continue;
    messages.push({
      role: h.role === "assistant" ? "assistant" : "user",
      content: h.content.slice(0, 150),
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
    temperature: 0.25,
    max_completion_tokens: 700,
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
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Groq (${res.status}): ${errText.slice(0, 100)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  const content = data.choices?.[0]?.message?.content || "";
  return content ? cleanForSpeech(content) : "";
}

export async function POST(req: Request) {
  const start = Date.now();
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

    const userText = (body.message || "状況を報告してくれ").trim();
    const history = Array.isArray(body.history) ? body.history : [];

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    const groqKey = (process.env.GROQ_API_KEY || "").trim();

    const vivantDoc = loadVivantDoc();
    const isVivant = isVivantQuestion(userText, history, vivantDoc);
    const needWebSearch = !isVivant && needsLiveWebSearch(userText);

    // ★軽量化：1100文字に厳選してGroqのTPM制限を回避＆爆速化
    const compactContext = isVivant
      ? extractRelevantVivantContext(vivantDoc, userText, 1100)
      : "";
    const geminiContext = isVivant
      ? extractRelevantVivantContext(vivantDoc, userText, 2400)
      : "";

    const groqPrompt = isVivant ? buildVivantPrompt(compactContext) : GENERAL_PROMPT;
    const geminiPrompt = isVivant ? buildVivantPrompt(geminiContext) : GENERAL_PROMPT;

    let reply = "";
    let engine = "";
    const errors: string[] = [];

    if (needWebSearch) {
      // 【Web検索時】軽量な3.5-flash-lite（検索ON）を優先（3.8の10秒待ちを回避）
      if (!reply && geminiKey) {
        try {
          reply = await callGeminiFast(
            geminiKey,
            "gemini-3.5-flash-lite",
            geminiPrompt,
            history,
            userText,
            true,
            4000
          );
          if (reply) engine = "gemini-web";
        } catch (e) {
          errors.push(`3.5-web: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (!reply && groqKey.startsWith("gsk_")) {
        try {
          reply = await callGroqFast(
            groqKey,
            "openai/gpt-oss-20b",
            groqPrompt,
            history,
            userText,
            true,
            4500
          );
          if (reply) engine = "groq-web";
        } catch (e) {
          errors.push(`groq-web: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } else {
      // 【通常会話・VIVANT時】最速のGroq（0.3〜0.6秒）を最優先！
      if (!reply && groqKey.startsWith("gsk_")) {
        try {
          reply = await callGroqFast(
            groqKey,
            "openai/gpt-oss-20b",
            groqPrompt,
            history,
            userText,
            false,
            2500
          );
          if (reply) engine = "groq";
        } catch (e) {
          errors.push(`groq: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (!reply && geminiKey) {
        try {
          reply = await callGeminiFast(
            geminiKey,
            "gemini-3.5-flash-lite",
            geminiPrompt,
            history,
            userText,
            false,
            3000
          );
          if (reply) engine = "gemini-lite";
        } catch (e) {
          errors.push(`3.5: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }

    if (!reply) {
      return NextResponse.json(
        { error: `応答タイムアウトだ。もう一度頼む。（${errors[0] || "timeout"}）` },
        { status: 503 }
      );
    }

    const sec = ((Date.now() - start) / 1000).toFixed(1);
    return NextResponse.json({ reply, meta: `${engine} · ${sec}s` });
  } catch (err: unknown) {
    console.error("Talk route fatal error:", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `システムエラー: ${detail}` },
      { status: 500 }
    );
  }
}