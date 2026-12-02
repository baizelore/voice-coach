import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface VoiceOption {
  id: string;
  label: string;
  short: string;
  gender: string;
}

interface KeyExpr {
  en: string;
  zh: string;
}

interface VoiceCard {
  id: string;
  audio_id: string;
  has_audio: boolean;
  tts_error?: string;
  english_text: string;
  chinese_subtitle: string;
  feedback?: string;
  key_expressions?: KeyExpr[];
  voice: string;
  rate: string;
  created_at?: number;
}

interface Prefs {
  default_voice: string;
  default_rate: string;
}

interface CacheStats {
  recordings: number;
  tts: number;
  max_retained: number;
}

interface ToolPayload {
  mode?: 'card' | 'studio';
  card?: VoiceCard;
  history?: VoiceCard[];
  voices?: VoiceOption[];
  prefs?: Prefs;
  cache?: CacheStats;
}

interface RecordedClip {
  audio_id: string;
  file_path: string;
  duration_sec: number;
  audio_base64?: string;
  mime_type?: string;
  blobUrl?: string;
}

const DEFAULT_VOICES: VoiceOption[] = [
  { id: 'en-US-AvaNeural', label: 'Ava (US Female)', short: 'Ava', gender: 'Female' },
  { id: 'en-US-AndrewNeural', label: 'Andrew (US Male)', short: 'Andrew', gender: 'Male' },
  { id: 'en-US-EmmaNeural', label: 'Emma (US Female)', short: 'Emma', gender: 'Female' },
  { id: 'en-US-BrianNeural', label: 'Brian (US Male)', short: 'Brian', gender: 'Male' },
  { id: 'en-US-JennyNeural', label: 'Jenny (US Female)', short: 'Jenny', gender: 'Female' },
];

const SPEEDS = [0.75, 1.0, 1.25];

const app = new App({ name: 'Voice Coach', version: '1.0.0' }, {});

let currentMode: 'card' | 'studio' | 'loading' = 'loading';
let currentCard: VoiceCard | null = null;
let studioHistory: VoiceCard[] = [];
let voiceOptions: VoiceOption[] = DEFAULT_VOICES;
let prefs: Prefs = { default_voice: 'en-US-AvaNeural', default_rate: '+0%' };
let cacheStats: CacheStats = { recordings: 0, tts: 0, max_retained: 20 };

let canMessage = false;
let canCallTools = true;

let showSubtitle = true;
let playbackRate = 1.0;
let isPlaying = false;
let isLoadingAudio = false;
let activeAudioId = '';
let currentTimeSec = 0;
let durationSec = 0;
let statusText = '';
let statusError = false;

let isRecording = false;
let isBusyRec = false;
let recSeconds = 0;
let recTimerHandle: number | null = null;
let previewBeforeSend = false;
let pendingClip: RecordedClip | null = null;

const audioCache = new Map<string, string>();
const audioEl = new Audio();
audioEl.preload = 'auto';

