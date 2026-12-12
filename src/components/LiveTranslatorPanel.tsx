import React, { useEffect, useRef, useState } from 'react';
import { Languages, Mic, MicOff, Volume2 } from 'lucide-react';

const TARGET_LANGUAGES = [
  { code: 'en', label: 'English (en)' },
  { code: 'es', label: 'Español (es)' },
  { code: 'de', label: 'Deutsch (de)' },
  { code: 'fr', label: 'Français (fr)' },
  { code: 'pt', label: 'Português (pt)' },
  { code: 'it', label: 'Italiano (it)' },
  { code: 'ja', label: '日本語 (ja)' },
];

const PRESET_VOICES = [
  { value: '', label: 'Espejar voz del hablante' },
  { value: 'Kore', label: 'Kore (Preset)' },
  { value: 'Puck', label: 'Puck (Preset)' },
  { value: 'Charon', label: 'Charon (Preset)' },
  { value: 'Zephyr', label: 'Zephyr (Preset)' },
  { value: 'Fenrir', label: 'Fenrir (Preset)' },
];

function float32ToPcm16Base64(float32: Float32Array): string {
  const pcm16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    pcm16[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export function LiveTranslatorPanel() {
  const [targetLang, setTargetLang] = useState('en');
  const [voiceName, setVoiceName] = useState('');
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [inputLevel, setInputLevel] = useState(0);
  const [inputLog, setInputLog] = useState<string[]>([]);
  const [outputLog, setOutputLog] = useState<string[]>([]);

  // Refs used inside audio callbacks to prevent stale closures
  const wsRef = useRef<WebSocket | null>(null);
  const isActiveRef = useRef(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const stopPlaybackQueue = () => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore already stopped
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
  };

  const play24kHzPcmChunk = (base64Pcm: string) => {
    const outCtx = outputCtxRef.current;
    if (!outCtx) return;

    const samples = pcm16Base64ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const audioBuffer = outCtx.createBuffer(1, samples.length, 24000);
    audioBuffer.copyToChannel(samples, 0);

    const source = outCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(outCtx.destination);

    const now = outCtx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
    };
  };

  const stopSession = () => {
    isActiveRef.current = false;
    stopPlaybackQueue();

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setInputLevel(0);
    setStatus('idle');
  };

  useEffect(() => {
    return () => {
      stopSession();
    };
  }, []);

  const startSession = async () => {
    setError(null);
    setStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      // Dedicated 16kHz input and 24kHz output AudioContexts per Live API spec
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const params = new URLSearchParams({ targetLang });
      if (voiceName) params.set('voiceName', voiceName);
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws/live-translate?${params.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        isActiveRef.current = true;
        setStatus('live');

        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (event) => {
          if (!isActiveRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            return;
          }
          const channel = event.inputBuffer.getChannelData(0);
          // Compute RMS level for visual mic meter
          let sumSq = 0;
          for (let i = 0; i < channel.length; i++) {
            sumSq += channel[i] * channel[i];
          }
          const rms = Math.sqrt(sumSq / channel.length);
          setInputLevel(Math.min(100, Math.round(rms * 350)));

          const base64Audio = float32ToPcm16Base64(channel);
          wsRef.current.send(JSON.stringify({ audio: base64Audio }));
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.error) {
            setError(String(msg.error));
            stopSession();
            return;
          }
          if (msg.audio) {
            play24kHzPcmChunk(msg.audio);
          }
          if (msg.interrupted) {
            stopPlaybackQueue();
          }
          if (msg.inputTranscript) {
            setInputLog((prev) => [...prev.slice(-14), String(msg.inputTranscript)]);
          }
          if (msg.outputTranscript) {
            setOutputLog((prev) => [...prev.slice(-14), String(msg.outputTranscript)]);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        setError('Error de conexión WebSocket con el puente de traducción en vivo.');
        stopSession();
      };

      ws.onclose = () => {
        if (isActiveRef.current) {
          stopSession();
        }
      };
    } catch (err: any) {
      setError(
        err?.name === 'NotAllowedError'
          ? 'Permiso de micrófono denegado. Habilita el acceso al micrófono en tu navegador.'
          : err?.message || 'No se pudo iniciar la traducción en tiempo real.'
      );
      stopSession();
    }
  };

  return (
    <section
      id="live-translator"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Audio bidireccional PCM 16 kHz → 24 kHz · Gemini Live Translate
          </p>
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5 flex items-center gap-2">
            <Languages className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Traductor de Voz en Tiempo Real (Soporte Internacional)</span>
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Idioma destino de traducción"
            disabled={status !== 'idle'}
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
          >
            {TARGET_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                Destino: {l.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Voz de salida"
            disabled={status !== 'idle'}
            value={voiceName}
            onChange={(e) => setVoiceName(e.target.value)}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
          >
            {PRESET_VOICES.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>

          {status === 'idle' ? (
            <button
              type="button"
              onClick={() => void startSession()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>Iniciar traducción en vivo</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stopSession}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <MicOff className="w-3.5 h-3.5" />
              <span>{status === 'connecting' ? 'Conectando...' : 'Detener micrófono'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="p-5 space-y-4">
        {/* Live Mic Input Level & State */}
        <div className="flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
            <Volume2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              Estado:{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {status === 'live'
                  ? 'Escuchando y traduciendo en tiempo real'
                  : status === 'connecting'
                    ? 'Conectando sesión de audio...'
                    : 'En espera'}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2 w-40">
            <span className="text-[11px] font-mono text-slate-500">MIC</span>
            <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-transform duration-75 origin-left"
                style={{ transform: `scaleX(${inputLevel / 100})` }}
              />
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        {/* Side-by-side live transcript streams */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-3.5 rounded-md bg-slate-50 dark:bg-[#0B101C] border border-slate-200 dark:border-slate-800 min-h-[120px] flex flex-col">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">
              Transcripción original (entrada 16 kHz)
            </div>
            <div className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed space-y-1 flex-1">
              {inputLog.length === 0 ? (
                <span className="text-slate-400">
                  Habla por el micrófono para traducir discusiones técnicas sobre NVMe/Linux en vivo...
                </span>
              ) : (
                inputLog.map((line, i) => <p key={i}>{line}</p>)
              )}
            </div>
          </div>

          <div className="p-3.5 rounded-md bg-slate-50 dark:bg-[#0B101C] border border-slate-200 dark:border-slate-800 min-h-[120px] flex flex-col">
            <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 mb-2">
              Traducción hablada ({targetLang.toUpperCase()} · salida 24 kHz)
            </div>
            <div className="text-xs text-slate-900 dark:text-slate-100 leading-relaxed space-y-1 flex-1">
              {outputLog.length === 0 ? (
                <span className="text-slate-400">
                  La traducción de voz se reproducirá automáticamente y aparecerá transcrita aquí.
                </span>
              ) : (
                outputLog.map((line, i) => <p key={i}>{line}</p>)
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
