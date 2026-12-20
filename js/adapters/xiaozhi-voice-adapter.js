/**
 * Native XiaoZhi voice call adapter.
 * Streams 16 kHz Opus frames from the microphone through the Edge Function
 * proxy and decodes 24 kHz Opus TTS frames back into the speakers.
 */
export class XiaoZhiVoiceAdapter {
  constructor(endpoint) {
    this.endpoint = endpoint;
    this.ws = null;
    this.micStream = null;
    this.micCtx = null;
    this.playCtx = null;
    this.encoder = null;
    this.decoder = null;
    this.muted = false;
    this.encTs = 0;
    this.decTs = 0;
    this.nextPlayTime = 0;
    this.stopped = false;
    this.onStatus = () => {};
    this.onSubtitle = () => {};
  }

  async start({ onStatus, onSubtitle } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onSubtitle = onSubtitle || (() => {});
    this.stopped = false;

    this.ws = new WebSocket(this.endpoint);
    this.ws.binaryType = "arraybuffer";

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接小智语音服务超时")), 15000);
      this.ws.onopen = () => this.onStatus("已连接，正在握手…");
      this.ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("小智语音服务连接失败"));
      };
      this.ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          let msg;
          try { msg = JSON.parse(event.data); } catch { return; }
          if (msg.type === "hello") {
            clearTimeout(timer);
            this.onStatus("已连接，可以开始说话");
            this._startAudio().then(resolve).catch((err) => {
              clearTimeout(timer);
              reject(err);
            });
            return;
          }
          if (msg.type === "stt" && msg.text) {
            this.onSubtitle(`你：${msg.text}`, "user");
          } else if (msg.type === "tts" && msg.state === "sentence_start" && msg.text) {
            this.onSubtitle(`小智：${msg.text}`, "bot");
          }
        } else {
          this._decodeAudio(event.data);
        }
      };
      this.ws.onclose = () => {
        clearTimeout(timer);
        if (!this.stopped) this.onStatus("连接已断开");
      };
    });
  }

  async _startAudio() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器不支持麦克风采集");
    }

    this.ws.send(JSON.stringify({ type: "listen", state: "start", mode: "realtime" }));

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        throw new Error("麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试");
      }
      throw new Error(`无法访问麦克风：${err?.message || err}`);
    }
    this.micCtx = new AudioContext({ sampleRate: 16000 });
    await this.micCtx.resume();

    this.encoder = new AudioEncoder({
      output: (chunk) => {
        if (this.ws?.readyState === WebSocket.OPEN && !this.muted) {
          this.ws.send(chunk.data);
        }
        chunk.close();
      },
      error: (err) => this.onStatus(`编码错误：${err.message}`),
    });
    this.encoder.configure({
      codec: "opus",
      sampleRate: 16000,
      numberOfChannels: 1,
      bitrate: 32000,
      frameDuration: 60000,
    });

    const source = this.micCtx.createMediaStreamSource(this.micStream);
    const processor = this.micCtx.createScriptProcessor(960, 1, 1);
    const silent = this.micCtx.createGain();
    silent.gain.value = 0;
    source.connect(processor);
    processor.connect(silent);
    silent.connect(this.micCtx.destination);

    processor.onaudioprocess = (event) => {
      if (this.stopped || this.muted || !this.encoder) return;
      const input = event.inputBuffer.getChannelData(0);
      const data = new Float32Array(input);
      const audio = new AudioData({
        format: "f32-planar",
        sampleRate: 16000,
        numberOfFrames: 960,
        numberOfChannels: 1,
        timestamp: Math.round(performance.now() * 1000),
        data,
      });
      try { this.encoder.encode(audio); } catch { /* ignore transient errors */ }
      audio.close();
    };
    this.processor = processor;

    this.playCtx = new AudioContext({ sampleRate: 24000 });
    await this.playCtx.resume();
    this.decoder = new AudioDecoder({
      output: (chunk) => this._play(chunk),
      error: (err) => this.onStatus(`解码错误：${err.message}`),
    });
    this.decoder.configure({ codec: "opus", sampleRate: 24000, numberOfChannels: 1 });
  }

  _decodeAudio(data) {
    if (!this.decoder || this.stopped) return;
    try {
      const chunk = new EncodedAudioChunk({
        type: "key",
        timestamp: Math.round(performance.now() * 1000),
        data: new Uint8Array(data),
      });
      this.decoder.decode(chunk);
      chunk.close();
    } catch { /* ignore malformed frames */ }
  }

  _play(chunk) {
    if (!this.playCtx || this.stopped) return;
    try {
      const frames = chunk.numberOfFrames;
      const planar = new Float32Array(frames);
      chunk.copyTo(planar, 0, { format: "f32-planar", planeIndex: 0 });
      const buffer = this.playCtx.createBuffer(1, frames, 24000);
      buffer.copyToChannel(planar, 0);
      const source = this.playCtx.createBufferSource();
      source.buffer = buffer;
      const start = Math.max(this.playCtx.currentTime, this.nextPlayTime);
      source.start(start);
      this.nextPlayTime = start + frames / 24000;
      chunk.close();
    } catch { /* ignore playback errors */ }
  }

  setMuted(muted) {
    this.muted = muted;
  }

  stop() {
    this.stopped = true;
    if (this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: "abort", reason: "hangup" })); } catch { /* ignore */ }
    }
    try { this.ws?.close(); } catch { /* ignore */ }
    try { this.encoder?.close(); } catch { /* ignore */ }
    try { this.decoder?.close(); } catch { /* ignore */ }
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    this.micStream?.getTracks().forEach((t) => t.stop());
    try { this.micCtx?.close(); } catch { /* ignore */ }
    try { this.playCtx?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.encoder = null;
    this.decoder = null;
    this.micCtx = null;
    this.playCtx = null;
  }
}
