// Cozy Cat Café 音频：WebAudio 全合成，零外部文件。
// 去机械声（前作教训）：每声随机音高微变（旋律类 ±0.4% 防跑调、效果类 ±2–5%）、
// 随机起音/衰减/力度/声像，柔和波形（正弦/三角为主，锯齿必过低通），
// 合成脉冲混响 + 反馈延迟给空间感，总线过压缩器防爆音，同类音效限频防糊。
// BGM：72 BPM lo-fi 轻爵士，Fmaj7–Em7–Dm7–Cmaj7 循环 + 黑胶底噪，
// setMusicIntensity(0..1) 随收入规模分层：垫子→贝斯→刷鼓/Rhodes→旋律点缀→闪烁琶音。
// 自动播放策略：initAudio() 只挂一次性手势监听，首次 pointerdown/keydown 才建 AudioContext；
// 若 initAudio 本身就在手势回调里调用，也会立即启动。

export type SfxName =
  | 'tap'        // 点按金币（连点五声音阶爬升）
  | 'coin'       // 单枚金币
  | 'buy'        // 购买站点/升级
  | 'hire'       // 雇店员（猫叫 + 铃铛）
  | 'cat'        // 纯猫叫
  | 'event'      // 事件横幅（门铃）
  | 'prestige'   // 声望星星雨
  | 'achievement'// 成就
  | 'upgrade'    // 升级完成
  | 'unlock'     // 解锁新站点/章节
  | 'milestone'  // 里程碑
  | 'offline'    // 离线收益到账
  | 'error'      // 买不起（柔和低响，不刺耳）
  | 'pop';       // UI 轻点

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (v: number, lo: number, hi: number): number => {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};
const midiHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);
// C 大调五声，连点爬升用；到顶后绕回高八度附近随机落点，避免无限尖叫
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let musicBus: GainNode | null = null;
let sfxBus: GainNode | null = null;
// 混响/延迟按总线分开：关音乐时音乐的混响尾巴也不能漏出来（反之亦然）
let reverbSendMusic: GainNode | null = null;
let delaySendMusic: GainNode | null = null;
let reverbSendSfx: GainNode | null = null;
let delaySendSfx: GainNode | null = null;
let started = false;
let armed = false;
let sfxMuted = false;
let musicMuted = false;
let intensity = 0.15;      // 目标强度
let intensityCur = 0.15;   // 平滑后的实际强度（每步向目标靠拢，防突变）
export function isAudioReady(): boolean { return started && ctx !== null; }
export function isMuted(): boolean { return sfxMuted && musicMuted; }
export function isSfxMuted(): boolean { return sfxMuted; }
export function isMusicMuted(): boolean { return musicMuted; }

/** 挂手势监听；首次交互后建上下文并开 BGM。可重复调用。 */
export function initAudio(): void {
  if (started) { void ctx?.resume(); return; }
  if (armed || typeof window === 'undefined') return;
  armed = true;
  const kick = (): void => {
    window.removeEventListener('pointerdown', kick);
    window.removeEventListener('keydown', kick);
    window.removeEventListener('touchstart', kick);
    start();
  };
  window.addEventListener('pointerdown', kick);
  window.addEventListener('keydown', kick);
  window.addEventListener('touchstart', kick);
  // 若调用方已在手势回调内，上面监听收不到本次事件——下一帧尝试 resume 已建上下文的路径由 start 兜底：
  // 这里不强行建上下文（会被浏览器挂起且留警告），等下一次交互即可，玩家点第一下金币时正好启动。
}

function makeImpulse(c: AudioContext, seconds: number, decay: number): AudioBuffer {
  const rate = c.sampleRate;
  const buf = c.createBuffer(2, Math.floor(rate * seconds), rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < d.length; i++) {
      // 低通化噪声脉冲：暖混响而非金属尾巴
      lp += 0.18 * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.pow(1 - i / d.length, decay);
    }
  }
  return buf;
}

