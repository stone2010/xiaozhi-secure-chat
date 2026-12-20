/**
 * Native XiaoZhi voice call adapter.
 *
 * The free XiaoZhi server always negotiates Opus, even if the client hello asks
 * for PCM. Its uplink decoder is fixed at 16 kHz mono, 60 ms frames (960
 * samples). Browser WebCodecs emits 20 ms Opus packets, which the server
 * silently drops. This adapter therefore uses a real libopus WASM encoder to
 * produce exactly one 60 ms packet per frame.
 *
 * Protocol:
 *   - JSON text frames: hello / listen / stt / tts / llm / error
 *   - Binary frames: raw Opus packets (uplink 16 kHz, downlink rate from hello)
 */

const UPLINK_RATE = 16000;
const UPLINK_CHANNELS = 1;
const UPLINK_FRAME_SAMPLES = 960; // 60 ms at 16 kHz
const DOWNLINK_FRAME_MS = 60;
// The free XiaoZhi server does not finalize ASR in auto mode by itself: it
// needs an explicit listen:stop. We detect the end of speech locally.
const VAD_RMS_THRESHOLD = 0.008;
const VAD_MIN_SPEECH_MS = 250;
const VAD_SILENCE_MS = 700;

function resampleTo16k(input, inputRate) {
  if (!input.length) return input;
  if (inputRate === UPLINK_RATE) return input;
  const ratio = inputRate / UPLINK_RATE;
  const outLength = Math.round(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const t = pos - i0;
    out[i] = input[i0] * (1 - t) + input[i1] * t;
  }
  return out;
}