function base64ToBlobUrl(b64: string, mime: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  return URL.createObjectURL(blob);
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function setStatus(msg: string, isErr = false): void {
  statusText = msg;
  statusError = isErr;
  render();
}

async function callToolStructured(
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await app.callServerTool({ name, arguments: args });
  const sc = (res as { structuredContent?: Record<string, unknown> })?.structuredContent;
  if (sc && typeof sc === 'object') return sc;
  return { ok: false, error: 'Empty tool response' };
}

async function loadAndPlayAudio(audioId: string): Promise<void> {
  if (!audioId) {
    setStatus('暂无可播放音频', true);
    return;
  }

  if (activeAudioId === audioId && audioEl.src) {
    if (audioEl.paused) {
      audioEl.playbackRate = playbackRate;
      await audioEl.play();
    } else {
      audioEl.pause();
    }
    return;
  }

  isLoadingAudio = true;
  setStatus('正在加载音频...');
  try {
    let url = audioCache.get(audioId);
    if (!url) {
      const data = await callToolStructured('get_audio', { audio_id: audioId });
      if (!data.ok || typeof data.audio_base64 !== 'string') {
        throw new Error(String(data.error || '无法加载音频'));
      }
      url = base64ToBlobUrl(data.audio_base64, String(data.mime_type || 'audio/mpeg'));
      audioCache.set(audioId, url);
    }
    activeAudioId = audioId;
    audioEl.src = url;
    audioEl.playbackRate = playbackRate;
    currentTimeSec = 0;
    durationSec = 0;
    await audioEl.play();
    statusText = '';
    statusError = false;
  } catch (err) {
    setStatus(`播放失败: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    isLoadingAudio = false;
    render();
  }
}

async function handleVoiceChange(newVoice: string): Promise<void> {
  if (currentMode === 'card' && currentCard) {
    isLoadingAudio = true;
    setStatus(`正在切换美式音色 (${newVoice})...`);
    try {
      const data = await callToolStructured('resynthesize_audio', {
        english_text: currentCard.english_text,
        voice: newVoice,
        rate: currentCard.rate || '+0%',
        card_id: currentCard.id,
      });
      if (!data.ok || typeof data.audio_base64 !== 'string') {
        throw new Error(String(data.error || '切换音色失败'));
      }
      const newAudioId = String(data.audio_id);
      const url = base64ToBlobUrl(data.audio_base64, String(data.mime_type || 'audio/mpeg'));
      audioCache.set(newAudioId, url);
      currentCard.voice = newVoice;
      currentCard.audio_id = newAudioId;
      currentCard.has_audio = true;
      currentCard.tts_error = '';

      await callToolStructured('set_preferences', { default_voice: newVoice });
      prefs.default_voice = newVoice;

      activeAudioId = newAudioId;
      audioEl.src = url;
      audioEl.playbackRate = playbackRate;
      await audioEl.play();
      setStatus('');
    } catch (err) {
      setStatus(`切换失败: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      isLoadingAudio = false;
      render();
    }
  } else {
    try {
      await callToolStructured('set_preferences', { default_voice: newVoice });
      prefs.default_voice = newVoice;
      setStatus(`已将默认美式音色设为 ${newVoice}`);
    } catch (err) {
      setStatus(`保存偏好失败: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }
}

function stopTimer(): void {
  if (recTimerHandle !== null) {
    window.clearInterval(recTimerHandle);
    recTimerHandle = null;
  }
}

async function startMicRecording(): Promise<void> {
  if (isRecording || isBusyRec) return;
  audioEl.pause();
  isBusyRec = true;
  pendingClip = null;
  setStatus('正在打开本机麦克风...');
  try {
    const data = await callToolStructured('start_recording');
    if (!data.ok) {
      throw new Error(String(data.error || '无法启动麦克风'));
    }
    isRecording = true;
    recSeconds = 0;
    stopTimer();
    recTimerHandle = window.setInterval(() => {
      recSeconds += 1;
      const timerEl = document.getElementById('rec-timer');
      if (timerEl) timerEl.textContent = `● ${fmtTime(recSeconds)}`;
    }, 1000);
    setStatus('正在录音，说完后点击停止...');
  } catch (err) {
    setStatus(`录音启动失败: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    isBusyRec = false;
    render();
  }
}

async function cancelMicRecording(): Promise<void> {
  stopTimer();
  isRecording = false;
  pendingClip = null;
  try {
    await callToolStructured('cancel_recording');
  } catch {
    // ignore
  }
  setStatus('已取消录音');
}

async function sendClipToChat(clip: RecordedClip): Promise<void> {
  if (!canMessage) {
    setStatus(`当前视图无法直接发消息，录音已保存至：${clip.file_path}`, true);
    return;
  }
  isBusyRec = true;
  setStatus('正在发送原声语音给英语教练...');
  try {
    // Keep the visible chat bubble clean; instructions live in the plugin's rules/AGENTS.md
    const durationLabel = Number(clip.duration_sec).toFixed(1);
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: `🎤 语音消息（${durationLabel}s）` }],
    });
    pendingClip = null;
    setStatus('已发送！教练正在听你的原声并准备语音回复...');
  } catch (err) {
    setStatus(`发送失败: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    isBusyRec = false;
    render();
  }
}

async function stopMicRecording(): Promise<void> {
  if (!isRecording || isBusyRec) return;
  stopTimer();
  isBusyRec = true;
  setStatus('正在保存录音...');
  try {
    const data = await callToolStructured('stop_recording');
    isRecording = false;
    if (!data.ok || typeof data.file_path !== 'string') {
      throw new Error(String(data.error || '保存录音失败'));
    }
    const clip: RecordedClip = {
      audio_id: String(data.audio_id || ''),
      file_path: data.file_path,
      duration_sec: Number(data.duration_sec || recSeconds || 1),
      audio_base64: typeof data.audio_base64 === 'string' ? data.audio_base64 : undefined,
      mime_type: String(data.mime_type || 'audio/wav'),
    };
    if (clip.audio_base64) {
      clip.blobUrl = base64ToBlobUrl(clip.audio_base64, clip.mime_type || 'audio/wav');
    }

    if (!previewBeforeSend && canMessage) {
      isBusyRec = false;
      await sendClipToChat(clip);
      return;
    }

    pendingClip = clip;
    setStatus(`录音完成（${clip.duration_sec}s），可先试听再发送`);
  } catch (err) {
    isRecording = false;
    setStatus(`录音失败: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    isBusyRec = false;
    render();
  }
}

