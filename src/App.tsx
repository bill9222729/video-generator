import './App.css';

import React, { useEffect, useMemo, useRef, useState } from 'react';

const OPENAI_API_BASE = 'https://api.openai.com/v1';

type VideoStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

type SoraVideo = {
  id: string;
  object?: 'video';
  created_at?: number;
  status: VideoStatus;
  model?: string;
  progress?: number | null;
  seconds?: string;
  size?: string;
};

type CreateVideoRequest = {
  model: string;
  prompt: string;
  size: string;
  seconds: string;
};

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return '發生未知錯誤';
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function tryParseJson(text: string): JsonValue | null {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
}

function isObjectRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null;
}

function extractOpenAIErrorMessage(body: unknown): string | null {
  if (!isObjectRecord(body)) return null;

  const error = body.error;
  if (isObjectRecord(error) && typeof error.message === 'string') return error.message;

  if (typeof body.message === 'string') return body.message;
  return null;
}

async function openaiRequestJson<T>(
  apiKey: string,
  path: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  signal?: AbortSignal
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (init.headers) Object.assign(headers, init.headers);

  const res = await fetch(`${OPENAI_API_BASE}${path}`, {
    ...init,
    signal,
    headers,
  });

  const text = await res.text();
  const parsed = text ? tryParseJson(text) : null;

  if (!res.ok) {
    const msg = extractOpenAIErrorMessage(parsed) ?? `HTTP ${res.status} ${res.statusText}`;
    throw new Error(msg);
  }

  if (parsed === null) {
    throw new Error('API 回傳不是 JSON（或回傳為空）');
  }

  return parsed as T;
}

async function createVideo(
  apiKey: string,
  req: CreateVideoRequest,
  signal?: AbortSignal
): Promise<SoraVideo> {
  return openaiRequestJson<SoraVideo>(
    apiKey,
    '/videos',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    },
    signal
  );
}

async function retrieveVideo(apiKey: string, videoId: string, signal?: AbortSignal): Promise<SoraVideo> {
  const safeId = encodeURIComponent(videoId);
  return openaiRequestJson<SoraVideo>(apiKey, `/videos/${safeId}`, { method: 'GET' }, signal);
}