function start(): void {
  if (started || typeof window === 'undefined') return;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  const c = ctx;

  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 4;
  comp.attack.value = 0.004; comp.release.value = 0.24;
  comp.connect(c.destination);

  master = c.createGain();
  master.gain.value = 0.9;
  master.connect(comp);

  musicBus = c.createGain(); musicBus.gain.value = musicMuted ? 0 : 0.5; musicBus.connect(master);
  sfxBus = c.createGain(); sfxBus.gain.value = sfxMuted ? 0 : 0.9; sfxBus.connect(master);

  // 混响（1.9s 暖尾）与延迟（附点八分）按音乐/音效各一份，
  // 返回增益挂各自总线：关哪条，哪条的尾巴一起消失。
  const mkFx = (bus: GainNode) => {
    const verb = c.createConvolver();
    verb.buffer = makeImpulse(c, 1.9, 2.6);
    const verbGain = c.createGain(); verbGain.gain.value = 0.55;
    verb.connect(verbGain); verbGain.connect(bus);
    const reverbSend = c.createGain(); reverbSend.gain.value = 1; reverbSend.connect(verb);
    const delay = c.createDelay(1);
    delay.delayTime.value = (60 / BPM) * 0.75;
    const fb = c.createGain(); fb.gain.value = 0.32;
    const fbFilter = c.createBiquadFilter(); fbFilter.type = 'lowpass'; fbFilter.frequency.value = 1800;
    const delayGain = c.createGain(); delayGain.gain.value = 0.35;
    delay.connect(fbFilter); fbFilter.connect(fb); fb.connect(delay);
    delay.connect(delayGain); delayGain.connect(bus); delayGain.connect(verb);
    const delaySend = c.createGain(); delaySend.gain.value = 1; delaySend.connect(delay);
    return { reverbSend, delaySend };
  };
  ({ reverbSend: reverbSendMusic, delaySend: delaySendMusic } = mkFx(musicBus));
  ({ reverbSend: reverbSendSfx, delaySend: delaySendSfx } = mkFx(sfxBus));

  started = true;
  void c.resume();
  startVinyl();
  startScheduler();

  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) void ctx.suspend();
    else void ctx.resume(); // 两条总线增益各自决定出不出声
  });
}

function applyBusGain(bus: GainNode | null, on: number, off: boolean): void {
  if (!ctx || !bus) return;
  bus.gain.cancelScheduledValues(ctx.currentTime);
  bus.gain.setTargetAtTime(off ? 0 : on, ctx.currentTime, 0.05);
  if (!off) void ctx.resume();
}
/** 音效开关：只关音效总线，音乐照常。 */
export function setSfxMuted(m: boolean): void {
  sfxMuted = m;
  applyBusGain(sfxBus, 0.9, m);
}
/** 音乐开关：只关音乐总线（含垫子/黑胶/混响尾巴），音效照常。 */
export function setMusicMuted(m: boolean): void {
  musicMuted = m;
  applyBusGain(musicBus, 0.5, m);
}
/** 兼容旧调用：两个一起关/开。 */
export function setMuted(m: boolean): void {
  setSfxMuted(m);
  setMusicMuted(m);
}

/** 0=刚开店（只有垫子+底噪），1=收入爆发（全乐队）。建议按 log10(每秒收入) 映射后传入。 */
export function setMusicIntensity(v: number): void {
  intensity = clamp01(Number.isFinite(v) ? v : 0);
}

// ---------- 合成原语 ----------
interface ToneOpts {
  type?: OscillatorType;
  /** 起始频率 Hz */
  from: number;
  /** 滑音目标 Hz（指数滑） */
  to?: number;
  dur: number;
  gain: number;
  /** 相对当前时刻的延迟秒 */
  delay?: number;
  attack?: number;
  /** 音高随机微变比例，默认 0.01 */
  jitter?: number;
  /** 低通截止 Hz，默认不滤 */
  lowpass?: number;
  /** 混响发送量 0..1 */
  verb?: number;
  /** 延迟发送量 0..1 */
  echo?: number;
  pan?: number;
  bus?: 'music' | 'sfx';
  /** 颤音深度（音分），猫叫/旋律用 */
  vibratoCents?: number;
  vibratoHz?: number;
}

