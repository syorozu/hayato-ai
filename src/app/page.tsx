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

type BootStep = "passcode" | "confirm_voice" | "booted";

export default function Home() {
  const [passcode, setPasscode] = useState("");
  const [bootStep, setBootStep] = useState<BootStep>("passcode");
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [inputText, setInputText] = useState("");
  const [subtitle, setSubtitle] = useState("SYSTEM STANDBY...");
  const [responseMeta, setResponseMeta] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isPreparingVoice, setIsPreparingVoice] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [realVolume, setRealVolume] = useState(0);
  const [mouthOpen, setMouthOpen] = useState(false);
  const [isAutoLoop, setIsAutoLoop] = useState(true);
  const [fastVoiceMode, setFastVoiceMode] = useState(false);
  const [history, setHistory] = useState<ChatMessage[]>([]);

  const recognitionRef = useRef<any>(null);
  const isAutoLoopRef = useRef(true);
  const voiceEnabledRef = useRef(true);
  const fastVoiceModeRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const usingFallbackSpeechRef = useRef(false);
  const latestInterimRef = useRef("");
  const manualSendOnEndRef = useRef(false);
  const alreadySentThisTurnRef = useRef(false);

  const isBooted = bootStep === "booted";

  useEffect(() => {
    isAutoLoopRef.current = isAutoLoop;
  }, [isAutoLoop]);

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  useEffect(() => {
    fastVoiceModeRef.current = fastVoiceMode;
  }, [fastVoiceMode]);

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

  const stopAllAudioAndMic = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      activeSourceRef.current?.stop();
    } catch {
      // ignore
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    setIsSpeaking(false);
    setIsPreparingVoice(false);
    setIsListening(false);
    setRealVolume(0);
    setMouthOpen(false);
  };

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

  const startListening = () => {
    if (!voiceEnabledRef.current) return;

    const win = window as unknown as IWindow;
    const SpeechRecognition =
      win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRecognition) return;

    if (isListening && recognitionRef.current) {
      manualSendOnEndRef.current = true;
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      return;
    }

    latestInterimRef.current = "";
    manualSendOnEndRef.current = false;
    alreadySentThisTurnRef.current = false;

    const recognition = new SpeechRecognition();
    recognition.lang = "ja-JP";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      setIsListening(true);
      setSubtitle("LISTENING... （話しかけてください）");
    };

    recognition.onresult = (event: any) => {
      let interim = "";
      let finalStr = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const chunk = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalStr += chunk;
        } else {
          interim += chunk;
        }
      }

      if (interim) {
        latestInterimRef.current = interim;
        setSubtitle(`🎤 ${interim}`);
      }

      if (finalStr.trim() && !alreadySentThisTurnRef.current) {
        alreadySentThisTurnRef.current = true;
        latestInterimRef.current = "";
        setIsListening(false);
        try {
          recognition.stop();
        } catch {
          // ignore
        }
        sendMessage(finalStr.trim());
      }
    };

    recognition.onerror = () => {
      setIsListening(false);
      if (
        voiceEnabledRef.current &&
        isAutoLoopRef.current &&
        !alreadySentThisTurnRef.current
      ) {
        setTimeout(() => startListening(), 800);
      }
    };

    recognition.onend = () => {
      setIsListening(false);
      if (
        manualSendOnEndRef.current &&
        latestInterimRef.current.trim() &&
        !alreadySentThisTurnRef.current
      ) {
        alreadySentThisTurnRef.current = true;
        const textToSend = latestInterimRef.current.trim();
        latestInterimRef.current = "";
        sendMessage(textToSend);
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      // ignore
    }
  };

  const speakFallbackBrowser = (text: string) => {
    if (!voiceEnabledRef.current) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    usingFallbackSpeechRef.current = true;
    setIsPreparingVoice(false);

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ja-JP";
    utterance.rate = 1.08;
    utterance.pitch = 1.0;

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
      if (voiceEnabledRef.current && isAutoLoopRef.current) {
        setTimeout(() => startListening(), 200);
      }
    };
    utterance.onerror = () => {
      setIsSpeaking(false);
      usingFallbackSpeechRef.current = false;
    };

    window.speechSynthesis.speak(utterance);
  };

  const speakText = async (text: string) => {
    if (!voiceEnabledRef.current) return;

    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    try {
      activeSourceRef.current?.stop();
    } catch {
      // ignore
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (fastVoiceModeRef.current) {
      speakFallbackBrowser(text);
      return;
    }

    setIsPreparingVoice(true);
    const controller = new AbortController();
    // 待ちすぎ防止：3.5秒以内にAI音声が来なければ即座にローカル音声へ切り替え
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode, text }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!voiceEnabledRef.current) {
        setIsPreparingVoice(false);
        return;
      }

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

      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      if (!voiceEnabledRef.current) {
        setIsPreparingVoice(false);
        return;
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(analyser);
      activeSourceRef.current = source;
      usingFallbackSpeechRef.current = false;
      setIsPreparingVoice(false);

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
        if (voiceEnabledRef.current && isAutoLoopRef.current) {
          setTimeout(() => startListening(), 200);
        }
      };

      source.start(0);
    } catch (err) {
      clearTimeout(timeoutId);
      console.warn("Neural TTS timeout/fallback:", err);
      speakFallbackBrowser(text);
    }
  };

  const sendMessage = async (messageText: string) => {
    if (!messageText.trim() || isLoading) return;
    if (voiceEnabledRef.current) {
      await unlockAudioContext();
    }

    setErrorMsg("");
    setResponseMeta("");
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

      const data = (await res.json()) as {
        reply?: string;
        meta?: string;
        error?: string;
      };
      if (!res.ok || !data.reply) {
        if (res.status === 401) {
          setBootStep("passcode");
        }
        throw new Error(data.error || "通信エラーが発生しました。");
      }

      const replyText = data.reply;
      setSubtitle(replyText);
      if (data.meta) setResponseMeta(data.meta);
      setHistory([...newHistory, { role: "assistant", content: replyText }]);
      setInputText("");
      setIsLoading(false);

      await speakText(replyText);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "エラーが発生しました。";
      setErrorMsg(msg);
      setSubtitle("ERROR OCCURRED");
      setIsLoading(false);
    }
  };

  const handleBoot = async () => {
    if (!passcode.trim()) {
      setErrorMsg("認証コードを入力してください。");
      return;
    }
    await unlockAudioContext();
    setErrorMsg("");
    setSubtitle("音声システムを有効にしますか？");
    setBootStep("confirm_voice");
  };

  // ★起動0秒化：サーバー通信を待たず、即座に起動してマイク待機に入る！
  const handleVoiceChoice = async (useVoice: boolean) => {
    if (useVoice) {
      await unlockAudioContext();
    }
    voiceEnabledRef.current = useVoice;
    setVoiceEnabled(useVoice);
    isAutoLoopRef.current = useVoice;
    setIsAutoLoop(useVoice);
    setErrorMsg("");
    setBootStep("booted");

    if (useVoice) {
      setSubtitle("リンク完了だ、司令官。話しかけてくれ！");
      setResponseMeta("⚡ 0.0s boot");
      // 待たせずに即座にマイクをONにする（すぐ喋りかけられる！）
      startListening();
    } else {
      setSubtitle("ステルス（文字のみ）モードで起動したぜ、司令官。");
      setResponseMeta("⚡ 0.0s boot");
    }
  };

  const toggleVoiceEnabled = async () => {
    const next = !voiceEnabled;
    voiceEnabledRef.current = next;
    setVoiceEnabled(next);
    if (!next) {
      isAutoLoopRef.current = false;
      setIsAutoLoop(false);
      stopAllAudioAndMic();
    } else {
      await unlockAudioContext();
    }
  };

  const toggleAutoLoop = async () => {
    if (!voiceEnabled) return;
    await unlockAudioContext();
    const next = !isAutoLoop;
    setIsAutoLoop(next);
    if (!next) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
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
            HAYATO{" "}
            <span className="text-xs font-normal text-cyan-500">
              v3.8 LIGHTSPEED
            </span>
          </h1>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              isBooted
                ? "bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]"
                : bootStep === "confirm_voice"
                ? "bg-amber-400 animate-pulse"
                : "bg-slate-600"
            }`}
          />
          <span className="uppercase tracking-wider text-cyan-200/80">
            {isBooted
              ? isSpeaking
                ? "SPEAKING"
                : isPreparingVoice
                ? "VOICE..."
                : isListening
                ? "LISTENING"
                : isLoading
                ? "THINKING"
                : voiceEnabled
                ? "ONLINE"
                : "TEXT ONLY"
              : bootStep === "confirm_voice"
              ? "AUDIO CHECK"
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

          <div
            className="pointer-events-none absolute inset-0 opacity-25"
            style={{
              backgroundImage:
                "repeating-linear-gradient(0deg, rgba(0,0,0,0.45) 0px, rgba(0,0,0,0.45) 1px, transparent 1px, transparent 3px)",
            }}
          />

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
        <div className="mt-4 w-full min-h-[76px] rounded-xl bg-slate-900/80 border border-cyan-500/25 p-3.5 text-center flex flex-col items-center justify-center">
          <p className="text-sm leading-relaxed text-cyan-100/90 line-clamp-4">
            {subtitle}
          </p>
          {responseMeta && (
            <span className="mt-1 text-[10px] tracking-wider text-cyan-400/60">
              {responseMeta}
            </span>
          )}
        </div>

        {errorMsg && (
          <p className="mt-3 text-xs text-rose-400 bg-rose-950/60 border border-rose-500/40 rounded-lg px-3 py-2">
            {errorMsg}
          </p>
        )}
      </section>

      {/* 操作パネル */}
      <footer className="w-full max-w-md pb-2 space-y-2.5">
        {bootStep === "passcode" && (
          <div className="space-y-2.5">
            <input
              type="password"
              inputMode="numeric"
              placeholder="CLEARANCE CODE（認証コード）"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleBoot()}
              className="w-full rounded-xl bg-slate-900 border border-cyan-500/40 px-4 py-3 text-center text-base tracking-widest text-cyan-100 placeholder:text-cyan-500/40 focus:outline-none focus:border-cyan-300"
            />
            <button
              type="button"
              onClick={handleBoot}
              disabled={isLoading}
              className="w-full py-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 active:scale-[0.98] disabled:opacity-50 text-slate-950 font-bold tracking-[0.2em] transition shadow-[0_0_20px_rgba(34,211,238,0.4)]"
            >
              SYSTEM BOOT
            </button>
          </div>
        )}

        {bootStep === "confirm_voice" && (
          <div className="space-y-3 rounded-2xl bg-slate-900/90 border border-cyan-400/50 p-4 shadow-[0_0_20px_rgba(34,211,238,0.2)]">
            <p className="text-center text-xs leading-relaxed text-cyan-100">
              音声（マイク入力・ハヤトの声）を使用しますか？
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleVoiceChoice(true)}
                className="py-3.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 active:scale-[0.98] text-slate-950 font-bold text-xs tracking-wider transition shadow-[0_0_16px_rgba(34,211,238,0.4)]"
              >
                🔊 音声を使う
              </button>
              <button
                type="button"
                onClick={() => handleVoiceChoice(false)}
                className="py-3.5 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-[0.98] border border-cyan-500/40 text-cyan-100 font-bold text-xs tracking-wider transition"
              >
                🔇 文字のみ
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setBootStep("passcode");
                setSubtitle("SYSTEM STANDBY...");
              }}
              className="w-full py-1 text-[11px] text-cyan-400/70 hover:text-cyan-300"
            >
              ← 認証コード入力に戻る
            </button>
          </div>
        )}

        {bootStep === "booted" && (
          <div className="space-y-2">
            {voiceEnabled ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={toggleVoiceEnabled}
                  className="py-2.5 rounded-xl text-[11px] font-bold border bg-cyan-500/15 border-cyan-400/60 text-cyan-200 transition"
                >
                  🔊 音声 ON（タップで消音）
                </button>
                <button
                  type="button"
                  onClick={toggleAutoLoop}
                  className={`py-2.5 rounded-xl text-[11px] font-bold border transition ${
                    isAutoLoop
                      ? "bg-emerald-500/20 border-emerald-400 text-emerald-300"
                      : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  {isAutoLoop ? "● 連続通話 ON" : "○ 連続通話 OFF"}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await unlockAudioContext();
                    startListening();
                  }}
                  disabled={isLoading || isSpeaking}
                  className={`py-2.5 rounded-xl text-[11px] font-bold border transition ${
                    isListening
                      ? "bg-rose-500/25 border-rose-400 text-rose-200 animate-pulse"
                      : "bg-cyan-500/20 border-cyan-400 text-cyan-300"
                  }`}
                >
                  {isListening ? "🔴 送信する" : "🎤 話す"}
                </button>
                <button
                  type="button"
                  onClick={() => setFastVoiceMode((v) => !v)}
                  className={`py-2.5 rounded-xl text-[11px] font-bold border transition ${
                    fastVoiceMode
                      ? "bg-amber-500/20 border-amber-400 text-amber-300"
                      : "bg-indigo-500/20 border-indigo-400 text-indigo-200"
                  }`}
                >
                  {fastVoiceMode ? "⚡ 爆速声" : "🎙️ AI高音質"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={toggleVoiceEnabled}
                className="w-full py-2.5 rounded-xl text-xs font-bold border bg-slate-900 border-slate-700 text-slate-300 hover:border-cyan-500/50 transition"
              >
                🔇 音声 OFF 中（タップで音声を使う）
              </button>
            )}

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