async function resumeCtx(ctx) {
  await Promise.race([
    ctx.resume().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
}

export class XiaoZhiVoiceAdapter {
  constructor(endpoint) {
    this.endpoint = endpoint;
    this.ws = null;
    this.sessionId = null;
    this.micStream = null;
    this.micCtx = null;
    this.playCtx = null;
    this.processor = null;
    this.silentGain = null;
    this.codec = null;
    this.encoder = null;
    this.decoder = null;
    this.uplinkBuffer = new Float32Array(0);
    this.audioFormat = "opus";
    this.downlinkRate = 24000;
    this.muted = false;
    this.speaking = false;
    this.stopped = false;
    this.waitingReply = false;
    this.waitingSince = 0;
    this.gotStt = false;
    this.noiseFloor = 0;
    this.speakingSince = 0;
    this.voiceActive = false;
    this.voiceStartedAt = 0;
    this.silenceMs = 0;
    this.nextPlayTime = 0;
    this.onStatus = () => {};
    this.onSubtitle = () => {};
    this.onState = () => {};
  }

  async start({ onStatus, onSubtitle, onState } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onSubtitle = onSubtitle || (() => {});
    this.onState = onState || (() => {});
    this.stopped = false;

    // Create and unlock both AudioContexts synchronously inside the click
    // handler. Waiting until after getUserMedia/WSS handshake loses the
    // browser's transient user activation, leaving playback suspended.
    if (!this.micCtx) this.micCtx = new AudioContext();
    if (!this.playCtx) this.playCtx = new AudioContext();
    this.micCtx.resume().catch(() => {});
    this.playCtx.resume().catch(() => {});
    try {
      const unlock = this.playCtx.createBufferSource();
      unlock.buffer = this.playCtx.createBuffer(1, 1, 22050);
      unlock.connect(this.playCtx.destination);
      unlock.start(0);
    } catch { /* ignore unlock failures */ }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器不支持麦克风采集，请在 HTTPS 页面或 localhost 打开");
    }

    this.onStatus("正在准备语音编码…");
    try {
      this.codec = await import("../vendor/libopus-wasm.js?v=20261220g");
      this.encoder = await this.codec.createEncoder({
        sampleRate: UPLINK_RATE,
        channels: UPLINK_CHANNELS,
        frameSize: UPLINK_FRAME_SAMPLES,
        application: this.codec.Application.Audio,
        bitrate: 32000,
        complexity: 4,
        signal: this.codec.Signal.Voice,
        vbr: true,
      });
    } catch (err) {
      throw new Error(`语音编码组件加载失败：${err?.message || err}`);
    }
    if (this.stopped) return;

    this.ws = new WebSocket(this.endpoint);
    this.ws.binaryType = "arraybuffer";

    await new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(
        () => finish(reject, new Error("连接小智语音服务超时")),
        20000,
      );

      this.ws.onopen = () => this.onStatus("已连接，正在和小智握手…");
      this.ws.onerror = () =>
        finish(reject, new Error("小智语音服务连接失败，请检查网络后重试"));

      this.ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          let msg;
          try { msg = JSON.parse(event.data); } catch { return; }
          this._handleMessage(msg);
          if (msg.type === "hello") {
            this.sessionId = msg.session_id || null;
            this._configureDownlink(msg.audio_params).then(
              () => {
                this.onStatus("已接通，直接说话就行");
                this._startAudio().then(
                  () => finish(resolve),
                  (err) => finish(reject, err),
                );
              },
              (err) => finish(reject, err),
            );
          }
          return;
        }
        this._handleDownlinkAudio(event.data);
      };

      this.ws.onclose = (event) => {
        if (!this.stopped) {
          this.onStatus(`连接已断开（${event.code}）`);
          this.onState("closed");
        }
        if (!done) finish(reject, new Error("小智语音服务在接通前断开"));
      };
    });
  }

  async _configureDownlink(params) {
    const rate = Number(params?.sample_rate);
    if (rate >= 8000 && rate <= 48000) this.downlinkRate = rate;
    this.audioFormat = String(params?.format || "opus").toLowerCase();

    if (this.audioFormat === "opus" && this.codec) {
      try {
        this.decoder = await this.codec.createDecoder({
          sampleRate: this.downlinkRate,
          channels: 1,
        });
      } catch (err) {
        console.warn("Opus decoder init failed", err);
      }
    }
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case "stt":
        if (msg.text) {
          this.gotStt = true;
          this.onState("thinking");
          this.onSubtitle(`你：${msg.text}`, "user");
        }
        break;
      case "tts":
        if (msg.state === "start") {
          this.speaking = true;
          this.gotStt = true;
          this.speakingSince = Date.now();
          this.uplinkBuffer = new Float32Array(0);
          this.voiceActive = false;
          this.silenceMs = 0;
          this.onState("speaking");
        } else if ((msg.state === "sentence_start" || msg.state === "sentence_end") && msg.text) {
          this.onSubtitle(`小智：${msg.text}`, "bot");
        } else if (msg.state === "stop") {
          this.speaking = false;
          this.speakingSince = 0;
          this.waitingReply = false;
          this.waitingSince = 0;
          this.voiceActive = false;
          this.silenceMs = 0;
          // Reopen the microphone automatically after every reply.
          this._sendControl({ type: "listen", state: "start", mode: "auto" });
          this.onState("listening");
        }
        break;
      case "llm":
        if (msg.text) this.onSubtitle(`小智：${msg.text}`, "bot");
        break;
      case "error":
        this.onStatus(`小智返回错误：${msg.message || "未知错误"}`);
        break;
      default:
        break;
    }
  }

  _sendControl(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const payload = this.sessionId ? { ...obj, session_id: this.sessionId } : obj;
    this.ws.send(JSON.stringify(payload));
  }

  async _startAudio() {
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        throw new Error("麦克风权限被拒绝，请点地址栏的麦克风图标允许后重试");
      }
      if (err?.name === "NotFoundError") throw new Error("没有找到麦克风设备");
      throw new Error(`无法访问麦克风：${err?.message || err}`);
    }

    await resumeCtx(this.micCtx);

    const source = this.micCtx.createMediaStreamSource(this.micStream);
    // ScriptProcessor buffer size must be a power of two. We buffer and
    // resample into exact 960-sample Opus frames before encoding.
    this.processor = this.micCtx.createScriptProcessor(1024, 1, 1);
    this.silentGain = this.micCtx.createGain();
    this.silentGain.gain.value = 0;
    source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.micCtx.destination);

    this.processor.onaudioprocess = (event) => {
      if (this.stopped) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      // Safety nets: if the server forgets a tts:stop, do not stay stuck in
      // speaking/waiting state forever.
      if (this.speaking && this.speakingSince && now - this.speakingSince > 15000) {
        this.speaking = false;
        this.speakingSince = 0;
        this._sendControl({ type: "listen", state: "start", mode: "auto" });
        this.onState("listening");
      }
      const waited = this.waitingSince ? now - this.waitingSince : 0;
      if (this.waitingReply && this.waitingSince && (waited > 15000 || (!this.gotStt && waited > 3000))) {
        this.waitingReply = false;
        this.waitingSince = 0;
        this.gotStt = false;
        this._sendControl({ type: "listen", state: "start", mode: "auto" });
        this.onState("listening");
      }
      if (this.muted || this.speaking || this.waitingReply) return;
      const channel = event.inputBuffer.getChannelData(0);
      const pcm16k = resampleTo16k(channel, this.micCtx.sampleRate);
      const frameMs = (channel.length / this.micCtx.sampleRate) * 1000;

      let sum = 0;
      let count = 0;
      for (let i = 0; i < pcm16k.length; i += 4) {
        sum += pcm16k[i] * pcm16k[i];
        count += 1;
      }
      const rms = count ? Math.sqrt(sum / count) : 0;
      // Adaptive noise floor: works for quiet laptops and noisy rooms.
      if (!this.noiseFloor || rms < this.noiseFloor) this.noiseFloor = rms;
      else this.noiseFloor = this.noiseFloor * 0.98 + rms * 0.02;
      const threshold = Math.max(VAD_RMS_THRESHOLD, this.noiseFloor * 3);

      if (rms >= threshold) {
        if (!this.voiceActive) {
          this.voiceActive = true;
          this.voiceStartedAt = Date.now();
        }
        this.silenceMs = 0;
      } else if (this.voiceActive) {
        this.silenceMs += frameMs;
        if (
          this.silenceMs >= VAD_SILENCE_MS &&
          Date.now() - this.voiceStartedAt >= VAD_MIN_SPEECH_MS
        ) {
          this.voiceActive = false;
          this.silenceMs = 0;
          this.waitingReply = true;
          this.waitingSince = Date.now();
          this.gotStt = false;
          this.uplinkBuffer = new Float32Array(0);
          this._sendControl({ type: "listen", state: "stop" });
          this.onState("thinking");
          return;
        }
      }

      this._enqueueUplink(pcm16k);
    };

    await resumeCtx(this.playCtx);

    // Do not send a wake-word "detect" here. On the free server that marks the
    // connection as just woken up and ignores the first ~2 seconds of real
    // speech, which makes the first thing the user says disappear. For a
    // phone-call experience we open the microphone immediately instead.
    this._sendControl({ type: "listen", state: "start", mode: "auto" });
    this.onState("listening");
  }

  _enqueueUplink(samples) {
    if (!samples.length || !this.encoder || this.waitingReply) return;
    const merged = new Float32Array(this.uplinkBuffer.length + samples.length);
    merged.set(this.uplinkBuffer, 0);
    merged.set(samples, this.uplinkBuffer.length);

    let offset = 0;
    while (merged.length - offset >= UPLINK_FRAME_SAMPLES) {
      const frame = merged.subarray(offset, offset + UPLINK_FRAME_SAMPLES);
      try {
        const packet = this.encoder.encodeFloat(frame);
        if (packet?.length && this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(packet);
        }
      } catch (err) {
        console.warn("Opus encode failed", err);
      }
      offset += UPLINK_FRAME_SAMPLES;
    }
    this.uplinkBuffer = merged.slice(offset);
  }

  _handleDownlinkAudio(data) {
    if (this.stopped) return;
    let pcm;
    try {
      if (this.audioFormat === "opus" && this.decoder) {
        pcm = this.decoder.decodeFloat(new Uint8Array(data), {
          frameSize: Math.max(120, Math.round(this.downlinkRate * DOWNLINK_FRAME_MS / 1000)),
        });
      } else {
        const int16 = new Int16Array(data);
        pcm = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i += 1) {
          pcm[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
        }
      }
    } catch (err) {
      console.warn("Downlink audio decode failed", err);
      return;
    }
    this._schedulePcm(pcm);
  }

  _schedulePcm(samples) {
    if (!this.playCtx || this.stopped || !samples?.length) return;
    try {
      if (this.playCtx.state === "suspended") {
        this.playCtx.resume().catch(() => {});
      }
      const buffer = this.playCtx.createBuffer(1, samples.length, this.downlinkRate);
      buffer.copyToChannel(samples, 0);
      const source = this.playCtx.createBufferSource();
      source.buffer = buffer;
      // This connection is what actually routes XiaoZhi's voice to speakers.
      source.connect(this.playCtx.destination);
      const start = Math.max(this.playCtx.currentTime, this.nextPlayTime);
      source.start(start);
      this.nextPlayTime = start + samples.length / this.downlinkRate;
    } catch { /* ignore malformed frames */ }
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) {
      this.uplinkBuffer = new Float32Array(0);
      this.voiceActive = false;
      this.silenceMs = 0;
    }
  }

  stop() {
    this.stopped = true;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this._sendControl({ type: "abort", reason: "hangup" });
    }
    try { this.ws?.close(); } catch { /* ignore */ }
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    try { this.silentGain?.disconnect(); } catch { /* ignore */ }
    this.micStream?.getTracks().forEach((t) => t.stop());
    try { this.micCtx?.close(); } catch { /* ignore */ }
    try { this.playCtx?.close(); } catch { /* ignore */ }
    try { this.encoder?.free(); } catch { /* ignore */ }
    try { this.decoder?.free(); } catch { /* ignore */ }
    this.ws = null;
    this.processor = null;
    this.micCtx = null;
    this.playCtx = null;
    this.encoder = null;
    this.decoder = null;
    this.uplinkBuffer = new Float32Array(0);
    this.waitingReply = false;
    this.waitingSince = 0;
    this.gotStt = false;
    this.noiseFloor = 0;
    this.speakingSince = 0;
    this.voiceActive = false;
    this.silenceMs = 0;
  }
}
