/**
 * Native XiaoZhi voice call adapter.
 *
 * Protocol notes (xiaozhi-esp32 websocket, version 1):
 *  - JSON text frames carry control messages (hello / listen / stt / tts / error).
 *  - Binary frames carry raw Opus packets, 16 kHz mono, 60 ms (960 samples) uplink.
 *  - The server hello may contain a session_id; include it on control messages.
 *  - IMPORTANT: EncodedAudioChunk has no `.data` property in browsers. Use
 *    `copyTo()` to obtain the encoded bytes. Sending `chunk.data` sends the
 *    string "undefined" as a text frame and the server drops the connection.
 */
async function resumeCtx(ctx) {
  // Some browsers keep the context suspended until a user gesture; never let
  // the whole call setup hang waiting for resume().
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
    this.encoder = null;
    this.decoder = null;
    this.processor = null;
    this.silentGain = null;
    this.muted = false;
    this.speaking = false;
    this.stopped = false;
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

    if (typeof AudioEncoder === "undefined" || typeof AudioDecoder === "undefined") {
      throw new Error("当前浏览器不支持 WebCodecs 音频编解码，请使用最新版 Chrome 或 Edge");
    }
    const encSupport = await AudioEncoder.isConfigSupported({
      codec: "opus", sampleRate: 16000, numberOfChannels: 1,
      bitrate: 32000, frameDuration: 60000,
    });
    if (!encSupport.supported) {
      throw new Error("当前浏览器不支持 Opus 实时编码，请使用最新版 Chrome 或 Edge");
    }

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

      this.ws.onerror = () => {
        finish(reject, new Error("小智语音服务连接失败，请检查网络后重试"));
      };

      this.ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          let msg;
          try { msg = JSON.parse(event.data); } catch { return; }
          this._handleMessage(msg);
          if (msg.type === "hello") {
            this.sessionId = msg.session_id || null;
            this.onStatus("已接通，直接说话就行");
            this._startAudio().then(
              () => finish(resolve),
              (err) => finish(reject, err),
            );
          }
          return;
        }
        this._decodeAudio(event.data);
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

  _handleMessage(msg) {
    switch (msg.type) {
      case "stt":
        if (msg.text) this.onSubtitle(`你：${msg.text}`, "user");
        break;
      case "tts":
        if (msg.state === "start") {
          this.speaking = true;
          this.onState("speaking");
        } else if (msg.state === "sentence_start" && msg.text) {
          this.onSubtitle(`小智：${msg.text}`, "bot");
        } else if (msg.state === "stop") {
          this.speaking = false;
          this.onState("listening");
        }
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
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器不支持麦克风采集，请在 HTTPS 页面或 localhost 打开");
    }

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        throw new Error("麦克风权限被拒绝，请点地址栏的麦克风图标允许后重试");
      }
      if (err?.name === "NotFoundError") {
        throw new Error("没有找到麦克风设备");
      }
      throw new Error(`无法访问麦克风：${err?.message || err}`);
    }

    this.micCtx = new AudioContext({ sampleRate: 16000 });
    await resumeCtx(this.micCtx);

    this.encoder = new AudioEncoder({
      output: (chunk) => {
        try {
          if (this.ws?.readyState === WebSocket.OPEN && !this.muted && !this.speaking) {
            // EncodedAudioChunk exposes byteLength + copyTo(), NOT `.data`.
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            if (bytes.byteLength) this.ws.send(bytes);
          }
        } catch { /* ignore transient send errors */ } finally {
          chunk.close?.();
        }
      },
      error: (err) => this.onStatus(`音频编码错误：${err.message}`),
    });
    this.encoder.configure({
      codec: "opus",
      sampleRate: 16000,
      numberOfChannels: 1,
      bitrate: 32000,
      frameDuration: 60000,
    });

    const source = this.micCtx.createMediaStreamSource(this.micStream);
    // ScriptProcessor buffer sizes must be a power of two. We buffer into
    // exact 960-sample (60 ms) frames below, matching XiaoZhi's Opus decoder.
    this.processor = this.micCtx.createScriptProcessor(1024, 1, 1);
    this.silentGain = this.micCtx.createGain();
    this.silentGain.gain.value = 0;
    source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.micCtx.destination);

    this.pending = new Float32Array(0);
    this.processor.onaudioprocess = (event) => {
      if (this.stopped || this.muted || !this.encoder) return;
      const input = event.inputBuffer.getChannelData(0);
      const merged = new Float32Array(this.pending.length + input.length);
      merged.set(this.pending, 0);
      merged.set(input, this.pending.length);
      let offset = 0;
      while (merged.length - offset >= 960) {
        const data = merged.slice(offset, offset + 960);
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
        offset += 960;
      }
      this.pending = merged.slice(offset);
    };

    this.playCtx = new AudioContext({ sampleRate: 24000 });
    await resumeCtx(this.playCtx);
    this.decoder = new AudioDecoder({
      output: (chunk) => this._play(chunk),
      error: (err) => this.onStatus(`音频解码错误：${err.message}`),
    });
    this.decoder.configure({
      codec: "opus", sampleRate: 24000, numberOfChannels: 1,
    });

    // Tell the server we are live. Auto mode lets the server VAD decide when
    // the user has finished a sentence.
    this._sendControl({ type: "listen", state: "start", mode: "auto" });
    this.onState("listening");
  }

  /** Let the user end their turn explicitly if auto VAD is slow. */
  finishSpeaking() {
    this._sendControl({ type: "listen", state: "stop", mode: "auto" });
    this.onState("thinking");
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
      chunk.close?.();
    } catch { /* ignore malformed frames */ }
  }

  _play(chunk) {
    if (!this.playCtx || this.stopped) return;
    try {
      const frames = chunk.numberOfFrames;
      const planar = new Float32Array(frames);
      chunk.copyTo(planar, { format: "f32-planar", planeIndex: 0 });
      const buffer = this.playCtx.createBuffer(1, frames, 24000);
      buffer.copyToChannel(planar, 0);
      const source = this.playCtx.createBufferSource();
      source.buffer = buffer;
      const start = Math.max(this.playCtx.currentTime, this.nextPlayTime);
      source.start(start);
      this.nextPlayTime = start + frames / 24000;
      chunk.close?.();
    } catch { /* ignore playback errors */ }
  }

  setMuted(muted) {
    this.muted = muted;
  }

  stop() {
    this.stopped = true;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this._sendControl({ type: "abort", reason: "hangup" });
    }
    try { this.ws?.close(); } catch { /* ignore */ }
    try { this.encoder?.close(); } catch { /* ignore */ }
    try { this.decoder?.close(); } catch { /* ignore */ }
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    try { this.silentGain?.disconnect(); } catch { /* ignore */ }
    this.micStream?.getTracks().forEach((t) => t.stop());
    try { this.micCtx?.close(); } catch { /* ignore */ }
    try { this.playCtx?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.encoder = null;
    this.decoder = null;
    this.processor = null;
    this.micCtx = null;
    this.playCtx = null;
  }
}
