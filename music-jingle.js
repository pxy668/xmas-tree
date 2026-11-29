/* 星愿圣诞 · 圣诞铃铛合成器（《铃儿响叮当》）
 * 纯 Web Audio 程序化合成：钢片琴旋律 + 柱式和弦 + 低音 + 雪橇铃铛。
 * 零音频文件依赖，循环播放，只在本机发声。
 *
 * 用法：
 *   XmasJingle.create({ volume: 0.9 }).then(function (j) {
 *     j.start();                 // 从头循环播放
 *     j.getTime();               // 当前曲内秒数
 *     j.duration;                // 单遍时长（秒）
 *     j.stop();                  // 停止并复位
 *   });
 */
(function (global) {
  "use strict";

  var TAU = Math.PI * 2;

  function midiFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  /* 《铃儿响叮当》副歌，八分音符序列（BPM 120 → 每八分 0.25s），null=休止 */
  var MELODY = [
    64, 64, 64, null, 64, 64, 64, null,
    64, 67, 60, 62, 64, null, 67, null,
    65, 65, 65, 65, 65, 64, 64, null,
    64, 62, 62, 64, 62, null, 67, null
  ];

  /* 每拍一个和弦（16 拍），C→F→C/G→C */
  var CHORDS = [
    [60, 64, 67], [60, 64, 67], [60, 64, 67], [60, 64, 67],
    [60, 64, 67], [60, 64, 67], [60, 64, 67], [60, 64, 67],
    [65, 69, 72], [65, 69, 72], [65, 69, 72], [65, 69, 72],
    [60, 64, 67], [60, 64, 67], [67, 71, 74], [60, 64, 67]
  ];

  /* 每拍低音根音（C3 为主），与上面和弦配套 */
  var BASS = [
    48, 48, 48, 48,  48, 48, 48, 48,
    53, 53, 53, 53,  48, 48, 55, 48
  ];

  var QUARTER = 0.5;                 /* 每拍秒数（BPM 120） */
  var EIGHTH = QUARTER / 2;          /* 每八分秒数 */
  var DURATION = MELODY.length * EIGHTH;  /* 单遍时长（秒） */

  function create(opts) {
    opts = opts || {};               /* { volume } */
    return new Promise(function (resolve, reject) {
      var ctx = null;
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { reject(e); return; }

      var master = ctx.createGain();
      master.gain.value = (opts.volume == null ? 0.9 : opts.volume);
      master.connect(ctx.destination);

      var playing = false;
      var timer = null;
      var cursor = 0;                /* 下一个待排事件在 MELODY 中的索引 */
      var startAt = 0;               /* ctx 时间轴的曲目起点 */
      var startedWall = 0;           /* performance 时钟的起点 */
      var nextT = 0;                 /* 下一个事件声音起始 ctx 时间 */

      /* 通用音符：振荡器 + 包络 */
      function tone(freq, at, dur, type, vol, pan, attack) {
        if (!playing || freq <= 0) return;
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        var p = null;
        if (pan && ctx.createStereoPanner) {
          p = ctx.createStereoPanner();
          p.pan.value = pan;
        }
        osc.type = type || "sine";
        osc.frequency.value = freq;
        var a = attack == null ? 0.006 : attack;
        var peak = vol == null ? 0.22 : vol;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(peak, at + a);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        osc.connect(g);
        if (p) { g.connect(p); p.connect(master); }
        else g.connect(master);
        osc.start(at);
        osc.stop(at + dur + 0.03);
      }

      /* 钢片琴（旋律）：基音 + 泛音，清脆短促 */
      function glock(midi, at, dur, vol) {
        var f = midiFreq(midi);
        tone(f, at, dur, "sine", vol, 0.12);
        tone(f * 2.76, at, dur * 0.62, "sine", vol * 0.35, 0.12);
        tone(f * 4.02, at, dur * 0.42, "sine", vol * 0.16, 0.12);
      }

      /* 雪橇铃铛：高频小铃，短促 */
      function sleighBell(at) {
        var base = 96 + Math.floor(Math.random() * 7);   /* C7 附近 */
        tone(midiFreq(base), at, 0.30, "sine", 0.10, -0.4, 0.002);
        tone(midiFreq(base + 12), at + 0.012, 0.24, "sine", 0.06, -0.4, 0.002);
      }

      /* 柱式和弦（每拍）：三角波柔和的 staccato */
      function chord(notes, at, vol) {
        for (var i = 0; i < notes.length; i++) {
          var v = i === 1 ? (vol || 0.085) * 0.9 : (vol || 0.085);
          tone(midiFreq(notes[i]), at, 0.46, "triangle", v, (i - 1) * 0.06, 0.004);
        }
      }

      /* 低音：根音长音 */
      function bassNote(m, at, vol) {
        tone(midiFreq(m), at, 0.42, "sine", vol || 0.16, 0.02, 0.006);
      }

      /* 前瞻调度：每 60ms 检查，把未来 0.3s 内的音符排进时钟 */
      function schedule() {
        if (!playing) return;
        var guard = 0;
        while (cursor < MELODY.length && nextT - ctx.currentTime < 0.3 && guard++ < 128) {
          var at = nextT;
          var midi = MELODY[cursor];
          var beatIdx = Math.floor(cursor / 2);     /* 每拍索引 */
          var chordNotes = CHORDS[beatIdx % CHORDS.length];
          var bassM = BASS[beatIdx % BASS.length];
          if (midi != null) glock(midi, at, 0.9, 0.20);
          if (cursor % 2 === 0) {                   /* 每拍起点上和弦+低音 */
            chord(chordNotes, at, 0.085);
            bassNote(bassM, at, 0.15);
            if (Math.random() < 0.30) sleighBell(at);     /* 随机铃铛点缀 */
          }
          nextT += EIGHTH;
          cursor++;
        }
        if (cursor >= MELODY.length) {              /* 一遍结束：贴合循环 */
          cursor = 0;
          nextT = startAt + DURATION;               /* 下一遍从头排 */
          startAt += DURATION;
        }
      }

      /* 宿主每 ~200ms 轮询一次当前进度 */
      function getTime() {
        if (!playing) return 0;
        var wall = (performance.now() - startedWall) / 1000;
        return wall % DURATION;
      }

      resolve({
        duration: DURATION,
        start: function () {
          if (playing) return;
          playing = true;
          cursor = 0;
          startAt = ctx.currentTime + 0.08;
          nextT = startAt;
          startedWall = performance.now();
          if (ctx.state === "suspended" && ctx.resume) ctx.resume();
          schedule();
          timer = setInterval(schedule, 60);
        },
        stop: function () {
          playing = false;
          if (timer) { clearInterval(timer); timer = null; }
          cursor = 0;
        },
        getTime: getTime,
        isPlaying: function () { return playing; },
        close: function () {
          this.stop();
          try { if (ctx.close) ctx.close(); } catch (e) {}
        }
      });
    });
  }

  global.XmasJingle = { create: create };
})(typeof window !== "undefined" ? window : globalThis);