audioEl.addEventListener('play', () => {
  isPlaying = true;
  render();
});
audioEl.addEventListener('pause', () => {
  isPlaying = false;
  render();
});
audioEl.addEventListener('ended', () => {
  isPlaying = false;
  currentTimeSec = 0;
  render();
});
audioEl.addEventListener('loadedmetadata', () => {
  durationSec = audioEl.duration || 0;
  updateProgressDom();
});
audioEl.addEventListener('timeupdate', () => {
  currentTimeSec = audioEl.currentTime || 0;
  durationSec = audioEl.duration || durationSec;
  updateProgressDom();
});

function updateProgressDom(): void {
  const seek = document.getElementById('seek-slider') as HTMLInputElement | null;
  const label = document.getElementById('time-label');
  if (seek && durationSec > 0) {
    seek.max = String(durationSec);
    seek.value = String(currentTimeSec);
  }
  if (label) {
    label.textContent = `${fmtTime(currentTimeSec)} / ${fmtTime(durationSec)}`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderVoiceSelect(selected: string): string {
  const opts = voiceOptions
    .map(
      (v) =>
        `<option value="${escapeHtml(v.id)}" ${v.id === selected ? 'selected' : ''}>${escapeHtml(v.short)} · US</option>`,
    )
    .join('');
  return `<select class="voice-select" id="voice-select" title="切换美式音色" ${isLoadingAudio ? 'disabled' : ''}>${opts}</select>`;
}

function renderReplySection(): string {
  if (!canCallTools) return '';

  const recControl = isRecording
    ? `
      <button class="rec-btn recording" id="stop-rec-btn" ${isBusyRec ? 'disabled' : ''}>
        ⏹ ${previewBeforeSend ? '停止录音' : '停止并发送'}
      </button>
      <button class="pill-btn" id="cancel-rec-btn" ${isBusyRec ? 'disabled' : ''}>取消</button>
      <span class="rec-timer" id="rec-timer">● ${fmtTime(recSeconds)}</span>
    `
    : `
      <button class="rec-btn" id="start-rec-btn" ${isBusyRec ? 'disabled' : ''}>
        🎤 录音回复（原声）
      </button>
    `;

  const previewHtml = pendingClip
    ? `
      <div class="preview-box">
        ${pendingClip.blobUrl ? `<audio controls src="${pendingClip.blobUrl}"></audio>` : `<span>已录制 ${pendingClip.duration_sec}s</span>`}
        ${
          canMessage
            ? `<button class="rec-btn send" id="send-clip-btn" ${isBusyRec ? 'disabled' : ''}>发送给教练</button>`
            : `<span class="status-line">文件已保存: ${escapeHtml(pendingClip.file_path)}</span>`
        }
        <button class="pill-btn" id="discard-clip-btn">重录</button>
      </div>
    `
    : '';

  return `
    <div class="reply-bar">
      <div class="reply-row">
        ${recControl}
        <label class="toggle-label">
          <input type="checkbox" id="preview-toggle" ${previewBeforeSend ? 'checked' : ''} />
          先试听再发送
        </label>
      </div>
      ${previewHtml}
      ${statusText ? `<div class="status-line ${statusError ? 'error' : ''}">${escapeHtml(statusText)}</div>` : ''}
    </div>
  `;
}

function renderCardView(card: VoiceCard): string {
  const isThisPlaying = isPlaying && activeAudioId === card.audio_id;
  const playIcon = isLoadingAudio
    ? '…'
    : isThisPlaying
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>';

  const exprHtml =
    card.key_expressions && card.key_expressions.length > 0
      ? `<div class="expr-list">${card.key_expressions
          .map(
            (e) =>
              `<span class="expr-chip"><span class="expr-en">${escapeHtml(e.en)}</span><span class="expr-zh">${escapeHtml(e.zh)}</span></span>`,
          )
          .join('')}</div>`
      : '';

  const feedbackHtml = card.feedback
    ? `<div class="feedback-box"><div class="feedback-title">发音 / 表达点评</div><div>${escapeHtml(card.feedback).replace(/\n/g, '<br/>')}</div></div>`
    : '';

  const ttsWarnHtml = card.tts_error
    ? `<div class="status-line error">语音合成提示：${escapeHtml(card.tts_error)}</div>`
    : '';

  return `
    <div class="card">
      <div class="top-bar">
        <button class="play-btn" id="play-btn" title="${isThisPlaying ? '暂停' : '播放美式发音'}" ${!card.has_audio || isLoadingAudio ? 'disabled' : ''}>
          ${playIcon}
        </button>
        <div class="player-track">
          <div class="player-meta">
            <span class="badge">🇺🇸 US English</span>
            <span id="time-label" class="time-label">${fmtTime(currentTimeSec)} / ${fmtTime(durationSec)}</span>
          </div>
          <div class="progress-wrap">
            <input type="range" class="seek" id="seek-slider" min="0" max="${durationSec || 100}" step="0.1" value="${currentTimeSec}" ${activeAudioId === card.audio_id ? '' : 'disabled'} />
          </div>
        </div>
        <div class="controls-right">
          <button class="pill-btn" id="speed-btn" title="切换语速">${playbackRate}x</button>
          ${renderVoiceSelect(card.voice)}
        </div>
      </div>

      ${ttsWarnHtml}

      <div class="en-text">${escapeHtml(card.english_text)}</div>

      <div class="subtitle-section">
        <div class="subtitle-header">
          <span>中文字幕</span>
          <button class="pill-btn ${showSubtitle ? 'active' : ''}" id="toggle-sub-btn">
            ${showSubtitle ? '隐藏字幕' : '显示字幕'}
          </button>
        </div>
        <div class="zh-text ${showSubtitle ? '' : 'hidden'}">${escapeHtml(card.chinese_subtitle)}</div>
      </div>

      ${feedbackHtml}
      ${exprHtml}
      ${renderReplySection()}
    </div>
  `;
}

function renderStudioView(): string {
  const historyHtml =
    studioHistory.length === 0
      ? '<div class="status-line">还没有对话记录。你可以直接点击上方按钮录音发给教练，或在聊天框里说“开始英语对话”。</div>'
      : studioHistory
          .map((item) => {
            const playingThis = isPlaying && activeAudioId === item.audio_id;
            return `
              <div class="history-item">
                <div class="history-top">
                  <span class="badge">🇺🇸 ${escapeHtml(item.voice.replace('en-US-', '').replace('Neural', ''))}</span>
                  <button class="mini-play" data-audio-id="${escapeHtml(item.audio_id)}" ${!item.has_audio ? 'disabled' : ''}>
                    ${playingThis ? '⏸ 暂停' : '▶ 播放'}
                  </button>
                </div>
                <div style="font-weight:500;">${escapeHtml(item.english_text)}</div>
                <div style="font-size:12.5px;color:var(--fg-2);">${escapeHtml(item.chinese_subtitle)}</div>
              </div>
            `;
          })
          .join('');

  return `
    <div class="card">
      <div class="studio-header">
        <h3 class="studio-title">🎙️ Voice Coach · 美式口语工作台</h3>
        <div class="controls-right">
          ${renderVoiceSelect(prefs.default_voice)}
          <button class="pill-btn" id="refresh-studio-btn">刷新</button>
        </div>
      </div>

      ${renderReplySection()}

      <div class="subtitle-header" style="margin-top:4px;">
        <span>最近语音卡片 (${studioHistory.length}/${cacheStats.max_retained}) · 录音缓存 ${cacheStats.recordings}/${cacheStats.max_retained}</span>
        <button class="pill-btn" id="clear-cache-btn" title="删除所有本地录音与语音缓存">清空缓存</button>
      </div>
      <div class="history-list">${historyHtml}</div>
    </div>
  `;
}

function bindEvents(): void {
  const playBtn = document.getElementById('play-btn');
  if (playBtn && currentCard) {
    playBtn.onclick = () => void loadAndPlayAudio(currentCard!.audio_id);
  }

  const seek = document.getElementById('seek-slider') as HTMLInputElement | null;
  if (seek) {
    seek.oninput = () => {
      if (Number.isFinite(Number(seek.value))) {
        audioEl.currentTime = Number(seek.value);
      }
    };
  }

  const speedBtn = document.getElementById('speed-btn');
  if (speedBtn) {
    speedBtn.onclick = () => {
      const idx = SPEEDS.indexOf(playbackRate);
      playbackRate = SPEEDS[(idx + 1) % SPEEDS.length];
      audioEl.playbackRate = playbackRate;
      render();
    };
  }

  const voiceSel = document.getElementById('voice-select') as HTMLSelectElement | null;
  if (voiceSel) {
    voiceSel.onchange = () => void handleVoiceChange(voiceSel.value);
  }

  const subBtn = document.getElementById('toggle-sub-btn');
  if (subBtn) {
    subBtn.onclick = () => {
      showSubtitle = !showSubtitle;
      render();
    };
  }

  const startRec = document.getElementById('start-rec-btn');
  if (startRec) startRec.onclick = () => void startMicRecording();

  const stopRec = document.getElementById('stop-rec-btn');
  if (stopRec) stopRec.onclick = () => void stopMicRecording();

  const cancelRec = document.getElementById('cancel-rec-btn');
  if (cancelRec) cancelRec.onclick = () => void cancelMicRecording();

  const previewToggle = document.getElementById('preview-toggle') as HTMLInputElement | null;
  if (previewToggle) {
    previewToggle.onchange = () => {
      previewBeforeSend = previewToggle.checked;
      render();
    };
  }

  const sendClip = document.getElementById('send-clip-btn');
  if (sendClip && pendingClip) {
    sendClip.onclick = () => void sendClipToChat(pendingClip!);
  }

  const discardClip = document.getElementById('discard-clip-btn');
  if (discardClip) {
    discardClip.onclick = () => {
      pendingClip = null;
      setStatus('');
    };
  }

  const refreshBtn = document.getElementById('refresh-studio-btn');
  if (refreshBtn) {
    refreshBtn.onclick = async () => {
      const data = await callToolStructured('get_studio_state');
      if (Array.isArray(data.history)) studioHistory = data.history as VoiceCard[];
      if (data.prefs && typeof data.prefs === 'object') prefs = data.prefs as Prefs;
      if (data.cache && typeof data.cache === 'object') cacheStats = data.cache as CacheStats;
      render();
    };
  }

  const clearCacheBtn = document.getElementById('clear-cache-btn');
  if (clearCacheBtn) {
    clearCacheBtn.onclick = async () => {
      audioEl.pause();
      const data = await callToolStructured('clear_audio_cache');
      audioCache.clear();
      studioHistory = [];
      if (data.cache && typeof data.cache === 'object') cacheStats = data.cache as CacheStats;
      setStatus(`已清空本地缓存（共清理 ${Number(data.deleted || 0)} 个音频文件）`);
    };
  }

  document.querySelectorAll<HTMLButtonElement>('.mini-play').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.audioId || '';
      void loadAndPlayAudio(id);
    };
  });
}