function tone(o: ToneOpts): void {
  if (!ctx || !master) return;
  const c = ctx;
  const t0 = c.currentTime + (o.delay ?? 0);
  const jitter = 1 + rand(-1, 1) * (o.jitter ?? 0.01);
  const osc = c.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(Math.max(20, o.from * jitter), t0);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to * jitter), t0 + o.dur);
  if (o.vibratoCents) {
    const lfo = c.createOscillator();
    lfo.frequency.value = o.vibratoHz ?? rand(4.5, 6.5);
    const lfoGain = c.createGain();
    lfoGain.gain.setValueAtTime(0, t0);
    lfoGain.gain.linearRampToValueAtTime(o.vibratoCents, t0 + o.dur * 0.4);
    lfo.connect(lfoGain); lfoGain.connect(osc.detune);
    lfo.start(t0); lfo.stop(t0 + o.dur + 0.05);
  }
  const g = c.createGain();
  const attack = o.attack ?? rand(0.004, 0.012);
  const peak = o.gain * rand(0.85, 1.1);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur * rand(0.92, 1.08));

  let head: AudioNode = osc;
  if (o.lowpass) {
    const f = c.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = o.lowpass; f.Q.value = 0.4;
    osc.connect(f); head = f;
  }
  head.connect(g);
  const bus = o.bus === 'music' ? musicBus : sfxBus;
  const pan = c.createStereoPanner();
  pan.pan.value = o.pan ?? rand(-0.25, 0.25);
  g.connect(pan); pan.connect(bus ?? master);
  const reverbSend = o.bus === 'music' ? reverbSendMusic : reverbSendSfx;
  const delaySend = o.bus === 'music' ? delaySendMusic : delaySendSfx;
  if (o.verb && reverbSend) {
    const s = c.createGain(); s.gain.value = o.verb; g.connect(s); s.connect(reverbSend);
  }
  if (o.echo && delaySend) {
    const s = c.createGain(); s.gain.value = o.echo; g.connect(s); s.connect(delaySend);
  }
  osc.start(t0);
  osc.stop(t0 + o.dur + 0.1);
}

let noiseBuf: AudioBuffer | null = null;
function noise(dur: number, gain: number, filterType: BiquadFilterType, freq: number,
               delay = 0, bus: 'music' | 'sfx' = 'sfx', q = 0.7): void {
  if (!ctx || !master) return;
  const c = ctx;
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < d.length; i++) { // 粉红化：去嘶声
      lp += 0.22 * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * 2.4;
    }
  }
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = c.createBiquadFilter();
  f.type = filterType; f.frequency.value = freq * rand(0.9, 1.1); f.Q.value = q;
  const g = c.createGain();
  const t0 = c.currentTime + delay;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * rand(0.8, 1.15)), t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f); f.connect(g);
  g.connect(bus === 'music' ? (musicBus ?? master) : (sfxBus ?? master));
  src.start(t0, rand(0, 1.5));
  src.stop(t0 + dur + 0.05);
}

/** Rhodes 式电钢：基频正弦 + 弱泛音 + 慢颤，爵士和弦/旋律主力。 */
function rhodes(midi: number, dur: number, gain: number, delay = 0, echo = 0): void {
  const f = midiHz(midi);
  tone({ from: f, dur, gain, delay, attack: 0.006, jitter: 0.003, verb: 0.35, echo, bus: 'music', pan: rand(-0.2, 0.2) });
  tone({ from: f * 2, dur: dur * 0.45, gain: gain * 0.22, delay, jitter: 0.004, bus: 'music', pan: rand(-0.2, 0.2) });
  tone({ from: f * 3.01, dur: dur * 0.2, gain: gain * 0.06, delay, jitter: 0.005, bus: 'music' });
}

