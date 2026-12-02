import { NextResponse } from "next/server";

// 声のキャラクター選択（好みで変更できます）
// "Charon" = クールで落ち着いた青年（抑揚が自然でおすすめ）
// "Orus"   = 芯が強く自信家な青年
// "Puck"   = 若々しく少し高めの元気な青年
const VOICE_NAME = "Charon";

// 生PCMが返ってきた場合でもブラウザで必ず再生できるようWAVヘッダーを保証
function ensureWavBase64(base64Data: string, mimeType: string): string {
  const buf = Buffer.from(base64Data, "base64");
  // 先頭4バイトが "RIFF" ならすでに完成したWAVファイル
  if (
    buf.length >= 4 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46
  ) {
    return base64Data;
  }

  // rate=xxxxx をMIMEタイプから取得（既定24000Hz）
  const rateMatch = /rate=(\d+)/i.exec(mimeType);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + buf.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(buf.length, 40);

  return Buffer.concat([header, buf]).toString("base64");
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { passcode?: string; text?: string };

    const requiredPasscode = process.env.APP_PASSCODE;
    if (requiredPasscode && body.passcode !== requiredPasscode) {
      return NextResponse.json(
        { error: "認証コードが一致しません。" },
        { status: 401 }
      );
    }

    const text = (body.text || "").trim();
    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!text || !geminiKey) {
      return NextResponse.json({ fallback: true });
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent?key=${encodeURIComponent(
      geminiKey
    )}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text,
                speechMetadata: {
                  style:
                    "過剰な抑揚を抑えた、クールで頭の回転が速い日本人青年の声。自然な会話のテンポで明瞭に話す。",
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: VOICE_NAME,
              },
            },
          },
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn("Gemini TTS fallback triggered:", res.status, errText.slice(0, 150));
      return NextResponse.json({ fallback: true });
    }

    const data = (await res.json()) as {
      candidates?: {
        content?: {
          parts?: { inlineData?: { data?: string; mimeType?: string } }[];
        };
      }[];
    };

    const audioPart = data.candidates?.[0]?.content?.parts?.find(
      (p) => p.inlineData?.data
    );

    if (!audioPart?.inlineData?.data) {
      return NextResponse.json({ fallback: true });
    }

    const wavBase64 = ensureWavBase64(
      audioPart.inlineData.data,
      audioPart.inlineData.mimeType || "audio/wav"
    );

    return NextResponse.json({ audioBase64: wavBase64 });
  } catch (err) {
    console.warn("TTS route error:", err);
    return NextResponse.json({ fallback: true });
  }
}