function render(): void {
  const root = document.getElementById('root');
  if (!root) return;
  if (currentMode === 'card' && currentCard) {
    root.innerHTML = renderCardView(currentCard);
  } else if (currentMode === 'studio') {
    root.innerHTML = renderStudioView();
  } else {
    root.innerHTML = '<div class="card loading-state">正在生成美式英语语音...</div>';
  }
  bindEvents();
}

function applyPayload(payload: ToolPayload | undefined): void {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload.voices) && payload.voices.length > 0) {
    voiceOptions = payload.voices;
  }
  if (payload.prefs) {
    prefs = payload.prefs;
  }
  if (payload.cache) {
    cacheStats = payload.cache;
  }
  if (payload.mode === 'card' && payload.card) {
    currentMode = 'card';
    currentCard = payload.card;
  } else if (payload.mode === 'studio') {
    currentMode = 'studio';
    studioHistory = Array.isArray(payload.history) ? payload.history : [];
  }
  render();
}

// Register handlers BEFORE connect() per MCP Apps specification
app.ontoolinput = (params) => {
  const args = (params?.arguments ?? {}) as Record<string, unknown>;
  if (typeof args.english_text === 'string') {
    currentMode = 'card';
    currentCard = {
      id: 'pending',
      audio_id: '',
      has_audio: false,
      english_text: args.english_text,
      chinese_subtitle: typeof args.chinese_subtitle === 'string' ? args.chinese_subtitle : '',
      feedback: typeof args.feedback === 'string' ? args.feedback : '',
      voice: typeof args.voice === 'string' ? args.voice : prefs.default_voice,
      rate: typeof args.rate === 'string' ? args.rate : '+0%',
    };
    statusText = '正在用 Edge TTS 合成美式发音...';
    render();
  }
};