// ---------- BGM ----------
const BPM = 72;
const STEP = 60 / BPM / 2; // 八分音符
// Fmaj7 – Em7 – Dm7 – Cmaj7（root 为贝斯 MIDI，tones 为和弦音半音偏移，含 9 音色彩）
const PROG: { root: number; tones: number[] }[] = [
  { root: 41, tones: [0, 4, 7, 11, 14] },
  { root: 40, tones: [0, 3, 7, 10, 14] },
  { root: 38, tones: [0, 3, 7, 10, 14] },
  { root: 36, tones: [0, 4, 7, 11, 14] },
];

function startVinyl(): void {
  if (!ctx || !musicBus) return;
  const c = ctx;
  const len = c.sampleRate * 3;
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    lp += 0.06 * ((Math.random() * 2 - 1) - lp);
    d[i] = lp * 0.5;
    if (Math.random() < 0.00012) d[i] += rand(-0.5, 0.5); // 偶发噼啪
  }
  const src = c.createBufferSource();
  src.buffer = buf; src.loop = true;
  const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2400;
  const g = c.createGain(); g.gain.value = 0.016;
  src.connect(f); f.connect(g); g.connect(musicBus);
  src.start();
}

let stepIdx = 0;
let nextStepTime = 0;
let melodyRest = 0;

function startScheduler(): void {
  if (!ctx) return;
  nextStepTime = ctx.currentTime + 0.1;
  window.setInterval(() => {
    if (!ctx || ctx.state !== 'running' || musicMuted) { nextStepTime = ctx ? ctx.currentTime + 0.1 : 0; return; }
    while (nextStepTime < ctx.currentTime + 0.28) {
      scheduleStep(stepIdx, nextStepTime - ctx.currentTime);
      // 摇摆：奇数八分推迟 12%
      nextStepTime += STEP * (stepIdx % 2 === 1 ? 0.88 : 1.12);
      stepIdx = (stepIdx + 1) % (8 * PROG.length);
    }
  }, 90);
}

