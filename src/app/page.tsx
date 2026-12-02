"use client";

import { useEffect, useRef, useState } from "react";

interface IWindow extends Window {
  SpeechRecognition?: any;
  webkitSpeechRecognition?: any;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export default function Home() {
  const [passcode, setPasscode] = useState("");
  const [isBooted, setIsBooted] = useState(false);
  const [inputText, setInputText] = useState("");
  const [subtitle, setSubtitle] = useState("SYSTEM STANDBY...");
  const [errorMsg, setErrorMsg] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [realVolume, setRealVolume] = useState(0);
  const [mouthOpen, setMouthOpen] = useState(false);
  const [isAutoLoop, setIsAutoLoop] = useState(true);
  const [history, setHistory] = useState<ChatMessage[]>([]);

  const recognitionRef = useRef<any>(null);
  const isAutoLoopRef = useRef(true);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const usingFallbackSpeechRef = useRef(false);

  useEffect(() => {
    isAutoLoopRef.current = isAutoLoop;
  }, [isAutoLoop]);

  useEffect(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.getVoices();
      };
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      try {
        activeSourceRef.current?.stop();
      } catch {
        // ignore
      }
      audioCtxRef.current?.close();
    };
  }, []);

  // iPhone Safari 対策：必ずタップ操作の瞬間に AudioContext を解除する
  const unlockAudioContext = async () => {
    if (typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!audioCtxRef.current) {
      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
    }
    if (audioCtxRef.current.state === "suspended") {
      await audioCtxRef.current.resume();
    }
  };

  // フォールバック音声（ブラウザTTS）時のみ疑似口パク
  useEffect(() => {
    if (!isSpeaking || !usingFallbackSpeechRef.current) {
      if (!isSpeaking) setMouthOpen(false);
      return;
    }
    setMouthOpen(true);
    const timer = setInterval(() => {
      setMouthOpen((prev) => (Math.random() < 0.72 ? !prev : true));
    }, 110);
    return () => clearInterval(timer);
  }, [isSpeaking]);

  // マイク認識起動
  const startListening = () => {
    const win = window as unknown as IWindow;
    const SpeechRecognition =
      win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRecognition) return;

    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "ja-JP";
    recognition.interimResults = false;
    recognition.continuous = false;

    recognition.onstart = () => {
      setIsListening(true);
      setSubtitle("LISTENING... （話しかけてください）");
    };

    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setIsListening(false);
      if (transcript) {
        sendMessage(transcript);
      }
    };

    recognition.onerror = () => {
      setIsListening(false);
      if (isAutoLoopRef.current) {
        setTimeout(() => startListening(), 1000);
      }
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      // ignore
    }
  };

  // ブラウザ音声へのフォールバック（歪みのない自然な設定）
  const speakFallbackBrowser = (text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    usingFallbackSpeechRef.current = true;

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ja-JP";
    utterance.rate = 1.04;
    utterance.pitch = 1.0; // ★歪みの原因だった高いピッチ加工を解除

    const voices = window.speechSynthesis.getVoices();
    const naturalVoice =
      voices.find(
        (v) =>
          v.lang.includes("ja") &&
          v.name.includes("Keita") &&
          (v.name.includes("Natural") || v.name.includes("Online"))
      ) ||
      voices.find(
        (v) =>
          v.lang.includes("ja") &&
          (v.name.includes("Natural") || v.name.includes("Online"))
      ) ||
      voices.find((v) => v.lang.includes("ja") && v.name.includes("Google")) ||
      voices.find(
        (v) =>
          v.lang.includes("ja") &&
          (v.name.includes("Enhanced") || v.name.includes("Otoya"))
      ) ||
      voices.find((v) => v.lang.includes("ja"));

    if (naturalVoice) utterance.voice = naturalVoice;

    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => {
      setIsSpeaking(false);
      usingFallbackSpeechRef.current = false;
      if (isAutoLoopRef.current) {
        setTimeout(() => startListening(), 350);
      }
    };
    utterance.onerror = () => {
      setIsSpeaking(false);
      usingFallbackSpeechRef.current = false;
    };

    window.speechSynthesis.speak(utterance);
  };

  // ★人間レベルAI音声（Gemini 3.8 TTS）を再生＋口パク完全同期
  const speakText = async (text: string) => {
    // 再生中の音声があれば停止
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    try {
      activeSourceRef.current?.stop();
    } catch {
      // ignore
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode, text }),
      });

      const data = (await res.json()) as {
        audioBase64?: string;
        fallback?: boolean;
      };

      if (!res.ok || !data.audioBase64 || data.fallback) {
        speakFallbackBrowser(text);
        return;
      }

      await unlockAudioContext();
      const ctx = audioCtxRef.current;
      const analyser = analyserRef.current;
      if (!ctx || !analyser) {
        speakFallbackBrowser(text);
        return;
      }

      // Base64 WAV をバイナリに変換してデコード
      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(analyser);
      activeSourceRef.current = source;
      usingFallbackSpeechRef.current = false;

      // リアルタイム音量測定ループ（声に合わせて口パク）
      const waveData = new Uint8Array(analyser.fftSize);
      const updateMouth = () => {
        analyser.getByteTimeDomainData(waveData);
        let sumSq = 0;
        for (let i = 0; i < waveData.length; i++) {
          const v = (waveData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / waveData.length);
        const vol = Math.min(1, rms * 4.5);
        setRealVolume(vol);
        setMouthOpen(vol > 0.07);
        rafRef.current = requestAnimationFrame(updateMouth);
      };

      setIsSpeaking(true);
      rafRef.current = requestAnimationFrame(updateMouth);

      source.onended = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
        setRealVolume(0);
        setMouthOpen(false);
        setIsSpeaking(false);
        if (isAutoLoopRef.current) {
          setTimeout(() => startListening(), 350);
        }
      };

      source.start(0);
    } catch (err) {
      console.warn("Neural TTS play failed, using browser fallback:", err);
      speakFallbackBrowser(text);
    }
  };

  // メッセージ送信
  const sendMessage = async (messageText: string) => {
    if (!messageText.trim() || isLoading) return;
    await unlockAudioContext();

    setErrorMsg("");
    setIsLoading(true);
    setSubtitle("ANALYZING DATA...");

    const newHistory: ChatMessage[] = [
      ...history,
      { role: "user", content: messageText },
    ];

    try {
      const res = await fetch("/api/talk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          passcode,
          message: messageText,
          history: newHistory,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "通信エラーが発生しました。");
      }

      const replyText = data.reply;
      setSubtitle(replyText);
      setHistory([...newHistory, { role: "assistant", content: replyText }]);
      await speakText(replyText);
      setInputText("");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "エラーが発生しました。";
      setErrorMsg(msg);
      setSubtitle("ERROR OCCURRED");
    } finally {
      setIsLoading(false);
    }
  };

  const handleBoot = async () => {
    if (!passcode) {
      setErrorMsg("認証コードを入力してください。");
      return;
    }
    await unlockAudioContext();
    setErrorMsg("");
    setIsBooted(true);
    await sendMessage("システムが起動した。短くカッコよく挨拶してくれ。");
  };

  const toggleAutoLoop = async () => {
    await unlockAudioContext();
    const next = !isAutoLoop;
    setIsAutoLoop(next);
    if (!next) {
      recognitionRef.current?.stop();
      setIsListening(false);
    } else if (!isSpeaking && !isLoading) {
      startListening();
    }
  };

  const visualVolume = isSpeaking
    ? usingFallbackSpeechRef.current
      ? mouthOpen
        ? 0.65
        : 0.25
      : Math.max(0.15, realVolume)
    : isListening
    ? 0.4
    : 0;

  return (
    <main className="min-h-dvh bg-slate-950 text-cyan-100 flex flex-col items-center justify-between p-4 sm:p-5 font-mono select-none overflow-x-hidden">
      {/* ヘッダーHUD */}
      <header className="w-full max-w-md flex items-center justify-between border-b border-cyan-500/30 pb-3">
        <div>
          <p className="text-[10px] tracking-[0.25em] text-cyan-400/70">
            TACTICAL AI INTERFACE
          </p>
          <h1 className="text-xl font-bold tracking-widest text-cyan-300">
            HAYATO <span className="text-xs font-normal text-cyan-500">v3.8 NEURAL</span>
          </h1>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              isBooted
                ? "bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]"
                : "bg-slate-600"
            }`}
          />
          <span className="uppercase tracking-wider text-cyan-200/80">
            {isBooted
              ? isSpeaking
                ? "SPEAKING"
                : isListening
                ? "LISTENING"
                : isLoading
                ? "THINKING"
                : "ONLINE"
              : "OFFLINE"}
          </span>
        </div>
      </header>

      {/* アバター表示エリア */}
      <section className="flex-1 flex flex-col items-center justify-center w-full max-w-md my-3">
        <div
          className="relative w-full rounded-2xl overflow-hidden bg-black border border-cyan-400/50 transition-shadow duration-75"
          style={{
            boxShadow: `0 0 ${14 + visualVolume * 40}px rgba(34, 211, 238, ${
              0.25 + visualVolume * 0.65
            })`,
          }}
        >
          {/* キャラ本体 */}
          <div
            className="relative w-full transition-transform duration-75 ease-out will-change-transform"
            style={{
              transform: `translateY(${
                isSpeaking ? -visualVolume * 10 : 0
              }px) scale(${1.02 + visualVolume * 0.03})`,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/avatar/talk.png"
              alt="AI Hayato"
              className="w-full h-auto block"
            />

            {/* 口閉じカバー */}
            {!mouthOpen && (
              <div
                className="pointer-events-none absolute"
                style={{
                  left: "45.2%",
                  top: "51.2%",
                  width: "9.2%",
                  height: "6.4%",
                  backgroundColor: "#d9ecf7",
                  borderTop: "2px solid #132238",
                  borderRadius: "10% 10% 50% 50%",
                }}
              />
            )}
          </div>

          {/* ホログラム走査線 */}
          <div
            className="pointer-events-none absolute inset-0 opacity-25"
            style={{
              backgroundImage:
                "repeating-linear-gradient(0deg, rgba(0,0,0,0.45) 0px, rgba(0,0,0,0.45) 1px, transparent 1px, transparent 3px)",
            }}
          />

          {/* 右上インジケーター */}
          <div className="pointer-events-none absolute top-2.5 right-3 flex items-center gap-1.5 bg-slate-950/70 px-2 py-0.5 rounded border border-cyan-500/30 text-[10px] tracking-widest text-cyan-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isSpeaking
                  ? "bg-cyan-300 animate-ping"
                  : isListening
                  ? "bg-amber-400 animate-ping"
                  : "bg-cyan-700"
              }`}
            />
            {isSpeaking ? "SPEAKING" : isListening ? "LISTENING" : "STANDBY"}
          </div>

          {/* 下部波形バー */}
          <div className="pointer-events-none absolute bottom-2 left-0 right-0 flex items-end justify-center gap-1 h-6 px-6">
            {[0.3, 0.6, 0.9, 1, 0.85, 1, 0.7, 0.45, 0.8, 0.5, 0.3].map(
              (weight, idx) => (
                <div
                  key={idx}
                  className="w-1.5 rounded-full bg-cyan-300/85 transition-all duration-75"
                  style={{
                    height: `${Math.max(3, visualVolume * 24 * weight)}px`,
                    boxShadow: "0 0 6px rgba(34,211,238,0.8)",
                  }}
                />
              )
            )}
          </div>
        </div>

        {/* 字幕エリア */}
        <div className="mt-4 w-full min-h-[76px] rounded-xl bg-slate-900/80 border border-cyan-500/25 p-3.5 text-center flex items-center justify-center">
          <p className="text-sm leading-relaxed text-cyan-100/90 line-clamp-3">
            {subtitle}
          </p>
        </div>

        {errorMsg && (
          <p className="mt-3 text-xs text-rose-400 bg-rose-950/60 border border-rose-500/40 rounded-lg px-3 py-2">
            {errorMsg}
          </p>
        )}
      </section>

      {/* 操作パネル */}
      <footer className="w-full max-w-md pb-2 space-y-3">
        {!isBooted ? (
          <div className="space-y-2.5">
            <input
              type="password"
              inputMode="numeric"
              placeholder="CLEARANCE CODE（認証コード）"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-cyan-500/40 px-4 py-3 text-center text-base tracking-widest text-cyan-100 placeholder:text-cyan-500/40 focus:outline-none focus:border-cyan-300"
            />
            <button
              type="button"
              onClick={handleBoot}
              disabled={isLoading}
              className="w-full py-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 active:scale-[0.98] disabled:opacity-50 text-slate-950 font-bold tracking-[0.2em] transition shadow-[0_0_20px_rgba(34,211,238,0.4)]"
            >
              {isLoading ? "BOOTING..." : "SYSTEM BOOT"}
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={toggleAutoLoop}
                className={`py-3 rounded-xl text-xs font-bold border transition ${
                  isAutoLoop
                    ? "bg-emerald-500/20 border-emerald-400 text-emerald-300 shadow-[0_0_12px_rgba(52,211,153,0.3)]"
                    : "bg-slate-900 border-slate-700 text-slate-400"
                }`}
              >
                {isAutoLoop ? "● 連続通話モード ON" : "○ 連続通話モード OFF"}
              </button>

              <button
                type="button"
                onClick={async () => {
                  await unlockAudioContext();
                  startListening();
                }}
                disabled={isLoading || isSpeaking}
                className={`py-3 rounded-xl text-xs font-bold border transition ${
                  isListening
                    ? "bg-rose-500/20 border-rose-400 text-rose-300 animate-pulse"
                    : "bg-cyan-500/20 border-cyan-400 text-cyan-300"
                }`}
              >
                {isListening ? "マイク認識中..." : "🎤 手動マイク"}
              </button>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                placeholder="作戦指示または質問を入力..."
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && sendMessage(inputText)}
                disabled={isLoading}
                className="flex-1 rounded-xl bg-slate-900 border border-cyan-500/40 px-3.5 py-2.5 text-base sm:text-xs text-cyan-100 placeholder:text-cyan-500/40 focus:outline-none focus:border-cyan-300"
              />
              <button
                type="button"
                onClick={() => sendMessage(inputText)}
                disabled={isLoading || !inputText.trim()}
                className="px-4 py-2.5 rounded-xl bg-cyan-600/30 hover:bg-cyan-500/40 border border-cyan-400/50 text-cyan-200 text-xs font-bold transition disabled:opacity-40"
              >
                送信
              </button>
            </div>
          </div>
        )}
      </footer>
    </main>
  );
}