app.ontoolresult = (result) => {
  statusText = '';
  statusError = false;
  const sc = (result as { structuredContent?: ToolPayload })?.structuredContent;
  applyPayload(sc);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities();
    canMessage = Boolean(caps?.message);
    canCallTools = caps?.serverTools !== false;
    render();

    // Fallback: if opened as a standalone studio pane before ontoolresult arrives, fetch state directly
    window.setTimeout(async () => {
      if (currentMode === 'loading' && canCallTools) {
        try {
          const data = await callToolStructured('get_studio_state');
          if (currentMode === 'loading') {
            currentMode = 'studio';
            if (Array.isArray(data.history)) studioHistory = data.history as VoiceCard[];
            if (Array.isArray(data.voices) && data.voices.length > 0) {
              voiceOptions = data.voices as VoiceOption[];
            }
            if (data.prefs && typeof data.prefs === 'object') prefs = data.prefs as Prefs;
            if (data.cache && typeof data.cache === 'object') cacheStats = data.cache as CacheStats;
            render();
          }
        } catch {
          // ignore fallback error
        }
      }
    }, 400);
  } catch (err) {
    const root = document.getElementById('root');
    if (root) {
      root.innerHTML = `<div class="card"><div class="status-line error">Voice Coach 初始化失败: ${escapeHtml(err instanceof Error ? err.message : String(err))}</div></div>`;
    }
  }
}

void init();