function scheduleStep(step: number, delay: number): void {
  intensityCur += (intensity - intensityCur) * 0.06;
  const I = intensityCur;
  const bar = Math.floor(step / 8);
  const beat8 = step % 8;
  const chord = PROG[bar];
  const bassLayer = smooth(I, 0.08, 0.3);
  const drumLayer = smooth(I, 0.3, 0.55);
  const melodyLayer = smooth(I, 0.5, 0.75);
  const sparkleLayer = smooth(I, 0.78, 0.95);

  // 垫子：每小节首拍铺和弦（三角波慢起音，永远在）
  if (beat8 === 0) {
    for (const t of chord.tones.slice(0, 4)) {
      tone({
        type: 'triangle', from: midiHz(chord.root + 24 + t), dur: STEP * 8.5,
        gain: 0.028, delay, attack: rand(0.5, 0.9), jitter: 0.002,
        lowpass: 1400, verb: 0.7, bus: 'music', pan: rand(-0.35, 0.35),
      });
    }
  }
  // 贝斯：根音 + 五度/八度走动（正弦+三角，圆润）
  if (bassLayer > 0.02) {
    const bassNotes: Record<number, number> = { 0: 0, 3: 7, 4: 12, 6: 7 };
    const off = bassNotes[beat8];
    if (off !== undefined && Math.random() < 0.92) {
      const m = chord.root + 12 + off;
      tone({ type: 'sine', from: midiHz(m), dur: STEP * 1.8, gain: 0.11 * bassLayer, delay, attack: 0.01, jitter: 0.003, bus: 'music', pan: 0 });
      tone({ type: 'triangle', from: midiHz(m), dur: STEP * 1.2, gain: 0.035 * bassLayer, delay, lowpass: 700, jitter: 0.003, bus: 'music', pan: 0 });
    }
  }
  // Rhodes 和弦戳：2、4 拍弱起，爵士律动
  if (drumLayer > 0.02 && (beat8 === 2 || beat8 === 5) && Math.random() < 0.85) {
    const voicing = chord.tones.slice(1, 5);
    voicing.forEach((t, i) => rhodes(chord.root + 24 + t, STEP * 2.6, 0.045 * drumLayer, delay + i * rand(0.008, 0.02)));
  }
  // 刷鼓：粉噪高通轻刷 + 2/4 拍刷镲
  if (drumLayer > 0.02) {
    noise(0.05, 0.012 * drumLayer, 'highpass', 6500, delay, 'music');
    if (beat8 === 2 || beat8 === 6) noise(0.16, 0.03 * drumLayer, 'bandpass', 5200, delay, 'music', 0.5);
    if (beat8 === 0 || beat8 === 4) { // 软底鼓：正弦下滑
      tone({ from: 120, to: 52, dur: 0.16, gain: 0.09 * drumLayer, delay, jitter: 0.02, bus: 'music', pan: 0 });
    }
  }
  // 旋律点缀：和弦音/五声随机短句，留白为主（rest 计数防唠叨）
  if (melodyLayer > 0.02) {
    if (melodyRest > 0) melodyRest--;
    else if (Math.random() < 0.34) {
      const pool = chord.tones.map((t) => chord.root + 36 + t);
      const notes = 1 + Math.floor(Math.random() * 3);
      let idx = Math.floor(Math.random() * pool.length);
      for (let n = 0; n < notes; n++) {
        idx = Math.max(0, Math.min(pool.length - 1, idx + Math.floor(rand(-2, 3))));
        rhodes(pool[idx] + 12, STEP * rand(1.6, 3), 0.055 * melodyLayer, delay + n * STEP * rand(0.9, 1.1), 0.25);
      }
      melodyRest = Math.floor(rand(3, 9));
    }
  }
  // 闪烁琶音：高收入层，高音正弦随机洒落
  if (sparkleLayer > 0.02 && Math.random() < 0.3) {
    const t = chord.tones[Math.floor(Math.random() * chord.tones.length)];
    tone({
      from: midiHz(chord.root + 48 + t), dur: rand(0.5, 0.9), gain: 0.02 * sparkleLayer,
      delay, jitter: 0.004, verb: 0.8, echo: 0.3, bus: 'music', pan: rand(-0.5, 0.5),
    });
  }
}

// ---------- 音效 ----------
let tapStreak = 0;
let lastTapAt = 0;
const lastPlayed = new Map<string, number>();

function coinNote(midi: number, delay = 0, gain = 0.12): void {
  const f = midiHz(midi);
  tone({ from: f, dur: 0.32, gain, delay, jitter: 0.006, verb: 0.4, pan: rand(-0.3, 0.3) });
  tone({ from: f * 2.76, dur: 0.14, gain: gain * 0.18, delay, jitter: 0.01, verb: 0.3 }); // 金属泛音（非整数倍，去机械）
  noise(0.03, gain * 0.12, 'highpass', 8000, delay);
}