async function downloadVideoBlob(
  apiKey: string,
  videoId: string,
  variant: 'video' | 'thumbnail' | 'spritesheet' = 'video',
  signal?: AbortSignal
): Promise<Blob> {
  const safeId = encodeURIComponent(videoId);
  const url = `${OPENAI_API_BASE}/videos/${safeId}/content?variant=${encodeURIComponent(variant)}`;
  const res = await fetch(url, {
    method: 'GET',
    signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });

  if (!res.ok) {
    const text = await res.text();
    const parsed = text ? tryParseJson(text) : null;
    const msg = extractOpenAIErrorMessage(parsed) ?? `HTTP ${res.status} ${res.statusText}`;
    throw new Error(msg);
  }

  return res.blob();
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!signal) {
      globalThis.setTimeout(resolve, ms);
      return;
    }

    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const onAbort = () => {
      globalThis.clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const t = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

type RunPhase = 'idle' | 'creating' | 'polling' | 'downloading' | 'done' | 'cancelled' | 'error';

function App() {
  const [apiKey, setApiKey] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<'sora-2' | 'sora-2-pro'>('sora-2');
  const [size, setSize] = useState('1280x720');
  const [seconds, setSeconds] = useState(8);

  const [phase, setPhase] = useState<RunPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [video, setVideo] = useState<SoraVideo | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);

  const canSubmit = useMemo(() => {
    const trimmedKey = apiKey.trim();
    const trimmedPrompt = prompt.trim();
    return trimmedKey.length > 0 && trimmedPrompt.length > 0 && size.trim().length > 0 && seconds > 0;
  }, [apiKey, prompt, size, seconds]);

  const isBusy = phase === 'creating' || phase === 'polling' || phase === 'downloading';

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!videoUrl) return;
    return () => {
      URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  async function onGenerate(): Promise<void> {
    setError(null);
    setVideo(null);
    setVideoUrl(null);

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    try {
      setPhase('creating');
      const created = await createVideo(
        apiKey.trim(),
        {
          model,
          prompt: prompt.trim(),
          size: size.trim(),
          seconds: String(seconds),
        },
        controller.signal
      );
      setVideo(created);

      let current = created;
      setPhase('polling');
      while (current.status === 'queued' || current.status === 'in_progress') {
        await delay(10_000, controller.signal);
        current = await retrieveVideo(apiKey.trim(), current.id, controller.signal);
        setVideo(current);
      }

      if (current.status !== 'completed') {
        throw new Error(`影片生成失敗（status: ${current.status}）`);
      }

      setPhase('downloading');
      const blob = await downloadVideoBlob(apiKey.trim(), current.id, 'video', controller.signal);
      const url = URL.createObjectURL(blob);
      setVideoUrl(url);
      setPhase('done');
    } catch (err: unknown) {
      const aborted =
        err instanceof DOMException && err.name === 'AbortError';
      if (aborted) {
        setPhase('cancelled');
        return;
      }
      setError(toErrorMessage(err));
      setPhase('error');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }

  function onCancel(): void {
    controllerRef.current?.abort();
  }

  const progress = video?.progress ?? null;

  return (
    <div className="app">
      <div className="card">
        <header className="header">
          <div>
            <h1>Sora 影片生成（前端 Demo）</h1>
            <p className="muted">
              依照 OpenAI Video generation 文件：<code>POST /v1/videos</code> → <code>GET /v1/videos/&lbrace;id&rbrace;</code> →{' '}
              <code>GET /v1/videos/&lbrace;id&rbrace;/content</code>
            </p>
          </div>
        </header>

        <div className="grid">
          <div className="field">
            <label className="labelRow" htmlFor="apiKey">
              <span>API Key</span>
              <span className="hint">只存在於瀏覽器記憶體，不會自動儲存</span>
            </label>
            <input
              id="apiKey"
              className="input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              spellCheck={false}
              disabled={isBusy}
            />
          </div>

          <div className="field">
            <label className="labelRow" htmlFor="prompt">
              <span>Prompt</span>
              <span className="hint">越具體越好：鏡頭、主體、動作、場景、光線</span>
            </label>
            <textarea
              id="prompt"
              className="textarea"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="例如：Wide shot of a child flying a red kite in a grassy park..."
              rows={5}
              disabled={isBusy}
            />
          </div>

          <div className="row">
            <div className="field">
              <label className="labelRow" htmlFor="model">
                <span>Model</span>
              </label>
              <select
                id="model"
                className="select"
                value={model}
                onChange={(e) => setModel(e.target.value as 'sora-2' | 'sora-2-pro')}
                disabled={isBusy}
              >
                <option value="" disabled>
                  請選擇
                </option>
                <option value="sora-2">sora-2</option>
                <option value="sora-2-pro">sora-2-pro</option>
              </select>
            </div>

            <div className="field">
              <label className="labelRow" htmlFor="size">
                <span>Size</span>
                <span className="hint">例如 1280x720</span>
              </label>
              <input id="size" className="input" value={size} onChange={(e) => setSize(e.target.value)} disabled={isBusy} />
            </div>

            <div className="field">
              <label className="labelRow" htmlFor="seconds">
                <span>Seconds</span>
              </label>
              <input
                id="seconds"
                className="input"
                type="number"
                min={1}
                step={1}
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
                disabled={isBusy}
              />
            </div>
          </div>

          <div className="actions">
            <button className="primary" onClick={onGenerate} disabled={!canSubmit || isBusy}>
              生成影片
            </button>
            <button className="secondary" onClick={onCancel} disabled={!isBusy}>
              取消
            </button>
          </div>
        </div>

        <section className="status">
          <div className="statusRow">
            <div className="statusLeft">
              <div className="badge">
                <span className="muted">狀態</span> <strong>{phase}</strong>
              </div>
              {video?.id ? (
                <div className="badge">
                  <span className="muted">video_id</span> <code>{video.id}</code>
                </div>
              ) : null}
              {typeof progress === 'number' ? (
                <div className="badge">
                  <span className="muted">progress</span> <strong>{progress}%</strong>
                </div>
              ) : null}
              {video?.status ? (
                <div className="badge">
                  <span className="muted">api status</span> <strong>{video.status}</strong>
                </div>
              ) : null}
            </div>
          </div>

          {typeof progress === 'number' ? (
            <progress className="progress" value={progress} max={100} />
          ) : null}

          {error ? <div className="error">錯誤：{error}</div> : null}

          {videoUrl ? (
            <div className="result">
              <video className="video" controls src={videoUrl}>
                <track kind="captions" src="/empty.vtt" label="captions" default />
              </video>
              {video?.id ? (
                <div className="downloadRow">
                  <a className="linkButton" href={videoUrl} download={`video-${video.id}.mp4`}>
                    下載 MP4
                  </a>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        <footer className="footer muted">
          <p>
            注意：把 API Key 放在前端有風險；此外若瀏覽器出現 CORS 錯誤，代表你需要用後端 proxy 轉呼叫（這是 OpenAI API 常見的安全設計）。
          </p>
        </footer>
      </div>
    </div>
  );
}

export default App;