/** 合成猫叫：锯齿过共振峰带通，音高先扬后落 + 颤音，每只猫音色不同。 */
function meow(delay = 0, gain = 0.14): void {
  if (!ctx || !sfxBus) return;
  const c = ctx;
  const t0 = c.currentTime + delay;
  const base = rand(520, 820);
  const dur = rand(0.38, 0.62);
  const osc = c.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(base * 0.82, t0);
  osc.frequency.exponentialRampToValueAtTime(base * rand(1.12, 1.28), t0 + dur * 0.32);
  osc.frequency.exponentialRampToValueAtTime(base * rand(0.68, 0.8), t0 + dur);
  const vib = c.createOscillator();
  vib.frequency.value = rand(9, 14);
  const vibGain = c.createGain();
  vibGain.gain.setValueAtTime(0, t0);
  vibGain.gain.linearRampToValueAtTime(base * 0.02, t0 + dur * 0.5);
  vib.connect(vibGain); vibGain.connect(osc.frequency);
  // 双共振峰扫频模拟口腔开合
  const f1 = c.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 2.2;
  f1.frequency.setValueAtTime(rand(650, 850), t0);
  f1.frequency.exponentialRampToValueAtTime(rand(1100, 1400), t0 + dur * 0.35);
  f1.frequency.exponentialRampToValueAtTime(rand(550, 700), t0 + dur);
  const f2 = c.createBiquadFilter(); f2.type = 'bandpass'; f2.Q.value = 4;
  f2.frequency.setValueAtTime(rand(1800, 2200), t0);
  f2.frequency.exponentialRampToValueAtTime(rand(2400, 2800), t0 + dur * 0.35);
  f2.frequency.exponentialRampToValueAtTime(rand(1500, 1800), t0 + dur);
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain * rand(0.85, 1.1), t0 + dur * 0.22);
  g.gain.setValueAtTime(gain, t0 + dur * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  const g2 = c.createGain(); g2.gain.value = 0.35;
  osc.connect(f1); f1.connect(lp); osc.connect(f2); f2.connect(g2); g2.connect(lp);
  lp.connect(g);
  const pan = c.createStereoPanner(); pan.pan.value = rand(-0.3, 0.3);
  g.connect(pan); pan.connect(sfxBus);
  if (reverbSendSfx) { const s = c.createGain(); s.gain.value = 0.35; g.connect(s); s.connect(reverbSendSfx); }
  osc.start(t0); vib.start(t0);
  osc.stop(t0 + dur + 0.05); vib.stop(t0 + dur + 0.05);
}

/** 爽感量级档 1–5：默认按当前收入强度（setMusicIntensity 的 log 速率）自动分档，
 *  中后期大时刻音效层数/雨声密度/尾巴长度随量级涨；调用方也可显式传 tier。 */
export function sfxTier(explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit))
    return Math.min(5, Math.max(1, Math.round(explicit)));
  const I = Math.max(intensity, intensityCur);
  return I < 0.25 ? 1 : I < 0.45 ? 2 : I < 0.65 ? 3 : I < 0.85 ? 4 : 5;
}
/** 连锁金币雨声：档位越高枚数越多、声像越宽、持续越久（分波落下）。 */
function coinRain(tier: number, baseMidi = 84, delay = 0.3): void {
  const count = 4 + tier * 5;
  for (let i = 0; i < count; i++) {
    const wave = Math.floor(i / Math.max(4, tier * 3));
    coinNote(baseMidi + PENTA[Math.floor(Math.random() * PENTA.length)],
      delay + wave * 0.45 + Math.random() * 0.5, 0.035 + tier * 0.008);
  }
}
/** 星星闪烁层：高音正弦洒落，档位越高越密越亮。 */
function starSparkle(tier: number, delay = 0): void {
  const count = 6 + tier * 7;
  for (let i = 0; i < count; i++) {
    tone({
      from: midiHz(88 + PENTA[Math.floor(Math.random() * PENTA.length)] + (Math.random() < 0.3 ? 12 : 0)),
      dur: rand(0.5, 1.1), gain: rand(0.015, 0.03 + tier * 0.008),
      delay: delay + Math.pow(Math.random(), 1.3) * (0.7 + tier * 0.35),
      jitter: 0.006, verb: 0.9, echo: 0.25, pan: rand(-0.7, 0.7),
    });
  }
}
/** 暖和弦 swell 打底：档位越高音越多、尾巴越长。 */
function swellChord(tier: number, root = 53): void {
  const notes = [0, 4, 7, 11, 14, 19].slice(0, 2 + tier);
  notes.forEach((off, i) => tone({
    type: 'triangle', from: midiHz(root + off), dur: 1.4 + tier * 0.45,
    gain: 0.035 + tier * 0.006, delay: i * 0.09, attack: 0.3,
    jitter: 0.003, lowpass: 1600, verb: 0.85,
  }));
}

export function playSfx(name: SfxName | string, tierArg?: number): void {
  if (!started || !ctx || sfxMuted) return;
  const now = performance.now();
  const minGap = name === 'tap' || name === 'coin' ? 35 : 90;
  if (now - (lastPlayed.get(name) ?? 0) < minGap) return;
  lastPlayed.set(name, now);
  const tier = sfxTier(tierArg);

  switch (name) {
    case 'tap': {
      if (now - lastTapAt > 1200) tapStreak = 0;
      lastTapAt = now;
      const idx = Math.min(tapStreak, PENTA.length - 1);
      coinNote(76 + PENTA[idx], 0, 0.1); // E6 起五声爬升
      tapStreak = tapStreak >= PENTA.length + 4 ? Math.floor(rand(4, 8)) : tapStreak + 1;
      break;
    }
    case 'coin':
      coinNote(88 + PENTA[Math.floor(Math.random() * 5)], 0, 0.09);
      break;
    case 'buy': // 金币哗啦 + 纸袋摩擦，温暖收银感
      coinNote(79, 0, 0.1); coinNote(84, 0.07, 0.1); coinNote(88, 0.15, 0.11);
      noise(0.14, 0.03, 'bandpass', 2600, 0.02, 'sfx', 0.6);
      tone({ type: 'triangle', from: midiHz(60), dur: 0.35, gain: 0.05, delay: 0.05, jitter: 0.004, verb: 0.4 });
      break;
    case 'hire': // 大时刻 tier2：猫叫+铃铛+上行琶音+金币洒落
      meow(0, 0.16);
      tone({ from: midiHz(91), dur: 0.5, gain: 0.05, delay: 0.18, jitter: 0.006, verb: 0.6 }); // 项圈铃铛
      tone({ from: midiHz(96), dur: 0.45, gain: 0.035, delay: 0.3, jitter: 0.006, verb: 0.6 });
      [72, 76, 79, 84].forEach((m, i) => rhodesLike(m, 0.12 + i * 0.09, 0.075));
      coinRain(tier, 84, 0.35); // 经理量级越大金币雨越密
      if (tier >= 3) { swellChord(tier, 48); meow(0.8, 0.08); }
      if (tier >= 4) starSparkle(tier, 0.4);
      break;
    case 'cat':
      meow(0, 0.13);
      if (Math.random() < 0.3) meow(rand(0.45, 0.7), 0.09);
      break;
    case 'event': // 派对/大单（tier2）：暖和弦 swell 打底 + 店门风铃两音 + 洒落
      [60, 64, 67].forEach((m, i) => {
        tone({ type: 'triangle', from: midiHz(m), dur: 1.6, gain: 0.04, delay: i * 0.07, attack: 0.22, jitter: 0.003, lowpass: 1800, verb: 0.8 });
      });
      tone({ from: midiHz(88), dur: 0.7, gain: 0.07, jitter: 0.005, verb: 0.7, echo: 0.2 });
      tone({ from: midiHz(84), dur: 0.8, gain: 0.06, delay: 0.16, jitter: 0.005, verb: 0.7, echo: 0.2 });
      for (let i = 0; i < 4; i++) {
        tone({ from: midiHz(91 + PENTA[i]), dur: 0.4, gain: 0.025, delay: 0.3 + i * rand(0.06, 0.11), jitter: 0.008, verb: 0.8, pan: rand(-0.5, 0.5) });
      }
      // 派对量级：收入规模越大，雨声/闪烁/合唱层越厚（首局保持轻）
      if (tier >= 2) coinRain(tier, 86, 0.45);
      if (tier >= 3) { starSparkle(tier, 0.3); meow(0.7, 0.07); }
      if (tier >= 5) meow(1.15, 0.06);
      break;
    case 'prestige': { // 大时刻 tier3（最重）：低音 swell 打底 + 星星雨 + 金币雨 + 猫合唱
      tone({ type: 'triangle', from: midiHz(41), dur: 2.6, gain: 0.09, attack: 0.25, jitter: 0.002, lowpass: 900, verb: 0.8 });
      tone({ type: 'sine', from: midiHz(53), dur: 2.4, gain: 0.06, attack: 0.3, jitter: 0.002, verb: 0.8 });
      starSparkle(Math.max(3, tier), 0); // prestige 保底 3 档，量级越大星雨越久越密
      swellChord(Math.max(3, tier), 53);
      coinRain(Math.max(3, tier), 79, 0.5);
      meow(0.55, 0.09); meow(0.95, 0.07); meow(1.35, 0.06);
      if (tier >= 4) { meow(1.7, 0.055); starSparkle(tier, 1.2); }
      break;
    }
    case 'achievement':
      [72, 76, 79, 84].forEach((m, i) => {
        tone({ from: midiHz(m), dur: 0.65, gain: 0.07, delay: i * 0.09, jitter: 0.005, verb: 0.6, echo: 0.15 });
        tone({ from: midiHz(m) * 2.76, dur: 0.25, gain: 0.012, delay: i * 0.09, jitter: 0.01 });
      });
      break;
    case 'upgrade': // 专精选定/抉择生效（tier2）：上行号角感琶音 + 落点和弦
      [69, 76, 81, 88].forEach((m, i) => rhodesLike(m, i * 0.08, 0.095));
      [76, 81, 88].forEach((m) => tone({
        type: 'triangle', from: midiHz(m), dur: 1.1, gain: 0.04, delay: 0.36,
        attack: 0.06, jitter: 0.003, lowpass: 2200, verb: 0.7,
      }));
      coinNote(93, 0.42, 0.07);
      if (tier >= 2) coinRain(tier, 88, 0.5); // 专精/抉择量级随收入放大
      if (tier >= 4) { swellChord(tier, 57); starSparkle(tier, 0.45); }
      break;
    case 'unlock':
      [65, 72, 77, 84].forEach((m, i) => rhodesLike(m, i * 0.11, 0.08));
      noise(0.3, 0.02, 'bandpass', 4000, 0.1, 'sfx', 0.5);
      break;
    case 'milestone':
      coinNote(84, 0, 0.1); coinNote(88, 0.09, 0.1); coinNote(91, 0.18, 0.11);
      if (tier >= 3) coinRain(tier - 1, 86, 0.3);
      break;
    case 'offline': // 钱袋到账：低到高三连 + 猫迎接
      [67, 72, 79].forEach((m, i) => coinNote(m, i * 0.12, 0.1));
      if (tier >= 2) coinRain(tier, 84, 0.4); // 离线大额到账雨声随量级
      meow(0.45, 0.1);
      break;
    case 'error': // 柔和低响 + 轻敲，不惩罚耳朵
      tone({ type: 'triangle', from: midiHz(50), to: midiHz(47), dur: 0.22, gain: 0.07, jitter: 0.02, lowpass: 900 });
      noise(0.05, 0.02, 'lowpass', 600, 0);
      break;
    case 'pop':
      tone({ type: 'sine', from: rand(620, 760), to: rand(300, 380), dur: 0.09, gain: 0.06, jitter: 0.03, verb: 0.25 });
      break;
    default:
      break;
  }
}

/** 音效总线版 Rhodes（upgrade/unlock 用，区别于 BGM 总线）。 */
function rhodesLike(midi: number, delay: number, gain: number): void {
  const f = midiHz(midi);
  tone({ from: f, dur: 0.7, gain, delay, jitter: 0.004, verb: 0.5, echo: 0.15 });
  tone({ from: f * 2, dur: 0.3, gain: gain * 0.2, delay, jitter: 0.005 });
}
